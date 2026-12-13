/** Types for der.js (ASN.1 DER, docs/integrity.md). */
export interface Element { tag: number; cls: number; constructed: boolean; number: number; start: number; end: number; bytes: Uint8Array; value: Uint8Array; children?: Element[] }
export declare const TAG: Record<string, number>;
export declare function read(buf: Uint8Array, at?: number, end?: number): Element;
export declare const parse: (buf: Uint8Array | ArrayBuffer) => Element;
export declare function oid(el: Element): string;
export declare const int: (el: Element) => bigint;
export declare const text: (el: Element) => string;
export declare function time(el: Element): number;
export declare const bits: (el: Element) => Uint8Array;
export declare const ctx: (el: Element, n: number) => Element | undefined;
export declare function tlv(tag: number | number[], ...contents: Array<Uint8Array | number[]>): Uint8Array;
export declare const seq: (...c: Uint8Array[]) => Uint8Array;
export declare const set: (...c: Uint8Array[]) => Uint8Array;
export declare const utf8: (s: string) => Uint8Array;
export declare const octets: (b: Uint8Array) => Uint8Array;
export declare const bitString: (b: Uint8Array) => Uint8Array;
export declare const bool: (v: boolean) => Uint8Array;
export declare const nul: () => Uint8Array;
export declare const explicit: (n: number, ...c: Uint8Array[]) => Uint8Array;
export declare function integer(n: number | bigint): Uint8Array;
export declare function uint(bytes: Uint8Array): Uint8Array;
export declare function objectId(dotted: string): Uint8Array;
export declare function generalizedTime(ms: number): Uint8Array;
export declare function pemBlocks(pem: string, label?: string): Uint8Array[];
export declare function toPem(der: Uint8Array, label?: string): string;
