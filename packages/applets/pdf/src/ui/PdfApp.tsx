"use client";
/**
 * THE PDF APP (docs/creative-apps.md § pdf): printcraft's grammar on the shell's frame.
 *
 *   left dock     All tools (the tool hub), filtered by the task tabs All tools · Read · Edit · Convert · Sign
 *   tool row      one row at the shell's header height: the task tabs, the options bar of the task mode in use (its
 *                 fields, Cancel, its one action) and "Find tools and commands" (Ctrl+K); a banner over the pages when
 *                 the document has something to act on
 *   canvas        the pages (one, two side by side, or a scroll) with their text layer; the pointer tools lead the
 *                 tool row (select, hand, note, highlight, draw, sign; flyouts hold the rest)
 *   right dock    an icon rail: Comments, Bookmarks, Pages, Form fields, Layers, Attachments, Properties
 *   status bar    zoom, the page navigator (labels too), the hint line, the page's size
 *
 * Every gesture is an engine operation written at once with undo (a `.pdf`), or an edit of the declaration written
 * into the code (a `.pdf.tsx`): `edits.ts`. A protected file asks for its password here and never stores it.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { FocusFrame } from "@commandagi/appkit-ui/frame";
import { Banner, OptionField, SelectionPalette, StatusBar, TaskTabs, ToolHub, ToolSearch, useCommands, showShortcut, type HubTool, type Hint, type ToolMode, type StudioCommand, type SelectionPaletteAction } from "@commandagi/appkit-ui/studio/creative";
import type { AnnotationInfo, Rect, Rgb, SearchHit } from "../document.ts";
import { exportImages, exportText, printReady } from "../export.ts";
import { createPdf, extractPages, parseRanges, splitByOf, splitPdf } from "../organize.ts";
import { deleteLayer, mergeLayer } from "../layers.ts";
import { compress } from "../optimize.ts";
import { protect, protectionOf, unprotect } from "../protect.ts";
import { ocr } from "../ocr.ts";
import { COMMENT_TOOLS, PDF_OPERATIONS, pdfOperation, pdfTool, type PdfEngine, type PdfOperationContext, type SwatchId } from "../declarations.ts";
import { OpPanel, useTrackpadGestures } from "@commandagi/appkit-ui";
import { OperationPanelBody, useDeclaredCommands, useToolOptions, type PickContext } from "@commandagi/appkit-ui/operations";
import { useTranslations as useFullKeys } from "@commandagi/appkit-ui/i18n";
import { verifySignatures, type SignatureCheck } from "../certificate.ts";
import { createTranslator, useTranslations } from "../messages";
import { usePdfDocument } from "./usePdfDocument.ts";
import { editsOf } from "./edits.ts";
import { Viewer, TEXT_LAYER_CSS, boxOf, pdfPoint, screenPoint, thumbnail, type Gesture, type GestureKind, type Layout, type ScrollRequest, type TextSelection, type Viewport } from "./Viewer.tsx";
import { AttachmentsPanel, BookmarksPanel, CommentsPanel, Empty, PagesPanel, PropertiesPanel, threadsOf } from "./panels.tsx";
import { LayersPanel } from "./layers.tsx";
import { FieldsPanel } from "./forms.tsx";
import { CompressPreview, Dialog, ModeBar, MODE_ICON, SignatureDialog, useModes, type SavedSignature } from "./tasks.tsx";
import { BatesRange, HeaderFooterTokens, heldBy, openingValues, useHeld } from "./pagination.tsx";
import { addBates, batesNumber, batesOf, headerFooterOf } from "../pagination.ts";
import { removeWatermark, setWatermark, watermarkOf, watermarkParams, watermarkSpec } from "../watermark.ts";
import { setPageTransitions, transitionPages, transitionSpec } from "../transitions.ts";
import { openPdf } from "../document.ts";
import { Icon, type IconName } from "./icons.tsx";
import {
  SWATCHES,
  cn,
  css,
  field as fieldClass,
  fileStem,
  iconButton,
  isMarkup,
  isObject,
  pill,
  primary,
  rectAround,
  sizeText,
  usePdfInfo,
  type AppCtx,
  type Mode,
  type OperationId,
  type Picked,
  type PickOptions,
  type Task,
  type Tool,
} from "./app.ts";

const PRESETS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;
const PT = 96 / 72;

/** What each tool's pointer does on a page. */
const GESTURE: Record<Tool, GestureKind> = {
  select: "none",
  hand: "none",
  note: "point",
  textbox: "rect",
  highlight: "none",
  underline: "none",
  strikeout: "none",
  squiggly: "none",
  draw: "stroke",
  rectangle: "rect",
  ellipse: "rect",
  line: "line",
  arrow: "line",
  sign: "rect",
  stamp: "rect",
  redact: "rect",
  field: "rect",
  certbox: "rect",
};

const MARKS = ["highlight", "underline", "strikeout", "squiggly"] as const;

/** The engine functions the declared operations run (declarations.ts takes them through its context). */
const ENGINE: PdfEngine = { splitPdf, splitByOf, compress, protect, protectionOf, ocr, parseRanges, exportImages, exportText, printReady, extractPages, openPdf, addBates, headerFooterOf, batesOf, batesNumber, createPdf, deleteLayer, mergeLayer, setWatermark, setPageTransitions, watermarkSpec, transitionSpec, transitionPages };

const COMMENT_TOOL_IDS: readonly string[] = COMMENT_TOOLS.map((x) => x.id);
const rgbOfSwatch = (id: unknown): Rgb => (SWATCHES.find((s) => s.id === id) ?? SWATCHES[0]!).rgb;

/** A comment tool's options as its strip holds them. */
interface CommentOptions {
  color: SwatchId;
  opacity: number;
  width?: number;
  size?: number;
}

interface Pending {
  kind: "note" | "textbox";
  page: number;
  at: [number, number];
  rect?: Rect;
}

