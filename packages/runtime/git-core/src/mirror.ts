/**
 * **Fetching from and pushing to a remote repository** — the remote's objects come into our own object
 * store, so a mirrored repository is an ordinary repo here rather than a special kind of thing.
 *
 * ## Why a mirror rather than a pass-through
 *
 * The obvious alternative is to proxy: keep the repo where it is and answer questions by calling the
 * host's API (GitHub's REST, say). That buys a shallow imitation: you get the metadata the provider
 * chose to expose, you cannot read a file at a revision, diff two commits or serve a clone, and every
 * host needs its own adapter. A fetch makes the repository objects and refs in our store, so every
 * operation in this package works on it with no special case.
 *
 * ## What a fetch moves, and what it never moves
 *
 * A fetch is git's `fetch`, not a force-follow: it writes the remote's branches to
 * `refs/remotes/<remote>/*` and its tags to `refs/tags/*` (a tag that exists here and differs is not
 * moved, as `git fetch` refuses to clobber one). It never writes `refs/heads/*`, so a commit made here
 * and not yet pushed survives every fetch. Bringing a branch up to its remote is a separate, explicit
 * act: a merge (`pull`), or {@link fastForwardFromRemote} for a repository with no working tree.
 *
 * ## Staying current
 *
 * A mirror is a cache, so it can be stale. Upstream webhooks ask for a fetch on push (see the API's
 * hook route); an explicit sync is always available. {@link MirrorState} records when a fetch last
 * succeeded, so a reader can see its age rather than assume freshness.
 */
import { heldFetch, RedirectRefused } from "./held-fetch";
import git, { type HttpClient } from "isomorphic-git";
import { ObjectStoreFs } from "./store";
import { ByteSource, storePack } from "./packfile";
import { isAncestor, peelToCommit } from "./ancestry";
import { readShallow, stageScaffold } from "./repo";
import type { GitRepo, RefRow } from "./types";
import { ZERO_OID } from "./types";

const enc = new TextEncoder();
const dec = new TextDecoder();
const FLUSH = enc.encode("0000");

function pkt(line: string): Uint8Array {
  const data = enc.encode(line);
  const out = new Uint8Array(data.length + 4);
  out.set(enc.encode((data.length + 4).toString(16).padStart(4, "0")));
  out.set(data, 4);
  return out;
}

