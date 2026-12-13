/** Types for anchors.js (a seal's place in the contract log and on chain, docs/integrity.md). */
export interface LogEntry { seq: number; prev: string; hash: string; kind: string; subject: string; bodyDigest: string; at: number }
export interface AnchorProof {
  batch: { id?: string; root: string; size: number; index: number; path: string[] };
  log: { entries: LogEntry[] };
  checkpoint: { seq: number; head: string; status: string; tx: string | null; cluster: string | null; submitter?: string | null; at: number } | null;
}
export interface Transaction { slot: number; time: string; instructions: Array<{ program: string; data: string; accounts: string[] }> }
export interface AnchorFacts { what?: string; time?: string; tx?: string; slot?: number; checked: boolean; problems: string[] }
export declare const SEALS_ACT: string;
export declare const BEACON_ACT: string;
/** The log entries from a beacon (a block the contract logged) to the head a seal names. */
export interface BeaconProof { block: { chain: string; slot: number; hash: string }; entries: LogEntry[] }
export interface BeaconFacts { chain?: string; slot?: number; time?: string | null; checked?: boolean; via?: { seq: number }; problems: string[] }
export declare const logBodyDigest: (body: unknown) => Promise<string>;
export declare function verifyBeacon(proof: BeaconProof, log: { seq: number; head: string }, o?: { block?: ((chain: string, slot: number) => Promise<{ hash: string; time: string } | null>) | null }): Promise<BeaconFacts>;
export declare const logEntryHash: (e: Omit<LogEntry, 'hash'>) => Promise<string>;
export declare const sealLeaf: (sealHash: string) => Promise<Uint8Array>;
export declare function base58Decode(s: string): Uint8Array;
export declare function base58Encode(bytes: Uint8Array): string;
export declare function checkpointData(seq: number, headHex: string): Promise<Uint8Array>;
export declare function verifyAnchor(proof: AnchorProof, sealHash: string, o?: { transaction?: ((cluster: string | null, signature: string) => Promise<Transaction | null>) | null; registry?: string | null; submitters?: string[] }): Promise<AnchorFacts>;
export declare const CLUSTER_RPC: Readonly<Record<'devnet' | 'testnet' | 'mainnet-beta', string>>;
export declare const rpcTransaction: (o?: { rpc?: (cluster: string | null) => string | null; fetchImpl?: typeof fetch }) => (cluster: string | null, signature: string) => Promise<Transaction | null>;
