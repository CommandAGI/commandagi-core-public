import { extForMime } from "../../transport/embedded-image.js";
// THE DATA FILES OF A 3D DOCUMENT IN CODE (docs/formats.md § a 3D document in code: data files). A `<name>.3d.tsx`
// stays a description: a baked paint texture, a sticker image and an imported material's texture are image or data
// files beside it, `<name>.assets/paint/<body>/…` and `<name>.assets/materials/<feature>/<index>/…`, and a large
// numeric array is a `.f64` file (`@commandagi/3d-core/data-files`). The code names each one by relative path
// (`{ $file, mime, … }`). In memory an image is the data-URL (or base64) string the editor works with.
//
// `openDeclared(graph, read)` is the document a run declared, with its data files read. `writeThreeD` is an edit
// written into the code with the data files it now names; `threeDCode` is the whole file for a document.

import { isPathRef, type ReadRelative } from "@commandagi/document/package";
import { CODE_NUMBERS_MAX, dataDirOf, numbersFromFiles, numbersToFiles, readDataFiles } from "@commandagi/3d-core/data-files";
import { threeDFromGraph, threeDToGraph } from "@commandagi/3d-core/graph-body";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import type { OpGraph } from "@commandagi/document/graph";
import { bodyOfGraph, documentOfGraph, emptyThreeD, namesFile, writeBackThreeD, type ThreeDCodeFile } from "./code-source";
import type { CodeFile, WriteChoice } from "@commandagi/document/code/write-back";

