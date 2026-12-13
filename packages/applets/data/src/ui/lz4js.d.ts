// lz4js (plain JavaScript LZ4) ships no types: the one function the Arrow reader's codec calls.
declare module "lz4js" {
  /** Decompress one LZ4 frame; `maxSize` defaults to the size the frame says. */
  export function decompress(src: Uint8Array, maxSize?: number): Uint8Array;
}
