/**
 * Offline cryptographic verification of signed contract records.
 *
 * Pure & isomorphic (Web Crypto SHA-256 + canonical key-sorted JSON). Domain-specific
 * acceptance selection rules can be supplied via `options.validateSelection` without
 * pulling private commerce schemas into open packages.
 */

const enc = new TextEncoder();

async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? enc.encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      out[k] = sortKeys((v as Record<string, unknown>)[k]);
    }
    return out;
  }
  return v;
}

/** Deterministic key-sorted JSON serialization. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

/** The exact bytes parties sign: canonical key-sorted JSON of `terms`. */
export function canonicalContractTerms(terms: unknown): string {
  return canonicalJson(terms);
}

/** Content-addressed SHA-256 pin of canonical contract terms. */
export async function contractHash(terms: unknown): Promise<string> {
  return sha256Hex(`contract-terms|${canonicalContractTerms(terms)}`);
}

/** Canonical pre-image for an acceptance with an optional selection payload. */
export function canonicalAcceptanceMessage(terms: unknown, selection?: unknown): string {
  return selection === undefined
    ? canonicalContractTerms(terms)
    : `contract-acceptance-selection|${canonicalJson({ terms, selection })}`;
}

/** Domain-separated pre-image for an attested party slot. */
export function canonicalAttestation(
  terms: unknown,
  forPrincipal: string,
  attestationRef: string,
): string {
  return `contract-attest|${attestationRef}|${forPrincipal}|${canonicalContractTerms(terms)}`;
}

export type KeyCustody = "platform" | "principal" | "unknown";

export type SignatureCheck = { ok: boolean; custody?: KeyCustody };

export type VerifySignature = (
  message: string,
  sig: string,
  by: string,
) => Promise<boolean | SignatureCheck>;

const checkOf = (r: boolean | SignatureCheck): { ok: boolean; custody: KeyCustody } =>
  typeof r === "boolean"
    ? { ok: r, custody: "unknown" }
    : { ok: r.ok, custody: r.custody ?? "unknown" };

export type ContractProblem =
  | { code: "no_offeror" }
  | { code: "selection_invalid"; principal: string }
  | { code: "unsigned"; principal: string }
  | { code: "bad_signature"; principal: string }
  | { code: "over_capacity"; capacity: number; accepted: number }
  | { code: "self_dealing"; principal: string }
  | { code: "attest_without_case"; principal: string }
  | { code: "attest_without_attestor"; principal: string };

export interface AttestedParty {
  principal: string;
  attestedBy: string;
  attestationRef: string;
  custody: KeyCustody;
}

export interface ContractVerdict {
  valid: boolean;
  problems: ContractProblem[];
  accepted: boolean;
  hash: string;
  custodial: string[];
  attested: AttestedParty[];
}

export interface VerifiableParty {
  role: string;
  principal: string;
  sig?: string;
  selection?: unknown;
  attestationRef?: string;
  attestedBy?: string;
}

export interface VerifiableContractDoc<
  TTerms extends { capacity?: number | null } = { capacity?: number | null },
  TParty extends VerifiableParty = VerifiableParty,
> {
  terms: TTerms;
  parties: TParty[];
}

export const isAttestedPartySlot = (p: Pick<VerifiableParty, "attestationRef" | "attestedBy">): boolean =>
  p.attestationRef !== undefined || p.attestedBy !== undefined;

export function personallySigned(verdict: ContractVerdict, principal: string): boolean {
  if (!verdict.valid) return false;
  if (verdict.custodial.includes(principal)) return false;
  return !verdict.attested.some((a) => a.principal === principal);
}

/**
 * Verify all party signatures, attestations, capacity, and self-dealing invariants
 * of a signed contract record offline.
 */
export async function verifyContractSignatures<
  TTerms extends { capacity?: number | null },
  TParty extends VerifiableParty,
>(
  doc: VerifiableContractDoc<TTerms, TParty>,
  verify: VerifySignature,
  options?: {
    validateSelection?: (doc: VerifiableContractDoc<TTerms, TParty>, party: TParty, offerors: TParty[]) => boolean;
  },
): Promise<ContractVerdict> {
  const problems: ContractProblem[] = [];
  const custodial = new Set<string>();
  const attested: AttestedParty[] = [];
  const message = canonicalContractTerms(doc.terms);
  const hash = await contractHash(doc.terms);

  const offerors = doc.parties.filter((p) => p.role === "offeror");
  if (offerors.length === 0) problems.push({ code: "no_offeror" });

  for (const p of doc.parties) {
    if (
      p.selection !== undefined &&
      (p.role !== "acceptor" ||
        isAttestedPartySlot(p) ||
        (options?.validateSelection ? !options.validateSelection(doc, p, offerors) : false))
    ) {
      problems.push({ code: "selection_invalid", principal: p.principal });
      continue;
    }
    if (!p.sig) {
      problems.push({ code: "unsigned", principal: p.principal });
      continue;
    }
    if (isAttestedPartySlot(p)) {
      if (!p.attestationRef) {
        problems.push({ code: "attest_without_case", principal: p.principal });
        continue;
      }
      if (!p.attestedBy) {
        problems.push({ code: "attest_without_attestor", principal: p.principal });
        continue;
      }
      const check = checkOf(
        await verify(
          canonicalAttestation(doc.terms, p.principal, p.attestationRef),
          p.sig,
          p.attestedBy,
        ),
      );
      if (!check.ok) {
        problems.push({ code: "bad_signature", principal: p.principal });
        continue;
      }
      attested.push({
        principal: p.principal,
        attestedBy: p.attestedBy,
        attestationRef: p.attestationRef,
        custody: check.custody,
      });
      continue;
    }
    const check = checkOf(
      await verify(
        p.selection === undefined ? message : canonicalAcceptanceMessage(doc.terms, p.selection),
        p.sig,
        p.principal,
      ),
    );
    if (!check.ok) {
      problems.push({ code: "bad_signature", principal: p.principal });
      continue;
    }
    if (check.custody !== "principal") custodial.add(p.principal);
  }

  const acceptors = doc.parties.filter((p) => p.role === "acceptor");
  if (doc.terms.capacity != null && acceptors.length > doc.terms.capacity) {
    problems.push({
      code: "over_capacity",
      capacity: doc.terms.capacity,
      accepted: acceptors.length,
    });
  }
  for (const a of acceptors) {
    if (offerors.some((o) => o.principal === a.principal)) {
      problems.push({ code: "self_dealing", principal: a.principal });
    }
  }

  return {
    valid: problems.length === 0,
    problems,
    accepted: acceptors.length > 0,
    hash,
    custodial: [...custodial],
    attested,
  };
}
