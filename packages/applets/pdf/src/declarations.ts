/**
 * THE PDF EDITOR'S OPERATIONS AND TOOLS, declared once (docs/operations-and-tools.md § pdf).
 *
 * An operation (Split, Compress, Protect, Scan & OCR, Export, Header & footer, Bates numbering, Watermark, Page
 * transitions, Create a PDF, Delete layer, Merge layers) takes its parameters from a type in the engine module that
 * performs it (`SplitParams` and `CreateParams` in organize.ts, `CompressOptions` in optimize.ts, `ProtectParams` in
 * protect.ts, `RecognizeParams` in ocr.ts, `ExportParams` in export.ts, `HeaderFooterParams` and `BatesParams` in
 * pagination.ts, `WatermarkParams` in watermark.ts, `TransitionParams` in transitions.ts, `DeleteLayerParams` and
 * `MergeLayerParams` in layers.ts); `declarations.schemas.json` is generated from those types
 * (scripts/workbench/schemas.mjs). The op panel's form, the palette and the local host's agent tool read it.
 *
 * A tool (the comment tools, the stamp, the redaction mark, the form field) declares the options of its strip; each is
 * a settings.json key `pdf.tools.<tool>.<option>`.
 *
 * Pure: no React, and no engine import. The engine reaches a run through its context (`ctx.engine`), so this module
 * loads without pdf.js, Tesseract or a canvas (the bundle reads the tools' settings from it in Node).
 */
import { defineOperation, defineTool, rootSchema, type AgentSurface, type JsonSchema, type MessageTreeLike, type Operation, type Params, type SchemaDocument, type Tool } from "@commandagi/appkit-ui/operations/define";
import schemas from "./declarations.schemas.json";
import en from "../messages/en/editors.pdf.json";
import type { Pdf } from "./document.ts";
import type * as Engine from "./index.ts";
import type { CreateParams, SplitParams } from "./organize.ts";
import type { DeleteLayerParams, MergeLayerParams } from "./layers.ts";
import type { CompressOptions, CompressReport } from "./optimize.ts";
import type { Bates, BatesParams, HeaderFooter, HeaderFooterParams } from "./pagination.ts";
import type { WatermarkParams } from "./watermark.ts";
import type { TransitionParams } from "./transitions.ts";
import type { ProtectParams } from "./protect.ts";
import type { RecognizeParams } from "./ocr.ts";
import type { ExportParams } from "./export.ts";

const PARAMS = schemas as unknown as SchemaDocument;
const ROOT = "editors.pdf";

/** The engine functions the operations run. */
export type PdfEngine = Pick<typeof Engine, "splitPdf" | "splitByOf" | "compress" | "protect" | "protectionOf" | "ocr" | "parseRanges" | "exportImages" | "exportText" | "printReady" | "extractPages" | "openPdf" | "addBates" | "headerFooterOf" | "batesOf" | "batesNumber" | "createPdf" | "deleteLayer" | "mergeLayer" | "setWatermark" | "setPageTransitions" | "watermarkSpec" | "transitionSpec" | "transitionPages">;

/** What an operation needs from where it runs (the editor: its open version, its history and its folder). */
export interface PdfOperationContext {
  /** The version open now; null while nothing is open. */
  pdf: Pdf | null;
  /** The document is a PDF in code (`.pdf.tsx`): what its code cannot say is not offered. */
  isCode: boolean;
  /** The start of the names of the files an operation writes beside the document ("Brief"). */
  stem: string;
  /** 0-based page in view. */
  current: number;
  engine: PdfEngine;
  /** Change the open version as one step of the history (written into the file at once). */
  apply(label: string, change: (pdf: Pdf) => Promise<Pdf>): Promise<void>;
  /**
   * Set (null: remove) the header and footer, or the Bates numbers, of the open document, as one step of its history.
   * A `.pdf.tsx` takes it as its `<header>`, `<footer>` or `<bates>` element.
   */
  paginate: { headerFooter(spec: HeaderFooter | null): Promise<void>; bates(spec: Bates | null): Promise<void> };
  /** The open file's layers (optional content groups), as the Layers panel lists them. */
  layers: readonly { id: string; name: string }[];
  /** A file of the document's folder by its ref; null when it cannot be read. */
  readFile(ref: string): Promise<Uint8Array | null>;
  /** Write over a file of the folder. Absent where the folder cannot be written (and for a `.pdf.tsx`). */
  writeFile?(ref: string, bytes: Uint8Array, type: string): Promise<unknown>;
  /** Show a file of the folder in the editor. */
  openFile(ref: string): void;
  /** Write a new file beside the document; → its ref, or null. */
  writeNew(bytes: Uint8Array | string, name: string, type: string): Promise<string | null>;
  /** The translator of a namespace of the app's catalog, in the viewer's language. */
  createTranslator(namespace: string): (key: string, values?: Record<string, string | number>) => string;
  /** A short note of what was done. */
  notify(text: string): void;
}

