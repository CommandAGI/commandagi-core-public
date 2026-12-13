/**
 * Minimal Ed25519 signing for verifiable-credential-style proofs (docs/architecture/economy/INTEROP.md) — the AP2 Cart Mandate's
 * asymmetric signature so a third party can verify it **without our secret** (an HMAC can't — only the
 * holder of the shared key verifies it). Uses `@noble/ed25519` (async API → SHA-512 via Web Crypto, works
 * on the Worker + Node). Bytes are passed as hex so this stays pure/serializable; the route layer wraps the
 * signature into a W3C-VC-shaped `proof` with a `did:key` verification method.
 */
import * as ed from "@noble/ed25519";

const hexToBytes = (hex: string): Uint8Array => {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
};
const bytesToHex = (b: Uint8Array): string =>
  [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

/** The 32-byte Ed25519 public key (hex) for a 32-byte private seed (hex). */
export async function ed25519PublicKeyHex(privHex: string): Promise<string> {
  return bytesToHex(await ed.getPublicKeyAsync(hexToBytes(privHex)));
}

/** Sign `messageHex` with the 32-byte private seed (hex) → 64-byte signature (hex). */
export async function ed25519SignHex(messageHex: string, privHex: string): Promise<string> {
  return bytesToHex(await ed.signAsync(hexToBytes(messageHex), hexToBytes(privHex)));
}

/** Verify a 64-byte signature (hex) over `messageHex` against a 32-byte public key (hex). */
export async function ed25519VerifyHex(
  sigHex: string,
  messageHex: string,
  pubHex: string,
): Promise<boolean> {
  try {
    return await ed.verifyAsync(hexToBytes(sigHex), hexToBytes(messageHex), hexToBytes(pubHex));
  } catch {
    return false;
  }
}

/** UTF-8 string → hex, so callers can sign a canonical JSON pre-image. */
export function utf8ToHex(s: string): string {
  return bytesToHex(new TextEncoder().encode(s));
}
