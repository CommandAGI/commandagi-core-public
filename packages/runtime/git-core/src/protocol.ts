/**
 * **git smart-HTTP server** — the wire protocol, over any {@link GitRepo}. Implements the three
 * protocol endpoints so a real `git` client can clone, fetch and push:
 *   - info/refs        — advertise refs + capabilities
 *   - git-upload-pack  — serve a clone/fetch (reachable objects → packfile)
 *   - git-receive-pack — accept a push (store and index the pack as it streams, CAS the refs)
 *
 * No step holds a pack: a pushed pack is stored and indexed by `packfile.ts` as the body arrives; a
 * clone or fetch is answered with a pack made object by object from the stored packs as the response
 * streams (`packsend.ts`), reading them by byte range (`packs.ts`). We own the pkt-line framing and the
 * ref advertisement/update. Refs come from the {@link RefStore} (the transactional source of truth).
 *
 * Being written against `GitRepo` rather than against R2 and D1 is what makes "serve any repo we can
 * back with an object store + a ref store" true of clone and push, not just of the read APIs.
 */
import { ObjectStoreFs } from "./store";
import { ByteSource, storePack } from "./packfile";
import { looseKey, type Packs } from "./packs";
import { objectsToSend, parseCommit, planAll, planObjects, type PackPlan } from "./packsend";
import { sha1Stream } from "./sha1";
import { isAncestor, peelToCommit } from "./ancestry";
import { readShallow } from "./repo";
import type { GitRepo } from "./types";

const enc = new TextEncoder();
const dec = new TextDecoder();
const ZERO = "0000000000000000000000000000000000000000";
const AGENT = "agent=commandagi-git/1";

// ─── pkt-line framing ───────────────────────────────────────────────────────────

function pkt(line: string | Uint8Array): Uint8Array {
  const data = typeof line === "string" ? enc.encode(line) : line;
  const len = data.length + 4;
  const head = enc.encode(len.toString(16).padStart(4, "0"));
  const out = new Uint8Array(head.length + data.length);
  out.set(head, 0);
  out.set(data, head.length);
  return out;
}
const FLUSH = enc.encode("0000");

/** Concatenate pkt-line chunks into a single ArrayBuffer body (the type Response wants in Workers). */
function concat(chunks: Uint8Array[]): ArrayBuffer {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out.buffer;
}

/** Parse a pkt-line stream into { lines, rest } — `rest` is the raw tail after the last flush
 *  (e.g. the packfile in a receive-pack body). Flush packets become null entries. */
function parsePkt(buf: Uint8Array): { lines: (string | null)[]; restOffset: number } {
  const lines: (string | null)[] = [];
  let i = 0;
  while (i + 4 <= buf.length) {
    const lenHex = dec.decode(buf.subarray(i, i + 4));
    const len = parseInt(lenHex, 16);
    if (Number.isNaN(len)) break;
    if (len === 0) {
      lines.push(null); // flush-pkt
      i += 4;
      // A flush typically separates the command list from the packfile; let the caller decide.
      continue;
    }
    if (i + len > buf.length) break;
    lines.push(dec.decode(buf.subarray(i + 4, i + len)));
    i += len;
  }
  return { lines, restOffset: i };
}

// ─── info/refs ──────────────────────────────────────────────────────────────────

/**
 * The ref advertisement. It reads the {@link RefStore} and writes nothing. For upload-pack it also
 * advertises the repo's shallow boundary (`shallow <oid>` lines after the refs, as git's upload-pack
 * does), so a clone of a shallow mirror becomes a shallow clone instead of failing on a missing parent.
 */
export async function infoRefs(repo: GitRepo, service: string): Promise<Response> {
  const refs = await repo.refs.list();
  const shallow = service === "git-upload-pack" ? await readShallow(repo.objects) : new Set<string>();
  const headOid = refs.find((r) => r.name === `refs/heads/${repo.defaultBranch}`)?.oid;

  const caps =
    service === "git-upload-pack"
      ? `multi_ack_detailed side-band-64k side-band ofs-delta deepen-relative shallow no-progress ${headOid ? `symref=HEAD:refs/heads/${repo.defaultBranch} ` : ""}${AGENT}`
      : `report-status delete-refs ofs-delta side-band-64k ${AGENT}`;

  const chunks: Uint8Array[] = [pkt(`# service=${service}\n`), FLUSH];
  if (refs.length === 0) {
    chunks.push(pkt(`${ZERO} capabilities^{}\0${caps}\n`));
  } else {
    // HEAD first (so the client adopts the default branch), then the refs, caps on the first line.
    let first = true;
    if (headOid) {
      chunks.push(pkt(`${headOid} HEAD\0${caps}\n`));
      first = false;
    }
    for (const r of refs) {
      chunks.push(pkt(first ? `${r.oid} ${r.name}\0${caps}\n` : `${r.oid} ${r.name}\n`));
      first = false;
    }
    for (const s of shallow) chunks.push(pkt(`shallow ${s}\n`));
  }
  chunks.push(FLUSH);

  return new Response(concat(chunks), {
    headers: {
      "content-type": `application/x-${service}-advertisement`,
      "cache-control": "no-cache",
    },
  });
}

