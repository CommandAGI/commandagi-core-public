/** Types for sources.js, the catalog of source adapters (docs/sources.md). */
export interface SourceRequest {
  url: string;
  /** The URL without a key it carries, for provenance (docs/sources.md). */
  shownUrl?: string;
  headers?: Record<string, string>;
  /** GET when absent; a request with a `body` says POST. */
  method?: "GET" | "POST" | "HEAD";
  body?: string;
  /** The body without a key it carries, for provenance. */
  shownBody?: string;
  /** `bytes`: the response also has `bytes`. */
  as?: "text" | "bytes";
  /** The answer is a zip of one file: the runtime gives its contents. */
  unzip?: boolean;
  /** A 404 is the source's answer that it holds no such thing, passed to `parse` (osv). */
  missing?: boolean;
  /** A failure is this request's answer, not the read's: `parse` gets its status and no body (a banner's image). */
  optional?: boolean;
}
export interface SourceResponse {
  url: string;
  status: number;
  headers: Record<string, string>;
  text: string;
  bytes?: Uint8Array;
  /** An optional request that failed: what the refusal said, without a secret. */
  error?: string;
}
/** A record as an adapter gives it. `at` is an ISO date or an ISO time; the runtime adds provenance. */
export interface SourceRecord {
  key: string;
  class: string;
  at: string;
  title: string;
  about?: string;
  data?: unknown;
  /** docs/records.md § 3.1. A host's stream sets `flags: ["gap"]` on the first record of a series after a reconnect. */
  quality?: { flags?: string[] } & Record<string, unknown>;
  /** Term ids (docs/records.md § 5); absent: the adapter's. */
  terms?: string[];
  /** What the read paid to make this record, US dollars (docs/sources.md § perceive); the runtime sets the rest of provenance. */
  provenance?: { cost: number };
}
/** One command's output, as a session adapter's parse takes it. */
export interface SessionOutput {
  args: string[];
  code: number;
  stdout: string;
  stderr: string;
}
/** What a parse gives: records, or records with what the read could not see (source-read.js `parsedOf`). */
export type ParseResult =
  | SourceRecord[]
  | { records: SourceRecord[]; empty?: true; gap?: { state: "not_observed" | "access_denied"; reason: string }; watermark?: string };
