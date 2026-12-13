/**
 * What the PDF app's screens share: what the open version holds (read once per version), the tools and task modes,
 * and the context a mode's screen is given.
 */
import { useEffect, useState } from "react";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import type { AnnotationInfo, Attachment, Bookmark, FieldInfo, Layer, Metadata, PageInfo, Pdf, Rect, Rgb, SignatureInfo } from "../document.ts";
import { rightsOf, type Rights } from "../protect.ts";
import type { PdfDocumentState } from "./usePdfDocument.ts";
import type { Edits } from "./edits.ts";

/** Class names, the falsy ones left out. */
export const cn = (...xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(" ");

/** The app's few control looks: a pill button, the one primary action, a field. */
export const pill = "border-line text-text hover:bg-panel-3 inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] disabled:opacity-40 disabled:pointer-events-none";
export const primary = "bg-accent border-transparent text-[color:var(--accent-on)] hover:bg-accent hover:opacity-90";
/** A field is the right dock's box (docs/regions.md § property rows): a hairline, 2px corners, 24px high. */
export const field = "border-line hover:border-line-strong focus:border-accent text-text placeholder:text-muted h-6 w-full min-w-0 rounded-sm border bg-transparent px-1.5 text-[11.5px] outline-none";
export const iconButton = "text-muted hover:text-text grid h-6 w-6 shrink-0 place-items-center rounded-sm disabled:opacity-30";

export type Translate = (key: string, values?: Record<string, string | number>) => string;

export interface Info {
  pages: PageInfo[];
  annotations: AnnotationInfo[];
  fields: FieldInfo[];
  outline: Bookmark[];
  attachments: Attachment[];
  layers: Layer[];
  metadata: Metadata | null;
  /** The file's own page labels, or null. */
  labels: string[] | null;
  signatures: SignatureInfo[];
  rights: Rights | null;
}

const EMPTY: Info = { pages: [], annotations: [], fields: [], outline: [], attachments: [], layers: [], metadata: null, labels: null, signatures: [], rights: null };

/** What a version holds, read when the version changes (the last read wins). */
export function usePdfInfo(pdf: Pdf | null): Info {
  const [info, setInfo] = useState<Info>(EMPTY);
  useEffect(() => {
    if (!pdf) return setInfo(EMPTY);
    let alive = true;
    const safe = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback);
    void Promise.all([
      safe(pdf.pages(), [] as PageInfo[]),
      safe(pdf.annotations(), [] as AnnotationInfo[]),
      safe(pdf.fields(), [] as FieldInfo[]),
      safe(pdf.outline(), [] as Bookmark[]),
      safe(pdf.attachments(), [] as Attachment[]),
      safe(pdf.layers(), [] as Layer[]),
      safe(pdf.metadata(), null),
      safe(pdf.pageLabels(), null),
      safe(pdf.signatures(), [] as SignatureInfo[]),
      safe(rightsOf(pdf), null),
    ]).then(([pages, annotations, fields, outline, attachments, layers, metadata, labels, signatures, rights]) => {
      if (alive) setInfo({ pages, annotations, fields, outline, attachments, layers, metadata, labels, signatures, rights });
    });
    return () => {
      alive = false;
    };
  }, [pdf]);
  return info;
}

/** The pointer tools of the rail (and the ones a task mode puts in the hand). */
export type Tool =
  | "select"
  | "hand"
  | "note"
  | "textbox"
  | "highlight"
  | "underline"
  | "strikeout"
  | "squiggly"
  | "draw"
  | "rectangle"
  | "ellipse"
  | "line"
  | "arrow"
  | "sign"
  | "stamp"
  | "redact"
  | "field"
  | "certbox";

export const MARKUP_TOOLS = ["highlight", "underline", "strikeout", "squiggly"] as const;
export type MarkupTool = (typeof MARKUP_TOOLS)[number];
export const isMarkup = (t: Tool): t is MarkupTool => (MARKUP_TOOLS as readonly string[]).includes(t);

/** The task modes the tool hub opens (printcraft's All tools). */
export type Mode =
  | "fillsign"
  | "edit"
  | "combine"
  | "organize"
  | "comment"
  | "redact"
  | "prepare"
  | "stamp"
  | "certificate"
  | "compare"
  | "hidden";

/** The hub's one-shot operations: each opens its op panel (declarations.ts). */
export type OperationId = "split" | "compress" | "protect" | "ocr" | "export" | "headerFooter" | "bates" | "create" | "deleteLayer" | "mergeLayer" | "watermark" | "transitions";

export type Task = "all" | "read" | "edit" | "convert" | "sign";

