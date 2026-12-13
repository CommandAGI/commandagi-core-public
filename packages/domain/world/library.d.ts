/** The library (docs/regions.md § the library): types for library.js. */
export declare const LIBRARY_SETTING: 'library.folders';
export declare const LIBRARY_DRAG_TYPE: 'application/x-commandagi-address';
export declare const LIBRARY_DEVICE_TYPE: 'application/x-commandagi-device';
export declare function libraryFolders(value: Record<string, boolean> | null | undefined, shared?: readonly string[]): string[];
export declare function sharedAssetFolders(shared: readonly string[] | null | undefined): string[];
export declare function setFolder(own: Record<string, boolean> | null | undefined, folder: string, on: boolean, broader?: boolean): Record<string, boolean>;
export declare const endings: (list: readonly string[] | null | undefined) => string[];
export declare function takes(accepts: readonly string[], name: string): boolean;
export declare function pictureOf(file: string): string | null;
export declare function libraryPartName(file: string): string;
export declare const DEVICE_SHELVES: string[];
export declare function deviceShelf(def: unknown): string;
