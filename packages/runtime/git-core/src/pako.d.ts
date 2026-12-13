// The part of pako's zlib port the pack indexer uses (pako ships no types). The low-level API, because
// pako's `Inflate` class reads bytes after the end of a zlib stream as a second stream, and in a pack those
// bytes are the next object.
declare module "pako/lib/zlib/zstream.js" {
  export default class ZStream {
    input: Uint8Array | null;
    next_in: number;
    avail_in: number;
    output: Uint8Array | null;
    next_out: number;
    avail_out: number;
    total_out: number;
    msg: string;
  }
}
declare module "pako" {
  export function deflate(data: Uint8Array, options?: { level?: number }): Uint8Array;
}
declare module "pako/lib/zlib/inflate.js" {
  import type ZStream from "pako/lib/zlib/zstream.js";
  export function inflateInit2(strm: ZStream, windowBits: number): number;
  export function inflate(strm: ZStream, flush: number): number;
  export function inflateEnd(strm: ZStream): number;
}
