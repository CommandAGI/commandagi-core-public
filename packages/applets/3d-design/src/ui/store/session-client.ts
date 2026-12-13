// The editor's side of a document session (docs/local-platform.md § kernels, the document session; the service's side
// is eval/src/session.ts). It keeps one document open on the 3D service: the first observe opens the session with the
// document's text; each later observe sends the one splice from the text the session holds to the text asked for, and
// waits for the build of that revision. Only the bodies that changed come back; the others are the ones it holds.
//
// ONE EDIT IN FLIGHT. While an edit waits for its revision, a newer text replaces the one queued behind it: the session
// builds the newest text, not every text typed on the way. An edit the session refuses (another client changed the same
// text, or the session no longer keeps its base) is sent again from the text the refusal carries: what this client asks
// for is a text, so it is never applied twice.
//
// A DROPPED SOCKET COMES BACK. The client dials again (a short backoff) and asks for the log after the last entry it
// read; it reads each entry once, in order, by its number, whatever order or how often a transport delivers them. A
// session the service no longer has is opened again with the text asked for.
//
// No drag goes through here: a drag's preview is the page's own (`ui/model/provisional.ts`, the page's kernel).
import type { BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import type { EngineeringMaterial } from "@commandagi/3d-core/engineering";
import type { LinkedParts } from "../model/placed-parts";
import { isLogEntry, predictNext, spliceBetween, type ClientMessage, type LogEntry, type Piece, type Reply, type Snapshot } from "../model/session-protocol";
import type { DocumentObservation } from "@commandagi/3d-core/observation";
import type { StreamedBody } from "./streamed-bodies";

/**
 * What a session's observe answers: the bridge's `ObserveAnswer` (`./hostBridge.ts`). `rev`: the session's revision it
 * is the build of. `revision`: the caller's own number of the newest of its texts that build holds (what it sent with
 * `observe`, echoed by the session), also on the observation (`DocumentObservation.revision`): the store's result
 * contract reads the answer by it.
 */
export interface SessionAnswer {
  observation: DocumentObservation;
  meshes: BodyMeshTransfer[];
  rev: number;
  revision?: number;
}

/** What an observe asks beside its text: the caller's revision of it, and the bodies its edit can reach (`../model/focus.ts`). */
export interface SessionAsk {
  revision?: number;
  focus?: readonly string[];
  /** The document's first build here: the page's kernel may split it over its workers (page-kernel.js). */
  open?: boolean;
}

/** A connection to a session's service: messages out, messages in, its end. */
export interface SessionTransport {
  send(m: ClientMessage): void;
  onMessage(fn: (m: LogEntry | Reply) => void): void;
  onClose(fn: () => void): void;
  close(): void;
}

/** Dial a transport; it rejects when the service cannot be reached. */
export type SessionConnect = () => Promise<SessionTransport>;

export interface DocumentSessionOptions {
  /** The caller's materials tables (nearest first): each body's mass reads its density there. */
  materials?: EngineeringMaterial[];
  /** The document is private: a service in the cloud refuses to open it. */
  private?: boolean;
  /** The waits before each dial after a drop (ms); the last repeats. */
  backoff?: readonly number[];
  /** How many dials in a row may fail before the session gives up (each waiting observe is rejected). */
  attempts?: number;
  /** Join this session (another client opened it) instead of opening one. */
  join?: string;
  /**
   * Guess the next revision when idle and ask the service to build it (`predictNext`: a number stepped twice is stepped
   * again). Off unless the setting `kernels.3d.predict` turns it on: a guess spends the kernel's time.
   */
  predict?: boolean;
}

const sha256Hex = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");

interface Waiter {
  sha: string;
  digest: string;
  /** Which observe this is (a count): an edit sent for this one or a later one answers it. */
  gen: number;
  /** The revision whose build answers it: the one that took the text asked for, or a later observe's text. */
  rev?: number;
  resolve(a: SessionAnswer | null): void;
  reject(e: unknown): void;
  /** Each body of its revision as the session's build made it final. */
  onBody?: (chunk: StreamedBody) => void;
}

/** The session could not be reached or refused the document: the caller observes the stateless way instead. */
export class SessionUnavailable extends Error {
  constructor(message: string, readonly reason?: string) {
    super(message);
    this.name = "SessionUnavailable";
  }
}

/** One document's session. `observe` is the bridge's observe; `read` an artifact of a revision. */
export class DocumentSession {
  /** The session's id, its read token, and the last log entry read. */
  session: string | null = null;
  private token: string | null = null;
  seq = 0;
  /** The text the session holds at its newest revision, as this client knows it. */
  rev = 0;
  text = "";
  private sha = "";
  /** The text's sha256 at each recent revision: a failed build of one rejects the observes of its text. */
  private shaOf = new Map<number, string>();
  private partsKey = "";
  private parts: LinkedParts | undefined;
  /** Each body of the last build, as the log said it. */
  private pieces = new Map<string, Piece & { rev: number }>();
  private lastBuilt: Extract<LogEntry, { t: "built" }> | null = null;
  /** Entries that came before an entry they follow (`seq` gaps), held until the gap fills. */
  private early = new Map<number, LogEntry>();
  private transport: SessionTransport | null = null;
  private dialing: Promise<SessionTransport> | null = null;
  private closed = false;
  private fails = 0;
  /** The text this client asks for now, and the edit sent and not yet answered. */
  private wanted: { text: string; gen: number; ask: SessionAsk } | null = null;
  private inflight: { cid: string; text: string; gen: number; ask: SessionAsk } | null = null;
  /** The caller's revision of each of this client's texts, by the session's revision that took it. */
  private revisionAt = new Map<number, number>();
  private gens = 0;
  /** This client's last two edits, each with the text it was made on (`predict`). */
  private mine: { before: string; splice: import("../model/session-protocol").Splice }[] = [];
  private waiters = new Set<Waiter>();
  private reads = new Map<string, { resolve(s: string): void; reject(e: unknown): void }>();
  private next = 0;
  /** This client's name in its requests' `cid`: another client's edit is never taken for its own. */
  private readonly me = Math.random().toString(36).slice(2, 10);
  /** What each revision's edit came from: this client's (its cid) or another. */
  readonly revisions: { rev: number; by: string; cid?: string }[] = [];

  constructor(private readonly connect: SessionConnect, private readonly options: DocumentSessionOptions = {}) {}

  /** The build of `text`: the observation and every body's triangles, assembled from what the session sent. */
  async observe(text: string, digest: string, signal?: AbortSignal, parts?: LinkedParts, ask: SessionAsk = {}, onBody?: (chunk: StreamedBody) => void): Promise<SessionAnswer | null> {
    if (this.closed) throw new SessionUnavailable("this session is closed");
    signal?.throwIfAborted();
    const partsKey = parts ? JSON.stringify(Object.entries(parts).sort(([a], [b]) => (a < b ? -1 : 1))) : "";
    // The files placed are the session's own: other files are another session.
    if (this.session && partsKey !== this.partsKey) this.restart();
    this.partsKey = partsKey;
    this.parts = parts;
    const sha = await sha256Hex(text);
    signal?.throwIfAborted();
    const gen = ++this.gens;
    const answer = new Promise<SessionAnswer | null>((resolve, reject) => {
      const w: Waiter = { sha, digest, gen, resolve, reject, ...(onBody ? { onBody } : {}) };
      this.waiters.add(w);
      signal?.addEventListener("abort", () => {
        if (this.waiters.delete(w)) reject(signal.reason);
      }, { once: true });
    });
    this.wanted = { text, gen, ask };
    // The build asked for is the last one made: no edit to send.
    if (this.lastBuilt?.sha === sha) {
      if (ask.revision !== undefined) this.revisionAt.set(this.lastBuilt.rev, Math.max(ask.revision, this.revisionAt.get(this.lastBuilt.rev) ?? -Infinity));
      this.settle();
    }
    else await this.push();
    return answer;
  }

  /** An artifact of revision `rev`: a body's exact BRep text, or the STEP or IGES export (of `body`, else the document). */
  async read(rev: number, what: "brep" | "step" | "iges", body?: string): Promise<string> {
    const t = await this.link();
    if (!this.session || !this.token) throw new SessionUnavailable("no session is open");
    const cid = `${this.me}:r${++this.next}`;
    return new Promise<string>((resolve, reject) => {
      this.reads.set(cid, { resolve, reject });
      t.send({ t: "read", session: this.session!, cid, token: this.token!, rev, what, ...(body ? { body } : {}) });
    });
  }

  /** Stop: the socket closes, and each waiting observe is rejected. The service keeps the session until it idles. */
  close() {
    this.closed = true;
    this.transport?.close();
    this.transport = null;
    this.failAll(new SessionUnavailable("the session was closed"));
  }

  private failAll(e: unknown) {
    for (const w of this.waiters) w.reject(e);
    this.waiters.clear();
    for (const r of this.reads.values()) r.reject(e);
    this.reads.clear();
  }

  /** Forget the session: the next push opens another (other files placed, or the service lost it). */
  private restart() {
    this.session = null;
    this.token = null;
    this.seq = 0;
    this.rev = 0;
    this.text = "";
    this.sha = "";
    this.pieces.clear();
    this.lastBuilt = null;
    this.early.clear();
    this.inflight = null;
    this.revisionAt.clear();
  }

  /** The transport, dialled if there is none: on a drop it dials again with the backoff, and resumes the session. */
  private link(): Promise<SessionTransport> {
    if (this.transport) return Promise.resolve(this.transport);
    if (this.dialing) return this.dialing;
    const backoff = this.options.backoff ?? [50, 100, 250, 500, 1000, 2000];
    const attempts = this.options.attempts ?? 8;
    this.dialing = (async () => {
      for (;;) {
        try {
          const t = await this.connect();
          this.transport = t;
          // A transport counts as reached once the service has said something on it. The HTTPS transport is made without
          // a request, so a door that cannot be reached made one that closed at its first send, and the next dial made
          // another: the editor waited on "Rebuilding" forever and never fell back to the stateless observe
          // (tests/workbench/browser_cad_realtime_measure.mjs, 2026-11-22). Such a close is a failed dial.
          let heard = false;
          t.onMessage((m) => {
            heard = true;
            this.fails = 0;
            this.receive(m);
          });
          t.onClose(() => {
            if (this.transport !== t) return;
            this.transport = null;
            this.inflight = null;
            if (this.closed || !(this.waiters.size || this.reads.size)) return;
            if (!heard && ++this.fails >= attempts) {
              this.fails = 0;
              return this.failAll(new SessionUnavailable("the 3D service's session could not be reached: it closed before it answered"));
            }
            const wait = heard ? 0 : backoff[Math.min(this.fails - 1, backoff.length - 1)];
            setTimeout(() => void this.link().then(() => this.push(), (e) => this.failAll(e)), wait);
          });
          if (this.session) t.send({ t: "resume", session: this.session, after: this.seq });
          return t;
        } catch (e) {
          if (++this.fails >= attempts || this.closed) {
            this.fails = 0;
            throw new SessionUnavailable(`the 3D service's session could not be reached: ${(e as Error)?.message ?? e}`);
          }
          await new Promise((r) => setTimeout(r, backoff[Math.min(this.fails - 1, backoff.length - 1)]));
        }
      }
    })().finally(() => {
      this.dialing = null;
    });
    return this.dialing;
  }

  /** Send what is wanted: the session opened on it, or the one splice to it, when no edit is in flight. */
  private async push(): Promise<void> {
    const t = await this.link().catch((e) => {
      this.failAll(e);
      return null;
    });
    if (!t || this.wanted === null || this.inflight) return;
    const { text, gen, ask } = this.wanted;
    if (!this.session && this.options.join) {
      this.inflight = { cid: "open", text, gen, ask };
      t.send({ t: "join", session: this.options.join });
      return;
    }
    if (!this.session) {
      this.inflight = { cid: "open", text, gen, ask };
      t.send({ t: "open", text, ...(this.parts ? { parts: this.parts } : {}), ...(this.options.materials?.length ? { materials: this.options.materials } : {}), ...(this.options.private ? { private: true } : {}), ...(ask.revision !== undefined ? { revision: ask.revision } : {}) });
      return;
    }
    if (text === this.text) return this.taken(gen, this.rev, ask);
    const cid = `${this.me}:e${++this.next}`;
    this.inflight = { cid, text, gen, ask };
    const splice = spliceBetween(this.text, text);
    this.mine = [...this.mine, { before: this.text, splice }].slice(-2);
    t.send({ t: "edit", session: this.session, cid, base: this.rev, splice, sha: await sha256Hex(text), ...(ask.revision !== undefined ? { revision: ask.revision } : {}), ...(ask.focus ? { focus: [...ask.focus] } : {}) });
  }

  private receive(m: LogEntry | Reply) {
    if (isLogEntry(m)) return this.entry(m);
    switch (m.t) {
      case "opened":
        this.session = m.session;
        this.token = m.token ?? null;
        if (this.inflight) this.taken(this.inflight.gen, m.snapshot.rev, this.inflight.ask);
        this.inflight = null;
        this.snapshot(m.snapshot);
        return void this.push();
      case "snapshot":
        if (!this.session && this.options.join) {
          this.session = this.options.join;
          this.inflight = null;
        }
        this.snapshot(m.snapshot);
        return void this.push();
      case "resumed":
        // Every entry missed is read: an edit whose answer was lost is sent again from the text the session holds.
        return void this.push();
      case "refused":
        if (m.cid && this.reads.has(m.cid)) {
          this.reads.get(m.cid)!.reject(new Error(m.message));
          this.reads.delete(m.cid);
          return;
        }
        if (m.reason === "no_session") {
          this.restart();
          return void this.push();
        }
        // The credential that admitted this client was revoked: the session is over for it, with no dial again.
        if (m.reason === "revoked") {
          this.closed = true;
          this.inflight = null;
          this.transport?.close();
          this.transport = null;
          return this.failAll(new SessionUnavailable(m.message, m.reason));
        }
        if (m.reason === "private" || (m.cid === undefined && this.inflight?.cid === "open")) {
          this.inflight = null;
          return this.failAll(new SessionUnavailable(m.message, m.reason));
        }
        if (this.inflight && m.cid === this.inflight.cid) this.inflight = null;
        // The text as the session holds it: this client's edit goes again from there.
        if (typeof m.text === "string" && typeof m.rev === "number" && m.rev >= this.rev) {
          this.text = m.text;
          this.rev = m.rev;
          this.sha = m.sha ?? this.sha;
        }
        return void this.push();
      case "artifact": {
        const r = m.cid ? this.reads.get(m.cid) : undefined;
        if (r) {
          this.reads.delete(m.cid!);
          r.resolve(m.content);
        }
        return;
      }
    }
  }

  private snapshot(s: Snapshot) {
    this.seq = s.seq;
    this.rev = s.rev;
    this.text = s.text;
    this.sha = s.sha;
    this.shaOf.set(s.rev, s.sha);
    this.pieces.clear();
    this.lastBuilt = null;
    this.early.clear();
    for (const e of s.build) this.apply(e);
    this.settle();
  }

  /** A log entry, applied once and in order: one read already is passed over, one early is held for its turn. */
  private entry(e: LogEntry) {
    if (e.seq <= this.seq) return;
    if (e.seq > this.seq + 1) {
      this.early.set(e.seq, e);
      return;
    }
    this.apply(e);
    this.seq = e.seq;
    for (let n = this.early.get(this.seq + 1); n; n = this.early.get(this.seq + 1)) {
      this.early.delete(n.seq);
      this.apply(n);
      this.seq = n.seq;
    }
    this.settle();
  }

  private apply(e: LogEntry) {
    if (e.t === "rev") {
      if (e.rev <= this.rev) return;
      const before = this.text;
      this.text = before.slice(0, e.splice.at) + e.splice.ins + before.slice(e.splice.at + e.splice.del);
      this.rev = e.rev;
      this.sha = e.sha;
      this.revisions.push({ rev: e.rev, by: e.by, ...(e.cid ? { cid: e.cid } : {}) });
      this.shaOf.set(e.rev, e.sha);
      this.shaOf.delete(e.rev - 64);
      if (this.inflight && e.cid === this.inflight.cid) {
        this.taken(this.inflight.gen, e.rev, this.inflight.ask);
        this.inflight = null;
        void this.push();
      }
    } else if (e.t === "body") {
      this.pieces.set(e.piece.id, { ...e.piece, rev: e.rev });
      // A body of the revision an observe waits for, as soon as the session's build made it final.
      if (e.piece.observation)
        for (const w of this.waiters) if (w.rev === e.rev) w.onBody?.({ kind: "body", body: e.piece.observation, ...(e.piece.mesh ? { mesh: e.piece.mesh } : {}) });
    }
    else if (e.t === "built") {
      const keep = new Set([...e.order, ...e.pieces]);
      for (const id of [...this.pieces.keys()]) if (!keep.has(id)) this.pieces.delete(id);
      this.lastBuilt = e;
    } else if (e.t === "failed") {
      // The build of the newest revision failed: each observe that revision (or an earlier one) answers is refused.
      const sha = e.rev === this.rev ? this.sha : this.shaOf.get(e.rev);
      for (const w of [...this.waiters])
        if (w.sha === sha || (w.rev !== undefined && w.rev <= e.rev)) {
          this.waiters.delete(w);
          w.reject(new Error(e.error));
        }
    }
  }

  /** The text of observe `gen` (and of every observe before it) is in revision `rev`. */
  private taken(gen: number, rev: number, ask: SessionAsk = {}) {
    if (ask.revision !== undefined) {
      this.revisionAt.set(rev, ask.revision);
      for (const r of this.revisionAt.keys()) if (r < rev - 64) this.revisionAt.delete(r);
    }
    for (const w of this.waiters) if (w.gen <= gen && w.rev === undefined) w.rev = rev;
    // What was asked for is sent: it is never sent again (another client's later edit stands).
    if (this.wanted && this.wanted.gen <= gen) this.wanted = null;
    this.settle();
  }

  /**
   * Answer each observe whose text the last build is of, or whose text a revision the build includes took (another
   * client's edit merged with it; a later observe of this client's). Such an answer carries the build's own digest:
   * it is not of the text asked for.
   */
  private settle() {
    const b = this.lastBuilt;
    if (!b) return;
    for (const w of [...this.waiters]) {
      const exact = w.sha === b.sha;
      if (!exact && (w.rev === undefined || b.rev < w.rev)) continue;
      this.waiters.delete(w);
      w.resolve(this.answer(b, exact ? w.digest : b.sha));
    }
    if (this.options.predict && b.rev === this.rev && !this.waiters.size && !this.inflight) this.guess();
  }

  /** Ask the service to build the likely next text, once per revision. */
  private guessed = 0;
  private guess() {
    if (this.guessed === this.rev || !this.session || !this.transport) return;
    const next = predictNext(this.text, this.mine);
    if (next === null) return;
    this.guessed = this.rev;
    this.transport.send({ t: "warm", session: this.session, base: this.rev, splice: spliceBetween(this.text, next) });
  }

  /** The observe answer of build `b`: the observation with its bodies in order, and every body's triangles. */
  private answer(b: Extract<LogEntry, { t: "built" }>, digest: string): SessionAnswer {
    const bodies = b.order.map((id) => this.pieces.get(id)?.observation).filter((o): o is NonNullable<typeof o> => !!o);
    const meshes: BodyMeshTransfer[] = [];
    for (const id of [...b.order, ...b.pieces]) {
      const mesh = this.pieces.get(id)?.mesh;
      if (mesh) meshes.push(mesh);
    }
    // The caller's revision of the newest of its texts this build holds (the session echoes it on `built` for the
    // client whose edit made `b.rev`; another client's edit after ours holds ours too).
    let revision: number | undefined, at = -1;
    for (const [r, v] of this.revisionAt) if (r <= b.rev && r > at) (at = r), (revision = v);
    if (b.revision !== undefined && at < b.rev && this.revisions.some((x) => x.rev === b.rev && x.cid?.startsWith(`${this.me}:`))) revision = b.revision;
    return { observation: { ...b.observation, bodies, digest, ...(revision !== undefined ? { revision } : {}) }, meshes, rev: b.rev, ...(revision !== undefined ? { revision } : {}) };
  }

  /** The revision each body of the last build was made at (a body unchanged by an edit keeps its earlier one). */
  bodyRevisions(): Record<string, number> {
    return Object.fromEntries([...this.pieces].map(([id, p]) => [id, p.rev]));
  }
}

/**
 * A WebSocket to a session's service (`GET /v1/session` upgraded). `init`: what Node's WebSocket takes beside the URL
 * (its `headers`: the bearer); a page's socket goes through its local host, which adds the bearer.
 */
export function webSocketSession(url: string, init?: { headers?: Record<string, string> }): SessionConnect {
  return () =>
    new Promise<SessionTransport>((resolve, reject) => {
      const Socket = globalThis.WebSocket as unknown as new (url: string, init?: unknown) => WebSocket;
      const ws = init ? new Socket(url, { protocols: ["commandagi.session"], ...init }) : new Socket(url, ["commandagi.session"]);
      const messages = new Set<(m: LogEntry | Reply) => void>();
      const closes = new Set<() => void>();
      let opened = false;
      ws.onopen = () => {
        opened = true;
        resolve({
          send: (m) => ws.readyState === 1 && ws.send(JSON.stringify(m)),
          onMessage: (fn) => void messages.add(fn),
          onClose: (fn) => void closes.add(fn),
          close: () => ws.close(),
        });
      };
      ws.onmessage = (ev) => {
        let m: LogEntry | Reply;
        try {
          m = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        for (const fn of messages) fn(m);
      };
      ws.onerror = () => {
        if (!opened) reject(new Error(`no socket at ${url}`));
      };
      ws.onclose = () => {
        if (!opened) return reject(new Error(`no socket at ${url}`));
        for (const fn of closes) fn();
      };
    });
}

/**
 * The same messages over HTTPS (`POST /v1/session`): each send is a request, and a poll held open reads the log. `post`
 * is one request and its JSON answer; it throws when the service cannot be reached, which ends the transport.
 */
export function httpSession(post: (body: Record<string, unknown>, signal: AbortSignal) => Promise<{ replies: Reply[]; entries: LogEntry[] }>, { wait = 20_000 }: { wait?: number } = {}): SessionConnect {
  return async () => {
    const client = Math.random().toString(36).slice(2);
    const messages = new Set<(m: LogEntry | Reply) => void>();
    const closes = new Set<() => void>();
    const life = new AbortController();
    let session: string | null = null;
    let after = 0;
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      life.abort();
      for (const fn of closes) fn();
    };
    const deliver = (out: { replies: Reply[]; entries: LogEntry[] }) => {
      for (const r of out.replies) {
        if (r.t === "opened") session = r.session;
        if (r.t === "opened" || r.t === "snapshot") after = Math.max(after, r.snapshot.seq);
      }
      for (const e of out.entries) after = Math.max(after, e.seq);
      // A snapshot first (the state the entries follow), then the entries, then the other replies (a `resumed` says the
      // entries before it are read).
      const first = out.replies.filter((r) => r.t === "opened" || r.t === "snapshot");
      const last = out.replies.filter((r) => r.t !== "opened" && r.t !== "snapshot");
      for (const m of [...first, ...out.entries, ...last]) for (const fn of messages) fn(m);
    };
    const exchange = (body: Record<string, unknown>) => post({ client, ...(session ? { session, after } : {}), ...body }, life.signal).then(deliver);
    // The poll: one request held open at a time, while the transport lives.
    void (async () => {
      while (!ended) {
        if (!session) {
          await new Promise((r) => setTimeout(r, 20));
          continue;
        }
        await exchange({ wait }).catch(end);
      }
    })();
    return {
      send: (m) => {
        if (m.t === "resume") {
          session = m.session;
          after = m.after;
        }
        void exchange({ messages: [m] }).catch(end);
      },
      onMessage: (fn) => void messages.add(fn),
      onClose: (fn) => void closes.add(fn),
      close: end,
    };
  };
}

/** The first connect that opens: a socket, else the same messages over HTTPS (a proxy that does not pass sockets). */
export function eitherSession(...connects: SessionConnect[]): SessionConnect {
  return async () => {
    let last: unknown;
    for (const c of connects) {
      try {
        return await c();
      } catch (e) {
        last = e;
      }
    }
    throw last;
  };
}
