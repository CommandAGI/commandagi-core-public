/** Types for capital-publish.js: a capital faucet's publish step (docs/capital.md § how it works). */
export declare const PUBLISH_READER: string;
export interface PublishPorts {
  read(path: string): Promise<string | null>;
  put(path: string, text: string, type: string): Promise<void>;
  append(path: string, tail: string, size: number, type: string): Promise<void>;
  list(folder: string): Promise<string[]>;
}
export interface PublishCounts {
  filed: number;
  files: string[];
  appended: number;
  amounts: number;
  events: number;
  seriesRows: number;
  investors: number;
}
export declare function filedEntries(
  records: readonly Record<string, unknown>[],
  opts: { folder: string; when?: unknown },
): { path: string; kind: "rounds" | "stream"; cycle: string; entry: Record<string, unknown> }[];
export declare const DESCRIBE_PER_STEP: number;
export interface DescribeCounts {
  path: string;
  toRead: number;
  read: number;
  open: number;
  described: number;
  attached: number;
}
export declare function describeRound(opts: {
  folder: string;
  faucet: string;
  after?: string | null;
  today: string;
  read: PublishPorts["read"];
  put: PublishPorts["put"];
  list: PublishPorts["list"];
  describe(entries: Record<string, unknown>[]): Promise<Record<string, unknown>[]>;
  adapterOf(entry: Record<string, unknown>): unknown;
}): Promise<DescribeCounts | null>;
export declare const AMOUNTS_PER_STEP: number;
export declare function formDHeaders(secrets: Record<string, unknown>): Record<string, string>;
export declare function retryAmounts(opts: PublishPorts & {
  folder: string;
  home: string;
  after?: string | null;
  today: string;
  observedAt: string;
  fetchDocuments(urls: string[]): Promise<{ documents: Map<string, string>; tried: number }>;
}): Promise<{ after: string | null; asked: number; read: number; files: string[]; seriesRows: number } | null>;
export declare function publishCapital(
  records: readonly Record<string, unknown>[],
  opts: PublishPorts & { faucet: string; folder: string; home: string; when?: unknown; observedAt: string },
): Promise<PublishCounts>;
