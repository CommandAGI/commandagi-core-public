// A DOCUMENT SESSION: one document kept open on this service across edits (docs/local-platform.md § kernels, the
// document session). The stateless observe sends the whole document with every edit and gets every body back. A
// session holds the document's text at an acknowledged revision, takes each edit as a splice against a revision,
// rebuilds the newest revision with this process's feature cache (`./rebuilds.ts`: an edit runs only the steps that
// read what it changed), and streams back only the bodies that changed, each tagged with the revision that made it.
//
// THE STREAM IS ONE ORDERED LOG PER SESSION. Every client of a session reads the same log (`rev`, `body`, `built`), each
// entry numbered (`seq`). A client that lost its socket comes back with the last `seq` it read and is sent the entries
// after it, or, when the log no longer holds them, a snapshot (the text and every body of the last build). Replies to
// one client (`opened`, `refused`, `artifact`) are not in the log.
//
// TWO CLIENTS ON ONE DOCUMENT. An edit names the revision it was made on (`base`). On the newest revision it is applied
// and must give the text its `sha` names. On an older one it is moved over the edits made since, when it does not touch
// what they changed; when it does, it is refused with the text as it is now, and the client sends its edit again on
// that text (docs/sync.md § rule 1: where two edits overlap, the newer is the file).
//
// The messages, as JSON, are the same over a WebSocket (`GET /v1/session`, upgraded) and over HTTPS
// (`POST /v1/session`: the client's messages in, the replies and the log entries after `after` out, held open up to
// `wait` ms while there is nothing new). Both need the service's bearer. An artifact of a revision (a body's exact BRep,
// a STEP or IGES export) is read with the session's read token, which only the client that opened the session is given.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DocumentObservation } from "@commandagi/3d-core/observation";
import type { BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import type { EngineeringMaterial } from "@commandagi/3d-core/engineering";
import type { LinkedParts } from "./linked-request.js";
import { answeredAsBox } from "@commandagi/app-3d-design/ui/model/focus";
import { applySplice, placeEdit, SESSION_BOUNDS, type ClientMessage, type LogEntry, type Piece, type Reply, type Snapshot, type Splice } from "@commandagi/app-3d-design/ui/model/session-protocol";

/** A log entry before the log numbers it. */
type Unnumbered = LogEntry extends infer E ? (E extends LogEntry ? Omit<E, "seq"> : never) : never;

export interface SessionDeps {
  /**
   * The build and observation of a text (kept rebuilds and the feature cache). `memory`: the session's own, kept between
   * its builds (the bodies its last build observed, so an unchanged body is not observed again). `onBody`: each body as
   * soon as the build made it final, while the build goes on.
   */
  observe(text: string, digest: string, materials: readonly EngineeringMaterial[], parts: LinkedParts | undefined, memory: Map<number, unknown>, focus?: { focus: ReadonlySet<string>; alsoWhole: (body: { id: string }) => boolean }, onBody?: (piece: Piece) => void): Promise<{ observation: DocumentObservation; meshes: BodyMeshTransfer[] }>;
  /** An artifact of a text: a body's exact BRep text, or the export of the document (or of one body). */
  read(text: string, parts: LinkedParts | undefined, what: "brep" | "step" | "iges", body?: string): Promise<string>;
  /** Build a text and keep it (a guessed next revision), so its edit, when it comes, finds the build made. */
  warm?(text: string, parts: LinkedParts | undefined): Promise<void>;
  /** Where this process runs: a private document never opens a session in the cloud. */
  place: "local" | "cloud";
}

/** A client of a session: where its log entries and replies go. */
export interface SessionClient {
  id: string;
  send(message: LogEntry | Reply): void;
}

/** How many revisions' texts and edits a session keeps, and the most log entries and bytes (`SESSION_BOUNDS`). */
const { revisions: KEEP_REVISIONS, logEntries: LOG_ENTRIES, logBytes: LOG_BYTES } = SESSION_BOUNDS;
/** A session no client used for this long is closed (ms). */
const IDLE_MS = 15 * 60_000;
/** The most sessions this process holds. */
const MAX_SESSIONS = 64;

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** What a body's entry is the same as, so an unchanged body is not sent again: its observation and its triangles. */
function pieceHash(p: Piece): string {
  return sha256(JSON.stringify([p.observation ?? null, p.mesh ?? null]));
}

/** The bytes an entry holds, for the log's bound: its JSON. */
const entryBytes = (e: LogEntry) => (e.t === "body" ? JSON.stringify(e.piece).length : 256);

interface Session {
  id: string;
  /** Given only to the client that opened it: what an artifact read must carry. */
  token: string;
  rev: number;
  text: string;
  sha: string;
  texts: Map<number, string>;
  edits: Map<number, Splice>;
  parts?: LinkedParts;
  materials: EngineeringMaterial[];
  log: LogEntry[];
  logBytes: number;
  seq: number;
  /** The last build's body hashes by id, and its entries (each body as it stands, then `built`). */
  sent: Map<string, { hash: string; entry: LogEntry }>;
  lastBuilt: LogEntry | null;
  building: boolean;
  /**
   * The bodies the edits since the last build can reach (`ui/model/focus.ts`: the union of their `focus`), or `all`
   * when one of them named none. Only these are observed whole; every other body keeps its piece.
   */
  focus: Set<string> | "all";
  /** The client's own number of each revision's edit (`revision`), echoed on its build. */
  revisions: Map<number, number>;
  /** A build is wanted after the one running: a newer revision came while it ran. */
  again: boolean;
  clients: Set<SessionClient>;
  /** What the service keeps for this session between builds (`SessionDeps.observe`). */
  memory: Map<number, unknown>;
  used: number;
  idle?: ReturnType<typeof setTimeout>;
}

/**
 * The sessions of this process. `handle` takes one client's message; replies and log entries go to `client.send`.
 * `drop` forgets a client whose socket closed (the session stays for its return).
 */
export function createSessions(deps: SessionDeps, now: () => number = Date.now) {
  const sessions = new Map<string, Session>();
  /** Builds of every session, one at a time: the kernel runs one rebuild at once, and each would wait for it anyway. */
  let queue: Promise<void> = Promise.resolve();

  function snapshot(s: Session): Snapshot {
    const build = s.lastBuilt ? [...[...s.sent.values()].map((v) => v.entry), s.lastBuilt] : [];
    return { seq: s.seq, rev: s.rev, sha: s.sha, text: s.text, build };
  }

  function append(s: Session, entry: Unnumbered): LogEntry {
    const e = { ...entry, seq: ++s.seq } as LogEntry;
    s.log.push(e);
    s.logBytes += entryBytes(e);
    while (s.log.length > LOG_ENTRIES || (s.logBytes > LOG_BYTES && s.log.length > 1)) s.logBytes -= entryBytes(s.log.shift()!);
    for (const c of s.clients) c.send(e);
    return e;
  }

  function touch(s: Session) {
    s.used = now();
    clearTimeout(s.idle);
    s.idle = setTimeout(() => {
      if (now() - s.used >= IDLE_MS) sessions.delete(s.id);
    }, IDLE_MS);
    s.idle.unref?.();
  }

  /** Build the newest revision, then again while edits came during the build. Each build's changes go to the log. */
  function build(s: Session) {
    if (s.building) {
      s.again = true;
      return;
    }
    s.building = true;
    const run = async () => {
      do {
        s.again = false;
        const rev = s.rev, text = s.text, sha = s.sha;
        const asked = s.focus;
        s.focus = new Set();
        // Out of focus: a body the edits cannot reach. One whose piece the session holds keeps it as it is; one it does
        // not hold is observed whole.
        const began = now();
        // BODY BY BODY: each body the build made final goes to the log at once, while the build goes on; one that did
        // not change since the last build is not sent again. The build's end sends a body again only where it differs
        // from what streamed (`hash`).
        const early = new Map<string, { hash: string; entry: LogEntry }>();
        const onBody = (p: Piece) => {
          const hash = pieceHash(p);
          const had = s.sent.get(p.id);
          early.set(p.id, had?.hash === hash ? had : { hash, entry: append(s, { t: "body", rev, piece: p, hash, state: "exact" }) });
        };
        try {
          // A focused build streams the bodies it observes whole; the others are their box (kept from the last build).
          const { observation, meshes } = await deps.observe(text, sha, s.materials, s.parts, s.memory, asked === "all" ? undefined : { focus: asked, alsoWhole: (b) => !s.sent.has(b.id) }, onBody);
          const ms = now() - began;
          const { bodies, ...rest } = observation;
          const meshOf = new Map(meshes.map((m) => [m.id, m]));
          const pieces: Piece[] = bodies.map((b) => ({ id: b.id, observation: b, ...(meshOf.has(b.id) ? { mesh: meshOf.get(b.id)! } : {}) }));
          const bodyIds = new Set(bodies.map((b) => b.id));
          for (const m of meshes) if (!bodyIds.has(m.id)) pieces.push({ id: m.id, mesh: m });
          const next = new Map<string, { hash: string; entry: LogEntry }>();
          for (const p of pieces) {
            const had = early.get(p.id) ?? s.sent.get(p.id);
            if (had && p.observation && answeredAsBox(p.observation, p.mesh)) {
              next.set(p.id, had);
              continue;
            }
            const hash = pieceHash(p);
            next.set(p.id, had?.hash === hash ? had : { hash, entry: append(s, { t: "body", rev, piece: p, hash, state: "exact" }) });
          }
          s.sent = next;
          const revision = s.revisions.get(rev);
          s.lastBuilt = append(s, { t: "built", rev, sha, order: bodies.map((b) => b.id), pieces: pieces.filter((p) => !p.observation).map((p) => p.id), observation: rest, ms, ...(revision !== undefined ? { revision } : {}) });
        } catch (e) {
          // The pieces held are of an older build than the edits since: the next build observes every body.
          s.focus = "all";
          append(s, { t: "failed", rev, error: String((e as Error)?.message ?? e).slice(0, 400) });
        }
      } while (s.again);
      s.building = false;
    };
    queue = queue.then(run, run);
  }

  function open(client: SessionClient, m: Extract<ClientMessage, { t: "open" }>) {
    if (typeof m.text !== "string" || !m.text.trim()) return client.send({ t: "refused", reason: "bad", message: "a session opens on a document's text" });
    // A private document never leaves its machine: a service in the cloud does not take it.
    if (m.private && deps.place === "cloud") return client.send({ t: "refused", reason: "private", message: "this document is private: it is built only on its own machine" });
    if (sessions.size >= MAX_SESSIONS) {
      const oldest = [...sessions.values()].filter((x) => !x.clients.size).sort((a, b) => a.used - b.used)[0];
      if (!oldest) return client.send({ t: "refused", reason: "gone", message: "this service holds as many sessions as it can" });
      sessions.delete(oldest.id);
    }
    const id = randomBytes(16).toString("hex");
    const s: Session = {
      id, token: randomBytes(24).toString("base64url"), rev: 1, text: m.text, sha: sha256(m.text),
      texts: new Map([[1, m.text]]), edits: new Map(), ...(m.parts ? { parts: m.parts } : {}),
      materials: Array.isArray(m.materials) ? m.materials : [], log: [], logBytes: 0, seq: 0, sent: new Map(), lastBuilt: null,
      building: false, focus: "all", revisions: new Map(Number.isInteger(m.revision) ? [[1, m.revision!]] : []), again: false, clients: new Set([client]), memory: new Map(), used: now(),
    };
    sessions.set(id, s);
    touch(s);
    client.send({ t: "opened", session: id, token: s.token, snapshot: snapshot(s) });
    build(s);
  }

  function edit(client: SessionClient, s: Session, m: Extract<ClientMessage, { t: "edit" }>) {
    const refuse = (reason: "conflict" | "hash" | "stale" | "bad", message: string) =>
      client.send({ t: "refused", cid: m.cid, reason, message, rev: s.rev, sha: s.sha, ...(reason === "bad" ? {} : { text: s.text }) });
    // Moved over the edits made since its base; a base the session no longer keeps, or an overlap, is refused.
    const placed = placeEdit(s.rev, m.base, m.splice, (r) => s.edits.get(r));
    if ("refuse" in placed) return refuse(placed.refuse, placed.message);
    const { splice } = placed;
    const text = applySplice(s.text, splice);
    if (text === null) return refuse("bad", "the splice does not fit the text");
    const sha = sha256(text);
    // On the newest revision the client knows the text: what it names must be what it gets.
    if (m.base === s.rev && sha !== m.sha) return refuse("hash", "the edit does not give the text it names");
    const rev = s.rev + 1;
    s.rev = rev;
    s.text = text;
    s.sha = sha;
    s.texts.set(rev, text);
    s.edits.set(rev, splice);
    s.texts.delete(rev - KEEP_REVISIONS);
    s.edits.delete(rev - KEEP_REVISIONS);
    s.revisions.delete(rev - KEEP_REVISIONS);
    if (Number.isInteger(m.revision)) s.revisions.set(rev, m.revision!);
    // What the next build observes whole: every edit's reach since the last build, or every body.
    s.focus = s.focus === "all" || !Array.isArray(m.focus) ? "all" : new Set([...s.focus, ...m.focus.filter((x) => typeof x === "string")]);
    append(s, { t: "rev", rev, base: rev - 1, splice, sha, by: client.id, ...(m.cid ? { cid: m.cid } : {}), ...(Number.isInteger(m.revision) ? { revision: m.revision } : {}) });
    build(s);
  }

  /** A guessed next text, built when no build runs: it costs the kernel's idle time only, and makes no revision. */
  function warm(s: Session, m: Extract<ClientMessage, { t: "warm" }>) {
    const base = s.texts.get(m.base);
    const text = base === undefined || !m.splice ? null : applySplice(base, m.splice);
    if (text === null || text === s.text || s.building || !deps.warm) return;
    const run = () => (s.building ? undefined : deps.warm!(text, s.parts).catch(() => undefined));
    queue = queue.then(run, run);
  }

  async function read(client: SessionClient, s: Session, m: Extract<ClientMessage, { t: "read" }>) {
    const given = Buffer.from(String(m.token ?? "")), want = Buffer.from(s.token);
    if (given.length !== want.length || !timingSafeEqual(given, want)) return client.send({ t: "refused", cid: m.cid, reason: "token", message: "this read does not carry the session's read token" });
    const text = s.texts.get(m.rev);
    if (text === undefined) return client.send({ t: "refused", cid: m.cid, reason: "gone", message: `revision ${m.rev} is not kept`, rev: s.rev });
    if (m.what !== "brep" && m.what !== "step" && m.what !== "iges") return client.send({ t: "refused", cid: m.cid, reason: "bad", message: "a read is of brep, step or iges" });
    try {
      const content = await deps.read(text, s.parts, m.what, m.body);
      client.send({ t: "artifact", cid: m.cid, rev: m.rev, what: m.what, ...(m.body ? { body: m.body } : {}), content });
    } catch (e) {
      client.send({ t: "refused", cid: m.cid, reason: "bad", message: String((e as Error)?.message ?? e).slice(0, 400) });
    }
  }

  /** Take one message of `client`. Settles when its replies are sent (an artifact read: when it is read). */
  async function handle(client: SessionClient, m: ClientMessage): Promise<void> {
    if (!m || typeof m !== "object") return;
    if (m.t === "open") return open(client, m);
    const s = sessions.get((m as { session?: string }).session ?? "");
    if (!s) return client.send({ t: "refused", cid: (m as { cid?: string }).cid, reason: "no_session", message: "no such session here: it was closed, or this service restarted" });
    touch(s);
    if (m.t === "join") {
      s.clients.add(client);
      return client.send({ t: "snapshot", snapshot: snapshot(s) });
    }
    if (m.t === "resume") {
      s.clients.add(client);
      const after = Number(m.after);
      // The log still holds every entry after `after`: those alone. Else the state as it is.
      if (Number.isInteger(after) && after <= s.seq && (after >= s.seq || (s.log[0] && s.log[0].seq <= after + 1))) {
        for (const e of s.log) if (e.seq > after) client.send(e);
        return client.send({ t: "resumed", seq: s.seq });
      }
      return client.send({ t: "snapshot", snapshot: snapshot(s) });
    }
    if (m.t === "edit") return edit(client, s, m);
    if (m.t === "warm") return warm(s, m);
    if (m.t === "read") return read(client, s, m);
  }

  /** The log entries of `session` after `after`, or null when the log no longer holds them all (a snapshot is due). */
  function entriesAfter(session: string, after: number): LogEntry[] | null {
    const s = sessions.get(session);
    if (!s) return null;
    if (after >= s.seq) return [];
    if (!s.log[0] || s.log[0].seq > after + 1) return null;
    return s.log.filter((e) => e.seq > after);
  }

  return {
    handle,
    drop(client: SessionClient) {
      for (const s of sessions.values()) s.clients.delete(client);
    },
    entriesAfter,
    snapshotOf: (session: string) => {
      const s = sessions.get(session);
      return s ? snapshot(s) : null;
    },
    seqOf: (session: string) => sessions.get(session)?.seq ?? null,
    /** Settles once every build asked for so far has ended. */
    settled: () => queue,
    get size() {
      return sessions.size;
    },
  };
}
export type Sessions = ReturnType<typeof createSessions>;