// ─── git-upload-pack (clone / fetch) ─────────────────────────────────────────────

/**
 * Answer a clone or a fetch. A request without `done` is a round of negotiation (git over HTTP sends its
 * haves in rounds): it is answered with the haves this repo has, and "ready" once there is one. With
 * `done`, the pack follows as a stream.
 */
export async function uploadPack(repo: GitRepo, body: Uint8Array): Promise<Response> {
  const { lines } = parsePkt(body);

  const wants: string[] = [];
  const haves: string[] = [];
  const clientShallow: string[] = [];
  let deepen: number | null = null;
  let deepenSince = false;
  let deepenNot = false;
  let caps = "";
  let done = false;
  for (const line of lines) {
    if (!line) continue;
    const text = line.trim();
    if (text === "done") done = true;
    const d = /^deepen (\d+)/.exec(text);
    if (d) deepen = parseInt(d[1]!, 10);
    if (/^deepen-since /.test(text)) deepenSince = true;
    if (/^deepen-not /.test(text)) deepenNot = true;
    const m = /^(want|have|shallow) ([0-9a-f]{40})(?: (.*))?/.exec(text);
    if (!m) continue;
    if (m[1] === "want") {
      wants.push(m[2]!);
      if (m[3]) caps += ` ${m[3]}`;
    } else if (m[1] === "shallow") clientShallow.push(m[2]!);
    else haves.push(m[2]!);
  }
  const has = (cap: string) => new RegExp(`(^| )${cap}( |$)`).test(caps);
  const headers = { "content-type": "application/x-git-upload-pack-result" };
  if (wants.length === 0) return new Response(concat([pkt("NAK\n")]), { headers });
  // A fetch from a shallow clone is served (its shallow commits bound the walk). `--depth` and
  // `--deepen` name a new, deeper boundary on request; a boundary by date or ref is not served.
  if (deepenSince || deepenNot)
    return new Response(
      concat([pkt("ERR this server serves --depth and --deepen (numeric); not --shallow-since or --deepen-not\n")]),
      { headers },
    );
  // A plain fetch from a shallow clone keeps its boundary (its shallow commits bound the walk); a
  // `--depth`/`--deepen` replaces it with the computed one below.
  const repoShallow = await readShallow(repo.objects);
  const shallow = new Set(repoShallow);
  if (deepen === null) for (const s of clientShallow) shallow.add(s);

  const fs = new ObjectStoreFs(repo.objects);
  await fs.prime();
  const packs = await fs.packed();
  const commons: string[] = [];
  // A `have` that is also a client `shallow` is a shallow have: the client has the commit but not its
  // ancestors (that's what `shallow` means), so it must not mark the walk below it. A `--depth`/`--deepen`
  // ignores haves: the tip it `have`s marks the pack walk uninterested when really the client wants the
  // history *below* its old boundary, so the walk from the tip to the new boundary is re-sent (a
  // redundant object is harmless — the client already holds it).
  if (deepen === null) {
    const shallowHaves = new Set(clientShallow);
    for (const h of haves) {
      if (shallowHaves.has(h)) continue;
      if (packs.locate(h)) commons.push(h);
      else
        try {
          await fs.stat(`/${looseKey(h)}`);
          commons.push(h);
        } catch {
          /* the client has it, this repo does not */
        }
    }
  }

  const multiAck = has("multi_ack_detailed");
  // The new shallow boundary a `--depth`/`--deepen` names, and the client's old boundary commits it
  // now encloses. `deepen <n>` names `n` commits from the tip unless `deepen-relative` makes it `n`
  // from the client's current boundary. The `shallow`/`unshallow` lines name the change and are sent
  // ahead of every response round (git reads them first, even in a negotiation round).
  const deepenRelative = has("deepen-relative");
  let unshallow: string[] = [];
  let boundary = new Set<string>();
  let lead: Uint8Array[] = [];
  if (deepen !== null) {
    const wantCommits = (
      await Promise.all(wants.map((w) => peelToCommit(packs, w)))
    ).filter((w): w is string => w !== null);
    const b = await boundaryForDeepen(packs, wantCommits, clientShallow, repoShallow, deepen, deepenRelative);
    unshallow = b.unshallow;
    boundary = b.shallow;
    for (const s of boundary) shallow.add(s);
    for (const oid of unshallow) lead.push(pkt(`unshallow ${oid}\n`));
    for (const oid of boundary) lead.push(pkt(`shallow ${oid}\n`));
    lead.push(FLUSH);
  }
  if (multiAck && !done) {
    // A `--depth`/`--deepen` negotiation round answers with the shallow list alone: the client reads
    // it before any ack, and git sends `NAK` (and the pack) only once `done` arrives.
    if (deepen !== null) return new Response(concat(lead), { headers });
    const round = [...lead];
    for (const c of commons) round.push(pkt(`ACK ${c} common\n`));
    if (commons.length) round.push(pkt(`ACK ${commons[commons.length - 1]} ready\n`));
    round.push(pkt("NAK\n"));
    return new Response(concat(round), { headers });
  }

  const ofsDelta = has("ofs-delta");
  let plan: PackPlan;
  try {
    for (const w of wants)
      if (!packs.locate(w) && !(await packs.readLoose(w)))
        throw new Error(`upload-pack: not our ref ${w}`);
    // A `--depth`/`--deepen` sends only the objects down to its boundary, reached from the wants.
    plan =
      deepen !== null || commons.length
        ? planObjects(packs, await objectsToSend(packs, wants, commons, shallow), ofsDelta)
        : planAll(packs, fs.looseOids() ?? (await looseOids(repo)), ofsDelta);
  } catch (e) {
    return new Response(concat([pkt(`ERR ${String((e as Error)?.message ?? e)}\n`)]), {
      headers,
    });
  }
  const ack = commons.length
    ? pkt(`ACK ${multiAck ? commons[commons.length - 1] : commons[0]}\n`)
    : pkt("NAK\n");
  const band = has("side-band-64k") ? 65515 : has("side-band") ? 995 : 0;
  const progress =
    band && !has("no-progress") ? `commandagi: sending ${plan.count} objects\n` : null;
  return new Response(packResponse(ack, plan, band, progress, lead), { headers });
}

