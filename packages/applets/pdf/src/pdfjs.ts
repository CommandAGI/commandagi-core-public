/**
 * pdf.js, set up once for the browser and for Node. One build (pdf.js's `legacy` build, which runs in both).
 *
 * The browser runs pdf.js's parser in a Web Worker loaded from this origin (`<assets>/pdf/pdf.worker.min.mjs`, copied by
 * the app bundle), and its standard fonts, CMaps, ICC profiles and WebAssembly decoders from the same folder: no CDN. Node runs the parser on the main
 * thread (pdf.js's own "fake worker": `globalThis.pdfjsWorker`), reads fonts and CMaps from the package folder, and
 * draws with `@napi-rs/canvas` (pdf.js finds it itself).
 */
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

import { setFontBase } from "./fontfiles.ts";

export { pdfjs };
export type PdfJsDocument = pdfjs.PDFDocumentProxy;
export type PdfJsPage = pdfjs.PDFPageProxy;

const isNode = typeof process !== "undefined" && !!process.versions?.node && typeof window === "undefined";

let assets: string | null = null;
let ready: Promise<void> | null = null;

/**
 * Where the browser finds pdf.js's worker, fonts and CMaps (a URL of the folder that holds `pdf/`). The workbench's
 * bundle gives it as `process.env.NEXT_PUBLIC_EDITOR_WASM_BASE`; a page can name another.
 */
export function configurePdfAssets(base: string): void {
  assets = base.replace(/\/$/, "");
  setFontBase(base);
  ready = null;
}

function browserBase(): string {
  if (assets) return assets;
  // The bundle replaces this exact expression with the folder it copied the assets to.
  const env = (typeof process !== "undefined" ? process.env.NEXT_PUBLIC_EDITOR_WASM_BASE : undefined) as string | undefined;
  if (env) return env.replace(/\/$/, "");
  throw new Error("pdf.js has no worker: call configurePdfAssets(<the folder that holds pdf/>) first");
}

/** The folder that holds the app's `pdf/` assets (browser only): pdf.js's files, Tesseract's, the fonts. */
export const assetBase = (): string => browserBase();

/** The folder of the pdfjs-dist package (Node only). */
async function packageDir(): Promise<string> {
  const { createRequire } = await import("node:module");
  const path = await import("node:path");
  const require = createRequire(import.meta.url);
  return path.dirname(require.resolve("pdfjs-dist/package.json"));
}

/** pdf.js's worker module on Node, named in a variable so the browser bundle (which loads it as a worker) does not carry it. */
const NODE_WORKER = "pdfjs-dist/legacy/build/pdf.worker.mjs";
let nodeFonts = "";
let nodeCMaps = "";
let nodeWasm = "";
let nodeIcc = "";

async function setUp(): Promise<void> {
  if (isNode) {
    if (!(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker)
      (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = await import(NODE_WORKER);
    const dir = await packageDir();
    nodeFonts = `${dir}/standard_fonts/`;
    nodeCMaps = `${dir}/cmaps/`;
    nodeWasm = `${dir}/wasm/`;
    nodeIcc = `${dir}/iccs/`;
  } else {
    pdfjs.GlobalWorkerOptions.workerSrc = `${browserBase()}/pdf/pdf.worker.min.mjs`;
  }
}

/** The options every `getDocument` call takes here: fonts and CMaps from this installation, never fetched elsewhere. */
async function documentOptions(): Promise<Record<string, unknown>> {
  ready ??= setUp();
  await ready;
  // JPEG 2000 and JBIG2 images decode in pdf.js's WebAssembly, from this installation too.
  if (isNode) return { standardFontDataUrl: nodeFonts, cMapUrl: nodeCMaps, wasmUrl: nodeWasm, iccUrl: nodeIcc, cMapPacked: true, isEvalSupported: false, useSystemFonts: false };
  const base = browserBase();
  return { standardFontDataUrl: `${base}/pdf/standard_fonts/`, cMapUrl: `${base}/pdf/cmaps/`, wasmUrl: `${base}/pdf/wasm/`, iccUrl: `${base}/pdf/iccs/`, cMapPacked: true, isEvalSupported: false };
}

/** Thrown when a document needs a password, or the given one is wrong (`reason`). */
export class PasswordError extends Error {
  readonly reason: "needed" | "incorrect";
  constructor(reason: "needed" | "incorrect") {
    super(reason === "needed" ? "the document is protected: it needs a password to open" : "the password is not correct");
    this.name = "PasswordError";
    this.reason = reason;
  }
}

/** Open bytes with pdf.js. pdf.js takes the buffer it is given, so it gets a copy. */
export async function openPdfJs(bytes: Uint8Array, password?: string): Promise<PdfJsDocument> {
  const task = pdfjs.getDocument({ data: bytes.slice(), ...(password !== undefined ? { password } : {}), ...(await documentOptions()) });
  try {
    return await task.promise;
  } catch (e) {
    const err = e as { name?: string; code?: number };
    if (err?.name === "PasswordException") throw new PasswordError(err.code === 2 ? "incorrect" : "needed");
    throw e;
  }
}
