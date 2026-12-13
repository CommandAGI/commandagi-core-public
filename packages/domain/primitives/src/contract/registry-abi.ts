/**
 * Byte-exact off-chain mirror of the coordination contract's on-chain registry
 * (deployments/platform/blockchain/solana-escrow/programs/contract): the `ContractRegistry` account layout,
 * engine signer sets, the 181-byte adoption message every law / engine / upgrade change is signed over, the
 * payload hashes, the genesis manifest, and the Ed25519 precompile instruction data that carries many
 * signatures over one shared message. `registry-abi.test.ts` parses the Rust and checks these against it, and
 * repeats the Rust goldens.
 *
 * Kernel mapping: no admin key exists on chain (k3); changes need a quorum of the engine's deliberative seats,
 * and an engine change or a code upgrade (a code change is an engine change) also the incoming engine's (k4);
 * an upgrade matures only after {@link UPGRADE_TIMELOCK_SECS}; a quorum counts independent groups, at least
 * two per tier (k10); every adoption binds the hash of its RFC's decision record (k11).
 *
 * Assurance boundary: the seats ATTEST to the RFC's procedure (its window, responses, tally, concurrence) by
 * signing the decision record's hash; the chain verifies signatures, quorums, base-state continuity, the
 * timelock and the genesis manifest — not the procedure. Pure (Web Crypto sha256 only).
 */

import * as ed from "@noble/ed25519";
import { sha256 as nobleSha256 } from "@noble/hashes/sha2";

/**
 * The production registry's id: a placeholder until the offline ceremony mints its keypair (programs/contract/src/lib.rs,
 * the default build). The devnet registry has its own id (`--features devnet`), which a deployment names by config
 * (`CONTRACT_REGISTRY_PROGRAM_ID`, `chain.registry`), never by this constant.
 */
export const CONTRACT_PROGRAM_ID = "GWtw5Ly4JRcghNL1kfAdQ59dv5PQ97XsRQYd58xELTBT";
export const REGISTRY_SEED = "contract";
export const ADOPTION_SEED = "adoption";
export const ADOPT_MAGIC = "cagi-adopt:5";
/** MAGIC(12) ‖ kind(1) ‖ version(8) ‖ law(32) ‖ engine(32) ‖ rfc(32) ‖ decision(32) ‖ payload(32). */
export const ADOPTION_MESSAGE_LEN = 181;
export const GENESIS_MAGIC = "cagi-genesis:5";
/** A code upgrade matures this long after its quorums are confirmed (`auth::UPGRADE_TIMELOCK_SECS`). */
export const UPGRADE_TIMELOCK_SECS = 7 * 86_400;
export const ADOPT_KIND = { law: 1, engine: 2, upgrade: 3 } as const;
export const REGISTRY_MAX_SEATS = 8;
export const REGISTRY_MIN_GROUPS = 2;
export const TIER_CLASSIFIERS = 2;
export const TIER_DELIBERATIVE = 3;
/** Borsh size of a `SignerSet`: quorum(1) + count(1) + keys(8×32) + groups(8). */
export const SIGNER_SET_SIZE = 1 + 1 + REGISTRY_MAX_SEATS * 32 + REGISTRY_MAX_SEATS;

/** Byte offsets of `ContractRegistry` (8-byte Anchor discriminator first). */
export const REGISTRY_OFFSETS = {
  kernelHash: 8,
  version: 40,
  lawHash: 48,
  engineHash: 80,
  classifiers: 112,
  deliberative: 112 + SIGNER_SET_SIZE,
  bump: 112 + 2 * SIGNER_SET_SIZE,
  genesisManifest: 112 + 2 * SIGNER_SET_SIZE + 1,
  decisionHash: 112 + 2 * SIGNER_SET_SIZE + 1 + 32,
} as const;
export const REGISTRY_ACCOUNT_SIZE = REGISTRY_OFFSETS.decisionHash + 32;

export interface OnchainSeat {
  /** Raw 32-byte ed25519 public key. */
  key: Uint8Array;
  /** Independence group: seats of one operator or lineage share a group. */
  group: number;
}

export interface OnchainSignerSet {
  quorum: number;
  seats: OnchainSeat[];
}