function concat(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export interface MirrorAuth {
  /** A token (GitHub PAT / OAuth token / GitLab token). Sent as HTTP basic password. */
  token?: string;
  /**
   * The HTTP basic username. Hosts differ for OAuth tokens: GitHub takes `x-access-token`, GitLab
   * requires `oauth2`. The caller knows the provider; the default is GitHub's.
   */
  username?: string;
}

export interface MirrorOptions {
  /** The remote's clone URL (https only — a Worker cannot speak ssh). */
  url: string;
  auth?: MirrorAuth;
  /** The remote's name here: its branches land in `refs/remotes/<remote>/*`. Default `origin`. */
  remote?: string;
  /**
   * Truncate history to this many commits per ref. A Worker has a hard CPU and memory budget, and a
   * large repo's full history will exceed it — a shallow mirror that works beats a complete one that
   * times out. Omit for full history on repos small enough to afford it.
   */
  depth?: number;
  /** Fetch tags as well as branches (default true — a release history is usually the point). */
  tags?: boolean;
  /** Cap the refs fetched, so a repo with thousands of branches can't blow the budget. */
  maxRefs?: number;
  /**
   * Fetch only these branches (names, without `refs/heads/`), and the remote's HEAD branch with `withHead`. A
   * tracking ref of a branch not named is neither written nor pruned. Omitted: every branch (up to `maxRefs`).
   * A mount fetches its own branch only: facebook/react's branches at depth 1 were an 82 MiB pack.
   */
  branches?: string[];
  withHead?: boolean;
  /**
   * The most pack bytes this fetch takes. A larger pack stops the fetch (`too_large`) and stores nothing readable:
   * the caller hands the repository to something with more room (a mount's VM sync).
   */
  maxPackBytes?: number;
  /**
   * Take a plain `http://` URL. Only for a repository of the caller's own platform when that platform runs on this
   * machine over plain http (a local platform); every other remote is https.
   */
  plainHttp?: boolean;
}

export interface MirrorState {
  /** ms epoch of the fetch. */
  syncedAt: number;
  /** Refs written (`refs/remotes/<remote>/*`, `refs/tags/*`), and what they now point at. */
  refs: RefRow[];
  /** Remote-tracking refs removed because the remote no longer has the branch. */
  pruned: string[];
  /** Tags the remote moved that exist here at another oid: left alone, as `git fetch` does. */
  rejected: Array<{ name: string; reason: string }>;
  /** The remote's HEAD branch (its default), or null when it did not say. */
  head: string | null;
  /** True when the store holds a shallow history (a `shallow` file): not the whole repository. */
  shallow: boolean;
  /** Every branch the remote advertised, fetched or not. */
  advertised: string[];
}

export type MirrorResult =
  | { ok: true; state: MirrorState }
  /** `head`: the remote's HEAD branch, when its advertisement was read before the fetch failed (a pack too large). */
  | { ok: false; error: string; head?: string | null };

const DEFAULT_MAX_REFS = 300;

/** Only https. ssh needs a transport a Worker does not have, and silence about that is a trap. */
function assertFetchable(url: string, plainHttp = false): void {
  if (!/^https:\/\//i.test(url) && !(plainHttp && /^http:\/\//i.test(url))) {
    throw new Error(
      url.startsWith("git@") || url.startsWith("ssh://")
        ? "ssh_not_supported"
        : "url_must_be_https",
    );
  }
}

/** A remote's name: one ref-name component, so `refs/remotes/<remote>/` is one level. */
function assertRemoteName(remote: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remote) || remote.endsWith(".lock"))
    throw new Error("bad_remote_name");
}

function basicAuth(auth: MirrorAuth | undefined): Record<string, string> {
  return auth?.token
    ? {
        authorization: `Basic ${btoa(`${auth.username ?? "x-access-token"}:${auth.token}`)}`,
      }
    : {};
}

/** isomorphic-git's requests, held as {@link heldFetch} holds ours: its `http/web` client takes no redirect option. */
const heldHttp: HttpClient = {
  async request({ url, method = "GET", headers = {}, body }) {
    const chunks: Uint8Array[] = [];
    if (body) for await (const chunk of body) chunks.push(chunk);
    const res = await heldFetch(url, { method, headers, ...(body ? { body: concat(chunks) } : {}) });
    const bytes = new Uint8Array(await res.arrayBuffer());
    return {
      url: res.url || url,
      method,
      statusCode: res.status,
      statusMessage: res.statusText,
      headers: Object.fromEntries(res.headers),
      body: (async function* () {
        yield bytes;
      })(),
    };
  },
};

/** One pkt-line from `src`: its text, null for a flush, or its bytes when `raw`. */
async function readPkt(src: ByteSource): Promise<Uint8Array | null> {
  const len = parseInt(dec.decode(await src.bytes(4)), 16);
  if (Number.isNaN(len)) throw new Error("upstream sent a bad pkt-line");
  if (len < 4) return null; // flush (0), delim (1), response-end (2)
  return src.bytes(len - 4);
}

/** The pack bytes of a side-band response (band 1); band 2 is progress, band 3 an error. */
/** Thrown when a pack passes `maxPackBytes`; the fetch answers `too_large`. */
class PackTooLarge extends Error {
  constructor(max: number) {
    super(`too_large: the pack is larger than ${max} bytes`);
  }
}

