/**
 * Anonymous voice in the contract editor (docs/coordination-contract.md § anonymous voice).
 *
 * The person's Semaphore identity lives only on this device (browser storage) and in the file they export — never on
 * the platform. Registering it sends only its COMMITMENT, signed in as the person. Every anonymous act — a response, its
 * media, a lookup of one's interpretation, a contest — is proved here in the browser and sent through the public door
 * (`/platform/public/public/…`) with `credentials: "omit"`: the host and the hosted worker forward those to the API
 * with no credential and no cookie, so an act never carries the person's key (the session door `/platform/v1` always
 * would). The prover (snarkjs) loads only when a proof is made, and its proving artifacts come from this page's own
 * origin (`/packages/appkit/workbench/dist-apps/contract/semaphore/`, self-hosted by scripts/workbench/bundle.mjs): a third-party artifact host
 * would be told the address of someone proving an anonymous act.
 */
import { Identity } from "@semaphore-protocol/identity";
import { Group } from "@semaphore-protocol/group";
import { anonymousMessage, responseDigest, rfcScope, type InputPart, type Rfc } from "@commandagi/primitives/contract";
import type { MediaPart } from "./files";
import type { ContractActionResult, Refusal } from "./api";

const STORAGE_KEY = "commandagi.contract.identity";
export const IDENTITY_FILE_KIND = "commandagi.contract.identity";

/** The exported file: plain JSON the person keeps (`<name>.identity`). Its `privateKey` IS the identity. */
export interface IdentityFile {
  kind: typeof IDENTITY_FILE_KIND;
  version: 4;
  privateKey: string;
  commitment: string;
  createdAt: string;
}

export function identityFileText(identity: Identity, now = new Date()): string {
  const file: IdentityFile = { kind: IDENTITY_FILE_KIND, version: 4, privateKey: identity.export(), commitment: identity.commitment.toString(), createdAt: now.toISOString() };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** Read an exported identity file; null when it is not one, or its commitment does not match its key. */
export function parseIdentityFile(text: string): Identity | null {
  try {
    const f = JSON.parse(text) as Partial<IdentityFile>;
    if (f.kind !== IDENTITY_FILE_KIND || typeof f.privateKey !== "string") return null;
    const id = Identity.import(f.privateKey);
    return f.commitment && f.commitment !== id.commitment.toString() ? null : id;
  } catch {
    return null;
  }
}

export function loadIdentity(): Identity | null {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    return raw ? Identity.import(raw) : null;
  } catch {
    return null;
  }
}

