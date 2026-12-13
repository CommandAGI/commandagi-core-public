export const CONNECTOR_LIST_MAX: number;
export const PROVENANCE_FIELDS: readonly ['title', 'author', 'licence', 'source', 'credit', 'picture'];
export const ZIP_TAIL: number;

export type Fields = Partial<Record<'title' | 'author' | 'licence' | 'source' | 'credit' | 'picture', string>>;
export interface ConnectorEntry {
    path: string;
    kind: 'file' | 'dir';
    size: number;
    id?: string;
    url?: string;
    zip?: string;
    member?: string;
    fields: Fields;
}
export interface Connector {
    readonly doc: unknown;
    readonly name: string;
    readonly base: string;
    readonly rate: number;
    readonly cache: number;
    readonly hosts: Set<string>;
    readonly credential: unknown;
    readonly licences: Map<string, string>;
    readonly fields: Fields;
    readonly folders: readonly unknown[];
}
export interface Level {
    folder: any;
    vars: Record<string, string>;
    base: string;
    under: string;
    id?: string;
}
export interface ZipMember {
    name: string;
    method: number;
    size: number;
    csize: number;
    local: number;
    crc: number;
    flags: number;
}
export function parseTemplate(template: string): unknown[];
export function fill(parts: unknown[], scope: { $: unknown; bindings: Record<string, { key: unknown; value: unknown }> }, opts?: { encode?: boolean }): string | number | boolean | null;
export function readConnector(doc: unknown): Connector;
export function levelFor(connector: Connector, path: string): Level | null;
export function urlOf(connector: Connector, parts: unknown[], scope: unknown): string | null;
export function hostAllowed(connector: Connector, url: string): boolean;
export function requestsOf(connector: Connector, level: Level): { as: string; url: string; decode: string }[];
export function pagesAfter(connector: Connector, level: Level, firstUrl: string, first: unknown): string[];
export function nextPage(connector: Connector, level: Level, url: string, answer: unknown): string | null;
export function licenceOf(connector: Connector, value: unknown): string | null;
export function entriesOf(connector: Connector, level: Level, answers?: Record<string, unknown>): ConnectorEntry[];
export function placeEntries(entries: ConnectorEntry[], placed?: Map<string, string>): ConnectorEntry[];
export function hereOf(connector: Connector, level: Level, answers?: Record<string, unknown>): Fields;
export function childrenAt(entries: ConnectorEntry[], under: string): { name: string; kind: 'file' | 'dir'; size: number; entry?: ConnectorEntry }[] | null;
export function entryAt(entries: ConnectorEntry[], under: string): ConnectorEntry | null;
export function mergeFields(...layers: (Fields | null | undefined)[]): Fields;
export function zipEnd(tail: Uint8Array, size: number): { offset: number; size: number; count: number } | { zip64: number };
export function zip64End(bytes: Uint8Array): { offset: number; size: number; count: number };
export function zipMembers(cd: Uint8Array): ZipMember[];
export function zipDataStart(header: Uint8Array, member: ZipMember): number;
export function zipEntries(members: ZipMember[], zip: string, fields?: Fields): ConnectorEntry[];
