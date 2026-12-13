/** Types for bytes.js (the `bytes` stream medium; docs/worlds-and-runs.md "stream media"). */
export type Encoding =
  | { type: 'raw' }
  | { type: 'splats'; count: number; endian: 'little' }
  | { type: 'frames'; dtype: 'f64' | 'f32' | 'i32' | 'u16' | 'u8'; fields: string[]; endian: 'little'; shape?: number[]; unit?: string };
export declare const DTYPES: Readonly<Record<string, number>>;
export declare function validateEncoding<T>(enc: T): T;
export declare function frameBytes(enc: Encoding): number;
export declare const SPLAT_RECORD: number;
export declare function encodeFrames(enc: Encoding, frames: Array<number[] | Record<string, number> | { t: number; splats: Uint8Array }>, opts?: { after?: number }): Uint8Array;
export declare function decodeFrames(enc: Encoding, bytes: Uint8Array | ArrayBuffer): { fields: string[]; frames: number[][]; splats?: Uint8Array[]; bytes: number; partial: number; problems: Array<{ frame: number; message: string }> };
export declare function timingChannelOf(channel: { id: string }): { id: string; dir: 'out'; medium: 'records'; format: 'byte-ranges' };
export declare function wholeFrames(enc: Encoding, bytes: Uint8Array, opts?: { after?: number }): { ok: true; last: number } | { ok: false; message: string };
