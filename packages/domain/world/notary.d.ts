/** Types for notary.js (the command notary on Solana, docs/integrity.md § execution). */
export declare const COMMAND_PROGRAM_ID: string;
export declare const REGISTRY_PROGRAM_ID: string;
export declare const ACCEPT_MAGIC: string;
export declare const RECORD_MAGIC: string;
export declare const COMMAND_MAGIC: string;
export declare const COMMAND_AUTHORITY_SIZE: number;
export declare const COMMAND_TOMBSTONE_SIZE: number;
export declare const COMMAND_STATUS: readonly string[];
export declare const CLOSE_REASONS: Record<number, 'executed' | 'expired' | 'revoked'>;
export declare const CLOSE_HOLD_SECS: { production: number; devnet: number };
export declare const discriminator: (name: string) => Promise<Uint8Array>;
export declare function onCurve(bytes: Uint8Array): boolean;
export declare function findProgramAddress(seeds: Uint8Array[], programId: string): Promise<{ address: string; bump: number }>;
export declare const commandPda: (cid: Uint8Array | string, programId?: string) => Promise<{ address: string; bump: number }>;
export declare const registryPda: (programId?: string) => Promise<{ address: string; bump: number }>;
export interface AuthorizeArgs { commandIdHash: Uint8Array | string; commandSpecHash: Uint8Array | string; authorityRefHash: Uint8Array | string; finality: number; depth: number; maxSpend: bigint; sequenceNumber: bigint; expiry: bigint; registryVersion: bigint; engineHash: Uint8Array | string; challengeWindowSecs: bigint }
export declare function authorizeCommandData(a: AuthorizeArgs): Promise<Uint8Array>;
export declare const acceptCommandData: (cid: Uint8Array | string, executor: Uint8Array | string) => Promise<Uint8Array>;
export declare const recordExecutionRootData: (cid: Uint8Array | string, root: Uint8Array | string) => Promise<Uint8Array>;
export declare const closeCommandData: (cid: Uint8Array | string) => Promise<Uint8Array>;
export declare const revokeCommandData: (cid: Uint8Array | string, registryVersion: bigint, engineHash: Uint8Array | string) => Promise<Uint8Array>;
export declare function commandMessage(a: Omit<AuthorizeArgs, 'challengeWindowSecs'>, action?: 'authorize' | 'delegate' | 'revoke'): Uint8Array;
export declare const acceptMessage: (cid: Uint8Array | string, executor: Uint8Array | string) => Uint8Array;
export declare const recordMessage: (cid: Uint8Array | string, root: Uint8Array | string) => Uint8Array;
export interface CommandAuthority { commandIdHash: string; commandSpecHash: string; authorityRefHash: string; registryVersion: bigint; engineHash: string; signersMask: number; parent: string; executor: string; maxSpend: bigint; sequenceNumber: bigint; expiry: bigint; challengeEndsAt: bigint; acceptedAt: bigint; finality: number; depth: number; status: string; bump: number; payer: string; receiptRoot: string | null; recordedAt: bigint; endedAt: bigint }
export declare function decodeCommandAuthority(data: Uint8Array | null): CommandAuthority | null;
export declare function decodeCommandTombstone(data: Uint8Array | null): Promise<{ reason: string; closedAt: bigint } | null>;
export declare const authorityLive: (a: Pick<CommandAuthority, 'status' | 'expiry'>, nowSec: number | bigint) => boolean;
export interface ChainTransaction { signature: string; slot: number; time: string; instructions: Array<{ program: string; data: Uint8Array | string; accounts: string[] }>; logs?: string[] }
export declare function authorityRefusal(o: { cid: string; intentId: string; nowSec: number; programId?: string; account: (address: string) => Promise<Uint8Array | null>; history?: ((address: string) => Promise<ChainTransaction[]>) | null }): Promise<string | null>;
export declare function ed25519Entries(data: Uint8Array, instructions?: Array<{ data: Uint8Array }>): Array<{ key: Uint8Array; signature: Uint8Array; message: Uint8Array }>;
interface At { tx: string; slot: number; time: string }
export interface CommandFacts {
  program: string;
  commandIdHash: string | null;
  authority: string | null;
  authorized: (At & { commandIdHash: string; commandSpecHash: string; authorityRefHash: string; finality: number; depth: number; maxSpend: bigint; sequenceNumber: bigint; expiry: bigint; registryVersion: bigint; engineHash: string; payer: string; seats: string[]; quorum: boolean | null }) | null;
  accepted: (At & { executor: string; signed: boolean }) | null;
  recorded: (At & { receiptRoot: string; executor: string | null; signed: boolean }) | null;
  revoked: (At & { registryVersion: bigint; engineHash: string }) | null;
  expired: At | null;
  closed: (At & { payer: string; reason: string; lamports: bigint | null; tombstone: boolean | null }) | null;
  problems: string[];
}
export declare function commandFromTransactions(txs: ChainTransaction[], o?: { programId?: string; registry?: { version: bigint; engineHash: Uint8Array; deliberative: { quorum: number; seats: Array<{ key: Uint8Array; group: number }> } } | null }): Promise<CommandFacts>;
export declare function commandFactsText(f: CommandFacts): string;
export declare const rpcHistory: (url: string, fetchImpl?: typeof fetch, limit?: number) => (address: string) => Promise<ChainTransaction[]>;
export declare const rawEd25519: (spki: Uint8Array) => Uint8Array;
export declare const rpcAccount: (url: string, fetchImpl?: typeof fetch) => (address: string) => Promise<Uint8Array | null>;
export declare const hex: (bytes: Uint8Array) => string;