export type PdfOperation = Operation<Params, PdfOperationContext, Promise<unknown>>;

/** Compress's preview: the compressed file, what it weighs, and the version it was made from. */
export interface CompressPreviewed {
  of: Pdf;
  pdf: Pdf;
  report: CompressReport;
}

const open = (ctx: PdfOperationContext): Pdf => {
  const t = ctx.createTranslator("editors.pdf.pdfApp");
  if (!ctx.pdf) throw new Error(t("empty"));
  return ctx.pdf;
};
/** 0-based pages of a 1-based range text; undefined for every page. */
const pagesOf = (ctx: PdfOperationContext, pdf: Pdf, text: string): number[] | undefined => (text.trim() ? ctx.engine.parseRanges(text, pdf.pageCount).flat() : undefined);
const onFile = (ctx: PdfOperationContext) => !!ctx.pdf && !ctx.isCode;

function op<P extends object, Q = unknown>(o: Omit<Operation<P, PdfOperationContext, Promise<unknown>, Q>, "label" | "group" | "params"> & { params: string; omit?: string[] }): PdfOperation {
  const { omit, params, ...rest } = o;
  return defineOperation({ ...rest, label: `${ROOT}.operations.${o.id}.label`, group: `${ROOT}.pdfApp.groups.tools`, params: rootSchema(PARAMS, params, { omit: omit ?? [] }) }) as unknown as PdfOperation;
}