function key32(k: Uint8Array): Uint8Array {
  if (k.length !== 32) throw new Error(`registry-abi: expected 32 bytes, got ${k.length}`);
  return k;
}

function hexOf(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function encodeSignerSet(s: OnchainSignerSet): Uint8Array {
  if (s.seats.length > REGISTRY_MAX_SEATS) throw new RangeError(`${s.seats.length} seats exceed MAX_SEATS = ${REGISTRY_MAX_SEATS}`);
  const out = new Uint8Array(SIGNER_SET_SIZE);
  out[0] = s.quorum & 0xff;
  out[1] = s.seats.length;
  s.seats.forEach((seat, i) => {
    out.set(key32(seat.key), 2 + i * 32);
    out[2 + REGISTRY_MAX_SEATS * 32 + i] = seat.group & 0xff;
  });
  return out;
}

export function decodeSignerSet(data: Uint8Array, at = 0): OnchainSignerSet | null {
  if (data.length < at + SIGNER_SET_SIZE) return null;
  const count = data[at + 1]!;
  if (count > REGISTRY_MAX_SEATS) return null;
  const seats: OnchainSeat[] = [];
  for (let i = 0; i < count; i++)
    seats.push({ key: data.slice(at + 2 + i * 32, at + 2 + (i + 1) * 32), group: data[at + 2 + REGISTRY_MAX_SEATS * 32 + i]! });
  return { quorum: data[at]!, seats };
}

/** quorum ‖ count ‖ count × (key ‖ group) — what an engine payload hashes. */
export function signerSetCommitBytes(s: OnchainSignerSet): Uint8Array {
  const out = new Uint8Array(2 + s.seats.length * 33);
  out[0] = s.quorum & 0xff;
  out[1] = s.seats.length;
  s.seats.forEach((seat, i) => {
    out.set(key32(seat.key), 2 + i * 33);
    out[2 + i * 33 + 32] = seat.group & 0xff;
  });
  return out;
}

/** Mirror of `SignerSet::validate` + `validate_engine_sets`. Null = valid, else the Rust error name. */
export function signerSetsRefusal(classifiers: OnchainSignerSet, deliberative: OnchainSignerSet): string | null {
  for (const s of [classifiers, deliberative]) {
    if (s.seats.length === 0 || s.seats.length > REGISTRY_MAX_SEATS) return "BadCount";
    const keys = s.seats.map((x) => hexOf(x.key));
    if (keys.some((k) => /^0+$/.test(k))) return "ZeroKey";
    if (new Set(keys).size !== keys.length) return "DuplicateKey";
    const groups = new Set(s.seats.map((x) => x.group)).size;
    if (groups < REGISTRY_MIN_GROUPS) return "TooFewGroups";
    if (s.quorum < 1 || s.quorum > groups) return "BadQuorum";
  }
  const d = new Set(deliberative.seats.map((x) => hexOf(x.key)));
  if (classifiers.seats.some((x) => d.has(hexOf(x.key)))) return "SharedKeyAcrossTiers";
  return null;
}

function u64le(v: bigint): number[] {
  const out: number[] = [];
  let x = BigInt.asUintN(64, v);
  for (let i = 0; i < 8; i++) {
    out.push(Number(x & 0xffn));
    x >>= 8n;
  }
  return out;
}

export interface AdoptionFields {
  kind: number;
  /** The registry version BEFORE the change. */
  version: bigint;
  lawHash: Uint8Array;
  engineHash: Uint8Array;
  rfcId: Uint8Array;
  /** sha256 of the RFC's published decision record — what the seats attest to. */
  decisionHash: Uint8Array;
  payload: Uint8Array;
}

/**
 * MAGIC(12) ‖ kind(1) ‖ version(8 LE) ‖ law_hash(32) ‖ engine_hash(32) ‖ rfc_id(32) ‖ decision_hash(32) ‖
 * payload(32) = 181 bytes.
 */
export function adoptionMessage(f: AdoptionFields): Uint8Array {
  const out: number[] = [...new TextEncoder().encode(ADOPT_MAGIC), f.kind & 0xff, ...u64le(f.version)];
  for (const b of [f.lawHash, f.engineHash, f.rfcId, f.decisionHash, f.payload]) out.push(...key32(b));
  return new Uint8Array(out);
}

async function sha256(parts: Uint8Array[]): Promise<Uint8Array> {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const buf = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    buf.set(p, at);
    at += p.length;
  }
  return new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
}