export default function PdfApp(props: EditorSurfaceProps) {
  const t = useTranslations("editors.pdf.pdfApp") as unknown as (key: string, values?: Record<string, string | number>) => string;
  const doc = usePdfDocument(props);
  const { pdf, status } = doc;
  const info = usePdfInfo(pdf);
  const edits = editsOf(
    doc,
    props.writeSibling
      ? {
          write: (path, bytes, type) => props.writeSibling!(path, bytes, type),
          exists: async (path) => (await props.readSibling(path).catch(() => null)) !== null,
        }
      : undefined,
    fileStem(props.fileName),
  );
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  // ── view ──
  const [zoom, setZoomNow] = useState<number | null>(null);
  const [fit, setFit] = useState<"width" | "page" | null>("width");
  const [rotation, setRotation] = useState(0);
  const [layout, setLayout] = useState<Layout>("scroll");
  const [dark, setDark] = useState(false);
  const [current, setCurrent] = useState(0);
  const [scrollReq, setScrollReq] = useState<ScrollRequest | null>(null);
  const [layerVis, setLayerVis] = useState<Record<string, boolean>>({});
  const [paneW, setPaneW] = useState(800);
  const [paneH, setPaneH] = useState(600);
  const seq = useRef(0);
  const goTo = useCallback((page: number, at?: { rect?: Rect; top?: number | null }) => {
    setCurrent(page);
    setScrollReq({ page, ...(at?.rect ? { rect: at.rect } : {}), ...(at?.top !== undefined ? { top: at.top } : {}), seq: ++seq.current });
  }, []);

  // ── tools and modes ──
  const [tool, setToolNow] = useState<Tool>("select");
  const [mode, setModeNow] = useState<Mode | null>(null);
  const [task, setTask] = useState<Task>("all");
  const [rightTab, setRightTab] = useState("comments");
  const [revealRight, setRevealRight] = useState<string | undefined>(undefined);
  const [author, setAuthor] = useState("");
  // Each comment tool's options (settings.json `pdf.tools.<tool>.<option>`); COMMENT_TOOLS never changes, so the hooks
  // run in one order.
  const commentOptions = Object.fromEntries(COMMENT_TOOLS.map((x) => [x.id, useToolOptions(x)])) as unknown as Record<string, [CommentOptions, (option: string, value: unknown) => void]>;
  // The open op panel, and the values it opens with (Header & footer and Bates numbering open on what the file holds).
  const [operation, setOperation] = useState<{ id: OperationId; values?: Record<string, unknown> } | null>(null);
  // The names of the files chosen for Bates numbering, by ref.
  const chosenNames = useRef(new Map<string, string>());
  const tFull = useFullKeys("") as unknown as (key: string, values?: Record<string, string | number>) => string;
  /** A pointer tool's name: a declared tool's own label, else the app's. */
  const toolName = (id: Tool) => (pdfTool(id) ? tFull(pdfTool(id)!.label) : t(`tools.${id}`));
  const [selected, setSelected] = useState<string | null>(null);
  const [focusReply, setFocusReply] = useState(0);
  const [textSel, setTextSel] = useState<TextSelection | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [highlightFields, setHighlightFields] = useState(false);
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [checks, setChecks] = useState<SignatureCheck[] | null>(null);
  const [showAttachments, setShowAttachments] = useState(false);

  // ── signatures held in memory ──
  const [signature, setSignature] = useState<SavedSignature | null>(null);
  const [initials, setInitials] = useState<SavedSignature | null>(null);
  const [signKind, setSignKind] = useState<"signature" | "initials">("signature");
  const [asking, setAsking] = useState<{ initials: boolean; then?: { page: number; rect?: Rect; at?: [number, number] } } | null>(null);

  // ── messages, work, dialogs ──
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [dialog, setDialog] = useState<ReactNode | null>(null);
  const [picker, setPicker] = useState<(PickOptions & { resolve: (p: Picked[]) => void }) | null>(null);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 4200);
    return () => clearTimeout(id);
  }, [toast]);

  const run = useCallback(async <T,>(label: string, step: () => Promise<T>): Promise<T | undefined> => {
    setBusy(label);
    setError(null);
    try {
      return await step();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return undefined;
    } finally {
      setBusy(null);
    }
  }, []);

  const pick = useCallback((opts: PickOptions) => new Promise<Picked[]>((resolve) => setPicker({ ...opts, resolve })), []);
  const writeNew = useCallback(async (bytes: Uint8Array | string, name: string, type: string) => {
    const made = props.onExportFile ? await props.onExportFile(bytes, name, type) : (await props.onExport(bytes, name, type), { id: name, name });
    return made ? made.id : null;
  }, [props]);

  // ── fitting ──
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setPaneW(el.clientWidth);
      setPaneH(el.clientHeight);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [status, mode]);
  const widest = useMemo(() => {
    const turned = (p: { width: number; height: number; rotate: number }) => ((p.rotate + rotation) % 180 === 0 ? [p.width, p.height] : [p.height, p.width]) as [number, number];
    let w = 0, h = 0;
    for (const p of info.pages) {
      const [a, b] = turned(p);
      w = Math.max(w, a);
      h = Math.max(h, b);
    }
    return { w: w || 612, h: h || 792 };
  }, [info.pages, rotation]);
  const fitted = fit === "page" ? Math.min((paneW - 64) / (widest.w * PT * (layout === "two" ? 2 : 1)), (paneH - 40) / (widest.h * PT)) : (paneW - 64 - (layout === "two" ? 12 : 0)) / (widest.w * PT * (layout === "two" ? 2 : 1));
  const zoomValue = Math.max(0.1, Math.min(8, fit ? Math.min(fitted, fit === "width" ? 2 : 8) : (zoom ?? 1)));
  const scale = zoomValue * PT;
  const setZoom = (z: number) => {
    setFit(null);
    setZoomNow(Math.max(0.1, Math.min(8, Math.round(z * 100) / 100)));
  };

  // ── modes ──
  const [pickedField, setPickedField] = useState<string | null>(null);
  useEffect(() => {
    if (mode !== "prepare") setPickedField(null);
  }, [mode]);
  const ctx: AppCtx = {
    props,
    doc,
    pdf,
    edits,
    info,
    current,
    goTo,
    run,
    busy,
    setMode: (m) => setMode(m),
    operate: (id, values) => {
      // Header & footer and Bates numbering open beside the mode in hand (Edit a PDF offers the first in its bar), and
      // so does an operation opened on something picked in a panel; a hub operation leaves the mode. A watermark
      // opens on the one the file holds, so Apply updates it.
      if (id === "headerFooter" || id === "bates" || id === "watermark") {
        if (id === "watermark") setMode(null);
        void heldBy(pdf, doc.codeDoc).then(
          (held) => {
            const values = openingValues(id, held);
            setOperation({ id, ...(values ? { values } : {}) });
          },
          () => setOperation({ id }),
        );
        return;
      }
      if (!values) setMode(null);
      setOperation({ id, ...(values ? { values } : {}) });
    },
    label: (id) => tFull(pdfOperation(id)!.label),
    tool,
    setTool: (x) => setTool(x),
    author,
    pick,
    writeNew,
    open: (ref) => props.onOpenPart?.(ref),
    notify: setToast,
    field: pickedField,
    setField: (name) => {
      setPickedField(name);
      if (name) openRight("fields");
    },
  };
  // Verify the version shown; after a signing, the version the signing made (it arrives after the call).
  const [verifyNext, setVerifyNext] = useState(false);
  const verify = () => {
    setVerifyNext(true);
    openRight("properties");
  };
  const modeDeps = {
    signature,
    initials,
    askSignature: (i: boolean) => setAsking({ initials: i }),
    setDialog,
    verify,
    openRight: (id: string) => openRight(id),
    showRight: (id: string) => setRightTab(id),
  };
  const modes = useModes(ctx, mode, modeDeps);
  const view = mode ? modes[mode] : undefined;
  const openRight = (id: string) => {
    setRightTab(id);
    // The frame brings a tab forward when the name changes: the same tab twice goes through no name.
    setRevealRight(undefined);
    requestAnimationFrame(() => setRevealRight(id));
  };
  function setTool(next: Tool) {
    setToolNow(next);
    setPending(null);
    if (next !== "select") setTextSel(null);
    if (next === "sign" && !signature) setAsking({ initials: false });
  }
  function setMode(next: Mode | null) {
    setModeNow(next);
    setPending(null);
    setTextSel(null);
    const v = next ? modes[next] : undefined;
    setToolNow(v?.tool ?? (next === "comment" ? "note" : "select"));
    if (next === "comment") openRight("comments");
    if (next === "prepare" || next === "fillsign") info.fields.length || next === "prepare" ? openRight("fields") : undefined;
    if (next === "redact") openRight("redactions");
    if (next === "hidden") openRight("hidden");
    if (next === "compare") openRight("changes");
    if (next === "certificate" && info.signatures.length) openRight("properties");
  }
  // The dock opens on what this document has: its comments, else its bookmarks, else its pages.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !pdf || !info.pages.length) return;
    opened.current = true;
    const tab = info.annotations.some((a) => a.subtype in { Text: 1, FreeText: 1, Highlight: 1, Underline: 1, StrikeOut: 1, Squiggly: 1, Ink: 1, Square: 1, Circle: 1, Line: 1, Stamp: 1 }) ? "comments" : info.outline.length ? "bookmarks" : "pages";
    if (tab !== "comments") openRight(tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdf, info]);
  // The checks belong to the version they read.
  useEffect(() => setChecks(null), [pdf]);
  useEffect(() => {
    if (!verifyNext || !pdf) return;
    setVerifyNext(false);
    const p = pdf;
    void run(t("sig.verify"), async () => setChecks(await verifySignatures(p)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verifyNext, pdf]);
  useEffect(() => {
    if (pdf && current >= pdf.pageCount) setCurrent(Math.max(0, pdf.pageCount - 1));
  }, [pdf, current]);

  // ── find ──
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [hit, setHit] = useState(0);
  const findField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!findOpen || !pdf || !query.trim()) return setHits([]);
    let alive = true;
    const id = setTimeout(() => {
      void pdf.search(query, { caseSensitive: matchCase, wholeWord }).then((h) => {
        if (!alive) return;
        setHits(h);
        // The first hit at or after the page in view.
        const at = Math.max(0, h.findIndex((x) => x.page >= current));
        setHit(at);
        if (h[at]) goTo(h[at]!.page, { rect: h[at]!.rects[0]! });
      });
    }, 180);
    return () => {
      alive = false;
      clearTimeout(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findOpen, pdf, query, matchCase, wholeWord]);
  const step = (dir: 1 | -1) => {
    if (!hits.length) return;
    const n = (hit + dir + hits.length) % hits.length;
    setHit(n);
    goTo(hits[n]!.page, { rect: hits[n]!.rects[0]! });
  };
  const openFind = () => {
    setFindOpen(true);
    const s = window.getSelection()?.toString().trim();
    if (s && s.length < 80) setQuery(s);
    requestAnimationFrame(() => (findField.current?.focus(), findField.current?.select()));
  };

  // ── comments: gestures, selections ──
  const optionsOf = (forTool: Tool): CommentOptions => commentOptions[forTool]![0];
  const style = (forTool: Tool) => {
    const o = optionsOf(forTool);
    return { color: rgbOfSwatch(o.color), ...(o.opacity < 1 ? { opacity: o.opacity } : {}), ...(author ? { author } : {}) };
  };
  const markup = (kind: "highlight" | "underline" | "strikeout" | "squiggly", sel: TextSelection) =>
    void run(toolName(kind), async () => {
      window.getSelection()?.removeAllRanges();
      setTextSel(null);
      for (const p of sel.parts) await edits.annotate(p.page, { type: kind, rects: p.rects, ...style(kind) }, toolName(kind));
    });
  const place = (page: number, at?: [number, number], rect?: Rect, which = signKind) => {
    const s = which === "initials" ? initials : signature;
    if (!s) return setAsking({ initials: which === "initials", then: { page, ...(rect ? { rect } : {}), ...(at ? { at } : {}) } });
    const h = which === "initials" ? 32 : 46;
    const r = rect ?? rectAround(at!, h * s.aspect, h);
    void run(toolName("sign"), () => edits.sign(page, r, s.mark, author || undefined));
  };
  const onGesture = (page: number, g: Gesture) => {
    if (view?.gesture?.(page, g)) return;
    switch (tool) {
      case "note":
        if (g.kind === "point") setPending({ kind: "note", page, at: [g.at[0], g.at[1] - 22] });
        break;
      case "textbox": {
        const rect = g.kind === "rect" ? g.rect : g.kind === "point" ? ([g.at[0], g.at[1] - 28, g.at[0] + 200, g.at[1]] as Rect) : null;
        if (rect) setPending({ kind: "textbox", page, at: [rect[0], rect[3]], rect });
        break;
      }
      case "draw":
        if (g.kind === "stroke" && g.points.length >= 4) void run(toolName("draw"), () => edits.annotate(page, { type: "ink", strokes: [g.points], width: optionsOf("draw").width ?? 2, ...style("draw") }, "Ink"));
        break;
      case "rectangle":
      case "ellipse":
        if (g.kind === "rect") void run(toolName(tool), () => edits.annotate(page, { type: tool === "rectangle" ? "square" : "circle", rect: g.rect, width: optionsOf(tool).width ?? 2, ...style(tool) }, "Shape"));
        break;
      case "line":
      case "arrow":
        if (g.kind === "line") void run(toolName(tool), () => edits.annotate(page, { type: "line", from: g.from, to: g.to, width: optionsOf(tool).width ?? 2, ...(tool === "arrow" ? { arrow: "end" as const } : {}), ...style(tool) }, "Line"));
        break;
      case "sign":
        if (g.kind === "rect") place(page, undefined, g.rect);
        else if (g.kind === "point") place(page, g.at);
        break;
    }
  };
  const onTextSelect = (s: TextSelection | null) => {
    if (s && view?.text?.(s)) return;
    if (s && isMarkup(tool)) return markup(tool, s);
    setTextSel(tool === "select" ? s : null);
  };

  // ── the annotation picked on the page ──
  const picked = selected ? info.annotations.find((a) => a.id === selected) ?? null : null;
  const pickedBox = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (selected && !info.annotations.some((a) => a.id === selected)) setSelected(null);
  }, [info.annotations, selected]);
  const removePicked = () => picked && void run(t("comments.delete"), () => edits.remove([picked.id], "Delete comment")).then(() => setSelected(null));

  // ── commands ──
  const searchOpen = useRef(false);
  const commands_open = () => searchOpen.current;
  const hasSel = !!textSel;
  const zoomBy = (f: number) => setZoom(zoomValue * f);
  useTrackpadGestures(scroller, {
    onZoom(factor) {
      zoomBy(factor);
    },
  });
  const pageOps = (label: string, op: () => Promise<void>) => void run(label, op);
  const hubTools: { id: Mode | OperationId; hue: HubTool["hue"]; tasks: Task[]; code: boolean }[] = [
    { id: "export", hue: "blue", tasks: ["convert"], code: true },
    { id: "fillsign", hue: "pink", tasks: ["sign"], code: true },
    { id: "edit", hue: "pink", tasks: ["edit"], code: true },
    { id: "create", hue: "red", tasks: ["convert"], code: true },
    { id: "combine", hue: "blue", tasks: ["edit"], code: true },
    { id: "organize", hue: "green", tasks: ["edit"], code: true },
    { id: "comment", hue: "orange", tasks: ["read", "edit"], code: true },
    { id: "ocr", hue: "green", tasks: ["convert"], code: false },
    { id: "protect", hue: "blue", tasks: ["sign"], code: false },
    { id: "redact", hue: "red", tasks: ["edit"], code: true },
    { id: "hidden", hue: "red", tasks: ["edit"], code: false },
    { id: "watermark", hue: "violet", tasks: ["edit"], code: false },
    { id: "transitions", hue: "green", tasks: ["edit"], code: false },
    { id: "compress", hue: "red", tasks: ["convert"], code: false },
    { id: "prepare", hue: "violet", tasks: ["sign"], code: true },
    { id: "stamp", hue: "violet", tasks: ["read", "sign"], code: true },
    { id: "certificate", hue: "teal", tasks: ["sign"], code: false },
    { id: "compare", hue: "teal", tasks: ["read"], code: true },
  ];
  // A file opened with its open password offers what its permissions allow (rightsOf); the rest is not shown.
  const rights = info.rights;
  const may = (m: Mode | OperationId) => {
    if (!rights?.encrypted || rights.owner) return true;
    const p = rights.permissions;
    if (m === "comment" || m === "stamp") return p.annotating;
    if (m === "fillsign") return p.fillingForms;
    if (m === "organize" || m === "combine" || m === "split") return p.documentAssembly;
    if (m === "export" || m === "compare" || m === "create") return true;
    if (m === "deleteLayer" || m === "mergeLayer" || m === "watermark" || m === "transitions") return p.modifying;
    return false;
  };
  const available = hubTools.filter((h) => (!doc.isCode || h.code) && may(h.id));
  const isOperation = (id: string): id is OperationId => !!pdfOperation(id);
  // A protected file opened with its permissions password offers to remove the protection in Protect's place.
  const unprotecting = !!rights?.encrypted;
  const removeProtection = () => void run(t("protect.remove"), () => doc.apply("Remove protection", (p) => unprotect(p)).then(() => undefined));
  const hubName = (id: Mode | OperationId) => (id === "protect" && unprotecting ? t("protect.remove") : isOperation(id) ? ctx.label(id) : t(`hub.${id}`));
  const hubRun = (id: Mode | OperationId) => (id === "protect" && unprotecting ? removeProtection() : isOperation(id) ? ctx.operate(id) : setMode(id));
  const railTools: { id: Tool; icon: IconName; key: string; flyout?: { id: Tool; icon: IconName; key: string }[] }[] = [
    { id: "select", icon: "select", key: "V" },
    { id: "hand", icon: "hand", key: "H" },
    { id: "note", icon: "note", key: "N", flyout: [{ id: "textbox", icon: "textbox", key: "T" }] },
    { id: "highlight", icon: "highlight", key: "U", flyout: [{ id: "underline", icon: "underline", key: "Shift+U" }, { id: "strikeout", icon: "strikeout", key: "Shift+U" }, { id: "squiggly", icon: "squiggly", key: "Shift+U" }] },
    { id: "draw", icon: "draw", key: "D", flyout: [{ id: "rectangle", icon: "rectangle", key: "R" }, { id: "ellipse", icon: "ellipse", key: "E" }, { id: "line", icon: "line", key: "L" }, { id: "arrow", icon: "arrow", key: "A" }] },
    { id: "sign", icon: "sign", key: "S" },
  ];
  const shownRail = railTools.filter((r) => r.id === "select" || r.id === "hand" || (r.id === "sign" ? may("fillsign") : may("comment")));
  const toolModes: ToolMode[] = shownRail.map((r) => ({
    id: r.id,
    label: toolName(r.id),
    glyph: <Icon name={r.icon} size={16} />,
    shortcut: r.key,
    hint: t(`hint.${r.id}`),
    ...(r.flyout ? { flyout: r.flyout.map((f) => ({ id: f.id, label: toolName(f.id), glyph: <Icon name={f.icon} size={16} />, shortcut: f.key, hint: t(`hint.${f.id}`) })) } : {}),
  }));
  const allRail = shownRail.flatMap((r) => [r, ...(r.flyout ?? [])]);
  const G = { tools: t("groups.tools"), view: t("groups.view"), navigate: t("groups.navigate"), pages: t("groups.pages"), comments: t("groups.comments"), panels: t("groups.panels"), edit: t("groups.edit"), pointer: t("groups.pointer") };
  const ready = !!pdf && status === "ready";
  const ic = (n: IconName) => <Icon name={n} size={14} />;
  const held = useHeld(pdf, doc.codeDoc);
  // The folder's other files, for Bates numbers that run on into them: a file's folder that can be written.
  const writeFile = props.writeSibling && !doc.isCode ? props.writeSibling : undefined;
  // Files of the folder, chosen in the app's file chooser. More files go after the ones already chosen: Bates numbers
  // run on, and pictures become pages, in that order.
  const filesOf = (title: string, accept: string[]) => ({
    value: () => undefined,
    describe: (v: unknown) => (Array.isArray(v) ? v.map((ref) => chosenNames.current.get(String(ref)) ?? String(ref)).join(", ") : String(v)),
    choose: async (_multiple: boolean, now: unknown) => {
      const files = await pick({ title, accept, multiple: true });
      if (!files.length) return undefined;
      const list = Array.isArray(now) ? (now as string[]) : [];
      for (const f of files) chosenNames.current.set(f.ref, f.name);
      return [...list, ...files.map((f) => f.ref).filter((ref) => !list.includes(ref))];
    },
  });
  // A watermark's picture: the mark is words or one picture, never both.
  const watermarkImage = {
    describe: (v: unknown) => (v ? chosenNames.current.get(String(v)) ?? String(v) : undefined),
    choose: async (_multiple: boolean) => {
      const [f] = await pick({ title: t("watermark.pick"), accept: [".png", ".jpg", ".jpeg"], multiple: false });
      if (!f) return undefined;
      chosenNames.current.set(f.ref, f.name);
      return f.ref;
    },
  };
  const opPick: PickContext = {
    ...(writeFile ? { pdf: filesOf(t("bates.more"), [".pdf"]) } : {}),
    image: filesOf(t("create.pickImages"), [".png", ".jpg", ".jpeg"]),
    watermarkImage,
    layer: { value: () => undefined, options: () => info.layers.map((l) => ({ value: l.id, label: l.name })) },
  };
  const removeHeaderFooter = () => void run(t("cmd.removeHeaderFooter"), () => edits.headerFooter(null));
  const removeBates = () => void run(t("cmd.removeBates"), () => edits.bates(null));
  const removeWatermarkMark = () => void run(t("cmd.removeWatermark"), () => doc.apply("Remove watermark", (p) => removeWatermark(p)).then(() => undefined));
  const opCtx: PdfOperationContext = {
    pdf,
    isCode: doc.isCode,
    stem: fileStem(props.fileName),
    current,
    engine: ENGINE,
    apply: async (label, change) => void (await doc.apply(label, change)),
    paginate: { headerFooter: (spec) => edits.headerFooter(spec), bates: (spec) => edits.bates(spec) },
    layers: info.layers,
    readFile: async (ref) => ((b) => (b ? new Uint8Array(b) : null))(await props.readSibling(ref).catch(() => null)),
    ...(writeFile ? { writeFile } : {}),
    openFile: (ref) => props.onOpenPart?.(ref),
    writeNew,
    createTranslator,
    notify: setToast,
  };
  // Split is reached from Organize pages and the palette, not the hub; an operation the file cannot take now is off (its `when`).
  const offered = PDF_OPERATIONS.filter((o) => may(o.id as OperationId) && !(o.id === "protect" && unprotecting));
  const declared = useDeclaredCommands({ operations: offered, ctx: opCtx, open: (o) => ctx.operate(o.id as OperationId) }).map((c) => ({ ...c, group: c.id === "operation.headerFooter" || c.id === "operation.bates" ? G.pages : G.tools, keywords: t(`hubKeys.${c.id.slice("operation.".length)}`) }));
  const commandList: StudioCommand[] = [
    // Shift+U steps through the text marks that share U (Photoshop's way with tools that share a key).
    ...allRail.map((r) => ({ id: `tool.${r.id}`, label: toolName(r.id), group: G.pointer, ...(r.key === "Shift+U" ? {} : { shortcut: r.key }), icon: ic(r.icon), palette: false, enabled: ready, run: () => setTool(r.id) })),
    { id: "tool.nextMark", label: t("cmd.nextMarkTool"), group: G.pointer, shortcut: "Shift+U", palette: false, enabled: ready, run: () => setTool(MARKS[(MARKS.indexOf(tool as (typeof MARKS)[number]) + 1) % MARKS.length]!) },
    // The operations' entries are their declarations' (useDeclaredCommands, below); Remove protection is a command.
    ...available.filter((h) => !isOperation(h.id)).map((h) => ({ id: `hub.${h.id}`, label: t(`hub.${h.id}`), group: G.tools, icon: ic(MODE_ICON[h.id]), keywords: t(`hubKeys.${h.id}`), enabled: ready || (h.id === "organize" && doc.isCode), run: () => setMode(h.id as Mode) })),
    ...(unprotecting && may("protect") ? [{ id: "protect.remove", label: t("protect.remove"), group: G.tools, icon: ic("unlock"), enabled: ready, run: removeProtection }] : []),
    ...declared,
    { id: "view.find", label: t("cmd.find"), group: G.view, shortcut: "Mod+F", icon: ic("search"), enabled: ready, run: openFind },
    { id: "view.zoomIn", label: t("cmd.zoomIn"), group: G.view, shortcut: "Mod+=", icon: ic("zoomIn"), enabled: ready, run: () => zoomBy(1.25) },
    { id: "view.zoomOut", label: t("cmd.zoomOut"), group: G.view, shortcut: "Mod+-", icon: ic("zoomOut"), enabled: ready, run: () => zoomBy(0.8) },
    { id: "view.actual", label: t("cmd.actualSize"), group: G.view, shortcut: "Mod+1", enabled: ready, run: () => setZoom(1) },
    { id: "view.fitPage", label: t("cmd.fitPage"), group: G.view, shortcut: "Mod+0", icon: ic("fitPage"), enabled: ready, run: () => setFit("page") },
    { id: "view.fitWidth", label: t("cmd.fitWidth"), group: G.view, shortcut: "Mod+2", icon: ic("fitWidth"), enabled: ready, run: () => setFit("width") },
    { id: "view.single", label: t("cmd.single"), group: G.view, icon: ic("single"), enabled: ready, run: () => setLayout("single") },
    { id: "view.two", label: t("cmd.two"), group: G.view, icon: ic("twoUp"), keywords: "two-up spread facing", enabled: ready, run: () => setLayout("two") },
    { id: "view.scroll", label: t("cmd.scroll"), group: G.view, icon: ic("scroll"), keywords: "continuous", enabled: ready, run: () => setLayout("scroll") },
    { id: "view.rotateCw", label: t("cmd.rotateViewCw"), group: G.view, shortcut: "Mod+Shift+=", icon: ic("rotateCw"), enabled: ready, run: () => setRotation((r) => (r + 90) % 360) },
    { id: "view.rotateCcw", label: t("cmd.rotateViewCcw"), group: G.view, shortcut: "Mod+Shift+-", icon: ic("rotateCcw"), enabled: ready, run: () => setRotation((r) => (r + 270) % 360) },
    { id: "view.dark", label: dark ? t("cmd.lightPages") : t("cmd.darkPages"), group: G.view, icon: ic("dark"), keywords: "night invert", enabled: ready, run: () => setDark((d) => !d) },
    { id: "view.print", label: t("cmd.print"), group: G.view, shortcut: "Mod+P", icon: ic("print"), enabled: ready, run: () => void print() },
    { id: "nav.next", label: t("cmd.nextPage"), group: G.navigate, enabled: ready && current < (pdf?.pageCount ?? 1) - 1, run: () => goTo(current + 1) },
    { id: "nav.prev", label: t("cmd.previousPage"), group: G.navigate, enabled: ready && current > 0, run: () => goTo(current - 1) },
    { id: "nav.first", label: t("cmd.firstPage"), group: G.navigate, shortcut: "Home", enabled: ready, run: () => goTo(0) },
    { id: "nav.last", label: t("cmd.lastPage"), group: G.navigate, shortcut: "End", enabled: ready, run: () => goTo((pdf?.pageCount ?? 1) - 1) },
    { id: "nav.goto", label: t("cmd.goToPage"), group: G.navigate, shortcut: "Mod+G", enabled: ready, run: () => document.querySelector<HTMLInputElement>("[data-status-bar] [data-navigator] input")?.focus() },
    { id: "pages.rotateCw", label: t("cmd.rotatePageCw"), group: G.pages, icon: ic("rotateCw"), enabled: ready, run: () => pageOps(t("cmd.rotatePageCw"), () => edits.rotatePages([current], 90)) },
    { id: "pages.rotateCcw", label: t("cmd.rotatePageCcw"), group: G.pages, icon: ic("rotateCcw"), enabled: ready, run: () => pageOps(t("cmd.rotatePageCcw"), () => edits.rotatePages([current], -90)) },
    { id: "pages.delete", label: t("cmd.deletePage"), group: G.pages, icon: ic("trash"), enabled: ready && (pdf?.pageCount ?? 0) > 1, run: () => pageOps(t("cmd.deletePage"), () => edits.deletePages([current])) },
    { id: "pages.blank", label: t("cmd.insertBlank"), group: G.pages, icon: ic("insert"), enabled: ready, run: () => pageOps(t("cmd.insertBlank"), () => edits.insertBlank(current + 1, info.pages[current] ? [info.pages[current]!.width, info.pages[current]!.height] : [612, 792])) },
    // Header & footer and Bates numbering are declared operations (above); taking them off has no parameters.
    { id: "pages.removeHeaderFooter", label: t("cmd.removeHeaderFooter"), group: G.pages, icon: ic("headerFooter"), enabled: ready && may("headerFooter") && !!held?.headerFooter, run: removeHeaderFooter },
    { id: "pages.removeBates", label: t("cmd.removeBates"), group: G.pages, icon: ic("bates"), enabled: ready && may("bates") && !!held?.bates, run: removeBates },
    { id: "pages.removeWatermark", label: t("cmd.removeWatermark"), group: G.pages, icon: ic("stamp"), enabled: ready && may("watermark") && !!held?.watermark, run: removeWatermarkMark },
    { id: "comments.highlight", label: t("cmd.highlightSelection"), group: G.comments, icon: ic("highlight"), enabled: hasSel, run: () => textSel && markup("highlight", textSel) },
    { id: "comments.underline", label: t("cmd.underlineSelection"), group: G.comments, icon: ic("underline"), enabled: hasSel, run: () => textSel && markup("underline", textSel) },
    { id: "comments.strike", label: t("cmd.strikeSelection"), group: G.comments, icon: ic("strikeout"), enabled: hasSel, run: () => textSel && markup("strikeout", textSel) },
    { id: "comments.delete", label: t("cmd.deleteComment"), group: G.comments, shortcut: "Delete", icon: ic("trash"), enabled: !!picked, palette: false, run: removePicked },
    ...(["comments", "bookmarks", "pages", "fields", "layers", "attachments", "properties"] as const).map((p) => ({ id: `panel.${p}`, label: t(`cmd.show_${p}`), group: G.panels, enabled: ready, run: () => (p === "attachments" && setShowAttachments(true), openRight(p)) })),
    { id: "edit.undo", label: t("cmd.undo"), group: G.edit, shortcut: "Mod+Z", enabled: doc.canUndo, run: () => void doc.undo() },
    { id: "edit.redo", label: t("cmd.redo"), group: G.edit, shortcut: "Mod+Shift+Z", enabled: doc.canRedo, run: () => void doc.redo() },
    { id: "edit.escape", label: t("cancel"), group: G.edit, shortcut: "Escape", palette: false, enabled: !dialog && !picker && !asking && !commands_open() && !!(mode || pending || selected || findOpen || tool !== "select"), run: () => (pending ? setPending(null) : findOpen ? setFindOpen(false) : selected ? setSelected(null) : view?.escape?.() ? undefined : mode ? setMode(null) : setTool("select")) },
  ];
  const commands = useCommands(commandList, { scope: root });
  searchOpen.current = commands.searchOpen;

  // ── print: the pages drawn as images, in a print-only layer ──
  const print = async () => {
    if (!pdf) return;
    await run(t("cmd.print"), async () => {
      const ready = await printReady(pdf);
      const layer = document.createElement("div");
      layer.className = "pdf-print";
      for (let i = 0; i < ready.pageCount; i++) {
        const img = document.createElement("img");
        img.src = await thumbnail(ready, i, 1275);
        layer.append(img);
      }
      document.body.append(layer);
      document.body.classList.add("pdf-printing");
      try {
        window.print();
      } finally {
        document.body.classList.remove("pdf-printing");
        layer.remove();
        void ready.close();
      }
    });
  };

  // ── the overlay on each page ──
  const fillable = !mode || mode === "fillsign" || mode === "comment";
  const overlay = (page: number, vp: Viewport) => {
    const out: ReactNode[] = [];
    // find hits
    hits.forEach((h, i) => {
      if (h.page !== page) return;
      h.rects.forEach((r, j) => out.push(<span key={`h${i}.${j}`} data-hit={i === hit ? "current" : ""} style={{ position: "absolute", ...boxOf(vp, r), background: i === hit ? "rgb(255 150 0 / .45)" : "rgb(255 220 0 / .35)", mixBlendMode: "multiply", pointerEvents: "none" }} />));
    });
    // form fields: inputs to fill, outlines when highlighted, places to sign
    if (fillable && tool === "select")
      for (const f of info.fields) {
        if (f.readOnly) continue;
        f.widgets.forEach((w, wi) => {
          if (w.page !== page) return;
          const b = boxOf(vp, w.rect);
          const key = `f${f.name}.${wi}`;
          // The input covers the field's drawn appearance (the canvas draws the value too).
          const tint = highlightFields || mode === "fillsign" ? "rgb(232 237 255)" : "#fff";
          const base = { position: "absolute" as const, ...b, pointerEvents: "auto" as const, background: tint, fontSize: Math.max(8, Math.min(16, b.height * 0.62)), color: "#111" };
          if (f.type === "signature") {
            const signed = info.signatures.find((s) => s.field === f.name)?.signed;
            if (!signed)
              out.push(
                <button key={key} type="button" data-sign-field={f.name} title={t("fill.signHere")} onClick={() => place(page, undefined, w.rect, "signature")} style={{ ...base, border: "1px dashed rgb(80 100 200 / .6)", color: "rgb(60 80 180)" }} className="text-[11px]">
                  {t("fill.signHere")}
                </button>,
              );
          } else if (f.type === "text")
            out.push(
              f.multiline ? (
                <textarea key={`${key}:${String(f.value)}`} aria-label={f.name} data-fill={f.name} defaultValue={String(f.value ?? "")} onBlur={(e) => e.currentTarget.value !== String(f.value ?? "") && void run(t("fill.fill"), () => edits.fill(f.name, e.currentTarget.value))} style={{ ...base, resize: "none", padding: 2 }} className="pdf-field" />
              ) : (
                <input
                  key={`${key}:${String(f.value)}`}
                  aria-label={f.name}
                  data-fill={f.name}
                  defaultValue={String(f.value ?? "")}
                  maxLength={f.maxLength}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  onBlur={(e) => e.currentTarget.value !== String(f.value ?? "") && void run(t("fill.fill"), () => edits.fill(f.name, e.currentTarget.value))}
                  style={{ ...base, padding: "0 2px" }}
                  className="pdf-field"
                />
              ),
            );
          else if (f.type === "checkbox")
            out.push(<input key={key} type="checkbox" aria-label={f.name} data-fill={f.name} checked={!!f.value} onChange={(e) => void run(t("fill.fill"), () => edits.fill(f.name, e.target.checked))} style={{ ...base, margin: 0, opacity: highlightFields || mode === "fillsign" ? 0.6 : 0.01 }} />);
          else if (f.type === "radio") {
            const opt = f.options?.[wi];
            if (opt) out.push(<input key={key} type="radio" name={`pdf-${f.name}`} aria-label={`${f.name}: ${opt}`} data-fill={f.name} checked={f.value === opt} onChange={() => void run(t("fill.fill"), () => edits.fill(f.name, opt))} style={{ ...base, margin: 0, opacity: highlightFields || mode === "fillsign" ? 0.6 : 0.01 }} />);
          } else if (f.type === "dropdown" || f.type === "list")
            out.push(
              <select key={key} aria-label={f.name} data-fill={f.name} value={Array.isArray(f.value) ? f.value[0] ?? "" : String(f.value ?? "")} onChange={(e) => void run(t("fill.fill"), () => edits.fill(f.name, f.type === "list" ? [e.target.value] : e.target.value))} style={{ ...base, padding: 0 }} size={f.type === "list" ? Math.max(2, Math.floor(b.height / 16)) : undefined}>
                <option value="" />
                {(f.options ?? []).map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>,
            );
        });
      }
    else if (highlightFields && mode !== "prepare")
      for (const f of info.fields) for (const w of f.widgets) if (w.page === page) out.push(<span key={`o${f.name}${w.rect.join()}`} data-field-box={f.name} style={{ position: "absolute", ...boxOf(vp, w.rect), outline: "1px solid rgb(90 110 230 / .8)", background: "rgb(110 140 255 / .14)", pointerEvents: "none" }} title={f.name} />);
    // comments one can pick and drag
    if (tool === "select" && !mode)
      for (const a of info.annotations) {
        if (a.page !== page || !isObject(a)) continue;
        out.push(<ObjectHit key={`a${a.id}`} a={a} vp={vp} picked={a.id === selected} onPick={() => (setSelected(a.id), setTextSel(null))} onMove={(dx, dy) => void run(t("comments.move"), () => edits.move(a, dx, dy))} boxRef={a.id === selected ? pickedBox : undefined} />);
      }
    if (picked && picked.page === page && !isObject(picked))
      out.push(<span key="picked" ref={(n) => void (pickedBox.current = n)} data-picked="" style={{ position: "absolute", ...boxOf(vp, picked.rect), outline: "2px solid var(--accent)", outlineOffset: 2, pointerEvents: "none" }} />);
    // a note or text box being written
    if (pending?.page === page) {
      const [x, y] = screenPoint(vp, pending.at);
      out.push(<PendingEditor key="pending" t={t} x={x} y={y} kind={pending.kind} onCancel={() => setPending(null)} onPost={(text) => {
        const p = pending;
        setPending(null);
        if (!text.trim()) return;
        void run(toolName(p.kind), () =>
          p.kind === "note"
            ? edits.annotate(p.page, { type: "note", at: p.at, contents: text, ...style("note") }, "Note")
            : mode === "edit" && edits.content
              ? edits.content.addText(p.page, p.rect!, text, { size: optionsOf("textbox").size ?? 12, color: rgbOfSwatch(optionsOf("textbox").color) })
              : edits.annotate(p.page, { type: "freetext", rect: p.rect!, text, fontSize: optionsOf("textbox").size ?? 12, border: null, ...(author ? { author } : {}), textColor: rgbOfSwatch(optionsOf("textbox").color) }, "Text box"),
        );
      }} />);
    }
    const extra = view?.overlay?.(page, vp);
    if (extra) out.push(<span key="mode">{extra}</span>);
    return out;
  };

  // ── panels ──
  const threads = useMemo(() => threadsOf(info.annotations), [info.annotations]);
  const open = threads.filter((th) => !th.resolved).length;
  const tabs: { id: string; label: string; icon: string; dot?: boolean; content: () => ReactNode }[] = [];
  if (view?.right) tabs.push({ ...view.right, content: () => view.right!.content });
  if (ready) {
    tabs.push({ id: "comments", label: t("panels.comments"), icon: "comment", dot: open > 0 && rightTab !== "comments", content: () => <CommentsPanel ctx={ctx} selected={selected} onSelect={(id) => { setSelected(id); const a = info.annotations.find((x) => x.id === id); if (a) goTo(a.page, { rect: a.rect }); }} focusReply={focusReply} /> });
    tabs.push({ id: "bookmarks", label: t("panels.bookmarks"), icon: "bookmark", dot: info.outline.length > 0 && rightTab !== "bookmarks", content: () => <BookmarksPanel ctx={ctx} /> });
    tabs.push({ id: "pages", label: t("panels.pages"), icon: "copy", content: () => <PagesPanel ctx={ctx} rotation={rotation} /> });
    if (info.fields.length || mode === "prepare" || mode === "fillsign") tabs.push({ id: "fields", label: t("panels.fields"), icon: "form", dot: info.fields.length > 0 && rightTab !== "fields", content: () => <FieldsPanel ctx={ctx} preparing={mode === "prepare"} /> });
    if (info.layers.length) tabs.push({ id: "layers", label: t("panels.layers"), icon: "layers", dot: rightTab !== "layers", content: () => <LayersPanel ctx={ctx} visible={layerVis} onVisible={(id, on) => setLayerVis((v) => ({ ...v, [id]: on }))} /> });
    if (info.attachments.length || showAttachments) tabs.push({ id: "attachments", label: t("panels.attachments"), icon: "paperclip", dot: info.attachments.length > 0 && rightTab !== "attachments", content: () => <AttachmentsPanel ctx={ctx} /> });
    tabs.push({ id: "properties", label: t("panels.properties"), icon: "info", content: () => <PropertiesPanel ctx={ctx} checks={checks} onVerify={verify} /> });
  }
  const activeTab = tabs.find((x) => x.id === rightTab) ?? tabs[0];

  // ── banner ──
  const signed = info.signatures.filter((s) => s.signed);
  let banner: ReactNode = null;
  if (doc.blocked) banner = <Banner icon={<Icon name="warning" size={14} />} onDismiss={doc.dismissBlocked}>{doc.blocked}</Banner>;
  else if (error) banner = <Banner icon={<Icon name="warning" size={14} />} onDismiss={() => setError(null)}><span role="alert">{error}</span></Banner>;
  else if (doc.problem && status === "ready") banner = <Banner icon={<Icon name="warning" size={14} />}>{t("notWritten", { reason: doc.problem })}</Banner>;
  else if (ready && signed.length && !dismissed.has("sig")) {
    const c = checks;
    const bad = c?.some((x) => x.integrity === "broken");
    banner = (
      <Banner icon={<Icon name="certificate" size={14} />} action={c ? { label: t("sig.details"), run: () => openRight("properties") } : { label: t("sig.verify"), run: verify }} onDismiss={() => setDismissed((d) => new Set(d).add("sig"))}>
        <span data-banner-kind="signature">{!c ? t("banner.signed", { names: signed.map((s) => s.name || s.field).join(", ") }) : bad ? t("banner.signatureBroken") : c.every((x) => x.integrity === "unsigned" || (x.integrity === "intact" && x.coversWholeFile)) ? (c.every((x) => x.integrity === "unsigned" || x.signer?.trusted) ? t("banner.signatureValid") : t("banner.signatureUntrusted")) : c.every((x) => x.integrity === "intact" || x.integrity === "unsigned") ? t("banner.signatureChanged") : t("banner.signatureUnknown")}</span>
      </Banner>
    );
  } else if (ready && info.fields.length && !dismissed.has("fields") && mode !== "prepare")
    banner = (
      <Banner icon={<Icon name="form" size={14} />} action={{ label: highlightFields ? t("banner.hideFields") : t("banner.highlightFields"), run: () => setHighlightFields((h) => !h) }} onDismiss={() => setDismissed((d) => new Set(d).add("fields"))}>
        <span data-banner-kind="fields">{t("banner.fields", { count: info.fields.length })}</span>
      </Banner>
    );
  else if (ready && info.rights?.encrypted && !dismissed.has("protected"))
    banner = (
      <Banner icon={<Icon name="lock" size={14} />} action={{ label: t("banner.permissions"), run: () => openRight("properties") }} onDismiss={() => setDismissed((d) => new Set(d).add("protected"))}>
        <span data-banner-kind="protected">{info.rights.owner ? t("banner.protectedOwner") : t("banner.protected")}</span>
      </Banner>
    );

  // ── the comment options (a mode's bar, or the bar of a drawing tool in hand) ──
  const commentTools = COMMENT_TOOL_IDS as Tool[];
  const commentTool = COMMENT_TOOL_IDS.includes(tool) ? tool : "note";
  const [commentValue, setCommentOption] = commentOptions[commentTool]!;
  const swatchIcons = Object.fromEntries(SWATCHES.map((x) => [x.id, <span key={x.id} className="block h-3 w-3 rounded-full" style={{ background: css(x.rgb) }} />]));
  const commentBar = (
    <ModeBar
      ctx={ctx}
      title={mode === "comment" ? t("hub.comment") : toolName(tool)}
      tool={{ tool: pdfTool(commentTool)!, value: commentValue, onChange: setCommentOption, icons: { color: swatchIcons } }}
      {...(mode === "comment" ? {} : { primaryLabel: t("done"), onPrimary: () => setTool("select") })}
    >
      <span aria-hidden className="bg-line h-4 w-px shrink-0" />
      <span role="radiogroup" aria-label={t("comment.tool")} className="inline-flex shrink-0 items-center gap-0.5">
        {commentTools.map((x) => (
          <button key={x} type="button" role="radio" aria-checked={tool === x} aria-label={toolName(x)} title={toolName(x)} onClick={() => setTool(x)} className={cn("grid h-6 w-6 place-items-center rounded-sm", tool === x ? "bg-accent-soft text-text-strong" : "text-text-soft hover:bg-panel-3")}>
            <Icon name={x === "note" ? "note" : (x as IconName)} size={14} />
          </button>
        ))}
      </span>
      <OptionField label={t("comment.author")}>
        <input aria-label={t("comment.author")} placeholder={t("comments.anonymous")} value={author} onChange={(e) => setAuthor(e.target.value)} className="border-line text-text h-6 w-32 rounded-sm border bg-transparent px-1.5 text-[11.5px] outline-none" />
      </OptionField>
    </ModeBar>
  );
  const drawingTool = !mode && tool !== "select" && tool !== "hand" && tool !== "sign";
  const options = mode === "comment" || drawingTool ? commentBar : view?.bar ?? null;

  // ── selection palette (text, or a picked comment) ──
  const paletteActions: SelectionPaletteAction[] = textSel
    ? ([
        { id: "highlight", type: "icon", glyph: <Icon name="highlight" size={14} />, label: toolName("highlight"), onSelect: () => markup("highlight", textSel) },
        { id: "underline", type: "icon", glyph: <Icon name="underline" size={14} />, label: toolName("underline"), onSelect: () => markup("underline", textSel) },
        { id: "strikeout", type: "icon", glyph: <Icon name="strikeout" size={14} />, label: toolName("strikeout"), onSelect: () => markup("strikeout", textSel) },
        { id: "copy", type: "icon", glyph: <Icon name="copy" size={14} />, label: t("palette.copy"), onSelect: () => (void navigator.clipboard?.writeText(textSel.text), setTextSel(null)) },
        { id: "redact", type: "icon", glyph: <Icon name="redact" size={14} />, label: t("palette.redact"), onSelect: () => { const s = textSel; setMode("redact"); requestAnimationFrame(() => modes.redact?.text?.(s)); } },
      ] satisfies SelectionPaletteAction[]).filter((a) => (a.id === "copy" ? !rights?.encrypted || rights.owner || rights.permissions.copying : a.id === "redact" ? may("redact") : may("comment")))
    : picked
      ? [
          { id: "reply", type: "icon", glyph: <Icon name="reply" size={14} />, label: t("comments.reply"), onSelect: () => (openRight("comments"), setFocusReply((n) => n + 1)) },
          { id: "color", type: "dropdown", glyph: <span className="block h-3 w-3 rounded-full" style={{ background: css(picked.color) }} />, label: t("comment.color"), items: SWATCHES.map((s) => ({ value: s.id, label: tFull(`editors.pdf.values.Swatch.${s.id}`), onSelect: () => void run(t("comment.color"), () => edits.setColor(picked, s.rgb)) })) },
          { id: "delete", type: "icon", glyph: <Icon name="trash" size={14} />, label: t("comments.delete"), destructive: true, onSelect: removePicked },
        ]
      : [];
  const anchor = textSel ? textSel.box : picked && pickedBox.current ? (() => { const r = pickedBox.current!.getBoundingClientRect(); return { top: r.top, left: r.left, width: r.width, height: r.height }; })() : null;

  // ── the frame ──
  const hub = (
    <ToolHub
      task={task === "all" ? undefined : task}
      tools={available.flatMap((h) => [
        { id: h.id, label: hubName(h.id), icon: <Icon name={h.id === "protect" && unprotecting ? "unlock" : MODE_ICON[h.id]} size={16} />, hue: h.hue, tasks: h.tasks, run: () => hubRun(h.id) },
        // Header & footer and Bates numbering are operations on the pages, listed after Organize pages.
        ...(h.id === "organize" ? (["headerFooter", "bates"] as const).filter(may).map((id) => ({ id, label: ctx.label(id), icon: <Icon name={MODE_ICON[id]} size={16} />, hue: "green" as const, tasks: ["edit" as const], run: () => ctx.operate(id) })) : []),
      ])}
    />
  );
  const hintsFor = (): Hint[] => {
    if (mode === "organize") return [{ keys: t("keys.click"), text: t("hint.organizeClick") }, { keys: t("keys.drag"), text: t("hint.organizeDrag") }, { keys: t("keys.shiftClick"), text: t("hint.organizeShift") }];
    if (mode === "redact") return [{ keys: t("keys.drag"), text: t("hint.redactDrag") }, { keys: t("keys.selectText"), text: t("hint.redactText") }];
    if (mode === "prepare") return [{ keys: t("keys.drag"), text: t("hint.prepareDrag") }, { keys: t("keys.click"), text: t("hint.prepareClick") }, { keys: t("keys.drag"), text: t("hint.prepareMove") }];
    if (mode === "stamp") return [{ keys: t("keys.click"), text: t("hint.stampClick") }, { keys: t("keys.drag"), text: t("hint.stampDrag") }];
    if (mode === "edit" && tool === "select" && edits.content) return [{ keys: t("keys.click"), text: t("hint.editClick") }, { keys: t("keys.drag"), text: t("hint.editDrag") }];
    if (tool === "certbox") return [{ keys: t("keys.drag"), text: t("hint.certDrag") }];
    if (tool === "select") return picked ? [{ keys: t("keys.drag"), text: t("hint.moveComment") }, { keys: "Delete", text: t("hint.deleteComment") }] : [{ keys: t("keys.drag"), text: t("hint.selectText") }, { keys: showShortcut("Mod+F"), text: t("hint.find") }, { keys: showShortcut("Mod+K"), text: t("hint.commands") }];
    return [{ keys: GESTURE[tool] === "point" ? t("keys.click") : t("keys.drag"), text: t(`hint.${tool}`) }];
  };
  const page = info.pages[current];
  const labels = info.labels;
  const statusBar = ready ? (
    <StatusBar
      zoom={{ value: zoomValue, onChange: setZoom, onFit: () => setFit("page"), presets: PRESETS, min: 0.1, max: 8 }}
      navigator={{
        index: current + 1,
        count: pdf!.pageCount,
        onChange: (i) => goTo(i - 1),
        label: t("status.page"),
        ...(labels ? { display: (i: number) => labels[i - 1] ?? String(i), parse: (s: string) => { const at = labels.indexOf(s.trim()); if (at >= 0) return at + 1; const n = parseInt(s, 10); return Number.isFinite(n) ? n : null; } } : {}),
      }}
      hints={busy ? [{ keys: busy, text: "…" }] : hintsFor()}
      facts={[page ? sizeText(page.width, page.height) : "", t("pages", { count: pdf!.pageCount })]}
    >
      <span className="inline-flex items-center gap-0.5" role="group" aria-label={t("status.view")}>
        {([["single", "single"], ["scroll", "scroll"], ["two", "twoUp"]] as const).map(([l, i]) => (
          <button key={l} type="button" aria-pressed={layout === l} aria-label={t(`cmd.${l === "two" ? "two" : l}`)} title={t(`cmd.${l === "two" ? "two" : l}`)} onClick={() => setLayout(l)} className={cn(iconButton, "h-5 w-5", layout === l && "text-text")}>
            <Icon name={i} size={12} />
          </button>
        ))}
        <button type="button" aria-label={t("cmd.fitWidth")} title={t("cmd.fitWidth")} aria-pressed={fit === "width"} onClick={() => setFit("width")} className={cn(iconButton, "h-5 w-5", fit === "width" && "text-text")}>
          <Icon name="fitWidth" size={12} />
        </button>
        <button type="button" aria-label={t("cmd.rotateViewCw")} title={t("cmd.rotateViewCw")} onClick={() => setRotation((r) => (r + 90) % 360)} className={cn(iconButton, "h-5 w-5", rotation !== 0 && "text-text")}>
          <Icon name="rotateCw" size={12} />
        </button>
        <button type="button" aria-label={dark ? t("cmd.lightPages") : t("cmd.darkPages")} title={dark ? t("cmd.lightPages") : t("cmd.darkPages")} aria-pressed={dark} onClick={() => setDark((d) => !d)} className={cn(iconButton, "h-5 w-5", dark && "text-text")}>
          <Icon name="dark" size={12} />
        </button>
      </span>
    </StatusBar>
  ) : undefined;

  const toolbar = (
    <div className="flex h-full w-full min-w-0 items-stretch">
      <TaskTabs
        inRow
        label={t("tasks.label")}
        tabs={(["all", "read", "edit", "convert", "sign"] as const).map((id) => ({ id, label: t(`tasks.${id}`) }))}
        active={task}
        onChange={setTask}
        end={
          <>
            <button type="button" onClick={() => commands.setSearchOpen(true)} className="border-line text-muted hover:text-text-soft inline-flex h-6 w-56 min-w-6 shrink items-center gap-2 overflow-hidden rounded-full border px-2.5 text-[11.5px]" aria-label={t("findTools")} title={t("findTools")}>
              <Icon name="search" size={12} />
              <span className="flex-1 truncate text-left">{t("findTools")}</span>
              <kbd className="font-mono text-[10px]">{showShortcut("Mod+K")}</kbd>
            </button>
            {ready && (
              <button type="button" aria-label={t("cmd.print")} title={t("cmd.print")} onClick={() => void print()} className={iconButton}>
                <Icon name="print" size={14} />
              </button>
            )}
          </>
        }
      />
      {/* The mode's options share the one row; a long bar scrolls inside it rather than adding a second row. */}
      {options && <div className="border-line flex min-w-0 shrink items-center overflow-x-auto border-l">{options}</div>}
    </div>
  );

  const note = "mx-auto mt-16 max-w-lg text-[13px] text-text-soft";
  const emptyCode = doc.isCode && status === "ready" && !pdf;
  const body =
    status === "password" ? (
      <PasswordForm t={t} wrong={doc.wrongPassword} onOpen={(p) => void doc.unlock(p)} />
    ) : status === "failed" ? (
      <div className={note}>{t("failed", { reason: doc.problem ?? "" })}</div>
    ) : status === "opening" || (status === "building" && !pdf) ? (
      <div className={note}>{status === "opening" ? t("opening") : t("building")}</div>
    ) : emptyCode ? (
      <div className="mx-auto mt-16 flex max-w-md flex-col items-start gap-3 text-[13px]">
        <div className="text-text">{t("empty")}</div>
        <p className="text-text-soft leading-relaxed">{t("emptyTeach")}</p>
        <div className="flex gap-2">
          <button type="button" className={cn(pill, primary)} onClick={() => void pick({ title: t("organize.insertFrom"), accept: [".pdf"], multiple: true }).then(async (fs) => { for (const f of fs) await run(t("organize.insertFrom"), () => edits.insertFrom(doc.codeDoc?.pages.length ?? 0, f.ref, f.bytes)); })}>
            {t("organize.insertFrom")}
          </button>
          <button type="button" className={pill} onClick={() => void run(t("organize.insertBlank"), () => edits.insertBlank(0, [612, 792]))}>
            {t("organize.insertBlank")}
          </button>
        </div>
      </div>
    ) : !pdf ? (
      <div className={note}>{t("empty")}</div>
    ) : (
      <Viewer
        pdf={pdf}
        scale={scale}
        rotation={rotation}
        layout={layout}
        dark={dark}
        layers={info.layers.length ? Object.fromEntries(info.layers.map((l) => [l.id, layerVis[l.id] ?? l.visible])) : null}
        current={current}
        onCurrent={setCurrent}
        scrollTo={scrollReq}
        scroller={scroller}
        gesture={GESTURE[tool]}
        hand={tool === "hand"}
        onGesture={onGesture}
        onTextSelect={onTextSelect}
        overlay={overlay}
      />
    );

  return (
    <FocusFrame
      fileName={props.fileName}
      kind={t("kind")}
      onExit={() => props.onClose?.()}
      modes={(ready || emptyCode) && !(mode && view?.canvas) ? toolModes : undefined}
      activeMode={tool}
      onModeChange={(id) => setTool(id as Tool)}
      toolbar={toolbar}
      leftPanels={[{ id: "tools", label: t("hub.title"), icon: "apps", content: hub }]}
      revealLeft="tools"
      rightTabs={tabs.map(({ id, label, icon, dot }) => ({ id, label, icon, ...(dot ? { dot } : {}) }))}
      rightActiveTab={activeTab?.id}
      onRightTabChange={setRightTab}
      right={activeTab?.content()}
      {...(revealRight ? { revealRight } : {})}
      status={statusBar}
      onUndo={() => void doc.undo()}
      onRedo={() => void doc.redo()}
      canUndo={doc.canUndo}
      canRedo={doc.canRedo}
      {...(doc.isCode ? { onSave: () => void doc.saveCode(), saveState: doc.untitled ? ("idle" as const) : doc.saving ? ("saving" as const) : ("saved" as const) } : {})}
    >
      <div ref={root} className="relative flex h-full min-h-0 flex-col" data-pdf-app="" data-op-root="">
        <style>{TEXT_LAYER_CSS + FIELD_CSS}</style>
        {banner}
        {view?.canvas && mode ? (
          <div className="min-h-0 flex-1">{view.canvas}</div>
        ) : (
          <div
            ref={scroller}
            // A page is placed in x as printed, and its text layer by inline `left`, in every language.
            dir="ltr"
            tabIndex={-1}
            onKeyDown={(e) => {
              // One page at a time: the page keys turn the page (a scroll has nothing to scroll to).
              if (layout !== "single" || !pdf || e.target !== e.currentTarget) return;
              const dir = ["ArrowRight", "ArrowDown", "PageDown", " "].includes(e.key) ? 1 : ["ArrowLeft", "ArrowUp", "PageUp"].includes(e.key) ? -1 : 0;
              if (dir && current + dir >= 0 && current + dir < pdf.pageCount) (e.preventDefault(), goTo(current + dir));
            }}
            className="bg-panel-2 relative min-h-0 flex-1 overflow-auto outline-none" data-pdf-pages={pdf?.pageCount ?? 0} data-pdf-status={status} data-pdf-tool={tool} data-pdf-layout={layout} onPointerDown={(e) => { if (selected && !(e.target as HTMLElement).closest("[data-object-hit]")) setSelected(null); }}>
            {body}
          </div>
        )}
        {findOpen && ready && (
          <div role="search" className="border-line bg-panel shadow-pop absolute right-4 top-3 z-40 flex h-9 items-center gap-1 rounded-md border pl-2.5 pr-1 text-[12px]" data-find="">
            <Icon name="search" size={13} />
            <input ref={findField} aria-label={t("find.label")} placeholder={t("find.placeholder")} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") (e.preventDefault(), step(e.shiftKey ? -1 : 1)); if (e.key === "Escape") (e.stopPropagation(), setFindOpen(false), setHits([])); }} className="text-text h-full w-48 border-0 bg-transparent outline-none" />
            <span className="text-muted min-w-14 text-right font-mono text-[11px] tabular-nums" data-find-count="">{query.trim() ? (hits.length ? t("find.count", { at: hit + 1, count: hits.length }) : t("find.none")) : ""}</span>
            <button type="button" aria-pressed={matchCase} aria-label={t("find.matchCase")} title={t("find.matchCase")} onClick={() => setMatchCase((m) => !m)} className={cn(iconButton, "font-mono text-[11px]", matchCase && "text-text bg-accent-soft")}>Aa</button>
            <button type="button" aria-pressed={wholeWord} aria-label={t("find.wholeWord")} title={t("find.wholeWord")} onClick={() => setWholeWord((m) => !m)} className={cn(iconButton, "font-mono text-[10px] underline", wholeWord && "text-text bg-accent-soft")}>ab</button>
            <button type="button" aria-label={t("find.previous")} title={t("find.previous")} disabled={!hits.length} onClick={() => step(-1)} className={iconButton}><Icon name="up" size={13} /></button>
            <button type="button" aria-label={t("find.next")} title={t("find.next")} disabled={!hits.length} onClick={() => step(1)} className={iconButton}><Icon name="down" size={13} /></button>
            <button type="button" aria-label={t("find.close")} title={t("find.close")} onClick={() => (setFindOpen(false), setHits([]))} className={iconButton}><Icon name="x" size={13} /></button>
          </div>
        )}
        {paletteActions.length > 0 && anchor && <SelectionPalette actions={paletteActions} anchorRect={anchor} editorId="pdf" selectionKind={textSel ? "text" : "comment"} labelled={false} onDismiss={() => (setTextSel(null), setSelected(null))} />}
        {toast && (
          <div role="status" aria-live="polite" className="border-line bg-panel text-text shadow-pop absolute bottom-4 left-1/2 z-50 max-w-[80%] -translate-x-1/2 truncate rounded-md border px-3 py-1.5 text-[12px]" data-toast="">
            {toast}
          </div>
        )}
        {asking && (
          <SignatureDialog
            ctx={ctx}
            initials={asking.initials}
            onClose={() => setAsking(null)}
            onDone={(s) => {
              const then = asking.then;
              setAsking(null);
              if (asking.initials) setInitials(s);
              else setSignature(s);
              setSignKind(asking.initials ? "initials" : "signature");
              setToolNow("sign");
              if (then) {
                const h = asking.initials ? 32 : 46;
                const r = then.rect ?? rectAround(then.at!, h * s.aspect, h);
                void run(toolName("sign"), () => edits.sign(then.page, r, s.mark, author || undefined));
              }
            }}
          />
        )}
        {picker && <Picker t={t} props={props} opts={picker} code={doc.isCode} onDone={(files) => (picker.resolve(files), setPicker(null))} />}
        {dialog}
        {operation && (
          <OpPanel
            id={operation.id}
            key={operation.id}
            open
            button={false}
            onOpenChange={(o) => !o && setOperation(null)}
            label={ctx.label(operation.id)}
            render={(close) => {
              const removes = operation.id === "headerFooter" ? (held?.headerFooter ? removeHeaderFooter : null) : operation.id === "bates" ? (held?.bates ? removeBates : null) : operation.id === "watermark" ? (held?.watermark ? removeWatermarkMark : null) : null;
              return (
                <OperationPanelBody
                  op={pdfOperation(operation.id)!}
                  ctx={opCtx}
                  pick={opPick}
                  onDone={close}
                  revision={pdf}
                  {...(operation.values ? { values: operation.values } : {})}
                  {...(operation.id === "compress" ? { aside: (_params, state) => <CompressPreview state={state} /> } : {})}
                  {...(operation.id === "headerFooter" ? { aside: (params, state) => <HeaderFooterTokens params={params} state={state} /> } : {})}
                  {...(operation.id === "bates" ? { aside: (params) => <BatesRange params={params} pages={pdf?.pageCount ?? 0} /> } : {})}
                  {...(removes
                    ? {
                        actions: (
                          <button type="button" className={pill} data-remove="" onClick={() => (removes(), close())}>
                            {t("hf.remove")}
                          </button>
                        ),
                      }
                    : {})}
                />
              );
            }}
          />
        )}
        <ToolSearch commands={commands} />
      </div>
    </FocusFrame>
  );
}

