/**
 * The transparency log: every act of the contract, in one public, hash-chained order (kernel k11).
 *
 * Each entry names what happened (`kind`), what it happened to (`subject`: an RFC, a case, a version, a facility) and
 * the digest of the record it committed (`bodyDigest`) — never the record itself, so a case's private evidence and a
 * respondent's identity stay where they are while the fact and the order of every act become public. Entry `n` hashes
 * entry `n − 1`, so the platform cannot rewrite or reorder history without the change showing; anchoring a head on a
 * chain (`checkpoint`) makes showing two different histories detectable. Pure.
 */
import { contractHash } from "./hash";

export interface LogEntry {
  seq: number;
  prev: string;
  hash: string;
  kind: string;
  subject: string;
  bodyDigest: string;
  at: number;
}

/** The `prev` of entry 1. */
export const LOG_GENESIS_PREV = "0".repeat(64);

export function logEntryHash(e: Omit<LogEntry, "hash">): Promise<string> {
  return contractHash("log", { seq: e.seq, prev: e.prev, kind: e.kind, subject: e.subject, bodyDigest: e.bodyDigest, at: e.at });
}

/** The next entry after `head` (null: the log is empty). */
export async function nextLogEntry(head: Pick<LogEntry, "seq" | "hash"> | null, e: { kind: string; subject: string; bodyDigest: string; at: number }): Promise<LogEntry> {
  const body = { seq: (head?.seq ?? 0) + 1, prev: head?.hash ?? LOG_GENESIS_PREV, ...e };
  return { ...body, hash: await logEntryHash(body) };
}

/**
 * Check a contiguous run of entries: each hash recomputes, each `prev` is the previous entry's hash, sequence numbers
 * have no gaps. `anchor`: the entry just before the run, when the run does not start at 1.
 */
export async function verifyLogChain(entries: readonly LogEntry[], anchor?: Pick<LogEntry, "seq" | "hash">): Promise<string[]> {
  const problems: string[] = [];
  let prev = anchor ?? null;
  for (const e of entries) {
    const expectedSeq = (prev?.seq ?? 0) + 1;
    if (e.seq !== expectedSeq) problems.push(`entry ${e.seq}: expected sequence ${expectedSeq}`);
    if (e.prev !== (prev?.hash ?? LOG_GENESIS_PREV)) problems.push(`entry ${e.seq}: prev is not the previous entry's hash`);
    if ((await logEntryHash(e)) !== e.hash) problems.push(`entry ${e.seq}: hash does not recompute`);
    prev = e;
  }
  return problems;
}

export interface Checkpoint {
  seq: number;
  head: string;
  status: "anchored" | "not_anchored" | "failed";
  tx: string | null;
}

/** A checkpoint is consistent when the log's entry at its sequence has its head. */
export function checkpointProblems(checkpoints: readonly Checkpoint[], entries: ReadonlyMap<number, LogEntry>): string[] {
  const problems: string[] = [];
  for (const c of checkpoints) {
    const e = entries.get(c.seq);
    if (!e) problems.push(`checkpoint ${c.seq}: no such log entry`);
    else if (e.hash !== c.head) problems.push(`checkpoint ${c.seq}: head ${c.head.slice(0, 12)}… is not the log's ${e.hash.slice(0, 12)}…`);
  }
  return problems;
}
