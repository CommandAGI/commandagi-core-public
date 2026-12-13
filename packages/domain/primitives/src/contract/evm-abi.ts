/**
 * The coordination contract's EVM mirror, from TypeScript (deployments/platform/blockchain/evm): the shapes a
 * client hands `ContractMirror` and `MirrorEscrow`. The mirror verifies THE SAME bytes as the Solana registry and
 * escrow — `adoptionMessage` / `adoptionMessageFor` and `genesisManifestHash` (registry-abi.ts), `frameMessage`
 * (decision-certificate.ts) — signed by THE SAME ed25519 seat keys; nothing here is a second encoding. The golden
 * fixtures both forge and node assert are generated from these functions (evm/test/fixtures/generate.mts).
 *
 * Hub and spokes: the Solana registry is canonical; a mirror on any EVM chain follows it by applying the same
 * engine-signed adoptions, and trusts exactly the registry's attestor set. Pure.
 */
import type { OnchainSignerSet, RegistryState } from "./registry-abi";

/** `ContractMirror.SignerSet`: keys as 0x-hex bytes32, groups as numbers, in seat order. */
export interface MirrorSignerSet {
  quorum: number;
  keys: string[];
  groups: number[];
}

/** `ContractMirror.Signature`: the seat key and the signature's two halves, as bytes32. */
export interface MirrorSignature {
  key: string;
  r: string;
  s: string;
}

/** `ContractMirror.Base`: the registry state an adoption was decided against. */
export interface MirrorBase {
  version: bigint;
  lawHash: string;
  engineHash: string;
}

export const MIRROR_UPGRADE_TIMELOCK_SECS = 7 * 86_400;

const hex0x = (b: Uint8Array) => "0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export function mirrorSignerSet(s: OnchainSignerSet): MirrorSignerSet {
  return { quorum: s.quorum, keys: s.seats.map((x) => hex0x(x.key)), groups: s.seats.map((x) => x.group) };
}

/** Split a 64-byte ed25519 signature into the (r, s) words the mirror's verifier takes, raw byte order kept. */
export function mirrorSignature(publicKey: Uint8Array, signature: Uint8Array): MirrorSignature {
  if (publicKey.length !== 32 || signature.length !== 64) throw new Error("ed25519: 32-byte key, 64-byte signature");
  return { key: hex0x(publicKey), r: hex0x(signature.slice(0, 32)), s: hex0x(signature.slice(32, 64)) };
}

export function mirrorBase(r: Pick<RegistryState, "version" | "lawHash" | "engineHash">): MirrorBase {
  return { version: r.version, lawHash: hex0x(r.lawHash), engineHash: hex0x(r.engineHash) };
}
