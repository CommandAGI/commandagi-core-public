/**
 * Seat attestations: an answer signed by the attestor that ran its seat (kernel k3, k10; docs/coordination-contract.md
 * § the engine).
 *
 * A seat may name an attestor — an ed25519 key and the https endpoint of a small service anyone can run
 * (`deployments/platform/cloudflare/attestor/`) that holds its own provider credential and its own signing key. For
 * such a seat, an answer counts only when it carries the attestor's signature over the canonical attestation message:
 * the seat it answered as (id, model, protocol), what it answered over (the evidence package's digest, or a media
 * item's sha256), what it answered (label and confidence, or the rendered text's digest), the digest of its reason,
 * and when (an instant and a nonce). Anyone holding the published determination and the engine can check every
 * attested answer without trusting whoever ran the sweep. A seat without an attestor still answers, marked
 * `attested: false`: its answer rests on the word of the executor that called it.
 *
 * Pure: the message is canonical JSON under a domain tag; signatures are ed25519 (`../vc`).
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { canonicalJson, sha256Hex } from "./hash";
import { ed25519PublicKeyHex, ed25519SignHex, ed25519VerifyHex, utf8ToHex } from "../vc";

/** An attestor's public key (hex) from its 32-byte private seed (hex). */
export function attestorPublicKey(privHex: string): Promise<string> {
  return ed25519PublicKeyHex(privHex);
}

/** An attestor, as the engine names it (part of the engine; changed only by engine RFC). */
export const AttestorRef = lazySchema(() => z.object({
  /** `ed25519:<64 hex>`: the key every answer from this seat must be signed with. */
  key: z.string().regex(/^ed25519:[0-9a-f]{64}$/),
  /** The attestor's base URL; it serves `POST {url}/ask` and `POST {url}/render`. */
  url: z
    .string()
    .url()
    .refine((u) => u.startsWith("https://"), "an attestor is reached over https"),
}));
export type AttestorRef = z.infer<typeof AttestorRef>;

export const Attestation = lazySchema(() => z.object({
  /** `ed25519:<hex>`: the key that signed. */
  key: z.string(),
  kind: z.enum(["ask", "render"]),
  /** What was answered over: the package digest (`ask`) or the media item's sha256 (`render`). */
  subject: z.string().regex(/^[0-9a-f]{64}$/),
  /** `ask`: the label (null when the seat gave none); `render`: null. */
  label: z.string().nullable(),
  /** `ask`: per mille; `render`: 0. */
  confidence: z.number().int().min(0).max(1000),
  /** sha256 of the reason (`ask`) or of the rendered text (`render`). */
  outputDigest: z.string().regex(/^[0-9a-f]{64}$/),
  at: z.number().int(),
  nonce: z.string().regex(/^[0-9a-f]{16,64}$/),
  /** ed25519 signature (hex) over {@link attestationMessage}. */
  sig: z.string().regex(/^[0-9a-f]{128}$/),
}));
export type Attestation = z.infer<typeof Attestation>;
export type AttestationBody = Omit<Attestation, "sig" | "key">;

export interface AttestedSeat {
  id: string;
  model: string;
  protocol: string;
}

/** The exact text an attestor signs (UTF-8). */
export function attestationMessage(seat: AttestedSeat, body: AttestationBody): string {
  return `cc:attestation:v4\n${canonicalJson({
    seat: seat.id,
    model: seat.model,
    protocol: seat.protocol,
    kind: body.kind,
    subject: body.subject,
    label: body.label,
    confidence: body.confidence,
    output: body.outputDigest,
    at: body.at,
    nonce: body.nonce,
  })}`;
}

export function outputDigest(text: string | undefined | null): Promise<string> {
  return sha256Hex(text ?? "");
}

/** Sign an attestation with an attestor's 32-byte private seed (hex). */
export async function signAttestation(privHex: string, publicKeyHex: string, seat: AttestedSeat, body: AttestationBody): Promise<Attestation> {
  const sig = await ed25519SignHex(utf8ToHex(attestationMessage(seat, body)), privHex);
  return { ...body, key: `ed25519:${publicKeyHex}`, sig };
}

export type AttestationRefusal =
  | "missing"
  | "malformed"
  | "wrong_key"
  | "wrong_kind"
  | "wrong_subject"
  | "wrong_answer"
  | "bad_signature";

/**
 * Why an attested `ask` answer does not count, or null when it does: it must be signed by the seat's attestor, over
 * the package actually asked, for exactly the label, confidence and reason given.
 */
export async function askAttestationRefusal(
  seat: AttestedSeat & { attestor?: AttestorRef },
  expectedSubject: string,
  answer: { label: string | null; confidence: number; reason?: string; attestation?: unknown },
): Promise<AttestationRefusal | null> {
  if (!seat.attestor) return null;
  if (!answer.attestation) return "missing";
  const parsed = Attestation.safeParse(answer.attestation);
  if (!parsed.success) return "malformed";
  const a = parsed.data;
  if (a.key !== seat.attestor.key) return "wrong_key";
  if (a.kind !== "ask") return "wrong_kind";
  if (a.subject !== expectedSubject) return "wrong_subject";
  if (a.label !== answer.label || a.confidence !== answer.confidence || a.outputDigest !== (await outputDigest(answer.reason))) return "wrong_answer";
  return (await verifySignature(seat, a)) ? null : "bad_signature";
}

/** Why an attested rendering does not count, or null when it does. */
export async function renderAttestationRefusal(
  seat: AttestedSeat & { attestor?: AttestorRef },
  sha256: string,
  text: string,
  attestation: unknown,
): Promise<AttestationRefusal | null> {
  if (!seat.attestor) return null;
  if (!attestation) return "missing";
  const parsed = Attestation.safeParse(attestation);
  if (!parsed.success) return "malformed";
  const a = parsed.data;
  if (a.key !== seat.attestor.key) return "wrong_key";
  if (a.kind !== "render") return "wrong_kind";
  if (a.subject !== sha256) return "wrong_subject";
  if (a.label !== null || a.confidence !== 0 || a.outputDigest !== (await outputDigest(text))) return "wrong_answer";
  return (await verifySignature(seat, a)) ? null : "bad_signature";
}

async function verifySignature(seat: AttestedSeat, a: Attestation): Promise<boolean> {
  const { sig, key, ...body } = a;
  return ed25519VerifyHex(sig, utf8ToHex(attestationMessage(seat, body)), key.slice("ed25519:".length));
}

/** A fresh nonce (hex) for an attestation. */
export function attestationNonce(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
