/**
 * @commandagi/2d-core/text — THE canonical typography layer.
 *
 * One `TextLayoutPlan` per block of text, produced by one engine, consumed by every backend. Browser,
 * canvas, SVG, PDF, PPTX, video and thumbnail paths may rasterize glyphs differently; they may not
 * independently decide line breaks, fallback faces or glyph placement.
 */
export * from "./types.js";
export * from "./metrics.js";
export * from "./layout.js";
export * from "./anchor.js";
export * from "./cache.js";
export * from "./joining.js";
export * from "./gsub.js";
export * from "./shape.js";
export * from "./clusters.js";
export { bidiClass, hasBidi, paragraphLevel, reorderVisual, bidi, type BidiClass } from "./bidi.js";
export { lineBreakClass, lineBreakOpportunities, type BreakOpportunity } from "./linebreak.js";
export { scriptOf, itemizeScripts, RTL_SCRIPTS, type ScriptCode } from "./script.js";
export { AFM_FACES, base14Name, base14Family, type AfmFace } from "./afm.js";

// ── real font files: the container, the outline tables, and a provider backed by them ────────────
export {
  parseSfnt,
  woffToSfnt,
  sfntFaceCount,
  tableBytes,
  tableChecksum,
  verifyChecksums,
  fontName,
  NAME_ID,
  type SfntFont,
  type SfntFlavour,
  type SfntTableRecord,
  type HeadTable,
  type HheaTable,
  type Os2Table,
  type NameRecord,
} from "./sfnt.js";
export { woff2ToSfnt, type BrotliDecode } from "./woff2.js";
export { readCmap, readLoca, GlyfOutlines, type CmapSubtable } from "./truetype.js";
export { readCff, CffOutlines } from "./cff.js";
export {
  parseFont,
  fontFileMetricsProvider,
  glyphPath,
  outlineSource,
  registerGlyphOutlines,
  unregisterGlyphOutlines,
  clearGlyphOutlines,
  glyphOutlinesFor,
  type ParsedFont,
  type ParseFontOptions,
  type FontFileProviderOptions,
  type GlyphOutlineSource,
  type KerningTable,
} from "./fontFile.js";
