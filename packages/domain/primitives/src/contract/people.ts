/**
 * People and voice (kernel k2).
 *
 * "People" is a predicate, not a type: an entity is a person when its kind is one the law recognizes and it holds a
 * valid personhood proof for that kind. Each recognized kind brings its own uniqueness rule; the proof carries a
 * `uniquenessKey` under that rule, and a voice is `kind:uniquenessKey`. Two entities presenting the same key are one
 * voice. Pure.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { canonicalJson } from "./hash";
import { ed25519VerifyHex, utf8ToHex } from "../vc";

/** How a kind proves that one person is one voice. */
export const UniquenessRule = lazySchema(() => z.enum([
  /**
   * The document identity (humans): the contract derives the key from the first given name, family name and date of
   * birth a document-verifying issuer reports (`personhood-key.ts`), so every issuer and every document of one person
   * lands on one key.
   */
  "identity_fingerprint",
  /** One voice per lineage: copies, forks and fine-tunes of one origin share a key (artificial agents). */
  "lineage",
  /** One voice per legal registration (organizations). */
  "registration",
  /** One voice per biological individual attested by a custodian (animals, through a representative). */
  "custodial_individual",
]));
export type UniquenessRule = z.infer<typeof UniquenessRule>;

export const PeopleKind = lazySchema(() => z.object({
  /** The entity kind this rule recognizes as people, e.g. "human". */
  kind: z.string().min(1).regex(/^[a-z][a-z0-9_]*$/),
  uniqueness: UniquenessRule,
  /** Issuers whose personhood proofs the law accepts for this kind. */
  issuers: z.array(z.string().min(1)).min(1),
  /**
   * Who speaks for a person of this kind when it cannot itself respond (animals, infants of a kind…). Absent: the
   * person responds itself.
   */
  representedBy: z.string().optional(),
}));
export type PeopleKind = z.infer<typeof PeopleKind>;

/** The kind the kernel fixes as people forever. Its rule may change by RFC; its recognition may not be removed. */
export const HUMAN_KIND = "human";

export const PersonhoodProof = lazySchema(() => z.object({
  entityId: z.string().min(1),
  kind: z.string().min(1),
  issuer: z.string().min(1),
  /** The key under the kind's uniqueness rule (a fingerprint, a lineage root, a registration number…). */
  uniquenessKey: z.string().min(1),
  issuedAt: z.number().int(),
  expiresAt: z.number().int().optional(),
  revoked: z.boolean().default(false),
}));
export type PersonhoodProof = z.infer<typeof PersonhoodProof>;

export function voiceKey(p: Pick<PersonhoodProof, "kind" | "uniquenessKey">): string {
  return `${p.kind}:${p.uniquenessKey}`;
}

export type PersonhoodRefusal =
  | "kind_not_people"
  | "issuer_not_accepted"
  | "expired"
  | "revoked"
  | "not_yet_valid";

/** Why a proof does not make its entity a person now, or null when it does. */
export function personhoodRefusal(
  proof: PersonhoodProof,
  kinds: readonly PeopleKind[],
  now: number,
): PersonhoodRefusal | null {
  const rule = kinds.find((k) => k.kind === proof.kind);
  if (!rule) return "kind_not_people";
  if (!rule.issuers.includes(proof.issuer)) return "issuer_not_accepted";
  if (proof.revoked) return "revoked";
  if (proof.issuedAt > now) return "not_yet_valid";
  if (proof.expiresAt !== undefined && proof.expiresAt <= now) return "expired";
  return null;
}

export function isPerson(proof: PersonhoodProof, kinds: readonly PeopleKind[], now: number): boolean {
  return personhoodRefusal(proof, kinds, now) === null;
}

/**
 * Resolve proofs to voices: valid proofs only, one per voice key, the earliest-issued proof holding the voice (ties by
 * entity id). Returns entity → voice for the holders and the entities refused with their reasons.
 */