function sideBand(src: ByteSource, maxBytes = Infinity): ByteSource {
  let taken = 0;
  return new ByteSource(async () => {
    for (;;) {
      if (await src.atEnd()) return null;
      const line = await readPkt(src);
      if (!line) return null;
      if (line[0] === 1) {
        taken += line.byteLength - 1;
        if (taken > maxBytes) throw new PackTooLarge(maxBytes);
        return line.subarray(1);
      }
      if (line[0] === 3) throw new Error(`upstream: ${dec.decode(line.subarray(1)).trim()}`);
    }
  });
}

interface Advertised {
  refs: Array<{ ref: string; oid: string }>;
  caps: Set<string>;
  head: string | null;
}

/** The remote's refs, capabilities and default branch, from its protocol-v0 advertisement. */
async function advertisement(
  url: string,
  auth: Record<string, string>,
  service = "git-upload-pack",
): Promise<Advertised> {
  const res = await heldFetch(`${url}/info/refs?service=${service}`, { headers: auth });
  if (!res.ok || !res.body) throw new Error(`info/refs answered ${res.status}`);
  const src = ByteSource.fromStream(res.body);
  const refs: Array<{ ref: string; oid: string }> = [];
  let caps = new Set<string>();
  let flushes = 0;
  while (flushes < 2 && !(await src.atEnd())) {
    const line = await readPkt(src);
    if (!line) {
      flushes++;
      continue;
    }
    const text = dec.decode(line).replace(/\n$/, "");
    if (text.startsWith("# service=")) continue;
    const [refPart, capPart] = text.split("\0");
    if (capPart !== undefined) caps = new Set(capPart.split(" ").filter(Boolean));
    const m = /^([0-9a-f]{40}) (.+)$/.exec(refPart!);
    if (m && m[2] !== "capabilities^{}") refs.push({ oid: m[1]!, ref: m[2]! });
  }
  const symref = [...caps].find((c) => c.startsWith("symref=HEAD:"));
  return { refs, caps, head: symref ? symref.slice("symref=HEAD:".length) : null };
}

/**
 * A remote's branches and its HEAD branch, from its advertisement alone: no object is fetched. A mount's branch list
 * (it fetches only its own branch, {@link MirrorOptions.branches}).
 */