/** sha256("engine" ‖ engine_hash ‖ classifiers ‖ deliberative) — `auth::engine_payload`. */
export function enginePayload(engineHash: Uint8Array, classifiers: OnchainSignerSet, deliberative: OnchainSignerSet): Promise<Uint8Array> {
  return sha256([new TextEncoder().encode("engine"), key32(engineHash), signerSetCommitBytes(classifiers), signerSetCommitBytes(deliberative)]);
}

/**
 * sha256("upgrade" ‖ program ‖ buffer ‖ engine_payload) — `auth::upgrade_payload`. A code change is an engine
 * change: `enginePayload` is the engine the new code makes (its hash and signer sets, restated if unchanged).
 */
export function upgradePayload(program: Uint8Array, buffer: Uint8Array, enginePayloadHash: Uint8Array): Promise<Uint8Array> {
  return sha256([new TextEncoder().encode("upgrade"), key32(program), key32(buffer), key32(enginePayloadHash)]);
}

export interface GenesisFields {
  kernelHash: Uint8Array;
  lawHash: Uint8Array;
  engineHash: Uint8Array;
  classifiers: OnchainSignerSet;
  deliberative: OnchainSignerSet;
}

/**
 * The genesis manifest hash — `auth::genesis_manifest`:
 * sha256("cagi-genesis:5" ‖ kernel_hash(32) ‖ law_hash(32) ‖ engine_hash(32) ‖ classifiers ‖ deliberative),
 * each signer set as `quorum ‖ count ‖ count × (key(32) ‖ group)`. The deploy pins it in the program
 * (`GENESIS_MANIFEST`), so `initialize` writes that genesis or none.
 */
export function genesisManifestHash(g: GenesisFields): Promise<Uint8Array> {
  return sha256([
    new TextEncoder().encode(GENESIS_MAGIC),
    key32(g.kernelHash),
    key32(g.lawHash),
    key32(g.engineHash),
    signerSetCommitBytes(g.classifiers),
    signerSetCommitBytes(g.deliberative),
  ]);
}

/** `auth::timelock_matured`: may a scheduled upgrade (unix seconds; 0 = unscheduled) execute at `now`? */
export function upgradeMatured(scheduledAt: number, now: number): boolean {
  return scheduledAt > 0 && now >= scheduledAt + UPGRADE_TIMELOCK_SECS;
}

/** The PDA seed of a pending adoption: sha256(message). */
export function adoptionMessageHash(message: Uint8Array): Promise<Uint8Array> {
  return sha256([message]);
}

export interface RegistryState {
  kernelHash: Uint8Array;
  version: bigint;
  lawHash: Uint8Array;
  engineHash: Uint8Array;
  classifiers: OnchainSignerSet;
  deliberative: OnchainSignerSet;
  bump: number;
  genesisManifest: Uint8Array;
  /** The decision-record hash of the last executed adoption (zero at genesis). */
  decisionHash: Uint8Array;
}

/** Decode a `ContractRegistry` account. Null for anything too short or with an impossible seat count. */
export function decodeRegistry(data: Uint8Array): RegistryState | null {
  if (data.length < REGISTRY_ACCOUNT_SIZE) return null;
  let version = 0n;
  for (let i = 7; i >= 0; i--) version = (version << 8n) | BigInt(data[REGISTRY_OFFSETS.version + i]!);
  const classifiers = decodeSignerSet(data, REGISTRY_OFFSETS.classifiers);
  const deliberative = decodeSignerSet(data, REGISTRY_OFFSETS.deliberative);
  if (!classifiers || !deliberative) return null;
  return {
    kernelHash: data.slice(REGISTRY_OFFSETS.kernelHash, REGISTRY_OFFSETS.kernelHash + 32),
    version,
    lawHash: data.slice(REGISTRY_OFFSETS.lawHash, REGISTRY_OFFSETS.lawHash + 32),
    engineHash: data.slice(REGISTRY_OFFSETS.engineHash, REGISTRY_OFFSETS.engineHash + 32),
    classifiers,
    deliberative,
    bump: data[REGISTRY_OFFSETS.bump]!,
    genesisManifest: data.slice(REGISTRY_OFFSETS.genesisManifest, REGISTRY_OFFSETS.genesisManifest + 32),
    decisionHash: data.slice(REGISTRY_OFFSETS.decisionHash, REGISTRY_OFFSETS.decisionHash + 32),
  };
}

