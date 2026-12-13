// The types of ./catalogs.js, for the TypeScript packages that read along a search path (3d-core design-checks).
export declare const CODE: string;
export declare const CODE_EXTENSIONS: readonly string[];
export declare const codeFile: (head: string, flags?: string) => RegExp;
export declare const DESIGN_FILE: RegExp;
export declare function isDesign(file: { address?: string } | null | undefined): boolean;
export declare function simulatedOnly(file: { address?: string } | null | undefined): boolean;
export declare const WORLD_FILE: RegExp;
export declare function realWorld(w: { address?: string } | null | undefined): boolean;
export declare function isWorld(file: { address?: string; units?: unknown[] } | null | undefined): boolean;
export declare const CATALOGS: Readonly<Record<string, { dir: string; files?: string[]; ext?: string[] }>>;
export declare const catalogFile: (kind: string, name: string) => boolean;
export declare const isCodeDocument: (name: string) => boolean;
export declare const codeLanguage: (name: string) => string | null;
export declare function searchPath(folder: string | null, options?: { user?: string | null; global?: string }): string[];
export declare function catalogIn(folder: string, kind: string, io: { list: (folder: string) => Promise<{ name: string; kind?: string }[]> }): Promise<string[]>;
export declare const USER_LEVEL: "~/.commandagi/";
export declare function refSearchPath(ref: string): { near: string[]; far: string[] };
export declare function readAlongSearchPath<T>(ref: string, read: (at: string) => Promise<T | null | undefined>): Promise<{ at: string; value: T } | null>;