export function resolveVoices(
  proofs: readonly PersonhoodProof[],
  kinds: readonly PeopleKind[],
  now: number,
): { voices: Map<string, string>; refused: Array<{ entityId: string; reason: PersonhoodRefusal | "duplicate_voice" }> } {
  const refused: Array<{ entityId: string; reason: PersonhoodRefusal | "duplicate_voice" }> = [];
  const holder = new Map<string, PersonhoodProof>();
  const sorted = [...proofs].sort((a, b) => a.issuedAt - b.issuedAt || (a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0));
  for (const p of sorted) {
    const why = personhoodRefusal(p, kinds, now);
    if (why) {
      refused.push({ entityId: p.entityId, reason: why });
      continue;
    }
    const key = voiceKey(p);
    const held = holder.get(key);
    if (held && held.entityId !== p.entityId) {
      refused.push({ entityId: p.entityId, reason: "duplicate_voice" });
      continue;
    }
    if (!held) holder.set(key, p);
  }
  const voices = new Map<string, string>();
  for (const [key, p] of holder) voices.set(p.entityId, key);
  return { voices, refused };
}

// ─── signed issuance ─────────────────────────────────────────────────────────

/**
 * An issuer named `ed25519:<public key hex>` in a kind's `issuers` attests personhood by signing. The signed bytes
 * bind the entity, the kind, the uniqueness key and the validity window, so a proof cannot be lifted onto another
 * entity, kind or period. (The human issuer `platform_kyc` is the platform's identity verification, read from the
 * account rather than signed.)
 */
export function personhoodMessage(p: Pick<PersonhoodProof, "entityId" | "kind" | "uniquenessKey" | "issuedAt" | "expiresAt"> & { revoked?: boolean }): string {
  return `cc:personhood:v4\n${canonicalJson({ entityId: p.entityId, kind: p.kind, uniquenessKey: p.uniquenessKey, issuedAt: p.issuedAt, expiresAt: p.expiresAt ?? null, revoked: p.revoked ?? false })}`;
}

export function issuerPublicKey(issuer: string): string | null {
  const m = /^ed25519:([0-9a-f]{64})$/i.exec(issuer);
  return m ? m[1]!.toLowerCase() : null;
}

/** Why a signed proof (or revocation) is not admissible under the law's kinds, or null when it is. */
export async function signedProofRefusal(
  proof: Omit<PersonhoodProof, "revoked"> & { revoked?: boolean },
  signature: string,
  kinds: readonly PeopleKind[],
): Promise<string | null> {
  const rule = kinds.find((k) => k.kind === proof.kind);
  if (!rule) return "kind_not_people";
  if (!rule.issuers.includes(proof.issuer)) return "issuer_not_accepted";
  const key = issuerPublicKey(proof.issuer);
  if (!key) return "issuer_cannot_sign";
  if (!/^[0-9a-f]{128}$/i.test(signature)) return "malformed_signature";
  const ok = await ed25519VerifyHex(signature.toLowerCase(), utf8ToHex(personhoodMessage(proof)), key);
  return ok ? null : "signature_does_not_verify";
}

/**
 * Monotonic issuance: an issuer's statements about one (entity, kind) apply in `issuedAt` order and never go back. A
 * revocation is a signed statement with `revoked: true` that stays recorded as a tombstone; a replayed older issuance
 * (still signature-valid) is refused as stale, so it cannot undo a revocation. A later re-issuance restores the proof.
 */
export function staleStatementRefusal(stored: Pick<PersonhoodProof, "issuedAt" | "issuer"> | null, incoming: Pick<PersonhoodProof, "issuedAt" | "issuer">): "stale_statement" | null {
  if (!stored || stored.issuer !== incoming.issuer) return null;
  return incoming.issuedAt > stored.issuedAt ? null : "stale_statement";
}

/** A law-admitted issuer resolves a documented identity collision or correction; never an account's self-assertion. */
export const IdentityResolution = lazySchema(() => z.object({
  entityId: z.string().min(1), previousKey: z.string().min(1), resolvedKey: z.string().min(1),
  caseId: z.string().min(1), issuer: z.string().min(1), issuedAt: z.number().int(),
}));
export type IdentityResolution = z.infer<typeof IdentityResolution>;
export function identityResolutionMessage(r: IdentityResolution): string {
  return `cc:identity-resolution\n${canonicalJson(r)}`;
}
export async function identityResolutionSignatureValid(r: IdentityResolution, signature: string, kinds: readonly PeopleKind[]): Promise<boolean> {
  const key = issuerPublicKey(r.issuer);
  if (!key || !kinds.find((k) => k.kind === "human")?.issuers.includes(r.issuer) || !/^[0-9a-f]{128}$/i.test(signature)) return false;
  return ed25519VerifyHex(signature, utf8ToHex(identityResolutionMessage(r)), key);
}
