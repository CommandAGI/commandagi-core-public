/** Types for zip.js, ZIP archives read and written without a dependency. */
export interface ZipEntry {
  name: string;
  method: number;
  size: number;
  read(): Promise<Uint8Array>;
  text(): Promise<string>;
}
/** A STORE archive of `files` (name → text or bytes), in name order. */
export declare function zipFiles(files: Record<string, string | Uint8Array>): Uint8Array;
export declare function crc32(bytes: Uint8Array): number;
export declare function platformInflateRaw(): ((bytes: Uint8Array) => Promise<Uint8Array>) | null;
export declare function platformDeflateRaw(): ((bytes: Uint8Array) => Promise<Uint8Array>) | null;
/** Index a ZIP archive by its central directory. */
export declare function readZip(
  input: Uint8Array | ArrayBuffer,
  options?: { inflateRaw?: ((bytes: Uint8Array) => Promise<Uint8Array>) | null },
): Map<string, ZipEntry>;
export declare function zipFilesCompressed(
  files: Record<string, string | Uint8Array>,
  options?: { deflateRaw?: ((bytes: Uint8Array) => Promise<Uint8Array>) | null },
): Promise<Uint8Array>;
