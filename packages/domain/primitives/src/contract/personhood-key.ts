/**
 * The human uniqueness namespace (kernel k2): one person, one voice, whichever provider verified them.
 *
 * A kind of people has ONE uniqueness namespace and any number of issuers inside it. For humans the namespace is the
 * document identity: the contract derives the voice key itself, from the identity a document-verifying provider
 * reports — first given name, family name, date of birth — under a dedicated secret that is never rotated. Two
 * providers, or two documents (a passport and a driving licence), for the same person give the same key; a provider
 * that cannot report those fields cannot issue human personhood, because a second namespace would let a person verified
 * in both speak twice.
 *
 * The fields are normalized so that the same person's documents agree: accents and case dropped, only the FIRST given
 * name (documents disagree about middle names), family name without spaces, hyphens or apostrophes. The cost of that
 * tolerance: two different people with the same first name, family name and birthday share one voice. The second is
 * told why and can file a case (their `voice` interest). Pure; the HMAC is Web Crypto.
 */
export interface DocumentIdentity {
  givenNames: string;
  familyName: string;
  /** ISO date, YYYY-MM-DD. */
  dateOfBirth: string;
}

const fold = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s'-]/gu, "")
    .trim();

/** The canonical string the key is derived from, or null when the identity is not enough to tell people apart. */
export function normalizeDocumentIdentity(i: DocumentIdentity): string | null {
  const given = fold(i.givenNames).split(/\s+/)[0] ?? "";
  const family = fold(i.familyName).replace(/[\s'-]+/g, "");
  const dob = /^(\d{4})-(\d{2})-(\d{2})$/.exec(i.dateOfBirth.trim());
  if (!given || !family || !dob) return null;
  return `${given}|${family}|${dob[0]}`;
}

/** The voice key for a human: HMAC-SHA256 under the contract's personhood secret, hex. Null when the identity is too thin. */
export async function documentIdentityKey(secret: string, i: DocumentIdentity): Promise<string | null> {
  const norm = normalizeDocumentIdentity(i);
  if (!norm || !secret) return null;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`cc:document-identity:v4\n${norm}`));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}