/** Distinct groups among the seats of `set` whose keys appear in `signers` — `SignerSet::distinct_groups`. */
export function groupsSigned(set: OnchainSignerSet, signers: readonly Uint8Array[]): number {
  const signed = new Set(signers.map(hexOf));
  return new Set(set.seats.filter((s) => signed.has(hexOf(s.key))).map((s) => s.group)).size;
}

/** `auth::frame_tier`: the highest tier whose quorum the signers reach (3 preferred), or null. */
export function frameTier(r: Pick<RegistryState, "classifiers" | "deliberative">, signers: readonly Uint8Array[]): 2 | 3 | null {
  if (r.deliberative.quorum >= 1 && groupsSigned(r.deliberative, signers) >= r.deliberative.quorum) return 3;
  if (r.classifiers.quorum >= 1 && groupsSigned(r.classifiers, signers) >= r.classifiers.quorum) return 2;
  return null;
}

/**
 * The fewest keys from `held` that reach `set`'s quorum: one key per group, groups in seat order. Null when the
 * held keys cannot reach it. (Extra signatures cost ~96 bytes each and buy nothing the program checks.)
 */
export function quorumSigners(set: OnchainSignerSet, held: ReadonlySet<string>): Uint8Array[] | null {
  const out: Uint8Array[] = [];
  const groups = new Set<number>();
  for (const seat of set.seats) {
    if (groups.size >= set.quorum) break;
    if (groups.has(seat.group) || !held.has(hexOf(seat.key))) continue;
    groups.add(seat.group);
    out.push(seat.key);
  }
  return set.quorum >= 1 && groups.size >= set.quorum ? out : null;
}

/**
 * Ed25519 precompile instruction data carrying N signatures over ONE shared inline message:
 * num(1) ‖ pad(1) ‖ N × offsets(14) ‖ N × (pubkey(32) ‖ signature(64)) ‖ message. The program folds every
 * entry (`auth::ed25519_signers`), so N signatures cost ~96·N + message bytes instead of N instructions.
 */
export function ed25519MultiVerifyData(entries: ReadonlyArray<{ publicKey: Uint8Array; signature: Uint8Array }>, message: Uint8Array): Uint8Array {
  const n = entries.length;
  if (n === 0 || n > 255) throw new RangeError("1..=255 signatures per precompile instruction");
  const header = 2 + 14 * n;
  const msgOff = header + n * 96;
  const out = new Uint8Array(msgOff + message.length);
  out[0] = n;
  const put16 = (at: number, v: number) => {
    out[at] = v & 0xff;
    out[at + 1] = (v >> 8) & 0xff;
  };
  entries.forEach((e, i) => {
    if (e.signature.length !== 64) throw new Error("ed25519 signatures are 64 bytes");
    const pkOff = header + i * 96;
    const base = 2 + i * 14;
    put16(base, pkOff + 32);
    put16(base + 2, 0xffff);
    put16(base + 4, pkOff);
    put16(base + 6, 0xffff);
    put16(base + 8, msgOff);
    put16(base + 10, message.length);
    put16(base + 12, 0xffff);
    out.set(key32(e.publicKey), pkOff);
    out.set(e.signature, pkOff + 32);
  });
  out.set(message, msgOff);
  return out;
}

/** `initialize` args: manifest_hash ‖ kernel_hash ‖ law_hash ‖ engine_hash ‖ classifiers ‖ deliberative. */
export async function encodeRegistryInitializeArgs(a: GenesisFields): Promise<Uint8Array> {
  return new Uint8Array([
    ...(await genesisManifestHash(a)),
    ...key32(a.kernelHash),
    ...key32(a.lawHash),
    ...key32(a.engineHash),
    ...encodeSignerSet(a.classifiers),
    ...encodeSignerSet(a.deliberative),
  ]);
}

