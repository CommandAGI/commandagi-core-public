// A document session's messages (docs/local-platform.md § kernels, the document session): what a client sends, what the
// session's log holds, and the replies to one client. The 3D service answers them (eval/src/session.ts); the editor's
// client speaks them (`../store/session-client.ts`). Pure: no Node module, no DOM.
import type { BodyObservation, DocumentObservation } from "@commandagi/3d-core/observation";
import type { BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import type { EngineeringMaterial } from "@commandagi/3d-core/engineering";
import type { LinkedParts } from "./placed-parts";
import type { ResultState } from "@commandagi/3d-core/result-contract";

/** A splice of a document's text: delete `del` characters at `at`, then insert `ins` there. */
export interface Splice {
  at: number;
  del: number;
  ins: string;
}

/**
 * What a client sends. `cid`: the client's own name for a request, echoed on its reply. `revision`: the client's own
 * number for the text it asks for (its result contract's, `DocumentObservation.revision`), echoed on the revision it
 * makes and on that revision's build. `focus`: the bodies (by id, or by a feature of theirs) the edit can reach
 * (`./focus.ts`); the session observes only those whole, and keeps the others' pieces. Absent: every body.
 */
export type ClientMessage =
  | { t: "open"; text: string; parts?: LinkedParts; materials?: EngineeringMaterial[]; private?: boolean; revision?: number }
  | { t: "join"; session: string }
  | { t: "resume"; session: string; after: number }
  | { t: "edit"; session: string; cid?: string; base: number; splice: Splice; sha: string; revision?: number; focus?: string[] }
  /** Build this text now, while the session is idle, as no revision: the client guesses it is the next one (`predict`). */
  | { t: "warm"; session: string; base: number; splice: Splice }
  | { t: "read"; session: string; cid?: string; token: string; rev: number; what: "brep" | "step" | "iges"; body?: string };

/** A body of a build: its observation and its triangles (an instance's source has triangles alone). */
export interface Piece {
  id: string;
  observation?: BodyObservation;
  mesh?: BodyMeshTransfer;
}

/** What the log holds, each entry numbered by `seq`. */
export type LogEntry =
  | { t: "rev"; seq: number; rev: number; base: number; splice: Splice; sha: string; by: string; cid?: string; revision?: number }
  /**
   * A body that changed in the build of `rev` (or is new), ready: what a client draws for it from now on. Its state is
   * the result contract's (`@commandagi/3d-core/result-contract`): a session's body is the kernel's exact one.
   */
  | { t: "body"; seq: number; rev: number; piece: Piece; hash: string; state: Extract<ResultState, "exact"> }
  /**
   * The build of `rev` is whole: its bodies in order (`order`, each id a body; a piece only drawn is in `pieces`), the
   * ones it no longer has are gone, and the observation without its bodies. `revision`: the client's number of the
   * edit that made `rev` (or of the open), echoed.
   */
  | { t: "built"; seq: number; rev: number; sha: string; order: string[]; pieces: string[]; observation: Omit<DocumentObservation, "bodies">; ms: number; revision?: number }
  | { t: "failed"; seq: number; rev: number; error: string };

/** A reply to one client: not in the log. */
export type Reply =
  | { t: "opened"; session: string; token?: string; snapshot: Snapshot }
  | { t: "snapshot"; snapshot: Snapshot }
  | { t: "resumed"; seq: number }
  /**
   * `forbidden`: a placed file the client may not read, named in `message`. `revoked`: the credential that admitted
   * this client no longer holds (the cloud's session closes its socket after it).
   */
  | { t: "refused"; cid?: string; reason: "conflict" | "hash" | "stale" | "token" | "gone" | "private" | "bad" | "no_session" | "forbidden" | "revoked"; message: string; rev?: number; text?: string; sha?: string }
  | { t: "artifact"; cid?: string; rev: number; what: string; body?: string; content: string };

/** Whether a message is a log entry (numbered, every client of the session reads it), not a reply to one client. */
export const isLogEntry = (m: LogEntry | Reply): m is LogEntry => m.t === "rev" || m.t === "body" || m.t === "built" || m.t === "failed";

/** A client's state at once: the text at the newest revision, and every body of the last build (its entries). */
export interface Snapshot {
  seq: number;
  rev: number;
  sha: string;
  text: string;
  /** The last build's entries: each body, then its `built`. Empty before the first build. */
  build: LogEntry[];
}

/**
 * What a session keeps (the 3D service's, eval/src/session.ts, and the cloud's, the api worker's `CadSession`): the
 * revisions whose texts and edits it holds, for an edit made on an older one and an artifact of one, and the most log
 * entries and their bytes it holds for a client that comes back.
 */
export const SESSION_BOUNDS = Object.freeze({ revisions: 64, logEntries: 4096, logBytes: 64 * 1024 * 1024 });

/**
 * Where an edit made on revision `base` lands when the newest revision is `rev`: its splice moved over the edits made
 * since (`editAt(r)`: the splice that made revision r, undefined when it is no longer kept), or why it is refused. The
 * caller applies the splice and checks the text's hash on the newest revision.
 */
export function placeEdit(rev: number, base: number, splice: Splice | undefined, editAt: (r: number) => Splice | undefined): { splice: Splice } | { refuse: "conflict" | "stale" | "bad"; message: string } {
  if (!Number.isInteger(base) || !splice) return { refuse: "bad", message: "an edit names its base revision and its splice" };
  if (base > rev) return { refuse: "bad", message: `revision ${base} is not made yet` };
  let moved: Splice | null = splice;
  for (let r = base + 1; r <= rev && moved; r++) {
    const e = editAt(r);
    if (!e) return { refuse: "stale", message: `revision ${base} is no longer kept: the text is at revision ${rev}` };
    moved = moveSplice(moved, e);
  }
  if (!moved) return { refuse: "conflict", message: `this edit and an edit made since revision ${base} change the same text` };
  return { splice: moved };
}

/** `text` with `s` applied, or null when `s` does not fit it. */
export function applySplice(text: string, s: Splice): string | null {
  if (!Number.isInteger(s.at) || !Number.isInteger(s.del) || s.at < 0 || s.del < 0 || s.at + s.del > text.length || typeof s.ins !== "string") return null;
  return text.slice(0, s.at) + s.ins + text.slice(s.at + s.del);
}

/**
 * `s` (made on the text before `e`) moved over `e`, or null when the two touch the same characters. Two inserts at one
 * place overlap too: their order would be a guess.
 */
export function moveSplice(s: Splice, e: Splice): Splice | null {
  const inserts = s.del === 0 && e.del === 0 && s.at === e.at;
  if (inserts) return null;
  if (s.at + s.del <= e.at) return s;
  if (s.at >= e.at + e.del) return { ...s, at: s.at + e.ins.length - e.del };
  return null;
}

/** The one splice that makes `to` of `from`: what the two do not share at their start and end. */
export function spliceBetween(from: string, to: string): Splice {
  let a = 0;
  const n = Math.min(from.length, to.length);
  while (a < n && from.charCodeAt(a) === to.charCodeAt(a)) a++;
  let b = 0;
  while (b < n - a && from.charCodeAt(from.length - 1 - b) === to.charCodeAt(to.length - 1 - b)) b++;
  return { at: a, del: from.length - a - b, ins: to.slice(a, to.length - b) };
}

/**
 * The next text a run of number edits will likely ask for, or null: when this client's last two edits changed the same
 * number (in JSON text) from x0 to x1 and then from x1 to x2, the next is x2 + (x2 - x1). `edits`: the last two, each
 * with the text it was made on.
 */
export function predictNext(text: string, edits: readonly { before: string; splice: Splice }[]): string | null {
  if (edits.length < 2) return null;
  const steps = edits.slice(-2).map(({ before, splice }) => {
    const after = applySplice(before, splice);
    if (after === null) return null;
    const was = numberAround(before, splice.at, splice.at + splice.del), now = numberAround(after, splice.at, splice.at + splice.ins.length);
    return was && now && was.start === now.start ? { start: now.start, from: was.text, to: now.text } : null;
  });
  const [one, two] = steps;
  if (!one || !two || one.start !== two.start || two.from !== one.to) return null;
  const at = numberAround(text, two.start, two.start);
  if (!at || at.start !== two.start || at.text !== two.to) return null;
  const places = Math.max(decimals(one.to), decimals(two.to));
  const next = (2 * Number(two.to) - Number(one.to)).toFixed(places);
  return text.slice(0, at.start) + next + text.slice(at.end);
}

/** The number token of `text` that holds [from, to), or null when that is not inside one number. */
function numberAround(text: string, from: number, to: number): { start: number; end: number; text: string } | null {
  const part = (c: string | undefined) => c !== undefined && /[0-9.eE+-]/.test(c);
  let start = from, end = to;
  while (start > 0 && part(text[start - 1])) start--;
  while (end < text.length && part(text[end])) end++;
  const token = text.slice(start, end);
  return /^-?\d+(\.\d+)?$/.test(token) ? { start, end, text: token } : null;
}

const decimals = (n: string) => (n.includes(".") ? n.length - n.indexOf(".") - 1 : 0);