/** A param's schema: a type (`string`, `string[]`, `number`, `boolean`; `?` makes it optional) or the strings allowed. */
export type SourceParamType = string | readonly string[];
export interface RateLimit {
  per: "1s" | "1m" | "1h" | "1d";
  max: number;
}
export interface SourceAdapter {
  id: string;
  describe: string;
  classes: string[];
  /** Fields of a service account that the reader must hold, as `<service>.<FIELD>` (`alpaca.KEY_ID`; services.js). */
  needs: string[];
  /** Fields used when held; never a reason to block. */
  optional?: string[];
  minEvery: string;
  /** How far before its first tick a script's first read starts (a duration), when the source declares no `since`. */
  start?: string;
  /** Term ids of its records: a string, or a function of the params (docs/records.md § 5). */
  terms?: string | ((params: Record<string, unknown>) => string[]);
  params: Record<string, SourceParamType>;
  /** The limits of one account of the service its reads are made with (`by`: the service), or of a word for a keyless
   *  source, and the gap its publisher asks between two requests (`every`, e.g. "3s"; pacer.js). */
  rate?: { by: string; limits?: RateLimit[]; every?: string };
  /** A polled adapter's parts; a stream adapter has `stream` instead, read on a host. */
  requests?(
    params: Record<string, unknown>,
    ctx: { secrets?: Record<string, string>; since?: string; watermark?: string; vantage?: Record<string, unknown> },
  ): SourceRequest[];
  /** Follow-up requests named by the answers so far (at most three rounds). */
  more?(
    params: Record<string, unknown>,
    responses: SourceResponse[],
    ctx: { secrets?: Record<string, string>; since?: string },
  ): SourceRequest[];
  /** Records, or `{ records, empty, gap, watermark }` (source-read.js `parsedOf`). */
  parse?(params: Record<string, unknown>, responses: SourceResponse[], ctx?: Record<string, unknown>): ParseResult | Promise<ParseResult>;
  stream?: { connection: string; maxSymbols: number };
  /** The second read of a record's page (docs/capital.md § topics' full text): `wants` the page, its `requests`, and `parse` into the record's fields. */
  detail?: {
    fields: string[];
    rate: { per: "1s" | "1m"; max: number };
    wants(data: Record<string, any>, today: string): boolean;
    requests(data: Record<string, any>, secrets?: Record<string, unknown>): SourceRequest[];
    parse(data: Record<string, any>, responses: SourceResponse[]): Record<string, unknown>;
    /** The most second reads one read makes (absent: DETAIL_READS_PER_WAKE). */
    perRead?: number;
    /** The data field that says when it was read (absent: `descriptionReadAt`). */
    readAt?: string;
    /** What a record not read is appended with (absent: it is held back, and the next read offers it again). */
    unread?(data: Record<string, any>): Record<string, unknown>;
  };
  /** The third read of a record's newest document (docs/capital.md § notice attachments): `wants` the file, at `rate`. */
  attachment?: {
    rate: { per: "1s" | "1m"; max: number };
    wants(data: Record<string, any>, today: string): boolean;
  };
  /** A mailbox adapter: reads notification mail of the thread owner's own mailbox (worker only). */
  mailbox?: {
    query(params: Record<string, unknown>, ctx: { since?: string; watermark?: string }): { from: string[] };
    parse(params: Record<string, unknown>, messages: unknown[], ctx?: Record<string, unknown>): ParseResult | Promise<ParseResult>;
  };
  /** A drive adapter: reads files of the thread owner's own Drive, by refs relative to its script's folder (worker only). */
  drive?: {
    files(params: Record<string, unknown>, ctx: { since?: string; watermark?: string }): { path: string; optional?: true }[];
    /** The parse is also given the questions of the thread's own run (`ctx.questions`). */
    questions?: true;
    /** `ctx.now` is the read's time (ISO): an adapter reads no clock. */
    parse(params: Record<string, unknown>, files: { path: string; text: string | null }[], ctx: { now: string } & Record<string, unknown>): ParseResult | Promise<ParseResult>;
  };
  /** A session adapter: a program a host runs with the account's logged-in session (host only). */
  session?: {
    tool: "signal-cli" | "tdjson" | "adb";
    /** The read takes messages off a queue: the host keeps what it read before it answers. */
    consumes?: boolean;
    commands(params: Record<string, unknown>, ctx: Record<string, unknown>): { args: string[]; stdin?: string; env?: Record<string, string> }[];
    more?(params: Record<string, unknown>, outputs: SessionOutput[], ctx: Record<string, unknown>): { args: string[]; stdin?: string; env?: Record<string, string> }[];
    parse(params: Record<string, unknown>, outputs: SessionOutput[], ctx?: Record<string, unknown>): ParseResult | Promise<ParseResult>;
  };
  /** `page`: a page adapter, read in a browser (`via` browser, vm, android-vm or phone); `pages` and `extract` in place of `requests` and `parse`. */
  reader?: "page";
  /** The pages a browser renders for `params` (pure). */
  pages?(params: Record<string, unknown>, ctx: { secrets?: Record<string, string>; since?: string }): SourcePageRequest[];
  /** Records from the rendered pages (pure: strings and regular expressions, no DOM). */
  extract?(params: Record<string, unknown>, pages: SourcePage[], ctx?: Record<string, unknown>): SourceRecord[] | Promise<SourceRecord[]>;
  /** An adapter that fetches by default and reads pages when a param asks: true makes `pages` and `extract` its read. */
  rendered?(params: Record<string, unknown>): boolean;
  /** Fetched before any page renders; `admit` keeps the pages that may be requested. The answers reach `extract` as `ctx.gate`. */
  gate?: {
    requests(params: Record<string, unknown>): SourceRequest[];
    admit(params: Record<string, unknown>, responses: SourceResponse[], pages: SourcePageRequest[]): SourcePageRequest[];
  };
}
/** A page a page adapter asks a browser to render; `waitMs` is the render time it needs (absent: the runtime's). */
export interface SourcePageRequest {
  url: string;
  waitMs?: number;
}
/** A rendered page as `extract` takes it: its HTML and when the browser read it (`at`, an ISO time). */
export interface SourcePage {
  url: string;
  status: number;
  html: string;
  at?: string;
  headers?: Record<string, string>;
}
export declare const SOURCES: Readonly<Record<string, SourceAdapter>>;
export declare function sourceById(id: string): SourceAdapter | null;
/** The problems of `params` against the adapter's schema; an empty list means they fit. */
export declare function checkParams(adapter: SourceAdapter | null, params: unknown): string[];
