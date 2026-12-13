// Types for files.mjs (plain JS so tests/workbench/desktop.test.mjs drives it with plain Node).
export declare const FILE_LIMIT: number;
export interface ScopedEntry { id: string; path: string; name: string; kind: 'directory' | 'file' }
export declare function listScoped(root: string, relative: string): Promise<ScopedEntry[]>;
export declare function readScoped(root: string, relative: string): Promise<{ name: string; path: string; mime: string; base64: string; version: string }>;
/** `expect`: the version (SHA-256 hex) read, or null for a new file; another version is refused ("changed elsewhere"). */
export declare function writeScoped(root: string, relative: string, bytes: ArrayBuffer | ArrayBufferView, opts: { expect: string | null }): Promise<{ name: string; path: string; size: number; version: string }>;
export declare function removeScoped(root: string, relative: string, opts?: { expect?: string }): Promise<{ path: string }>;
/** Removes the folder and everything under it; the permitted root and a symlink are refused. */
export declare function removeFolderScoped(root: string, relative: string): Promise<{ path: string }>;
export declare function makeFolderScoped(root: string, relative: string): Promise<{ path: string }>;
export declare function renameScoped(root: string, from: string, to: string): Promise<{ path: string }>;
export declare function appendScoped(root: string, relative: string, bytes: ArrayBuffer | ArrayBufferView, opts?: { expectSize?: number | null }): Promise<{ name: string; path: string; size: number }>;
