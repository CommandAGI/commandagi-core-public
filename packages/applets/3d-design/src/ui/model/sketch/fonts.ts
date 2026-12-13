/**
 * THE TYPEFACES A SKETCH'S TEXT IS DRAWN IN: open-licence TrueType files this package ships (`fonts/`, each with its
 * licence beside it and named in `fonts/README.md`), never fetched from a CDN.
 *
 *   in the page   `<app base>/3d-design/fonts/<id>.ttf` (the bundle copies `fonts/` there: `packages/appkit/workbench/apps.json`;
 *                 the base is the bundle's `NEXT_PUBLIC_EDITOR_WASM_BASE`, the page's `__COMMANDAGI_WASM_BASE`)
 *   in Node       read from this package's `fonts/` folder (tests, an agent's operation on a document)
 *
 * Parsed by `@commandagi/2d-core/text` (`parseFont`, which reads TrueType `glyf` and CFF; a WOFF or WOFF2 is unpacked first by
 * `woffToSfnt`), once per face.
 *
 * A person's own face is a font file in the design's folder (`.ttf`, `.otf`, `.woff`, `.woff2`), named by a text's `font` as a ref
 * from the document's folder ("Stencil.woff"), read through the host (the store's `readRef`) and drawn by the same
 * parser. The file keeps a text's outlines (`contours`), so the face is read only to make or change one.
 */
// The decoder's types, for every program that compiles this file (another package's typecheck includes it too).
/// <reference path="./brotli.d.ts" />
import { parseFont, woffToSfnt, type ParsedFont } from "@commandagi/2d-core/text";
import brotliDecompress from "brotli/decompress";

export interface SketchFont {
  /** The face's id: its file is `fonts/<id>.ttf`, and a sketch's text names it. */
  id: string;
  /** Its name as a person reads it. */
  name: string;
  /** Its licence, in a word or two (the text is `fonts/<id>.LICENSE`). */
  license: string;
}

/** The faces, the first the default. */
export const SKETCH_FONTS: readonly SketchFont[] = [
  { id: "liberation-sans", name: "Liberation Sans", license: "SIL OFL 1.1" },
  { id: "noto-serif", name: "Noto Serif", license: "SIL OFL 1.1" },
  { id: "noto-sans-mono", name: "Noto Sans Mono", license: "SIL OFL 1.1" },
];

export const DEFAULT_SKETCH_FONT = SKETCH_FONTS[0]!.id;

function known(id: string): SketchFont {
  const font = SKETCH_FONTS.find((f) => f.id === id);
  if (!font) throw new Error(`no typeface "${id}": the sketch's typefaces are ${SKETCH_FONTS.map((f) => f.id).join(", ")}, or a font file (${FONT_FILE_ENDINGS.join(", ")}) in the design's folder`);
  return font;
}

const isNode =
  typeof process !== "undefined" && !!process.versions?.node && typeof window === "undefined" && !("WorkerGlobalScope" in globalThis);

/** The folder that holds the app's runtime files in the page: the bundle replaces this exact expression. */
function browserBase(): string {
  const env = (typeof process !== "undefined" ? process.env.NEXT_PUBLIC_EDITOR_WASM_BASE : undefined) as string | undefined;
  const base = env ?? (globalThis as { __COMMANDAGI_WASM_BASE?: string }).__COMMANDAGI_WASM_BASE ?? "";
  return base.replace(/\/$/, "");
}

/** Where the page fetches a face. */
export function sketchFontUrl(id: string): string {
  return `${browserBase()}/3d-design/fonts/${known(id).id}.ttf`;
}

async function bytesOf(id: string): Promise<Uint8Array> {
  if (isNode) {
    const fs = await import("node:fs/promises");
    return new Uint8Array(await fs.readFile(new URL(`../../../../fonts/${id}.ttf`, import.meta.url)));
  }
  const url = sketchFontUrl(id);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`the typeface ${id} did not load from ${url}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

const cache = new Map<string, Promise<ParsedFont>>();

/** The endings of a font file a text may name. */
export const FONT_FILE_ENDINGS = [".ttf", ".otf", ".woff", ".woff2"] as const;

/** Whether a text's `font` names a font file (a ref from the document's folder) rather than a bundled face. */
export function isFontFile(font: string): boolean {
  const lower = font.toLowerCase();
  return FONT_FILE_ENDINGS.some((e) => lower.endsWith(e));
}

/** Reads a ref from the open document's folder (the host's door); null when there is no such file. */
export type FontReader = (ref: string) => Promise<Uint8Array | null>;

/** A font file's bytes parsed as its face (a WOFF inflated first). Throws naming the file when it is no font. */
export async function parseFontFile(name: string, bytes: Uint8Array): Promise<ParsedFont> {
  try {
    // A WOFF2's tables are one Brotli stream: the `brotli` package's pure decoder reads it in the page, a worker and Node.
    return parseFont(await woffToSfnt(bytes, { brotli: (data, size) => brotliDecompress(data, size) }));
  } catch (err) {
    throw new Error(`${name} is not a font this sketch can draw: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** A reader's faces, each by its ref: a ref names a file in that reader's folder only. */
const fileCache = new WeakMap<FontReader, Map<string, Promise<ParsedFont>>>();

/**
 * A face, parsed; one load per face (a failed one is asked again next time). A bundled face by its id; a font file by
 * its ref, read by `read` (the document's folder), which a font file needs.
 */
export function loadSketchFont(id: string = DEFAULT_SKETCH_FONT, read?: FontReader): Promise<ParsedFont> {
  if (isFontFile(id)) {
    if (!read) return Promise.reject(new Error(`the typeface ${id} is a file, and nothing here reads the design's folder`));
    let faces = fileCache.get(read);
    if (!faces) fileCache.set(read, (faces = new Map()));
    let font = faces.get(id);
    if (!font) {
      font = read(id).then((bytes) => {
        if (!bytes) throw new Error(`the typeface ${id} is not in the design's folder`);
        return parseFontFile(id, bytes);
      });
      font.catch(() => faces!.delete(id));
      faces.set(id, font);
    }
    return font;
  }
  try {
    known(id);
  } catch (err) {
    return Promise.reject(err);
  }
  let font = cache.get(id);
  if (!font) {
    font = bytesOf(id).then((bytes) => parseFont(bytes));
    font.catch(() => cache.delete(id));
    cache.set(id, font);
  }
  return font;
}