/** Every loose object's oid, when the fs listing was too long to keep. */
async function looseOids(repo: GitRepo): Promise<string[]> {
  const out: string[] = [];
  for (const o of await repo.objects.list("objects/", 5_000_000)) {
    const m = /^objects\/([0-9a-f]{2})\/([0-9a-f]{38})$/.exec(o.key);
    if (m) out.push(m[1]! + m[2]!);
  }
  return out;
}

/**
 * The shallow boundary a `--depth N` / `--deepen N` request produces: the commits the client keeps
 * (their objects are sent) but whose parents are cut. An absolute `--depth N` keeps `N` commits, so it
 * cuts at generation N-1 (the deepest commit kept is itself shallow). With `deepen-relative` it cuts `N`
 * past the client's current boundary (its `shallow` commits, which then become interior and are
 * `unshallow`ed). A shallow mirror's own boundary (`repoShallow`) still cuts the walk: it cannot serve
 * what it does not have. The walk is breadth-first, so a clone whose boundary is one uniform depth (the
 * normal case) is exact; a boundary made uneven by an earlier `--shallow-since` is cut at its deepest
 * point.
 */
async function boundaryForDeepen(
  packs: Packs,
  wantCommits: string[],
  clientShallow: string[],
  repoShallow: Set<string>,
  deepen: number,
  relative: boolean,
): Promise<{ shallow: Set<string>; unshallow: string[] }> {
  const existing = new Set(clientShallow);
  const parents = new Map<string, string[]>();
  const readParents = async (oid: string): Promise<string[]> => {
    let p = parents.get(oid);
    if (p) return p;
    const obj = await packs.read(oid);
    p = obj && obj.type === "commit" ? parseCommit(obj.data).parents : [];
    parents.set(oid, p);
    return p;
  };

  const gen = new Map<string, number>();
  const queue: Array<[string, number]> = wantCommits.map((w) => [w, 0]);
  let foundShallow = 0;
  let shallowDepth = 0;
  const boundary = new Set<string>();
  // The boundary is the deepest commit kept: `--depth N` keeps `N` commits (generations 0..N-1), so
  // it cuts at generation N-1 and marks that commit shallow. A relative `--deepen N` moves the cut `N`
  // past the client's current boundary (its shallow commits sit at `shallowDepth`).
  const cutAt = (): number =>
    !relative
      ? deepen - 1
      : foundShallow === existing.size
        ? shallowDepth + deepen
        : existing.size === 0
          ? deepen - 1
          : Infinity;

  for (let head = 0; head < queue.length; head++) {
    const [oid, depth] = queue[head]!;
    if (gen.has(oid)) continue;
    if (depth >= cutAt()) {
      boundary.add(oid);
      continue;
    }
    gen.set(oid, depth);
    if (existing.has(oid)) {
      foundShallow++;
      shallowDepth = Math.max(shallowDepth, depth);
    }
    if (repoShallow.has(oid)) {
      boundary.add(oid);
      continue;
    }
    for (const p of await readParents(oid)) queue.push([p, depth + 1]);
  }

  const unshallow = [...existing].filter((oid) => gen.has(oid) && !boundary.has(oid));
  return { shallow: boundary, unshallow };
}