export function saveIdentity(identity: Identity | null): boolean {
  try {
    if (identity) globalThis.localStorage?.setItem(STORAGE_KEY, identity.export());
    else globalThis.localStorage?.removeItem(STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

export const newIdentity = () => new Identity();

/**
 * Where an anonymous request goes: this page's public door, which forwards to the API with no credential and no cookie.
 * It is the page's own origin, so the act is not a cross-origin fetch either (the page's CSP admits only its origin).
 */
export function anonymousUrl(path: string): string {
  return `/platform/public${path}`;
}

async function anonymous(path: string, init: RequestInit): Promise<Response> {
  return fetch(anonymousUrl(path), { ...init, credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
}

/**
 * The prover's artifacts, self-hosted at this page's origin (scripts/workbench/bundle.mjs `bundleContractArtifacts`):
 * one set per tree depth, from the pinned `@zk-kit/semaphore-artifacts` package. This is the URL the shell loads its
 * bundled apps from (apps.js `base`), so the host, the desktop app and the hosted site serve it alike.
 */
export const ARTIFACTS_BASE = "/packages/appkit/workbench/dist-apps/contract/semaphore";

/**
 * The depth of a tree of `size` commitments, as Semaphore's lean incremental Merkle tree has it: the circuit's
 * artifacts are compiled per depth, and a proof over the wrong depth's files does not verify.
 */
export function semaphoreDepth(size: number): number {
  return Math.max(1, Math.ceil(Math.log2(Math.max(1, size))));
}

/** The two artifact URLs a proof over a tree of `size` commitments needs. */
export function proverArtifacts(size: number): { wasm: string; zkey: string } {
  const at = `${ARTIFACTS_BASE}/semaphore-${semaphoreDepth(size)}`;
  return { wasm: `${at}.wasm`, zkey: `${at}.zkey` };
}

async function outcome<T>(res: Response, pick: (d: Record<string, unknown>) => T): Promise<ContractActionResult<T>> {
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok) return { ok: true, ...pick(data) };
  return { ok: false, refusals: [{ code: typeof data.error === "string" ? data.error : `http_${res.status}` } as Refusal] };
}

export interface PublicTree {
  kind: string;
  at: number;
  leaves: string[];
  root: string;
  size: number;
}

/** The kind's tree as it stood when the RFC opened (what its proofs must be against). */
export async function pinnedTree(rfc: Rfc, kind = "human"): Promise<PublicTree | null> {
  try {
    const res = await anonymous(`/public/contract/anonymity/group?kind=${encodeURIComponent(kind)}&at=${rfc.openedAt}`, { headers: { accept: "application/json" } });
    return res.ok ? ((await res.json()) as PublicTree) : null;
  } catch {
    return null;
  }
}

/** Whether this identity is in the tree the RFC pinned (then this person answers it only anonymously). */
export function inTree(identity: Identity | null, tree: PublicTree | null): boolean {
  return !!identity && !!tree && tree.leaves.includes(identity.commitment.toString());
}

/** A Semaphore proof over the RFC's pinned tree, made here; refuses if the published tree is not the pinned one. */
async function prove(identity: Identity, rfc: Rfc, message: string, kind = "human") {
  const tree = await pinnedTree(rfc, kind);
  const pinned = rfc.anonymity?.[kind];
  if (!tree || !pinned || tree.root !== pinned.root || tree.size !== pinned.size) throw new Error("tree_mismatch");
  if (!inTree(identity, tree)) throw new Error("not_in_pinned_tree");
  const { generateProof } = await import("@semaphore-protocol/proof");
  // The depth and the artifacts it is compiled for come from this tree: this origin's files, never a third party's.
  return generateProof(identity, new Group(tree.leaves.map((l) => BigInt(l))), message, rfcScope(rfc.id), semaphoreDepth(tree.size), proverArtifacts(tree.size));
}

/** How long to hold an anonymous submission before sending it (so its timing says less): none, or random up to a bound. */
export function delayMs(choice: "none" | "minutes" | "hour", random = Math.random): number {
  return choice === "minutes" ? Math.floor(random() * 10 * 60_000) : choice === "hour" ? Math.floor(random() * 60 * 60_000) : 0;
}

function randomNonce(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
}

const failed = (e: unknown): { ok: false; refusals: Refusal[] } => ({ ok: false, refusals: [{ code: e instanceof Error ? e.message : "proof_failed" }] });

/** Respond anonymously: prove the response's digest with a fresh nonce, optionally wait, send. */
export async function respondAnonymously(
  identity: Identity,
  rfc: Rfc,
  parts: InputPart[],
  opts: { delay?: number; kind?: string } = {},
): Promise<ContractActionResult<{ receipt: { id: string; digest: string; nullifier: string } }>> {
  try {
    const kind = opts.kind ?? "human";
    const nonce = randomNonce();
    const digest = await responseDigest(rfc.id, parts);
    const proof = await prove(identity, rfc, await anonymousMessage("respond", { rfcId: rfc.id, digest, nonce }), kind);
    if (opts.delay) await new Promise((r) => setTimeout(r, opts.delay));
    const res = await anonymous(`/public/contract/rfcs/${encodeURIComponent(rfc.id)}/anonymous-responses`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ kind, parts, nonce, proof }),
    });
    return outcome(res, (d) => ({ receipt: d.receipt as { id: string; digest: string; nullifier: string } }));
  } catch (e) {
    return failed(e);
  }
}

/** Upload a media file for an anonymous response, under a proof binding its sha256 to this RFC. */
export async function uploadMediaAnonymously(identity: Identity, rfc: Rfc, file: File, kind = "human"): Promise<ContractActionResult<{ part: MediaPart }>> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
    const proof = await prove(identity, rfc, await anonymousMessage("media", { rfcId: rfc.id, sha256 }), kind);
    const header = btoa(JSON.stringify(proof)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const res = await anonymous(`/public/contract/rfcs/${encodeURIComponent(rfc.id)}/anonymous-media`, {
      method: "POST",
      headers: { "content-type": file.type || "application/octet-stream", accept: "application/json", "x-contract-kind": kind, "x-contract-proof": header },
      body: bytes,
    });
    return outcome(res, (d) => ({ part: d.part as MediaPart }));
  } catch (e) {
    return failed(e);
  }
}

export interface AnonymousLookup {
  voice: string;
  responses: Array<{ id: string; digest: string; receivedAt: number; parts: InputPart[] }>;
  interpretation: import("@commandagi/primitives/contract").Extraction | null;
}

/** One's own anonymous responses and interpretation in an RFC (a proof is the capability to read them). */
export async function lookupAnonymously(identity: Identity, rfc: Rfc, kind = "human"): Promise<ContractActionResult<{ lookup: AnonymousLookup }>> {
  try {
    const proof = await prove(identity, rfc, await anonymousMessage("lookup", { rfcId: rfc.id }), kind);
    const res = await anonymous(`/public/contract/rfcs/${encodeURIComponent(rfc.id)}/anonymous-lookup`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ kind, proof }),
    });
    return outcome(res, (d) => ({ lookup: d as unknown as AnonymousLookup }));
  } catch (e) {
    return failed(e);
  }
}

export async function contestAnonymously(identity: Identity, rfc: Rfc, kind = "human"): Promise<ContractActionResult> {
  try {
    const proof = await prove(identity, rfc, await anonymousMessage("contest", { rfcId: rfc.id }), kind);
    const res = await anonymous(`/public/contract/rfcs/${encodeURIComponent(rfc.id)}/anonymous-contest`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ kind, proof }),
    });
    return outcome(res, () => ({}));
  } catch (e) {
    return failed(e);
  }
}
