/** The `brotli` package's pure-JavaScript decoder (Google's, ported): a WOFF2 font's table stream. It ships no types. */
declare module "brotli/decompress" {
  /** The bytes `data` decompresses to; `size`, when known, is how many. */
  export default function decompress(data: Uint8Array, size?: number): Uint8Array;
}