export async function listRemoteBranches(
  opts: Pick<MirrorOptions, "url" | "auth">,
): Promise<{ head: string | null; branches: Array<{ name: string; oid: string }> }> {
  assertFetchable(opts.url);
  const server = await advertisement(opts.url.replace(/\/+$/, ""), basicAuth(opts.auth));
  return {
    head: server.head?.replace(/^refs\/heads\//, "") || null,
    branches: server.refs
      .filter((r) => r.ref.startsWith("refs/heads/"))
      .map((r) => ({ name: r.ref.slice("refs/heads/".length), oid: r.oid })),
  };
}

/**
 * Fetch a remote into `repo`: its branches to `refs/remotes/<remote>/*`, its tags to `refs/tags/*`.
 *
 * The fetch speaks git's smart-HTTP protocol (v0) itself and stores the pack the one way every pack is
 * stored: `storePack`, as the response streams, its `.idx` built on the way. So a mirror of any size is
 * not bounded by the request's memory; a thin pack's bases are read by range from the repo's packs.
 *
 * Refs are written LAST and only after the objects they name are in the store, so a clone of this
 * repo never meets a ref whose commit is missing. Nothing but `shallow` and the pack is written to the
 * object store: `HEAD` and `config` are staged, refs go to the {@link RefStore}.
 */
export async function syncMirror(repo: GitRepo, opts: MirrorOptions): Promise<MirrorResult> {
  const remote = opts.remote ?? "origin";
  let head: string | null | undefined;
  try {
    assertFetchable(opts.url, opts.plainHttp);
    assertRemoteName(remote);
    const fs = new ObjectStoreFs(repo.objects);
    await fs.prime();
    stageScaffold(fs, repo.defaultBranch);
    const url = opts.url.replace(/\/+$/, "");
    const auth = basicAuth(opts.auth);

    // HEAD's symref in the advertisement is the only way to learn the remote's default branch.
    const server = await advertisement(url, auth);
    head = server.head?.replace(/^refs\/heads\//, "") || null;

    const maxRefs = opts.maxRefs ?? DEFAULT_MAX_REFS;
    const advertisedBranches = server.refs.filter((r) => r.ref.startsWith("refs/heads/"));
    const only = opts.branches ? new Set([...opts.branches, ...(opts.withHead && head ? [head] : [])]) : null;
    const allBranches = only ? advertisedBranches.filter((r) => only.has(r.ref.slice("refs/heads/".length))) : advertisedBranches;
    const branches = allBranches.slice(0, maxRefs);
    const tags =
      opts.tags === false
        ? []
        : server.refs
            .filter((r) => r.ref.startsWith("refs/tags/") && !r.ref.endsWith("^{}"))
            .slice(0, maxRefs);

    const packs = await fs.packed();
    const present = async (oid: string) => !!(await packs.read(oid).catch(() => null));
    const wants: string[] = [];
    for (const r of [...branches, ...tags])
      if (!wants.includes(r.oid) && !(await present(r.oid))) wants.push(r.oid);

    const shallow = await readShallow(repo.objects);
    const wasShallow = shallow.size > 0;
    if (wants.length) {
      const caps = ["side-band-64k", "ofs-delta", "thin-pack", "no-progress", "shallow"].filter(
        (c) => server.caps.has(c),
      );
      if (!caps.includes("side-band-64k")) throw new Error("upstream does not offer side-band-64k");
      const lines = wants.map((w, i) =>
        pkt(i === 0 ? `want ${w} ${caps.join(" ")} agent=commandagi-git/1\n` : `want ${w}\n`),
      );
      const haves: string[] = [];
      for (const r of await repo.refs.list())
        if (haves.length < 256 && !haves.includes(r.oid) && (await present(r.oid))) haves.push(r.oid);
      // `depth` bounds the first fetch. A later fetch has haves, so it takes only what is new down to
      // them, and the history between stays connected (a deepen from each new tip would cut it).
      const deepen = opts.depth && !haves.length ? opts.depth : 0;
      for (const s of shallow) lines.push(pkt(`shallow ${s}\n`));
      if (deepen) lines.push(pkt(`deepen ${deepen}\n`));
      lines.push(FLUSH);
      for (const h of haves) lines.push(pkt(`have ${h}\n`));
      lines.push(pkt("done\n"));
      const res = await heldFetch(`${url}/git-upload-pack`, {
        method: "POST",
        headers: {
          ...auth,
          "content-type": "application/x-git-upload-pack-request",
          accept: "application/x-git-upload-pack-result",
        },
        body: concat(lines),
      });
      if (!res.ok || !res.body) throw new Error(`git-upload-pack answered ${res.status}`);
      const src = ByteSource.fromStream(res.body);
      if (deepen) {
        // The shallow boundary comes first, up to a flush (sent only when a deepen was asked for).
        for (let line = await readPkt(src); line; line = await readPkt(src)) {
          const m = /^(shallow|unshallow) ([0-9a-f]{40})/.exec(dec.decode(line));
          if (m?.[1] === "shallow") shallow.add(m[2]!);
          else if (m) shallow.delete(m[2]!);
        }
      }
      // One ACK or NAK (no multi_ack was asked for), then the pack on band 1.
      for (;;) {
        const line = await readPkt(src);
        if (!line) continue;
        const text = dec.decode(line);
        if (text.startsWith("ERR ")) throw new Error(`upstream: ${text.slice(4).trim()}`);
        if (/^(ACK|NAK)\b/.test(text)) break;
      }
      await storePack(repo.objects, sideBand(src, opts.maxPackBytes), { external: (oid) => packs.read(oid) });
      if (shallow.size) await repo.objects.put("shallow", enc.encode(`${[...shallow].join("\n")}\n`));
      else if (wasShallow) await repo.objects.delete("shallow");
    }

    // Publish refs only now that their objects are present.
    const written: RefRow[] = [];
    const rejected: Array<{ name: string; reason: string }> = [];
    const tracking = `refs/remotes/${remote}/`;
    for (const r of branches) {
      const name = tracking + r.ref.slice("refs/heads/".length);
      const current = await repo.refs.get(name);
      // A remote-tracking ref follows the remote, rewritten history included: it is a record of
      // what the remote has, not a branch anyone commits to. The CAS guards against a concurrent fetch.
      if (current === r.oid) continue;
      if (await repo.refs.cas(name, current, r.oid)) written.push({ name, oid: r.oid });
    }
    for (const t of tags) {
      const current = await repo.refs.get(t.ref);
      if (current === t.oid) continue;
      if (current) {
        rejected.push({ name: t.ref, reason: "would clobber existing tag" });
        continue;
      }
      if (await repo.refs.cas(t.ref, null, t.oid)) written.push({ name: t.ref, oid: t.oid });
    }
    // Prune tracking refs of branches the remote deleted; not when the listing was capped.
    const pruned: string[] = [];
    if (allBranches.length <= maxRefs) {
      const live = new Set(branches.map((b) => tracking + b.ref.slice("refs/heads/".length)));
      for (const r of await repo.refs.list())
        if (r.name.startsWith(tracking) && !live.has(r.name) && (!only || only.has(r.name.slice(tracking.length))))
          if (await repo.refs.cas(r.name, r.oid, ZERO_OID)) pruned.push(r.name);
    }

    return {
      ok: true,
      state: {
        syncedAt: Date.now(),
        refs: written,
        pruned,
        rejected,
        head,
        shallow: shallow.size > 0,
        advertised: advertisedBranches.map((r) => r.ref.slice("refs/heads/".length)),
      },
    };
  } catch (e) {
    if (e instanceof RedirectRefused) return { ok: false, error: e.message };
    const msg = String((e as Error)?.message ?? "fetch failed");
    // Name the cases a caller can act on; everything else passes through verbatim.
    // A pack whose deltas outrun the indexer's reads of it (`packfile.ts` MAX_REREADS) is too large for this store in
    // the same way: measured on lodash's whole history, 2026-10-22 (docs/research/git-seams.md § stitch 12).
    if (e instanceof PackTooLarge || /deltas did not resolve/.test(msg)) return { ok: false, error: "too_large", head: head ?? null };
    if (/401|403|Unauthorized|Forbidden|auth/i.test(msg))
      return { ok: false, error: "auth_failed" };
    if (/404|not found|repository not found/i.test(msg))
      return { ok: false, error: "upstream_not_found" };
    if (/ssh_not_supported|url_must_be_https|bad_remote_name/.test(msg))
      return { ok: false, error: msg };
    return { ok: false, error: msg.slice(0, 200) };
  }
}

/**
 * Bring local branches up to the remote, for a repository with NO working tree (a bare hosted mirror):
 * a branch the remote has and this repo lacks is created, and a branch strictly behind its
 * remote-tracking ref is fast-forwarded. A branch with commits of its own is left where it is and
 * listed in `diverged`; nothing is ever orphaned.
 *
 * A repository whose folder is its working tree must not call this: moving its checked-out branch
 * without writing the files is the defect of docs/research/git-seams.md S1. It pulls by a merge instead.
 */
export async function fastForwardFromRemote(
  repo: GitRepo,
  remote = "origin",
): Promise<{ moved: RefRow[]; created: RefRow[]; diverged: string[] }> {
  assertRemoteName(remote);
  const fs = new ObjectStoreFs(repo.objects);
  await fs.prime();
  const packs = await fs.packed();
  const shallow = await readShallow(repo.objects);
  const tracking = `refs/remotes/${remote}/`;
  const refs = await repo.refs.list();
  const local = new Map(refs.map((r) => [r.name, r.oid]));
  const out = { moved: [] as RefRow[], created: [] as RefRow[], diverged: [] as string[] };
  for (const r of refs) {
    if (!r.name.startsWith(tracking)) continue;
    const name = `refs/heads/${r.name.slice(tracking.length)}`;
    const mine = local.get(name) ?? null;
    if (mine === r.oid) continue;
    if (!mine) {
      if (await repo.refs.cas(name, null, r.oid)) out.created.push({ name, oid: r.oid });
      continue;
    }
    if (await isAncestor(packs, mine, r.oid)) {
      if (await repo.refs.cas(name, mine, r.oid)) out.moved.push({ name, oid: r.oid });
    } else if (!(await isAncestor(packs, r.oid, mine))) out.diverged.push(name);
  }
  return out;
}

export type PushResult =
  | { ok: true; oid: string }
  | { ok: false; error: "non_fast_forward" | "no_such_branch" | string };

/**
 * Push a local branch to the same branch of a remote — the other half of a two-way mirror.
 *
 * Kept separate from {@link syncMirror} because it is a different decision: a fetch is safe whenever,
 * whereas publishing commits is an act on someone else's server, and happens only when a caller means
 * it. Without `force`, the push is refused unless the remote's tip is an ancestor of ours (git's own
 * rule); a remote tip we do not have is not provably an ancestor, so the answer is to fetch first. After
 * a push, `refs/remotes/<remote>/<branch>` names what the remote now has, as git records it.
 */
export async function pushMirror(
  repo: GitRepo,
  opts: MirrorOptions & { branch: string; force?: boolean },
): Promise<PushResult> {
  const remote = opts.remote ?? "origin";
  try {
    assertFetchable(opts.url, opts.plainHttp);
    assertRemoteName(remote);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  const fs = new ObjectStoreFs(repo.objects);
  await fs.prime();
  stageScaffold(fs, repo.defaultBranch);
  const ref = `refs/heads/${opts.branch}`;
  const oid = await repo.refs.get(ref);
  if (!oid) return { ok: false, error: "no_such_branch" };
  fs.stage(`/${ref}`, `${oid}\n`);
  const url = opts.url.replace(/\/+$/, "");

  const onAuth = opts.auth?.token
    ? () => ({ username: opts.auth?.username ?? "x-access-token", password: opts.auth!.token! })
    : undefined;

  try {
    const server = await advertisement(url, basicAuth(opts.auth), "git-receive-pack");
    const theirs = server.refs.find((r) => r.ref === ref)?.oid ?? null;
    if (theirs && theirs !== oid && !opts.force) {
      const packs = await fs.packed();
      const ours = await peelToCommit(packs, oid);
      const shallow = await readShallow(repo.objects);
      if (!ours || !(await isAncestor(packs, theirs, ours)))
        return { ok: false, error: "non_fast_forward" };
    }
    const res = await git.push({
      fs,
      http: heldHttp,
      dir: "/",
      gitdir: "/",
      url,
      ref,
      remoteRef: ref,
      // The fast-forward rule was applied above against the remote's live tip.
      force: true,
      ...(onAuth ? { onAuth } : {}),
    });
    if (res.ok === false || res.error)
      return { ok: false, error: String(res.error ?? "push rejected").slice(0, 200) };
    const tracking = `refs/remotes/${remote}/${opts.branch}`;
    const known = await repo.refs.get(tracking);
    if (known !== oid) await repo.refs.cas(tracking, known, oid);
    return { ok: true, oid };
  } catch (e) {
    if (e instanceof RedirectRefused) return { ok: false, error: e.message };
    return { ok: false, error: String((e as Error)?.message ?? "push failed").slice(0, 200) };
  }
}