const FIELD_CSS = `
.pdf-field{border:0;outline:none;font-family:Helvetica,Arial,sans-serif}
.pdf-field:focus{background:rgb(110 140 255 / .22)!important;box-shadow:inset 0 0 0 1px rgb(90 110 230)}
`;

/** A comment drawn as an object: a box to pick it and drag it (the move is written when the drag ends). */
function ObjectHit({ a, vp, picked, onPick, onMove, boxRef }: { a: AnnotationInfo; vp: Viewport; picked: boolean; onPick: () => void; onMove: (dx: number, dy: number) => void; boxRef?: { current: HTMLElement | null } }) {
  const [drag, setDrag] = useState<{ x: number; y: number; dx: number; dy: number } | null>(null);
  const b = boxOf(vp, a.rect);
  return (
    <span
      ref={(n) => void (boxRef && (boxRef.current = n))}
      data-object-hit={a.id}
      data-subtype={a.subtype}
      role="button"
      tabIndex={-1}
      aria-label={a.contents || a.subtype}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        onPick();
        setDrag({ x: e.clientX, y: e.clientY, dx: 0, dy: 0 });
      }}
      onPointerMove={(e) => drag && setDrag({ ...drag, dx: e.clientX - drag.x, dy: e.clientY - drag.y })}
      onPointerUp={() => {
        if (!drag) return;
        setDrag(null);
        if (Math.hypot(drag.dx, drag.dy) < 3) return;
        const [x0, y0] = pdfPoint(vp, b.left, b.top), [x1, y1] = pdfPoint(vp, b.left + drag.dx, b.top + drag.dy);
        onMove(x1 - x0, y1 - y0);
      }}
      style={{ position: "absolute", left: b.left + (drag?.dx ?? 0), top: b.top + (drag?.dy ?? 0), width: b.width, height: b.height, cursor: "move", pointerEvents: "auto", outline: picked ? "2px solid var(--accent)" : undefined, outlineOffset: 2 }}
    />
  );
}