export interface AdoptionInput {
  kind: number;
  rfcId: Uint8Array;
  /** sha256 of the RFC's decision record; the program refuses an all-zero hash. */
  decisionHash: Uint8Array;
  newLawHash?: Uint8Array;
  newEngineHash?: Uint8Array;
  newClassifiers?: OnchainSignerSet;
  newDeliberative?: OnchainSignerSet;
  program?: Uint8Array;
  buffer?: Uint8Array;
}

const ZERO32 = new Uint8Array(32);
const EMPTY_SET: OnchainSignerSet = { quorum: 0, seats: [] };

/** Borsh `AdoptionInput` (unused fields zero). */
export function encodeAdoptionInput(i: AdoptionInput): Uint8Array {
  return new Uint8Array([
    i.kind & 0xff,
    ...key32(i.rfcId),
    ...key32(i.decisionHash),
    ...key32(i.newLawHash ?? ZERO32),
    ...key32(i.newEngineHash ?? ZERO32),
    ...encodeSignerSet(i.newClassifiers ?? EMPTY_SET),
    ...encodeSignerSet(i.newDeliberative ?? EMPTY_SET),
    ...key32(i.program ?? ZERO32),
    ...key32(i.buffer ?? ZERO32),
  ]);
}

/** The payload an adoption input commits to — `payload_of` in lib.rs. */
export async function adoptionPayload(i: AdoptionInput): Promise<Uint8Array> {
  if (i.kind === ADOPT_KIND.law) return key32(i.newLawHash ?? ZERO32);
  const engine = await enginePayload(i.newEngineHash ?? ZERO32, i.newClassifiers ?? EMPTY_SET, i.newDeliberative ?? EMPTY_SET);
  if (i.kind === ADOPT_KIND.engine) return engine;
  return upgradePayload(i.program ?? ZERO32, i.buffer ?? ZERO32, engine);
}

/** The adoption message for an input against a registry's current state. */
export async function adoptionMessageFor(r: Pick<RegistryState, "version" | "lawHash" | "engineHash">, i: AdoptionInput): Promise<Uint8Array> {
  return adoptionMessage({
    kind: i.kind,
    version: r.version,
    lawHash: r.lawHash,
    engineHash: r.engineHash,
    rfcId: i.rfcId,
    decisionHash: i.decisionHash,
    payload: await adoptionPayload(i),
  });
}

/**
 * Mirror of `auth::adoption_ready` given who signed: law needs the current quorum; an engine change and a code
 * upgrade need the current AND the incoming quorum.
 */
export function adoptionReady(kind: number, current: OnchainSignerSet, incoming: OnchainSignerSet | null, signers: readonly Uint8Array[]): boolean {
  const cur = current.quorum >= 1 && groupsSigned(current, signers) >= current.quorum;
  if (kind === ADOPT_KIND.law) return cur;
  if (kind === ADOPT_KIND.engine || kind === ADOPT_KIND.upgrade)
    return cur && !!incoming && incoming.quorum >= 1 && groupsSigned(incoming, signers) >= incoming.quorum;
  return false;
}

// ─── submitting an adoption: `propose_adoption`, `approve_adoption`, `execute_adoption` ─

/** Anchor's instruction discriminator: sha256("global:<name>")[..8]. */
export function instructionDiscriminator(name: string): Uint8Array {
  return nobleSha256(new TextEncoder().encode(`global:${name}`)).slice(0, 8);
}

/** The pending adoption's PDA: `[b"adoption", sha256(message)]` (`ProposeAdoption`'s `init` seeds). */
export function adoptionPda(messageHash: Uint8Array, programId = CONTRACT_PROGRAM_ID): { address: string; bump: number } {
  return findProgramAddress([new TextEncoder().encode(ADOPTION_SEED), key32(messageHash)], programId);
}

/** `propose_adoption(message_hash, input)`: the discriminator, the message's hash, then the Borsh `AdoptionInput`. */
export function encodeProposeAdoptionArgs(messageHash: Uint8Array, input: AdoptionInput): Uint8Array {
  return concatBytes(instructionDiscriminator("propose_adoption"), key32(messageHash), encodeAdoptionInput(input));
}