/**
 * The response body: the ack, then the pack (header, entries, checksum), in side-band packets of at most
 * `band` bytes (0: no side-band). It is made as it is read, so it is never held whole. An error after
 * the pack began ends the stream on band 3 (or breaks it, without side-band), and git reports it.
 */
function packResponse(
  ack: Uint8Array,
  plan: PackPlan,
  band: number,
  progress: string | null,
  lead: Uint8Array[] = [],
): ReadableStream<Uint8Array> {
  const hash = sha1Stream();
  async function* body(): AsyncGenerator<Uint8Array> {
    yield* lead;
    yield ack;
    if (progress) yield pkt(Uint8Array.from([2, ...enc.encode(progress)]));
    const buf = new Uint8Array(band + 1);
    buf[0] = 1;
    let fill = 1;
    const send = function* (bytes: Uint8Array): Generator<Uint8Array> {
      if (!band) {
        yield bytes;
        return;
      }
      let at = 0;
      while (at < bytes.length) {
        const take = Math.min(band + 1 - fill, bytes.length - at);
        buf.set(bytes.subarray(at, at + take), fill);
        fill += take;
        at += take;
        if (fill === band + 1) {
          yield pkt(buf.slice());
          fill = 1;
        }
      }
    };
    const head = new Uint8Array(12);
    const view = new DataView(head.buffer);
    view.setUint32(0, 0x5041434b);
    view.setUint32(4, 2);
    view.setUint32(8, plan.count);
    hash.update(head);
    yield* send(head);
    try {
      for await (const part of plan.entries()) {
        hash.update(part);
        yield* send(part);
      }
      yield* send(await hash.digest());
      if (band) {
        if (fill > 1) yield pkt(buf.slice(0, fill));
        yield FLUSH;
      }
    } catch (e) {
      if (!band) throw e;
      if (fill > 1) yield pkt(buf.slice(0, fill));
      yield pkt(Uint8Array.from([3, ...enc.encode(`${String((e as Error)?.message ?? e)}\n`)]));
      yield FLUSH;
    }
  }
  const it = body();
  return new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      const { value, done } = await it.next();
      if (done) ctrl.close();
      else ctrl.enqueue(value);
    },
    async cancel() {
      await it.return(undefined);
    },
  });
}

// ─── git-receive-pack (push) ─────────────────────────────────────────────────────

/** One ref a push moved. `old` is {@link ZERO} for a created ref, `new` is {@link ZERO} for a deleted one. */
export interface RefUpdate {
  name: string;
  old: string;
  new: string;
}

export interface ReceiveOptions {
  /**
   * The first push to a repo whose default branch does not exist names the branch it pushed. Storing
   * that is the owner's business, not the protocol's.
   */
  onDefaultBranch?: (branch: string) => Promise<void>;
  /**
   * Called for each update that passed the protocol's checks, before its CAS: answer `"ok"` to let it
   * through, or a short reason to refuse it (`ng <ref> <reason>`). This is where the owner refuses or
   * applies a push to a checked-out branch. Its side effects must survive a CAS that then loses a race.
   */
  beforeUpdate?: (name: string, oldOid: string, newOid: string) => Promise<"ok" | string> | "ok" | string;
  /** The updates that were applied, after the last CAS. A refused update is not in it. */
  onMoved?: (moved: RefUpdate[]) => Promise<void> | void;
}

