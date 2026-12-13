/** KiCad's standard libraries by ref (docs/eda-authoring.md § KiCad's libraries): types for kicad-refs.js. */
export type KicadKind = "footprint" | "symbol";
export type KicadLibraryKind = KicadKind | "model";

/** Where the libraries are read: a host makes one (see kicad-refs.js § source). */
export interface KicadSource {
  where(kind: KicadLibraryKind): string;
  attribution?(kind: KicadLibraryKind): Record<string, string> | undefined;
  /** The notice one library folder carries (its licensing files, its STEP models' licence headers): see kicadNotice. */
  notice?(kind: KicadLibraryKind, library: string): Promise<KicadNotice | undefined> | KicadNotice | undefined;
  find(kind: KicadKind, words: readonly string[], library: string | null): Promise<string[]>;
  read(path: string): Promise<Uint8Array | null>;
}

/** What a library folder says on top of the release's licence (docs/cad-seed.md § KiCad's libraries). */
export interface KicadNotice {
  /** Licensing files the release puts in that folder, by name. */
  files?: string[];
  /** The licence each STEP model's header states, counted. */
  stepHeaders?: Record<string, number>;
}

/** Where a result was read, and whose work it is under what terms when the source knows. */
export interface KicadItemSource {
  from: string;
  by?: string;
  licence?: string;
  text?: string;
  exception?: string;
  /** The notice of the item's own library folder, when it carries one. */
  notice?: KicadNotice;
}

export interface KicadElement {
  tsx: string;
  python: string;
  rust: string;
}

export interface KicadFootprint {
  kind: "footprint";
  ref: string;
  library: string;
  pads: string[];
  model?: { names: string; file?: string; from?: string; missing?: string; notice?: KicadNotice };
  files: Record<string, Uint8Array>;
  element: KicadElement;
  source: KicadItemSource;
}

export interface KicadSymbol {
  kind: "symbol";
  ref: string;
  library: string;
  pins: { number: string; name: string; type: string }[];
  files: Record<string, Uint8Array>;
  element: KicadElement;
  source: KicadItemSource;
}

export type KicadItem = KicadFootprint | KicadSymbol;

export interface KicadToolDeclaration {
  readonly name: string;
  readonly description: string;
  readonly properties: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly required: readonly string[];
}

export declare const KICAD_LIBRARY_ACCOUNT: string;
export declare const KICAD_LIBRARY_FOLDER: string;
export declare const KICAD_LIBRARY_ADDRESS: string;
export declare const KICAD_FOLDERS: { readonly footprint: string; readonly symbol: string; readonly model: string };
export declare const KICAD_ATTRIBUTION: { readonly by: string; readonly licence: string; readonly text: string; readonly exception: string };
export declare const KICAD_LIBRARY_TOOLS: { readonly find: KicadToolDeclaration; readonly copy: KicadToolDeclaration };

export declare function parseKicadRef(ref: unknown, what: KicadKind): { library: string; name: string };
export declare function symbolForms(text: string): Map<string, string>;
export declare function kicadModelStem(model: unknown): string | null;
export declare function queryWords(query: unknown): { library: string | null; words: string[] };
export declare function rankKicadRefs(refs: readonly string[], query: unknown, limit?: number): { items: { ref: string }[]; more: number };
/** The notice one library folder carries, from the release's provenance.json; nothing when the folder has none. */
export declare function kicadNotice(provenance: unknown, kind: KicadLibraryKind, library: string): KicadNotice | undefined;
export declare function findKicadItems(
  ask: { kind: unknown; query?: string; limit?: number },
  source: KicadSource,
): Promise<{ items: { ref: string }[]; more: number; source: KicadItemSource }>;
export declare function readKicadFootprint(ref: unknown, source: KicadSource): Promise<KicadFootprint>;
export declare function readKicadSymbol(ref: unknown, source: KicadSource, existing?: string | null): Promise<KicadSymbol>;
export declare function readKicadItem(kind: unknown, ref: unknown, source: KicadSource, existing?: string | null): Promise<KicadItem>;
export declare function planKicadCopy(
  item: KicadItem,
  current: (path: string) => Promise<Uint8Array | null> | Uint8Array | null,
): Promise<{ write: [string, Uint8Array][]; kept: string[] }>;
export declare function kicadLibraryAnswer(
  ask: { kind?: unknown; query?: string; ref?: unknown; limit?: number },
  source: KicadSource,
): Promise<Record<string, unknown>>;
