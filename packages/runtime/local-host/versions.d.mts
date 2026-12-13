/** Types for versions.mjs: file versions and the read-modify-write of the host's own JSON files. */
export declare const versionOf: (bytes: Uint8Array | string) => string;
export declare const etagOf: (version: string) => string;
export declare const VERSION: RegExp;
export declare function versionAt(file: string): Promise<string | null>;
export declare function withFileLock<T>(file: string, fn: () => Promise<T>, options?: { signal?: AbortSignal }): Promise<T>;
export declare function updateJsonFile<T = Record<string, unknown>>(
  file: string,
  change: (value: Record<string, unknown>) => T | undefined | Promise<T | undefined>,
  options?: { mode?: number; attempts?: number },
): Promise<T>;