/**
 * Whether `name` is a ref name git accepts (`git check-ref-format`), under `refs/` with at least two
 * components below it. Null when it is, else the reason.
 */
export function checkRefName(name: string): string | null {
  if (!name.startsWith("refs/") || name.split("/").length < 3) return "funny refname";
  if (name.endsWith("/") || name.endsWith(".") || name.includes("//")) return "funny refname";
  if (name.includes("..") || name.includes("@{") || name === "@") return "funny refname";
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(name)) return "funny refname";
  for (const part of name.split("/"))
    if (part.startsWith(".") || part.endsWith(".lock")) return "funny refname";
  return null;
}

interface RefCommand {
  oldOid: string;
  newOid: string;
  name: string;
}

/**
 * Accept a push. Each ref update is checked as git's receive-pack checks it with
 * `receive.denyNonFastForwards = true`, then compare-and-swapped in the {@link RefStore}:
 *
 * - the name must pass {@link checkRefName};
 * - the new object must be in the store; a commit's tree and parents too (a shallow commit's parents
 *   excepted); a branch must point at a commit;
 * - an update of an existing ref must be a fast-forward. The git protocol carries no force flag, so a
 *   client's `--force` cannot override this: a forced non-fast-forward is refused (`non-fast-forward`),
 *   the way a server with `receive.denyNonFastForwards` refuses one. Rewriting a branch is done by
 *   deleting it and pushing it again, or through the API;
 * - deleting the default branch is refused (git's `receive.denyDeleteCurrent`);
 * - then {@link ReceiveOptions.beforeUpdate}, then the CAS (`fetch-first` when the ref moved since the
 *   client read it).
 */
export async function receivePack(
  repo: GitRepo,
  body: ReadableStream<Uint8Array> | null,
  opts: ReceiveOptions = {},
): Promise<Response> {
  const src = body ? ByteSource.fromStream(body) : ByteSource.fromBytes(new Uint8Array(0));

  // Commands are pkt-lines up to the first flush; the packfile (if any) is the rest of the stream.
  const commands: RefCommand[] = [];
  // Whether the client asked for its report on side-band 1 (isomorphic-git's push reads it only there).
  let band = false;
  while (!(await src.atEnd())) {
    const len = parseInt(dec.decode(await src.bytes(4)), 16);
    if (Number.isNaN(len) || len === 0) break;
    if (len < 4) throw new Error("bad pkt-line length");
    const line = dec.decode(await src.bytes(len - 4));
    const [first, caps] = line.split("\0"); // caps after NUL on the first line
    if (caps !== undefined) band = caps.split(" ").some((c) => c.trim() === "side-band-64k");
    const cmd = first!.trim();
    const m = /^([0-9a-f]{40}) ([0-9a-f]{40}) (.+)$/.exec(cmd);
    if (m) commands.push({ oldOid: m[1]!, newOid: m[2]!, name: m[3]! });
  }

  const report: string[] = [];
  const moved: RefUpdate[] = [];
  try {
    if (!(await src.atEnd())) {
      // A thin pack's ref-deltas name bases the repo already holds, read by range from its packs.
      const before = new ObjectStoreFs(repo.objects);
      await before.prime();
      const packs = await before.packed();
      await storePack(repo.objects, src, { external: (oid) => packs.read(oid) });
    }
    report.push("unpack ok\n");
  } catch (e) {
    report.push(`unpack ${String((e as Error)?.message ?? "error").slice(0, 80)}\n`);
    for (const c of commands) report.push(`ng ${c.name} unpacker error\n`);
    return receiveReport(report, band);
  }

  // The packs again, now with the pushed one in them.
  const fs = new ObjectStoreFs(repo.objects);
  await fs.prime();
  const packs = await fs.packed();
  const shallow = await readShallow(repo.objects);
  const refuse = async (c: RefCommand): Promise<string | null> => {
    const bad = checkRefName(c.name);
    if (bad) return bad;
    if (c.newOid === ZERO) {
      if (c.name === `refs/heads/${repo.defaultBranch}`) return "deletion of the current branch prohibited";
      return null;
    }
    const missing = await missingObjects(packs, c.newOid, shallow);
    if (missing) return missing;
    if (c.name.startsWith("refs/heads/") && !(await isCommit(packs, c.newOid)))
      return "branch must point at a commit";
    if (c.oldOid !== ZERO && c.oldOid !== c.newOid) {
      const oldCommit = await peelToCommit(packs, c.oldOid);
      const newCommit = await peelToCommit(packs, c.newOid);
      if (!oldCommit || !newCommit || !(await isAncestor(packs, oldCommit, newCommit)))
        return "non-fast-forward";
    }
    return null;
  };

  for (const c of commands) {
    try {
      const reason = await refuse(c);
      if (reason) {
        report.push(`ng ${c.name} ${reason}\n`);
        continue;
      }
      const expected = c.oldOid === ZERO ? null : c.oldOid;
      if ((await repo.refs.get(c.name)) !== expected) {
        report.push(`ng ${c.name} fetch-first\n`);
        continue;
      }
      // Already there: nothing to ask or move.
      if (c.oldOid === c.newOid) {
        report.push(`ok ${c.name}\n`);
        continue;
      }
      if (opts.beforeUpdate) {
        const verdict = await opts.beforeUpdate(c.name, c.oldOid, c.newOid);
        if (verdict !== "ok") {
          report.push(`ng ${c.name} ${oneLine(verdict)}\n`);
          continue;
        }
      }
      if (await repo.refs.cas(c.name, expected, c.newOid)) {
        report.push(`ok ${c.name}\n`);
        moved.push({ name: c.name, old: c.oldOid, new: c.newOid });
      } else report.push(`ng ${c.name} fetch-first\n`);
    } catch (e) {
      report.push(`ng ${c.name} ${oneLine(String((e as Error)?.message ?? "update failed"))}\n`);
    }
  }

  // A first push to a repo whose declared default branch doesn't exist yet renames the default to
  // the branch that was actually pushed.
  if (opts.onDefaultBranch && repo.defaultBranch === "main" && moved.length) {
    const def = moved.find((u) => u.name === `refs/heads/${repo.defaultBranch}`);
    const firstHead = moved.find((u) => u.name.startsWith("refs/heads/") && u.new !== ZERO);
    if (!def && firstHead && !(await repo.refs.get("refs/heads/main")))
      await opts.onDefaultBranch(firstHead.name.replace("refs/heads/", ""));
  }
  if (opts.onMoved && moved.length) await opts.onMoved(moved);
  return receiveReport(report, band);
}