export const PDF_OPERATIONS: readonly PdfOperation[] = [
  op<SplitParams>({
    id: "split",
    icon: "split",
    params: "SplitParams",
    when: onFile,
    run: async (p, ctx) => {
      const t = ctx.createTranslator("editors.pdf.pdfApp");
      const pdf = open(ctx);
      const parts = await ctx.engine.splitPdf(pdf, ctx.engine.splitByOf(p));
      for (const [i, part] of parts.entries()) await ctx.writeNew(part.pdf.bytes, `${ctx.stem} ${p.by === "bookmarks" ? part.name : t("split.part", { n: i + 1 })}.pdf`, "application/pdf");
      return { files: parts.length };
    },
  }),
  op<CompressOptions, CompressPreviewed>({
    id: "compress",
    icon: "compress",
    params: "CompressOptions",
    // What the person chooses is how far images go; the resampling target follows it, and fonts are always subset.
    omit: ["targetDpi", "keepFonts"],
    when: onFile,
    preview: async (p, ctx) => {
      const of = open(ctx);
      return { of, ...(await ctx.engine.compress(of, compressOptions(p))) };
    },
    // The panel's preview already is the compressed file: Apply writes it. It is used only for the version it was
    // made from; any other call (an agent's, a version changed meanwhile) compresses here.
    run: async (p, ctx, previewed) => {
      const t = ctx.createTranslator("editors.pdf.pdfApp");
      let size = 0;
      let report: unknown;
      await ctx.apply("Compress", async (pdf) => {
        const made = previewed?.of === pdf ? previewed : await ctx.engine.compress(pdf, compressOptions(p));
        size = made.pdf.bytes.length;
        report = made.report;
        return made.pdf;
      });
      ctx.notify(t("compress.done", { size: bytesText(size) }));
      return { size, report };
    },
  }),
  op<ProtectParams>({
    id: "protect",
    icon: "protect",
    params: "ProtectParams",
    when: onFile,
    run: async (p, ctx) => {
      const t = ctx.createTranslator("editors.pdf.pdfApp");
      if (!p.openPassword && !p.permissionsPassword) throw new Error(t("protect.needPassword"));
      await ctx.apply("Protect", (pdf) => ctx.engine.protect(pdf, ctx.engine.protectionOf(p)));
      ctx.notify(t("protect.done"));
      return {};
    },
  }),
  op<RecognizeParams>({
    id: "ocr",
    icon: "ocr",
    params: "RecognizeParams",
    when: onFile,
    run: async (p, ctx) => {
      const t = ctx.createTranslator("editors.pdf.pdfApp");
      const pdf = open(ctx);
      const pages = pagesOf(ctx, pdf, p.pages);
      let done: { page: number; words: unknown[]; confidence: number; skipped?: boolean }[] = [];
      await ctx.apply("Recognize text", async (v) => {
        const r = await ctx.engine.ocr(v, { ...(pages ? { pages } : {}), skipPagesWithText: p.skipPagesWithText });
        done = r.pages.filter((x) => !x.skipped);
        return r.pdf;
      });
      ctx.notify(done.length ? t("ocr.done", { pages: done.length, words: done.reduce((n, x) => n + x.words.length, 0) }) : t("ocr.nothing"));
      // Each recognized page, from 1, with how sure the recognizer was (0 to 100).
      return { pages: done.length, recognized: done.map((x) => ({ page: x.page + 1, words: x.words.length, confidence: Math.round(x.confidence) })) };
    },
  }),
  op<ExportParams>({
    id: "export",
    icon: "export",
    params: "ExportParams",
    when: (ctx) => !!ctx.pdf,
    run: async (p, ctx) => {
      const t = ctx.createTranslator("editors.pdf.pdfApp");
      const pdf = open(ctx);
      const pages = pagesOf(ctx, pdf, p.pages);
      const written: string[] = [];
      const keep = (ref: string | null) => void (ref && written.push(ref));
      if (p.format === "png" || p.format === "jpeg") {
        for (const im of await ctx.engine.exportImages(pdf, { ...(pages ? { pages } : {}), format: p.format, dpi: p.dpi ?? 150 }))
          keep(await ctx.writeNew(im.bytes, `${ctx.stem} ${t("export.pageName", { n: im.page + 1 })}.${p.format === "png" ? "png" : "jpg"}`, `image/${p.format}`));
      } else if (p.format === "text") keep(await ctx.writeNew(await ctx.engine.exportText(pdf, pages ? { pages } : {}), `${ctx.stem}.txt`, "text/plain"));
      else {
        const base = p.format === "print" ? await ctx.engine.printReady(pdf) : pdf;
        const out = pages ? await ctx.engine.extractPages(base, pages) : base;
        keep(await ctx.writeNew(out.bytes, p.format === "print" ? `${ctx.stem} ${t("export.printName")}.pdf` : `${ctx.stem}.pdf`, "application/pdf"));
      }
      if (written.length > 1) ctx.notify(t("export.wrote", { count: written.length }));
      return { written };
    },
  }),
  // Its panel opens on what the file holds (the editor gives them as the panel's values), so Apply adds or updates.
  op<HeaderFooterParams>({
    id: "headerFooter",
    icon: "headerFooter",
    params: "HeaderFooterParams",
    when: (ctx) => !!ctx.pdf,
    run: async (p, ctx) => {
      const t = ctx.createTranslator("editors.pdf.pdfApp");
      const spec = ctx.engine.headerFooterOf(p, `${ctx.stem}.pdf`);
      if (!spec) throw new Error(t("hf.needText"));
      await ctx.paginate.headerFooter(spec);
      return {};
    },
  }),
  op<BatesParams>({
    id: "bates",
    icon: "bates",
    params: "BatesParams",
    when: (ctx) => !!ctx.pdf,
    run: async (p, ctx) => {
      const t = ctx.createTranslator("editors.pdf.pdfApp");
      const pdf = open(ctx);
      const files = p.files ?? [];
      if (files.length && !ctx.writeFile) throw new Error(t("bates.noFiles"));
      const spec = ctx.engine.batesOf(p);
      await ctx.paginate.bates(spec);
      let next = p.start + pdf.pageCount;
      // The files after this one: each written in its place, numbered on from here.
      for (const ref of files) {
        const bytes = await ctx.readFile(ref);
        if (!bytes) throw new Error(t("missing", { name: ref }));
        const other = await ctx.engine.openPdf(bytes);
        const r = await ctx.engine.addBates(other, { ...spec, start: next });
        await ctx.writeFile!(ref, r.pdf.bytes, "application/pdf");
        next = r.next;
        void other.close();
      }
      if (files.length) ctx.notify(t("bates.written", { count: files.length + 1, first: ctx.engine.batesNumber(spec, p.start), last: ctx.engine.batesNumber(spec, next - 1) }));
      return { next };
    },
  }),
  op<WatermarkParams>({
    id: "watermark",
    icon: "stamp",
    params: "WatermarkParams",
    when: onFile,
    run: async (p, ctx) => {
      const t = ctx.createTranslator("editors.pdf.pdfApp");
      const ref = p.image?.trim();
      const bytes = ref ? await ctx.readFile(ref) : null;
      if (ref && !bytes) throw new Error(t("missing", { name: ref }));
      await ctx.apply("Watermark", (pdf) => ctx.engine.setWatermark(pdf, ctx.engine.watermarkSpec(p, bytes)));
      ctx.notify(t("watermark.done"));
      return {};
    },
  }),
  op<TransitionParams>({
    id: "transitions",
    icon: "single",
    params: "TransitionParams",
    when: onFile,
    run: async (p, ctx) => {
      const pdf = open(ctx);
      const pages = ctx.engine.transitionPages(p.pages, pdf.pageCount);
      await ctx.apply("Page transitions", (v) => ctx.engine.setPageTransitions(v, pages, ctx.engine.transitionSpec(p)));
      return {};
    },
  }),
  // It needs no open document: the new file is written into the folder and shown.
  op<CreateParams>({
    id: "create",
    icon: "create",
    params: "CreateParams",
    run: async (p, ctx) => {
      const t = ctx.createTranslator("editors.pdf.pdfApp");
      const images: { name: string; bytes: Uint8Array }[] = [];
      if (p.from === "images") {
        if (!p.images?.length) throw new Error(t("create.needImages"));
        for (const ref of p.images) {
          const bytes = await ctx.readFile(ref);
          if (!bytes) throw new Error(t("missing", { name: ref }));
          images.push({ name: ref, bytes });
        }
      }
      const name = p.name.trim() || `${t("create.untitled")}.pdf`;
      const ref = await ctx.writeNew(await ctx.engine.createPdf(p, images), /\.pdf$/i.test(name) ? name : `${name}.pdf`, "application/pdf");
      if (ref) ctx.openFile(ref);
      return { ref };
    },
  }),
  op<DeleteLayerParams>({
    id: "deleteLayer",
    icon: "trash",
    params: "DeleteLayerParams",
    when: (ctx) => onFile(ctx) && ctx.layers.length > 0,
    run: async (p, ctx) => {
      await ctx.apply("Delete layer", (pdf) => ctx.engine.deleteLayer(pdf, p.layer, p.content));
      return {};
    },
  }),
  op<MergeLayerParams>({
    id: "mergeLayer",
    icon: "combine",
    params: "MergeLayerParams",
    when: (ctx) => onFile(ctx) && ctx.layers.length > 1,
    run: async (p, ctx) => {
      await ctx.apply("Merge layers", (pdf) => ctx.engine.mergeLayer(pdf, p.layer, p.into));
      return {};
    },
  }),
];