function PendingEditor({ t, x, y, kind, onPost, onCancel }: { t: (k: string) => string; x: number; y: number; kind: "note" | "textbox"; onPost: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState("");
  return (
    <div className="border-line bg-panel shadow-pop absolute z-10 flex w-60 flex-col gap-1.5 rounded-md border p-2" style={{ left: x, top: y, pointerEvents: "auto" }} data-pending={kind} onPointerDown={(e) => e.stopPropagation()}>
      <textarea
        autoFocus
        aria-label={kind === "note" ? t("pending.note") : t("pending.textbox")}
        placeholder={kind === "note" ? t("pending.note") : t("pending.textbox")}
        value={text}
        rows={3}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") (e.stopPropagation(), onCancel());
          if (e.key === "Enter" && !e.shiftKey) (e.preventDefault(), onPost(text));
        }}
        className={cn(fieldClass, "h-auto resize-none py-1")}
      />
      <div className="flex justify-end gap-1.5">
        <button type="button" className={pill} onClick={onCancel}>
          {t("cancel")}
        </button>
        <button type="button" className={cn(pill, primary)} disabled={!text.trim()} onClick={() => onPost(text)}>
          {t("pending.post")}
        </button>
      </div>
    </div>
  );
}

function PasswordForm({ t, wrong, onOpen }: { t: (k: string) => string; wrong: boolean; onOpen: (password: string) => void }) {
  const [password, setPassword] = useState("");
  return (
    <form
      className="mx-auto mt-16 flex max-w-sm flex-col gap-3 text-[13px]"
      onSubmit={(e) => {
        e.preventDefault();
        onOpen(password);
      }}
    >
      <div className="text-text-strong flex items-center gap-2 text-[14px] font-medium">
        <Icon name="lock" size={15} />
        {t("password.title")}
      </div>
      <div className="text-text-soft">{t("password.prompt")}</div>
      <label className="flex flex-col gap-1">
        {t("password.label")}
        <input type="password" autoFocus autoComplete="off" aria-label={t("password.label")} value={password} onChange={(e) => setPassword(e.target.value)} className={fieldClass} />
      </label>
      {wrong ? <div className="text-[color:var(--bad)]">{t("password.wrong")}</div> : null}
      <button type="submit" className={cn(pill, primary, "self-start")}>
        {t("password.open")}
      </button>
    </form>
  );
}

