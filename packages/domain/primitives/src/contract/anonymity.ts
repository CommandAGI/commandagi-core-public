/**
 * Anonymous voice (kernel k2: one voice per person, by their own deliberate act — nothing in the kernel asks who).
 *
 * A person registers ONE identity commitment per voice (Semaphore v4: the commitment of an identity whose secret only
 * they hold). Each kind of people has one ordered set of active commitments — the leaves of a lean incremental Merkle
 * tree — and an RFC pins, when it opens, the root and size of each recognized kind's tree. A response is then a
 * zero-knowledge proof that "a member of the pinned tree" sent exactly this message in this RFC's scope, with a
 * NULLIFIER: the hash of the member's secret and the scope, the same for every proof of that member in that RFC and
 * unlinkable to anything else. The nullifier is the voice (`anon:<kind>:<nullifier>`), so a later proof replaces the
 * earlier response, and one member counts once.
 *
 * One person, one count across the two routes: a person whose commitment is in an RFC's pinned tree responds to that
 * RFC only anonymously (their authenticated route is refused); a person without one (no commitment yet, or verified
 * after the RFC opened) responds with their authenticated voice. A commitment registered or rotated after an RFC opened
 * is not in its tree, so rotation can never yield a second voice.
 *
 * Every proof's message is domain-separated by action (respond, upload media, contest, look up), and a response's
 * message binds a fresh nonce, so a captured proof replays as itself only and can never reorder a person's responses.
 * Pure; the proof verifier is injected by the caller (the worker's `semaphore.ts`), so the core needs no proving code.
 */
import { contractHash } from "./hash";
import type { InputPart } from "./determination";

export const ANONYMOUS_PREFIX = "anon";

/** The pinned anonymity set of one kind: its tree's root and size when the RFC opened. */
export interface AnonymitySet {
  root: string;
  size: number;
}

/** What a verified proof claims (the public signals, as the verifier returns them). */
export interface AnonymousClaim {
  merkleTreeRoot: string;
  nullifier: string;
  /** Decimal field values of the 32-byte message and scope. */
  message: string;
  scope: string;
}

export type AnonymousAction = "respond" | "media" | "contest" | "lookup";

/** The voice an anonymous member speaks with in one RFC. */
export function anonymousVoice(kind: string, nullifier: string): string {
  return `${ANONYMOUS_PREFIX}:${kind}:${nullifier}`;
}

export function isAnonymousVoice(voice: string): boolean {
  return voice.startsWith(`${ANONYMOUS_PREFIX}:`);
}

/** The kind of people a voice belongs to (`human:<key>` → human, `anon:human:<nullifier>` → human). */
export function voiceKind(voice: string): string {
  const parts = voice.split(":");
  return parts[0] === ANONYMOUS_PREFIX ? (parts[1] ?? "") : (parts[0] ?? "");
}

/** A 64-hex digest as the decimal 32-byte value a Semaphore proof signs (message or scope). */
export function hexField(hex: string): string {
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new TypeError("expected 64 lowercase hex digits");
  return BigInt(`0x${hex}`).toString();
}

/** The scope of every proof in one RFC: its id as a field value. */
export function rfcScope(rfcId: string): string {
  return hexField(rfcId);
}

/**
 * The message a proof must sign for an action. A response binds its digest and a fresh nonce; media binds its sha256;
 * a contest and a lookup bind only the RFC (the nullifier already names the voice).
 */
export async function anonymousMessage(
  action: AnonymousAction,
  input: { rfcId: string; digest?: string; nonce?: string; sha256?: string },
): Promise<string> {
  switch (action) {
    case "respond":
      if (!input.digest || !/^[0-9a-f]{64}$/.test(input.nonce ?? "")) throw new TypeError("a response message needs its digest and a 64-hex nonce");
      return hexField(await contractHash("rfc-anonymous-response", { rfcId: input.rfcId, digest: input.digest, nonce: input.nonce }));
    case "media":
      if (!input.sha256) throw new TypeError("a media message needs its sha256");
      return hexField(await contractHash("rfc-anonymous-media", { rfcId: input.rfcId, sha256: input.sha256 }));
    case "contest":
      return hexField(await contractHash("rfc-anonymous-contest", { rfcId: input.rfcId }));
    case "lookup":
      return hexField(await contractHash("rfc-anonymous-lookup", { rfcId: input.rfcId }));
  }
}

export interface AnonymityPin {
  /** Kinds recognized at open, each with its pinned set (absent or size 0: no anonymous route for that kind). */
  sets: Record<string, AnonymitySet>;
}

/**
 * Why a verified claim may not act in this RFC, or null. `kind` is the kind the submitter says it proves for; the root
 * must be that kind's pinned root, the scope this RFC's, and the message the one the action requires.
 */
export function anonymousClaimRefusal(
  rfc: { id: string; people: readonly string[]; anonymity?: Record<string, AnonymitySet> },
  kind: string,
  claim: AnonymousClaim,
  expectedMessage: string,
): string | null {
  if (!rfc.people.includes(kind)) return "kind_not_recognized_at_open";
  const set = rfc.anonymity?.[kind];
  if (!set || set.size === 0) return "no_anonymity_set_at_open";
  if (claim.merkleTreeRoot !== set.root) return "not_the_pinned_tree";
  if (claim.scope !== rfcScope(rfc.id)) return "wrong_scope";
  if (claim.message !== expectedMessage) return "wrong_message";
  return null;
}

/** One registered commitment, as kept (rotation keeps the history). */
export interface CommitmentRecord {
  voice: string;
  kind: string;
  commitment: string;
  at: number;
  replacedAt: number | null;
}

/**
 * The leaves of a kind's tree at an instant, in order: every commitment active then (registered at or before, not yet
 * replaced), by registration time, ties by commitment. Recomputable by anyone from the public registration log.
 */
export function leavesAt(history: readonly CommitmentRecord[], kind: string, at: number): string[] {
  return history
    .filter((c) => c.kind === kind && c.at <= at && (c.replacedAt === null || c.replacedAt > at))
    .sort((a, b) => a.at - b.at || (a.commitment < b.commitment ? -1 : a.commitment > b.commitment ? 1 : 0))
    .map((c) => c.commitment);
}

/** Whether a voice's commitment is in the tree an RFC pinned (so it responds to that RFC only anonymously). */
export function voiceInPinnedTree(history: readonly CommitmentRecord[], voice: string, openedAt: number): boolean {
  return history.some((c) => c.voice === voice && c.at <= openedAt && (c.replacedAt === null || c.replacedAt > openedAt));
}

/** A commitment is a BN254 field element in decimal (a Semaphore identity commitment). */
export function commitmentRefusal(commitment: unknown): string | null {
  if (typeof commitment !== "string" || !/^[0-9]{1,78}$/.test(commitment)) return "malformed_commitment";
  const SNARK_FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
  const v = BigInt(commitment);
  if (v === 0n || v >= SNARK_FIELD) return "malformed_commitment";
  return null;
}

/** An anonymous response's nonce: 32 random bytes in hex, chosen by the respondent. */
export function nonceRefusal(nonce: unknown): string | null {
  return typeof nonce === "string" && /^[0-9a-f]{64}$/.test(nonce) ? null : "malformed_nonce";
}

/** Media an anonymous response may cite: stored by the contract (uploaded under a proof) — never a URL to fetch. */
export function anonymousPartsRefusal(parts: readonly InputPart[]): string | null {
  for (const p of parts) if (p.type === "ref" && p.ref !== `r2:contract/evidence/${p.sha256}`) return "anonymous_media_must_be_uploaded";
  return null;
}