export const pdfOperation = (id: string): PdfOperation | undefined => PDF_OPERATIONS.find((o) => o.id === id);

/** The engine's options of Compress's parameters: images are resampled a little under the bound they passed. */
export const compressOptions = (p: CompressOptions): CompressOptions => ({ ...p, targetDpi: Math.min(p.maxDpi ?? 150, Math.round((p.maxDpi ?? 150) * 0.96)) });

/** "1.2 MB". */
export function bytesText(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * How an agent runs these: `pdf_<id> { path, password?, …its params }` on the local host (`host-tools.ts`). The engine
 * (pdf.js, Tesseract, a canvas) runs on this computer's host and not in the api Worker, so the platform's catalog has
 * no PDF tools (`DECLARED.where`).
 */
export const PDF_AGENT: AgentSurface = pdfAgent(true);
/** Create a PDF needs no open document: `pdf_create { …its params }` writes the new file into the call's folder. */
export const PDF_FOLDER_AGENT: AgentSurface = pdfAgent(false);
/** The operations that need no open document. */
export const PDF_FOLDER_OPERATION_IDS: ReadonlySet<string> = new Set(["create"]);

function pdfAgent(onFile: boolean): AgentSurface {
  return {
    prefix: "pdf",
    root: ROOT,
    messages: en as unknown as MessageTreeLike,
    target: onFile
      ? {
          properties: {
            path: { type: "string", description: "A PDF: an address, an absolute path, or a path relative to the folder" },
            password: { type: "string", description: "The password that opens a protected PDF (used for this call only)" },
          },
          required: ["path"],
        }
      : { properties: {} },
  };
}

// ── tools ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A comment's colour: one of the swatches (ui/app.ts SWATCHES). */
export const SWATCH_IDS = ["yellow", "green", "blue", "pink", "red", "black"] as const;
export type SwatchId = (typeof SWATCH_IDS)[number];

const SWATCH: JsonSchema = { type: "string", enum: SWATCH_IDS };
const color = (d: SwatchId): JsonSchema => ({ $ref: "#/$defs/Swatch", default: d, "x-widget": "segmented" });
const opacity: JsonSchema = { type: "number", minimum: 0.1, maximum: 1, "x-unit": "%", "x-step": 0.1, default: 1 };
const width: JsonSchema = { type: "number", minimum: 0.5, maximum: 12, "x-unit": "pt", "x-step": 0.5, default: 2 };

function tool(id: string, properties: Record<string, JsonSchema>, defs?: Record<string, JsonSchema>): Tool {
  return defineTool({ app: "pdf", id, label: `${ROOT}.tools.${id}.label`, options: { type: "object", properties, ...(defs ? { $defs: defs } : {}) } });
}
const comment = (id: string, c: SwatchId, own: Record<string, JsonSchema> = {}) => tool(id, { color: color(c), ...own, opacity }, { Swatch: SWATCH });

/** The comment tools of the rail: colour, opacity, and a stroke's width or a text box's size. */
export const COMMENT_TOOLS = [
  comment("note", "yellow"),
  comment("textbox", "black", { size: { type: "number", minimum: 6, maximum: 72, "x-unit": "pt", default: 12 } }),
  comment("highlight", "yellow"),
  comment("underline", "green"),
  comment("strikeout", "red"),
  comment("squiggly", "red"),
  comment("draw", "red", { width }),
  comment("rectangle", "red", { width }),
  comment("ellipse", "red", { width }),
  comment("line", "red", { width }),
  comment("arrow", "red", { width }),
] as const;

export const STAMP_TOOL = tool(
  "stamp",
  {
    stamp: { $ref: "#/$defs/StampName", default: "Approved", "x-widget": "select" },
    // A stamp of its own words, in place of the named one.
    label: { type: "string", default: "" },
  },
  { StampName: { type: "string", enum: ["Approved", "Draft", "Final", "Confidential", "NotApproved", "ForComment", "AsIs", "Expired", "Experimental", "Departmental", "ForPublicRelease", "NotForPublicRelease", "Sold", "TopSecret"] } },
);

/** How a redacted area looks once its content is removed. */
export const REDACT_TOOL = tool("redact", { fill: { type: "string", "x-widget": "color", default: "#000000" }, overlay: { type: "string", default: "" } });

export const FIELD_TOOL = tool("field", {
  kind: { type: "string", enum: ["text", "checkbox", "radio", "dropdown", "list", "signature"], default: "text", "x-widget": "segmented" },
  required: { type: "boolean", default: false },
});

export const PDF_TOOLS: readonly Tool[] = [...COMMENT_TOOLS, STAMP_TOOL, REDACT_TOOL, FIELD_TOOL];
export const pdfTool = (id: string): Tool | undefined => PDF_TOOLS.find((x) => x.id === id);

/**
 * What this app declares (the bundle's tool settings, check-operations). `where: "host"`: its operations' tools are the
 * local host's only.
 */
export const DECLARED = [
  { operations: PDF_OPERATIONS.filter((o) => !PDF_FOLDER_OPERATION_IDS.has(o.id)), tools: PDF_TOOLS, agent: PDF_AGENT, where: "host" as const },
  { operations: PDF_OPERATIONS.filter((o) => PDF_FOLDER_OPERATION_IDS.has(o.id)), tools: [], agent: PDF_FOLDER_AGENT, where: "host" as const },
];
