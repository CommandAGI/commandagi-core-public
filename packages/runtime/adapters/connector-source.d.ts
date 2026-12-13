export const CONNECTOR_AGENT: string;
export const ANSWER_MAX: number;
export function contentTypeOf(name: string): string;
export function publicHttps(url: URL): boolean;

export interface ConnectorFields {
    title?: string;
    author?: string;
    licence?: string;
    source?: string;
    credit?: string;
}
export interface ConnectorListEntry {
    name: string;
    kind: 'file' | 'directory';
    size: number;
    /** The entry's own title, when its source names it (not one inherited from its folder). */
    title?: string;
    fields: ConnectorFields;
}
export interface ConnectorRead {
    body: Uint8Array | ReadableStream<Uint8Array>;
    size: number;
    offset: number;
    length: number;
    contentType: string;
    etag: string;
}
export interface ConnectorCache {
    get(key: string): Promise<string | null>;
    put(key: string, value: string, ttlSeconds: number): Promise<void>;
}
export interface ConnectorSourceOptions {
    id?: string;
    fetch?: (url: string, init: RequestInit) => Promise<Response>;
    cache?: ConnectorCache | null;
    credential?: (c: { service: string; field: string }) => Promise<string | null>;
    allowsRedirect?: (url: URL) => boolean;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    maxAnswer?: number;
}
export interface ConnectorSourceOf {
    connector: { name: string; base: string; rate: number; cache: number; fields: ConnectorFields };
    list(path: string): Promise<ConnectorListEntry[]>;
    stat(path: string): Promise<ConnectorListEntry | null>;
    read(path: string, opts?: { offset?: number; length?: number }): Promise<ConnectorRead>;
    provenance(path: string): Promise<ConnectorFields>;
}
export function createConnectorSource(doc: unknown, opts?: ConnectorSourceOptions): ConnectorSourceOf;