/** Comment kinds people read in a list (printcraft's names), by PDF subtype. */
export const SUBTYPE_KEY: Record<string, string> = {
  Text: "note",
  FreeText: "textbox",
  Highlight: "highlight",
  Underline: "underline",
  StrikeOut: "strikeout",
  Squiggly: "squiggly",
  Ink: "draw",
  Square: "rectangle",
  Circle: "ellipse",
  Line: "line",
  Polygon: "polygon",
  PolyLine: "polyline",
  Stamp: "stamp",
  Caret: "caret",
  FileAttachment: "attachment",
};

/** Annotations that are comments (not links, form widgets or pop-ups). */
export const isComment = (a: AnnotationInfo) => a.subtype in SUBTYPE_KEY;
/** A comment drawn as an object one can pick and drag on the page (not a mark over text). */
export const isObject = (a: AnnotationInfo) => isComment(a) && !a.inReplyTo && !["Highlight", "Underline", "StrikeOut", "Squiggly"].includes(a.subtype);

/** The swatches a comment may take (printcraft's), as PDF colours. */
export const SWATCHES: { id: string; rgb: Rgb }[] = [
  { id: "yellow", rgb: [1, 0.85, 0.2] },
  { id: "green", rgb: [0.3, 0.75, 0.35] },
  { id: "blue", rgb: [0.25, 0.55, 0.95] },
  { id: "pink", rgb: [0.95, 0.4, 0.65] },
  { id: "red", rgb: [0.85, 0.15, 0.15] },
  { id: "black", rgb: [0.1, 0.1, 0.1] },
];
export const css = (c: Rgb | null | undefined, alpha = 1) => (c ? `rgb(${Math.round(c[0] * 255)} ${Math.round(c[1] * 255)} ${Math.round(c[2] * 255)} / ${alpha})` : "transparent");
export const hexOf = (c: Rgb) => `#${c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`;
export const rgbOf = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Rgb;

export { bytesText } from "../declarations.ts";
/** "8.5 × 11 in" (points to inches; millimetres for an A size). */
export function sizeText(w: number, h: number): string {
  const inch = (v: number) => Math.round((v / 72) * 100) / 100;
  const mm = (v: number) => Math.round((v / 72) * 25.4);
  const isA = [[595, 842], [842, 1191], [420, 595]].some(([a, b]) => (Math.abs(w - a!) < 2 && Math.abs(h - b!) < 2) || (Math.abs(h - a!) < 2 && Math.abs(w - b!) < 2));
  return isA ? `${mm(w)} × ${mm(h)} mm` : `${inch(w)} × ${inch(h)} in`;
}
export const fileStem = (name: string) => (name.split("/").pop() ?? name).replace(/\.pdf(\.(tsx|jsx|py|rs))?$/i, "");

/** A rect `w` × `h` points centred on a point. */
export const rectAround = ([x, y]: [number, number], w: number, h: number): Rect => [x - w / 2, y - h / 2, x + w / 2, y + h / 2];

/** A file the picker gave: its path from this document's folder (a ref) and its bytes. */
export interface Picked {
  ref: string;
  name: string;
  bytes: Uint8Array;
}

export interface PickOptions {
  title: string;
  /** Extensions offered (".pdf"). */
  accept: string[];
  multiple?: boolean;
  /** Leave this document out. */
  exclude?: string;
}

/** What a task mode's screen is given. */
export interface AppCtx {
  props: EditorSurfaceProps;
  doc: PdfDocumentState;
  pdf: Pdf | null;
  edits: Edits;
  info: Info;
  /** 0-based page in view. */
  current: number;
  goTo(page: number, at?: { rect?: Rect; top?: number | null }): void;
  /** Run a step that may fail: the app shows its error and is busy meanwhile. */
  run<T>(label: string, step: () => Promise<T>): Promise<T | undefined>;
  busy: string | null;
  setMode(mode: Mode | null): void;
  /** Open an operation's panel; `values` are what the place that opens it sets (the layer picked in the Layers panel). */
  operate(id: OperationId, values?: Record<string, unknown>): void;
  /** An operation's name, in the viewer's language. */
  label(id: OperationId): string;
  /** The pointer tool in hand. */
  tool: Tool;
  setTool(tool: Tool): void;
  author: string;
  pick(opts: PickOptions): Promise<Picked[]>;
  /** Write a new file beside this document; → its path from the folder, or null. */
  writeNew(bytes: Uint8Array | string, name: string, type: string): Promise<string | null>;
  open(ref: string): void;
  notify(text: string): void;
  /** The form field picked while preparing a form (its properties show in the Form fields panel). */
  field: string | null;
  setField(name: string | null): void;
}
