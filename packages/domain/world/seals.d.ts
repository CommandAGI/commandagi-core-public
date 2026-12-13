/** Types for seals.js (sealed streams, docs/integrity.md). */
export type SealAlg = 'ed25519' | 'es256' | 'es384';
export declare const SEAL_DOMAIN: string;
export declare const ALGS: Record<SealAlg, unknown>;
export declare const MEDIA_CHUNK: number;
export declare const hex: (bytes: Uint8Array) => string;
export declare function unhex(s: string): Uint8Array;
export declare function b64u(bytes: Uint8Array): string;
export declare function unb64(s: string): Uint8Array;
export declare function sha256(x: string | Uint8Array | ArrayBuffer): Promise<Uint8Array>;
export declare function canonical(v: unknown): string;
export declare const leafHash: (data: string | Uint8Array) => Promise<Uint8Array>;
/** An erased record's marker: `{ seq, hlc?, erased: <the line's leaf hash, hex> }` (docs/integrity.md § erasing one record). */
export declare function isErased(r: unknown): r is { seq: number; hlc?: string; erased: string };
export declare function erasedLine(line: string): Promise<string>;
export declare function lineLeaf(line: string, rec: unknown): Promise<Uint8Array>;
export declare function merkleRoot(leaves: Uint8Array[]): Promise<Uint8Array>;
export declare function merklePath(m: number, leaves: Uint8Array[]): Promise<Uint8Array[]>;
export declare function verifyMerklePath(leaf: Uint8Array, m: number, n: number, path: Uint8Array[], root: Uint8Array): Promise<boolean>;
export declare const keyId: (spki: Uint8Array) => Promise<string>;
export declare function certSpki(der: Uint8Array): Uint8Array;
export declare function verifySignature(alg: SealAlg, spki: Uint8Array, sig: Uint8Array, message: string | Uint8Array): Promise<boolean>;
export declare function sealMessage(record: Record<string, unknown>): string;
export declare function validateSeal<T>(r: T): T;
/** The contract log's head a seal names: its seq and its hash (lowercase hex). */
export interface LogHead { seq: number; head: string }
export interface SealConfig {
  alg: SealAlg;
  key: string;
  spki?: Uint8Array;
  chain?: string[];
  sign: (bytes: Uint8Array) => Promise<Uint8Array>;
  counter?: number;
  prev?: string | null;
  clock?: 'gnss' | 'rtc' | 'ntp' | 'host' | 'none';
  chunk?: number;
  status?: Record<string, string | number | boolean> | (() => Record<string, string | number | boolean>);
}
export interface Sealer {
  line(line: string, seq: number): Promise<string>;
  media(file: string, offset: number, bytes: Uint8Array): Promise<void>;
  seal(o: { t: string; seq: number; block?: { chain: string; slot: number; hash: string }; log?: LogHead; src?: string }): Promise<string>;
  readonly state: { counter: number; prev: string | null };
  pendingCount(): number;
}
export declare function sealer(c: SealConfig): Sealer;
/** One key's run of seals in a stream: a key change starts the next (verifySeals). */
export interface SealChain { key: string; identity: unknown; seals: number[]; valid: boolean }
export interface SealFact { seq: number; at: number; t: string; key: string; chain: number; alg: SealAlg; counter: number; from: number; to: number; media?: unknown; block?: { chain: string; slot: number; hash: string }; log?: LogHead; clock: string; identity: unknown; line: string; hash: string; valid: boolean }
export declare function verifySeals(text: string, o?: { media?: { file: string; bytes: Uint8Array } | null; keys?: (id: string, announced: unknown) => Promise<{ spki?: Uint8Array; identity?: unknown } | null> }): Promise<{ seals: SealFact[]; chains: SealChain[]; covered: Map<number, number>; unsealed: number[]; erased: number[]; mediaSealedTo: number | null; problems: Array<{ seq?: number; line?: number; message: string }> }>;
export declare function verifySealLine(line: string, spki: Uint8Array): Promise<Record<string, unknown>>;
export declare function sealLine(o: { t: string; seq: number; hlc?: string; src?: string; alg: SealAlg; key: string; counter: number; prev?: string | null; from: number; leaves: Array<string | Uint8Array>; media?: unknown; block?: { chain: string; slot: number; hash: string } | null; log?: LogHead | null; clock?: string; status?: Record<string, string | number | boolean>; chain?: string[]; spki?: Uint8Array | string; sign: (bytes: Uint8Array) => Promise<Uint8Array> }): Promise<{ line: string; hash: string }>;
export declare function chainStands(lines: Iterable<string>): Promise<{ seq: number; prev: string | null; counter: number | null; key: string | null; keys: Record<string, string> }>;
export declare function checkSealGroup(o: {
    lines: string[];
    media?: Uint8Array | null;
    seal: string;
    after: { seq: number; prev: string | null; counter: number | null; key?: string | null; keys?: Record<string, string>; media: { file: string; bytes: number } | null };
}): Promise<{ ok: true; record: Record<string, any>; hash: string; key: string; spki: string | null } | { ok: false; reason: string }>;