/** `approve_adoption(message_hash)` and `execute_adoption(message_hash)`: the adoption, named by its message's hash. */
export function encodeAdoptionRefArgs(name: "approve_adoption" | "execute_adoption", messageHash: Uint8Array): Uint8Array {
  return concatBytes(instructionDiscriminator(name), key32(messageHash));
}

// ─── checkpoints: anchoring a transparency log's head (`contract::checkpoint`) ─

/** `[b"checkpoint", submitter]`. */
export const CHECKPOINT_SEED = "checkpoint";
/** `Checkpoint` account: disc(8) ‖ submitter(32) ‖ seq(8 LE) ‖ head(32) ‖ slot(8 LE) ‖ unix_timestamp(8 LE) ‖ bump(1). */
export const CHECKPOINT_ACCOUNT_SIZE = 8 + 32 + 8 + 32 + 8 + 8 + 1;

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Base58 (Bitcoin alphabet) — Solana's address encoding. */
export function base58Encode(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = "";
  while (n > 0n) {
    s = B58[Number(n % 58n)]! + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = "1" + s;
  }
  return s;
}

export function base58Decode(s: string): Uint8Array {
  let n = 0n;
  for (const c of s) {
    const v = B58.indexOf(c);
    if (v < 0) throw new Error(`not base58: ${c}`);
    n = n * 58n + BigInt(v);
  }
  const out: number[] = [];
  while (n > 0n) {
    out.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const c of s) {
    if (c !== "1") break;
    out.unshift(0);
  }
  return new Uint8Array(out);
}

/** Solana's `find_program_address`: the first bump (255 down) whose address is off the ed25519 curve. */
export function findProgramAddress(seeds: readonly Uint8Array[], programId: string): { address: string; bump: number } {
  const program = base58Decode(programId);
  for (let bump = 255; bump >= 0; bump--) {
    const h = nobleSha256(concatBytes(...seeds, new Uint8Array([bump]), program, new TextEncoder().encode("ProgramDerivedAddress")));
    if (!onEd25519Curve(h)) return { address: base58Encode(h), bump };
  }
  throw new Error("no viable bump");
}

/** The PDA holding `submitter`'s latest checkpoint. */
export function checkpointPda(submitter: string, programId = CONTRACT_PROGRAM_ID): { address: string; bump: number } {
  return findProgramAddress([new TextEncoder().encode(CHECKPOINT_SEED), base58Decode(submitter)], programId);
}

/** The `checkpoint(seq, head)` instruction data: sha256("global:checkpoint")[..8] ‖ seq(8 LE) ‖ head(32). */
export function encodeCheckpointArgs(seq: bigint, head: Uint8Array): Uint8Array {
  if (head.length !== 32 || head.every((b) => b === 0)) throw new Error("a checkpoint names a nonzero 32-byte head");
  return new Uint8Array([...nobleSha256(new TextEncoder().encode("global:checkpoint")).slice(0, 8), ...u64le(seq), ...head]);
}

export interface CheckpointState {
  submitter: string;
  seq: bigint;
  head: Uint8Array;
  slot: bigint;
  unixTimestamp: bigint;
  bump: number;
}

/** Decode a `Checkpoint` account. Null for anything too short. */
export function decodeCheckpoint(data: Uint8Array): CheckpointState | null {
  if (data.length < CHECKPOINT_ACCOUNT_SIZE) return null;
  const u64 = (at: number) => {
    let v = 0n;
    for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(data[at + i]!);
    return v;
  };
  return {
    submitter: base58Encode(data.slice(8, 40)),
    seq: u64(40),
    head: data.slice(48, 80),
    slot: u64(80),
    unixTimestamp: BigInt.asIntN(64, u64(88)),
    bump: data[96]!,
  };
}

/** `auth::checkpoint_refusal`: a submitter's sequence strictly increases; a head is nonzero. */
export function checkpointRefusal(last: bigint | null, seq: bigint, head: Uint8Array): "ZeroHead" | "NotIncreasing" | null {
  if (head.every((b) => b === 0)) return "ZeroHead";
  if (last !== null && seq <= last) return "NotIncreasing";
  return null;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function onEd25519Curve(bytes: Uint8Array): boolean {
  try {
    ed.ExtendedPoint.fromHex(bytes);
    return true;
  } catch {
    return false;
  }
}
