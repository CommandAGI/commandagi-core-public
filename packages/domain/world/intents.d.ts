/** Types for intents.js (what a contract may make happen, docs/integrity.md § execution). */
export type Intent =
  | { kind: 'command'; unit: string; channel: string; verb: 'arm' | 'run' | 'send' | 'stop' | 'frame'; program?: string; file?: string; record?: Record<string, unknown>; expedite?: boolean; nonce: string; notBefore?: string; deadline?: string; executor?: string }
  | { kind: 'write'; file: string; sha256: string; size: number; nonce: string; notBefore?: string; deadline?: string; executor?: string }
  | { kind: 'message'; run: string; text: string; nonce: string; notBefore?: string; deadline?: string; executor?: string };
export interface Receipt { intent: string; executor: string; outcome: 'sent' | 'written' | 'said' | 'refused' | 'failed' | 'unknown'; t: string; command?: string; reason?: string; record?: { stream: string; seq: number }; sig: string }
export declare const INTENT_KINDS: string[];
export declare const COMMAND_VERBS: string[];
export declare const OUTCOMES: string[];
export declare function validateIntent(i: unknown): Intent;
export declare const intentTarget: (i: Intent) => string;
export declare function executorProblem(i: Intent): string | null;
export declare const intentId: (i: Intent) => Promise<string>;
export declare function inWindow(i: Intent, now: number): string | null;
export declare const grantVerb: (i: Intent & { kind: 'command' }) => string;
export declare function validateReceipt(r: unknown): Receipt;
export declare function signReceipt(body: Omit<Receipt, 'executor' | 'sig'>, k: { spki: Uint8Array; sign: (b: Uint8Array) => Promise<Uint8Array> }): Promise<Receipt>;
export declare function verifyReceipt(r: Receipt, spki: Uint8Array): Promise<boolean>;
export declare function receiptRoot(receipts: Receipt[]): Promise<{ root: string; paths: string[][] }>;
export declare function verifyReceiptPath(r: Receipt, index: number, size: number, path: string[], root: string): Promise<boolean>;
export declare const commandIdHash: (agreement: string, id: string) => Promise<string>;
export declare const contractPrincipal: (registry: string) => string;
export declare const isContractPrincipal: (p: string | null | undefined) => boolean;