function oneLine(text: string): string {
  return text.replace(/[\r\n]+/g, " ").trim().slice(0, 120) || "refused";
}

/** The report-status lines, on side-band 1 when the client asked for side-band-64k. */
function receiveReport(report: string[], band: boolean): Response {
  const status = new Uint8Array(concat([...report.map((l) => pkt(l)), FLUSH]));
  const parts: Uint8Array[] = [];
  if (band) {
    for (let at = 0; at < status.length; at += 65515)
      parts.push(pkt(new Uint8Array(concat([Uint8Array.of(1), status.subarray(at, at + 65515)]))));
    parts.push(FLUSH);
  }
  return new Response(band ? concat(parts) : status, {
    headers: { "content-type": "application/x-git-receive-pack-result" },
  });
}

/** Whether the store holds `oid`, without reading it whole. */
async function exists(packs: Packs, oid: string): Promise<boolean> {
  return !!packs.locate(oid) || !!(await packs.readLoose(oid).catch(() => null));
}

async function isCommit(packs: Packs, oid: string): Promise<boolean> {
  return (await packs.read(oid).catch(() => null))?.type === "commit";
}

/**
 * The connectivity check: the object exists, and what it names one level down exists (a commit's tree
 * and parents, a tag's target). Null when whole, else the reason. The pack that brought a commit
 * brought its tree's contents, and `storePack` already refused a damaged or incomplete pack.
 */
async function missingObjects(packs: Packs, oid: string, shallow: Set<string>): Promise<string | null> {
  const obj = await packs.read(oid).catch(() => null);
  if (!obj) return `missing necessary objects (${oid.slice(0, 12)})`;
  if (obj.type === "commit") {
    const info = parseCommit(obj.data);
    if (!(await exists(packs, info.tree)))
      return `missing necessary objects (tree ${info.tree.slice(0, 12)})`;
    if (!shallow.has(oid))
      for (const p of info.parents)
        if (!(await exists(packs, p)))
          return `missing necessary objects (parent ${p.slice(0, 12)})`;
  } else if (obj.type === "tag") {
    const target = /^object ([0-9a-f]{40})/m.exec(dec.decode(obj.data))?.[1];
    if (!target || !(await exists(packs, target)))
      return "missing necessary objects (tag target)";
  }
  return null;
}