// ── data-URL ⇄ bytes ───────────────────────────────────────────────────────────────────────────────
function dataUrlToBytes(dataUrl: string): { bytes: Uint8Array; mime: string } {
  const comma = dataUrl.indexOf(",");
  const header = dataUrl.slice(5, comma); // after "data:"
  const mime = header.split(";")[0] || "application/octet-stream";
  const payload = dataUrl.slice(comma + 1);
  const bin = header.split(";").includes("base64") ? atob(payload) : decodeURIComponent(payload);
  const bytes = header.split(";").includes("base64")
    ? Uint8Array.from(bin, (char) => char.charCodeAt(0))
    : new TextEncoder().encode(bin);
  return { bytes, mime };
}
function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  return `data:${mime};base64,${bytesToBase64(bytes)}`;
}
function base64ToBytes(value: string): Uint8Array {
  const bin = atob(value);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

// The parts of the doc that hold images (kept loose — this walks the ported cad-x document shape, which is
// @ts-nocheck elsewhere). In code a string field below may instead hold a `{ $file, mime, encoding? }` reference;
// in memory it is always the string.
type Slot = string | { $file: string; mime?: string; encoding?: string };
type PaintLike = {
  tex?: Slot;
  doc?: { assets?: Record<string, { data?: Slot; mime?: string }> };
};
type ImportedTextureLike =
  | { kind: "image"; data: Slot }
  | { kind: "data"; data: Slot }
  | { kind: "compressed"; mipmaps: Array<{ data: Slot }> };
type ImportedMaterialLike = { textures?: Record<string, ImportedTextureLike | undefined> };

function bodyMetaOf(doc: ThreeDDocument): Record<string, { paint?: PaintLike }> {
  return (doc as unknown as { bodyMeta?: Record<string, { paint?: PaintLike }> }).bodyMeta ?? {};
}
function materialsOf(feature: unknown): ImportedMaterialLike[] {
  return (feature as { sourceMaterials?: ImportedMaterialLike[] }).sourceMaterials ?? [];
}

/**
 * The document with every image and every large numeric array as a data file under `<stem>.assets/`, and those
 * files' bytes by the path the code names them by (relative to the code file).
 */
export function dataFiles(doc: ThreeDDocument, stem: string): { doc: ThreeDDocument; files: Record<string, Uint8Array> } {
  // Clone via JSON so the live store doc is never mutated.
  const clone: ThreeDDocument = JSON.parse(JSON.stringify(doc));
  const dir = dataDirOf(stem);
  const owned: Record<string, Uint8Array> = {};
  const place = (path: string, bytes: Uint8Array, mime: string, encoding?: string): Slot => {
    owned[`${dir}/${path}`] = bytes;
    return { $file: `${dir}/${path}`, mime, ...(encoding ? { encoding } : {}) };
  };

  for (const [bodyId, meta] of Object.entries(bodyMetaOf(clone))) {
    const paint = meta?.paint;
    if (!paint) continue;
    if (typeof paint.tex === "string" && paint.tex.startsWith("data:")) {
      const { bytes, mime } = dataUrlToBytes(paint.tex);
      paint.tex = place(`paint/${bodyId}/tex.${extForMime(mime)}`, bytes, mime);
    }
    for (const [assetId, asset] of Object.entries(paint.doc?.assets ?? {})) {
      if (typeof asset?.data === "string" && asset.data.startsWith("data:")) {
        const { bytes, mime } = dataUrlToBytes(asset.data);
        asset.data = place(`paint/${bodyId}/${assetId}.${extForMime(asset.mime ?? mime)}`, bytes, mime);
      }
    }
  }

  for (const [featureId, feature] of Object.entries(clone.features ?? {})) {
    if (!feature || feature.type !== "meshBody") continue;
    materialsOf(feature).forEach((material, materialIndex) => {
      for (const [slot, texture] of Object.entries(material?.textures ?? {})) {
        if (!texture) continue;
        const at = `materials/${featureId}/${materialIndex}`;
        if (texture.kind === "image" && typeof texture.data === "string" && texture.data.startsWith("data:")) {
          const { bytes, mime } = dataUrlToBytes(texture.data);
          texture.data = place(`${at}/${slot}.${extForMime(mime)}`, bytes, mime);
        } else if (texture.kind === "data" && typeof texture.data === "string" && texture.data) {
          texture.data = place(`${at}/${slot}.pixels`, base64ToBytes(texture.data), "application/octet-stream", "base64");
        } else if (texture.kind === "compressed") {
          texture.mipmaps.forEach((mipmap, level) => {
            if (typeof mipmap.data !== "string" || !mipmap.data) return;
            mipmap.data = place(`${at}/${slot}.${level}.mip`, base64ToBytes(mipmap.data), "application/octet-stream", "base64");
          });
        }
      }
    });
  }

  const numbers = numbersToFiles(clone, dir, CODE_NUMBERS_MAX);
  return { doc: numbers.doc, files: { ...numbers.files, ...owned } };
}

/** Restore every image reference to the data-URL / base64 string the editor works with. */
function restoreImages(doc: ThreeDDocument, files: Record<string, Uint8Array>): ThreeDDocument {
  const bytesOf = (ref: { $file: string }): Uint8Array => {
    const value = files[ref.$file];
    if (value === undefined) throw new Error(`the data file ${ref.$file} is missing`);
    return value;
  };
  const asUrl = (slot: Slot, fallbackMime: string): Slot =>
    isPathRef(slot) ? bytesToDataUrl(bytesOf(slot), slot.mime || fallbackMime) : slot;
  const asBase64 = (slot: Slot): Slot => (isPathRef(slot) ? bytesToBase64(bytesOf(slot)) : slot);

  for (const meta of Object.values(bodyMetaOf(doc))) {
    const paint = meta?.paint;
    if (!paint) continue;
    if (paint.tex !== undefined) paint.tex = asUrl(paint.tex, "image/png");
    for (const asset of Object.values(paint.doc?.assets ?? {})) {
      if (asset?.data !== undefined) asset.data = asUrl(asset.data, asset.mime || "image/png");
    }
  }
  for (const feature of Object.values(doc.features ?? {})) {
    if (!feature || feature.type !== "meshBody") continue;
    for (const material of materialsOf(feature)) {
      for (const texture of Object.values(material?.textures ?? {})) {
        if (!texture) continue;
        if (texture.kind === "image") texture.data = asUrl(texture.data, "image/png");
        else if (texture.kind === "data") texture.data = asBase64(texture.data);
        else if (texture.kind === "compressed")
          for (const mipmap of texture.mipmaps) mipmap.data = asBase64(mipmap.data);
      }
    }
  }
  return doc;
}

/**
 * The document a `.3d.tsx` declares (its run's graph), with each data file it names (`{ $file }`: a mesh's numbers,
 * an image) read through the host's relative reader. A missing data file stops the open with its name.
 */
export async function openDeclared(body: OpGraph, readSibling?: ReadRelative): Promise<ThreeDDocument> {
  if (!namesFile(body.nodes)) return documentOfGraph(body);
  const graph = bodyOfGraph(body);
  const { files, missing } = await readDataFiles(graph.nodes, readSibling);
  if (missing.length) throw new Error(`the code names data files that are missing: ${missing.join(", ")}`);
  return restoreImages(threeDFromGraph(numbersFromFiles(graph, files)), files);
}

/** An edit written into the code, with each data file it now names (path → bytes), or why it cannot be. */
export type ThreeDWrite =
  | { kind: "ok"; text: string; files: Record<string, Uint8Array> }
  | { kind: "refused"; reason: string; at?: string; choice?: WriteChoice };

const sameBytes = (a: Uint8Array | undefined, b: Uint8Array) =>
  !!a && a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The edit `before` → `after` written into `text` (`./code-source.ts` writeBackThreeD), with every changed or new
 * image and large array written as a data file the code names. Only the files whose bytes changed are returned.
 */
export function writeThreeD(text: string, graph: OpGraph, before: ThreeDDocument, after: ThreeDDocument, stem: string, file: ThreeDCodeFile = {}): ThreeDWrite {
  // An id the graph would hold twice (a parameter named like a slot, such as `environment`) is refused at the edit: the
  // file would not run.
  try {
    threeDToGraph(after);
  } catch (e) {
    return { kind: "refused", reason: (e instanceof Error ? e.message : String(e)).replace(/^3D document: /, "") };
  }
  const now = dataFiles(after, stem);
  const written = writeBackThreeD(text, graph, before, after, stem, now.doc, file);
  if (written.kind === "refused") return written;
  const was = dataFiles(before, stem).files;
  const files = Object.fromEntries(
    Object.entries(now.files).filter(([p, b]) => !sameBytes(was[p], b) && written.text.includes(JSON.stringify(p))),
  );
  return { kind: "ok", text: written.text, files };
}

/** The whole file for a document in the file's language (the first edit of an empty file), with its data files. */
export function threeDCode(doc: ThreeDDocument, stem: string, file: CodeFile = {}): ThreeDWrite {
  return writeThreeD("", { id: "", nodes: {} }, emptyThreeD(stem), doc, stem, file);
}