/** Files of this document's folder (and below) to use, or one from this computer (a `.pdf` only: code names refs). */
function Picker({ t, props, opts, code, onDone }: { t: (k: string, v?: Record<string, string | number>) => string; props: EditorSurfaceProps; opts: PickOptions; code: boolean; onDone: (files: Picked[]) => void }) {
  const [files, setFiles] = useState<{ id: string; name: string }[] | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const ok = (name: string) => !opts.accept.length || opts.accept.some((x) => name.toLowerCase().endsWith(x));
  useEffect(() => {
    void (props.listFiles?.("project") ?? Promise.resolve([])).then(
      (all) => setFiles(all.filter((m) => ok(m.name) && m.id !== (opts.exclude ?? props.fileName)).map((m) => ({ id: m.id, name: m.name })).sort((a, b) => a.id.localeCompare(b.id)).slice(0, 400)),
      () => setFiles([]),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const take = async () => {
    const out: Picked[] = [];
    for (const id of chosen) {
      const b = (await props.readFileById?.(id)) ?? (await props.readSibling(id));
      if (b) out.push({ ref: id, name: id.split("/").pop() ?? id, bytes: new Uint8Array(b) });
    }
    onDone(out);
  };
  const shown = (files ?? []).filter((f) => !filter || f.id.toLowerCase().includes(filter.toLowerCase()));
  return (
    <Dialog
      title={opts.title}
      wide
      onClose={() => onDone([])}
      footer={
        <>
          {!code && (
            <>
              <input
                ref={input}
                type="file"
                hidden
                multiple={opts.multiple}
                accept={opts.accept.join(",")}
                onChange={async (e) => {
                  const fs = [...(e.target.files ?? [])];
                  onDone(await Promise.all(fs.map(async (f) => ({ ref: f.name, name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }))));
                }}
              />
              <button type="button" className={cn(pill, "mr-auto")} onClick={() => input.current?.click()}>
                {t("picker.computer")}
              </button>
            </>
          )}
          <button type="button" className={pill} onClick={() => onDone([])}>
            {t("cancel")}
          </button>
          <button type="button" className={cn(pill, primary)} disabled={!chosen.length} onClick={() => void take()}>
            {opts.multiple && chosen.length > 1 ? t("picker.useMany", { count: chosen.length }) : t("picker.use")}
          </button>
        </>
      }
    >
      <input aria-label={t("picker.filter")} placeholder={t("picker.filter")} value={filter} onChange={(e) => setFilter(e.target.value)} className={cn(fieldClass, "mb-2")} />
      {files === null ? (
        <p className="text-muted py-3">{t("picker.reading")}</p>
      ) : !shown.length ? (
        <Empty title={t("picker.noneTitle")} text={t("picker.noneText", { kinds: opts.accept.join(", ") || "*" })} />
      ) : (
        <ul role="listbox" aria-multiselectable={!!opts.multiple} aria-label={opts.title} className="border-line max-h-72 overflow-y-auto rounded-sm border">
          {shown.map((f) => {
            const on = chosen.includes(f.id);
            return (
              <li
                key={f.id}
                role="option"
                aria-selected={on}
                data-pick={f.id}
                onClick={() => setChosen((c) => (opts.multiple ? (on ? c.filter((x) => x !== f.id) : [...c, f.id]) : [f.id]))}
                onDoubleClick={() => !opts.multiple && (setChosen([f.id]), void Promise.resolve().then(take))}
                className={cn("flex h-7 cursor-default items-center gap-2 px-2.5 text-[12px]", on ? "bg-accent-soft text-text-strong" : "hover:bg-panel-3")}
              >
                <Icon name="file" size={13} />
                <span className="min-w-0 flex-1 truncate">{f.name}</span>
                {f.id !== f.name && <span className="text-muted max-w-[45%] truncate text-[11px]">{f.id.slice(0, -f.name.length - 1)}</span>}
                {opts.multiple && on && <span className="text-muted font-mono text-[10.5px]">{chosen.indexOf(f.id) + 1}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}
