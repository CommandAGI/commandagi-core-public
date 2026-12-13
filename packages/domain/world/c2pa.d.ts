/** Types for c2pa.js (Content Credentials, docs/integrity.md § C2PA). */
import type { TrustStore, IdentityFacts } from './certs.js';
export interface C2paTrust { store: TrustStore; allowed: Set<string>; tsaStore: TrustStore | null }
/** What a BMFF hard binding covered: the whole-file hash, and the Merkle trees (per 'mdat' block or per fragment). */
export interface BmffBindingFacts { label: string; version: number; hash: boolean; merkle: { trees: number; leaves: number; fragments: number } | null }
export interface C2paFacts { present: boolean; manifest?: string; alg?: string; signature?: boolean; bound?: boolean; binding?: BmffBindingFacts | null; assertions?: string[]; actions?: string[]; generator?: string | null; signer?: Record<string, string>; issuer?: Record<string, string>; signedAt?: string | null; time?: string; trusted?: boolean; identity?: IdentityFacts; ingredients?: number; manifests?: number; valid?: boolean; problems: string[] }
export declare function findManifestStore(asset: Uint8Array): { bytes: Uint8Array; ranges: Array<{ start: number; length: number }> } | null;
/**
 * `fragments`: for fragmented MP4 split into files, `asset` is the init segment and these are fragment files (each
 * with its C2PA merkle box) in playback order; each is checked as one leaf of its Merkle tree, and a jump in leaf
 * location is reported. A flat fragmented file needs none: its fragments are in it.
 */
export declare function verifyC2pa(asset: Uint8Array, o?: { store?: TrustStore | null; allowed?: Set<string>; tsaStore?: TrustStore | null; at?: number; fragments?: Uint8Array[] }): Promise<C2paFacts>;
export declare function c2paTrust(o: { anchors?: string[]; interim?: string; allowed?: string; tsa?: string }): C2paTrust;
