/** Types for source-read.js, one read of a source adapter on the worker and on a host (docs/sources.md). */
import type { SourceAdapter, SourceRecord, SourceRequest } from "./sources.js";
import type { AccountMarks, AccountMove, ProviderAnswer, ServiceAccount } from "./services.js";
/** A page a page adapter asks a browser to render (`reader: "page"`). */
export interface SourcePage {
  url: string;
  /** How long the page renders before its DOM is read (ms). */
  waitMs?: number;
}
/** A page as the browser of the path rendered it. */
export interface RenderedPage {
  url: string;
  status: number;
  html: string;
}
export type Planned =
  | { kind: "requests"; requests: SourceRequest[]; pages?: true }
  | { kind: "blocked"; needs: string }
  | { kind: "failed"; status: number | null; error: string };
/** The four states of a read that saw nothing (docs/mirrors.md § 1). */
export type GapState = "confirmed_empty" | "not_observed" | "sync_failed" | "access_denied";
/** What a parse may say beside its records (docs/sources.md § what an adapter takes and gives). */
export interface Parsed {
  records: SourceRecord[];
  empty?: true;
  gap?: { state: "not_observed" | "access_denied"; reason: string };
  watermark?: string;
}
export type Read =
  | ({ kind: "records"; url: string; body?: string; fetchedAt: string } & Parsed)
  | { kind: "failed"; status: number | string | null; error: string }
  | { kind: "paced"; waitMs: number };
export declare const READER_USER_AGENT: string;
export declare const REQUEST_TIMEOUT_MS: number;
/** A cancellable timeout signal whose timer can be cleared in `finally` (avoids Cloudflare workerd DO IoContext timer leaks). */
export declare function timeoutSignal(ms: number): { signal: AbortSignal; clear: () => void };
/** Run `fn(signal)` under a cancellable timeout whose timer is always cleared in `finally`. */
export declare function withTimeout<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T>;
export declare const MORE_ROUNDS: number;
export declare const PAGE_WAIT_MAX_MS: number;
export declare const PAGE_VIAS: readonly string[];
export declare function readsPages(adapter: SourceAdapter | null | undefined, params?: Record<string, unknown>): boolean;
export declare function withoutSecrets(text: string, secrets?: Record<string, unknown>): string;
export declare function secretsOf(adapter: SourceAdapter, secrets?: Record<string, unknown>): Record<string, string>;
export declare const GAP_STATES: readonly GapState[];
export declare function kindOf(adapter: SourceAdapter | null): "poll" | "stream" | "mailbox" | "drive" | "session";
export declare function parsedOf(out: unknown): Parsed;
export declare function failedGapState(status: unknown): "access_denied" | "sync_failed";
/** The observer a source names (docs/mirrors.md § 2), as an adapter is given it. */
export type VantageContext = Record<string, unknown>;
export declare function planSource(
  adapter: SourceAdapter,
  params: Record<string, unknown>,
  ctx: { secrets?: Record<string, unknown>; since?: string; watermark?: string; vantage?: VantageContext; now?: Date | number },
): Planned;
export declare function readSource(
  adapter: SourceAdapter,
  params: Record<string, unknown>,
  requests: SourceRequest[] | SourcePage[],
  ctx: {
    fetch: typeof fetch;
    /** The browser of the path, for a page adapter: render one page. Absent: the path has no browser. */
    render?: (page: SourcePage) => Promise<RenderedPage>;
    now: () => number;
    secrets?: Record<string, unknown>;
    since?: string;
    watermark?: string;
    vantage?: VantageContext;
    /** Ask the pacer for a `more` round of n requests: null to go on, else the read's outcome. */
    pace?: (n: number) => Promise<Read | null>;
    /** Pace each request alone just before it is sent (`pace(1)`), the first ones too: the bucket counts sends. */
    paceEach?: boolean;
    /** Told a refused request's status, headers and body: what they say of the account that asked. */
    refused?: (answer: ProviderAnswer) => void;
  },
): Promise<Read>;
/** What `readWithAccount` adds to a read's outcome. */
export interface ByAccount {
  /** The id of the account that served, or that the source refused last. */
  account?: string;
  moves?: AccountMove[];
  /** When a held account is tried again (a read that was not made because every account is held). */
  retryAt?: number | null;
}
export declare function readWithAccount<T extends { kind: string }>(
  adapter: SourceAdapter,
  ctx: {
    accountsOf: (service: string) => ServiceAccount[];
    marks: AccountMarks;
    now: () => number;
    spread?: string | number;
    read: (secrets: Record<string, string>, account: ServiceAccount | null, refused: ((answer: ProviderAnswer) => void) | undefined) => Promise<T>;
    onMove?: (move: AccountMove) => void;
  },
): Promise<(T | { kind: "failed"; status: number | string | null; error: string }) & ByAccount>;
/** A mail of the account's own mailbox, as a mailbox adapter's parse takes it. */
export interface MailboxMessage {
  id: string;
  address: string;
  from: string;
  fromName: string;
  subject: string;
  /** ISO time the mailbox received it. */
  date: string;
  messageId: string | null;
  text: string;
  html: string | null;
}
export declare const MAILBOX_LIMIT: number;
export declare function readMailbox(
  adapter: SourceAdapter,
  params: Record<string, unknown>,
  ctx: {
    list: (q: { from: string[]; after: string | null; since: string | null; limit: number }) => Promise<MailboxMessage[]>;
    now: () => number;
    since?: string;
    watermark?: string;
    vantage?: VantageContext;
  },
): Promise<Read>;
export declare const DRIVE_FILES_LIMIT: number;
export declare const DRIVE_FILE_BYTES: number;
/** A file's path in its Drive from a ref relative to `folder`, or null when the ref leaves the Drive. */
export declare function drivePathOf(folder: string, ref: unknown): string | null;
/** What the runtime's reader answers for one Drive file: its text, that it is over the limit, or null (no such file). */
export type DriveFileRead = { text: string; tooLarge?: undefined } | { tooLarge: number } | null;
/** A question of the thread's own run, as a drive adapter's parse is given it (`ctx.questions`). */
export interface DriveQuestion {
  id: string;
  /** ISO: when it was asked. */
  t: string;
  /** `open`, `answered` or `withdrawn`. */
  state: string;
  waitsFor: string[];
  /** The file and the element it is about, as the question names them. */
  file: string | null;
  element: string | null;
  /** ISO: when it was answered or withdrawn. */
  closedAt: string | null;
}
export declare function readDriveFiles(
  adapter: SourceAdapter,
  params: Record<string, unknown>,
  ctx: {
    read: (path: string) => Promise<DriveFileRead>;
    questions?: () => Promise<DriveQuestion[]>;
    /** The folder of the script that declares the source, in the owner's Drive ("" for its root). */
    folder?: string;
    now: () => number;
    since?: string;
    watermark?: string;
    vantage?: VantageContext;
  },
): Promise<Read>;
export declare const SESSION_TOOLS: readonly ("signal-cli" | "tdjson" | "adb")[];
export declare function readSession(
  adapter: SourceAdapter,
  params: Record<string, unknown>,
  ctx: {
    run: (c: { tool: string; args: string[]; stdin?: string; env?: Record<string, string> }) => Promise<{ code: number; stdout: string; stderr: string; status?: number }>;
    now: () => number;
    secrets?: Record<string, unknown>;
    since?: string;
    watermark?: string;
    vantage?: VantageContext;
  },
): Promise<Read | { kind: "blocked"; needs: string }>;
