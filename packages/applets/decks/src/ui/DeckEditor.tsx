"use client";

/**
 * DECK EDITOR — the slides editor, in the creative studio's grammar (docs/creative-apps.md § docs and decks):
 *   • tool row  — the tools (select, text, shapes, line, image) lead it: a click on the slide places an element of
 *     its default size, a drag draws its box
 *   • left dock — the slide sorter (and the asset library)
 *   • stage     — the slide at its aspect, fitted and centred; the context bar floats under a selection
 *   • right dock — Properties (transform, appearance, text, align, quick actions; with nothing selected the slide
 *     and the deck's style), Layers, Notes
 *   • status bar — zoom, slide n / N, the hint line, the preflight dot
 *   • header    — undo, redo, Present
 * Every command is in Ctrl+K and the shell's palette.
 *
 * The state is a `DeckGraph` (an op-graph), edited only through the pure `graph → graph` mutators in
 * `../document.ts`: the same functions the agent tools, the node dock and the eval harness use, so the editor and
 * every other consumer agree about what an edit means. The canvas is a `SlideStage` over the ONE `SlideSurface`, so
 * what the editor shows is the compiled scene every export consumes.
 *
 * A deck is code (`<name>.deck.tsx`, `.py` or `.rs`, docs/formats.md § a workbook, a page and a deck in code): the
 * file runs in the sandbox, the deck it declares is the document, and each edit is written back into the file in its
 * language (`../code-source.ts`) when the editor would autosave. A change to the file from elsewhere is shown. A new
 * deck starts as one title slide and becomes a file at its first save.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icons, cn, type DropMenuItem } from "@commandagi/ui";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { useCodeSession, useCodeWatch, type CodeSessionState } from "@commandagi/appkit-ui/codeSession";
import { pptxToDeck } from "../import-pptx";
import { CodeSourceBanners, ImportNotice, toast, toastError } from "@commandagi/appkit-ui";
import { runInWorker } from "@commandagi/document/code";
import { deckCode, emptyDeck } from "../code-source";
import { usePublishDeixisPicker, pickDomTargets } from "@commandagi/appkit-ui/editorDeixis";
import { FocusFrame } from "@commandagi/appkit-ui";
import { LoadingScreen } from "@commandagi/appkit-ui";
import { OpPanel, OperationPanelBody, useDeclaredCommands, type PickContext, type Operation, type Tool } from "@commandagi/appkit-ui";
import { useTranslations as useFullKeys } from "@commandagi/appkit-ui/i18n";
import { DECK_OPERATIONS, DECK_TOOLS, deckOperation, type DeckOperationContext } from "../operations";
import { deckFileParts, exportDeckFile, type DeckExportFormat, type DeckFile } from "../deck-operations";
import { isImageName } from "../export";
import { ExportLosses } from "./ExportLosses";
import { useDeckImages } from "./useDeckImages";
import { SelectionPalette, resolveSelectionPalette, track } from "@commandagi/appkit-ui";
import { ShellLibrary, useLibraryDrop, libraryName } from "@commandagi/appkit-ui";
import { StatusBar, ToolSearch, isAnnotating, isTyping, ownsKeys, useCommands, type Hint, type QuickAction, type ToolMode, type StudioCommand } from "@commandagi/appkit-ui/studio/creative";
import {
  STOCK_LAYOUT,
  addElement as addElementToGraph,
  addSlide as addSlideToGraph,
  deckSize,
  duplicateSlide as duplicateSlideInGraph,
  elementIds,
  layoutByName,
  layoutNodes,
  makeElement,
  masterNode,
  moveSlide as moveSlideInGraph,
  removeElement,
  removeSlide as removeSlideFromGraph,
  resolveDeck,
  resolvedTheme,
  setDeckStyle,
  setElementBox,
  setElementOrder,
  setElementParams,
  setMasterParams,
  setMasterTextStyle,
  setPlaceholder,
  setSlideLayout,
  setSlideParams,
  slideIds,
  slideLayout,
  slideNode,
  styleOfTheme,
  themeNode,
} from "../document";
import { parseInlineHtml, plainText, richTextFromPlain } from "../richtext";
import { clickUnit, groupElements, groupNames, groupsOf, normalizeGroups, restackUnits, selectedGroup as groupSelectedBy, selectionLevel, ungroupElements, unitsOf } from "../groups";
import { masterCards, masterViewSlide, PLACEHOLDER_ID, type MasterWords } from "../master";
import {
  DECK_NODE,
  type DeckBox,
  type DeckElementParams,
  type DeckGraph,
  type DeckImageParams,
  type DeckLayoutParams,
  type DeckNodeType,
  type DeckShapeParams,
  type DeckSlideParams,
  type DeckStyle,
  type DeckTextParams,
  type DeckThemeParams,
  type PlaceholderRole,
  type ResolvedElement,
  type ResolvedSlide,
} from "../types";
import { useTranslations } from "../messages";
import { SlideList } from "./SlideList";
import { MasterList } from "./MasterList";
import { MasterPanel } from "./MasterPanel";
import { Inspector } from "./Inspector";
import { Layers, type LayerElement } from "./Layers";
import { SlideStage, boundsOf, type StageTool } from "./SlideStage";
import { Present } from "./Present";
import { DeckGlyph } from "./glyphs";
import { createDecksSelectionPalette, type AlignEdge, type DecksSelection, type DistributeAxis } from "./selectionPalette";

import { literals } from "@commandagi/document/graph";
// ── the library (docs/regions.md § the library): the images a deck places by ref ─────────────────────────────
const LIBRARY_ACCEPTS = [".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp"];
/** A vector image places as a square; a raster image keeps the default 16:9 box. */
const SQUARE = /\.svg$/i;

type LoadPhase = { phase: "loading" } | { phase: "ready" } | { phase: "error"; message: string };

/** What a deck in code needs from the editor that shows it: the deck shown, and how to show another. */
interface CodeLink {
  code: CodeSessionState<DeckGraph, DeckGraph>;
  graph: { current: DeckGraph | null };
  show: { current: ((graph: DeckGraph) => void) | null };
}

export default function DeckEditor(props: EditorSurfaceProps) {
  const { fileName, url, onClose } = props;
  const t = useTranslations("editors.decks.editor");
  // A PowerPoint file opened here: read into a deck, saved as a new `<stem>.deck.tsx` beside it (the .pptx stays).
  const pptxFile = /\.pptx$/i.test(fileName);
  const [load, setLoad] = useState<LoadPhase>({ phase: "loading" });
  const [initial, setInitial] = useState<DeckGraph | null>(null);
  const graphRef = useRef<DeckGraph | null>(null);
  const showRef = useRef<((graph: DeckGraph) => void) | null>(null);
  const adapter = useMemo(() => deckCode(stem(fileName).replace(/\.deck$/i, "") || "Deck", fileName), [fileName]);
  const writeSibling = props.writeSibling;
  const code = useCodeSession<DeckGraph>({
    enabled: !pptxFile,
    fileName,
    untitled: props.untitled,
    saveNew: (text) => props.onSave(text, "text/plain"),
    nameNew: props.nameDocument,
    read: async (path) => (await props.readSibling?.(path)) ?? null,
    write: writeSibling,
    watchFile: props.watchFile,
    run: async (text) => adapter.declared(text.trim() ? await runInWorker({ path: fileName, source: text, inputs: {} }) : null),
    writeBack: adapter.writeBack,
    adopt: adapter.adopt,
    same: adapter.same,
    shown: () => graphRef.current,
    show: (graph) => showRef.current?.(graph),
  });
  const codeRef = useRef(code);
  codeRef.current = code;
  useCodeWatch(code.session, load.phase === "ready");

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        if (pptxFile) {
          const res = await fetch(url);
          if (!res.ok) throw new Error(t("error.loadFailed", { status: res.status }));
          const { graph: imported, losses } = pptxToDeck(new Uint8Array(await res.arrayBuffer()), stem(fileName));
          if (!alive) return;
          graphRef.current = imported;
          setInitial(imported);
          if (losses.length) toast(t("error.pptxLosses", { parts: losses.map((l) => t(`losses.${l.kind}`, { count: l.count })).join("; ") }), "info");
          setLoad({ phase: "ready" });
          return;
        }
        const graph = await codeRef.current.open();
        if (!alive) return;
        graphRef.current = graph;
        setInitial(graph);
        setLoad({ phase: "ready" });
      } catch (err) {
        if (!alive) return;
        setLoad({ phase: "error", message: err instanceof Error ? err.message : String(err) });
      }
    })();
    return () => {
      alive = false;
    };
    // One mount, one document (`url`): the name is not a reason to read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, pptxFile]);

  if (load.phase === "error")
    return <Shell fileName={fileName} onClose={onClose} message={load.message} url={url} />;
  if (load.phase === "loading" || !initial)
    return <Shell fileName={fileName} onClose={onClose} loading />;

  return (
    <DeckEditorInner
      {...props}
      canEdit={props.canEdit && (!!props.untitled || !!writeSibling)}
      initial={initial}
      codeLink={{ code, graph: graphRef, show: showRef }}
    />
  );
}

/** The stage's zoom presets. */
const ZOOMS = [0.25, 0.5, 0.75, 1, 1.5, 2] as const;
/** Edits closer together than this are one undo step (a drag, typing in a field). */
const COALESCE_MS = 600;
type PlaceTool = Exclude<StageTool, "select">;

/** What a deck has to fix before it is shown: a picture with no file, an element wholly off its slide. */
export interface Problem {
  slide: number;
  id: string;
  kind: "missingImage" | "offSlide";
}
export function preflight(slides: readonly ResolvedSlide[]): Problem[] {
  return slides.flatMap((s, slide) =>
    s.elements.flatMap((el): Problem[] => {
      if (el.type === DECK_NODE.image && !(el.params as DeckImageParams).src) return [{ slide, id: el.id, kind: "missingImage" }];
      const b = el.box;
      if (b.x >= s.size.width || b.y >= s.size.height || b.x + b.w <= 0 || b.y + b.h <= 0) return [{ slide, id: el.id, kind: "offSlide" }];
      return [];
    }),
  );
}

function DeckEditorInner(props: EditorSurfaceProps & { initial: DeckGraph; codeLink: CodeLink }) {
  const { fileId, fileName, canEdit, capability, importedFrom, onRename, onExport, onClose, initial, codeLink, onOpenPart, pickFile, onExportFile } = props;
  /** A PowerPoint file opened here: its deck is saved as a new `<stem>.deck.tsx` beside it. */
  const pptxFile = /\.pptx$/i.test(fileName);
  const t = useTranslations("editors.decks.editor");
  const full = useFullKeys("");

  const [graph, setGraph] = useState<DeckGraph>(initial);
  // The deck the code shows replaces the one shown.
  codeLink.graph.current = graph;
  codeLink.show.current = (next) => {
    codeLink.graph.current = next;
    setGraph(next);
    setDirty(false);
  };
  // An image element names its file by `src`; a file beside the deck is read for the stage and for an export.
  const images = useDeckImages(graph, props.readSibling);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [tool, setTool] = useState<StageTool>("select");
  const [editRequest, setEditRequest] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<"properties" | "layers" | "notes" | "master">("properties");
  // Master view: the master's or a layout's node id on the stage (PowerPoint's Slide Master); null shows the slides.
  const [masterView, setMasterView] = useState<string | null>(null);
  // Distribute's spacing, in slide units; null spaces evenly between the outer two.
  const [spacing, setSpacing] = useState<number | null>(null);
  const [editingText, setEditingText] = useState(false);
  const [presenting, setPresenting] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState<number | null>(null);
  const [fitRevision, setFitRevision] = useState(0);
  const [scale, setScale] = useState(1);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const history = useRef<{ past: DeckGraph[]; future: DeckGraph[]; at: number }>({ past: [], future: [], at: 0 });
  const [, setHistoryTick] = useState(0);

  const ids = useMemo(() => slideIds(graph), [graph]);
  const slides = useMemo(() => resolveDeck(graph), [graph]);
  const theme = useMemo(() => resolvedTheme(graph), [graph]);
  const style = useMemo(() => styleOfTheme(literals(themeNode(graph)!) as Partial<DeckThemeParams>), [graph]);
  const layouts = useMemo(() => layoutNodes(graph).map((n) => (literals(n) as unknown as DeckLayoutParams).name), [graph]);

  const clampedIndex = Math.min(currentIndex, Math.max(0, slides.length - 1));
  const slide = slides[clampedIndex];
  const slideId = ids[clampedIndex];
  const masterId = useMemo(() => masterNode(graph).id, [graph]);
  const masterLayout = masterView && masterView !== masterId ? (graph.nodes[masterView] ?? null) : null;
  const layoutName = masterLayout ? (literals(masterLayout) as unknown as DeckLayoutParams).name : null;
  /** Whose elements the stage edits: the slide's, the master's own; a layout's placeholders are not elements. */
  const ownerId: string | null = masterView ? (masterLayout ? null : masterId) : (slideId ?? null);

  // What the stage shows with words: a placeholder's prompt, a text style's sample.
  const promptFor = useCallback(
    (role: PlaceholderRole) => (role === "title" ? t("prompts.title") : role === "subtitle" ? t("prompts.subtitle") : t("prompts.body")),
    [t],
  );
  const words = useMemo<MasterWords>(
    () => ({ prompt: (ph) => promptFor(ph.role), sample: (role) => (role === "title" ? t("master.titleSample") : role === "subtitle" ? t("master.subtitleSample") : t("master.bodySample")) }),
    [promptFor, t],
  );
  // An empty placeholder shows its prompt on the stage (never in a thumbnail, Present or an export).
  const prompted = useMemo(() => {
    const ids = new Set<string>();
    if (!slide) return { slide, ids };
    const elements = slide.elements.map((el): ResolvedElement => {
      if (el.type !== DECK_NODE.text || !el.placeholder || plainText((el.params as DeckTextParams).text).trim()) return el;
      ids.add(el.id);
      return { ...el, params: { ...(el.params as DeckTextParams), text: richTextFromPlain(promptFor(el.placeholder.role)), color: "theme:muted" } as DeckTextParams };
    });
    return { slide: { ...slide, elements }, ids };
  }, [slide, promptFor]);
  const stageSlide: ResolvedSlide | undefined = useMemo(() => (masterView ? masterViewSlide(graph, masterView, words) : prompted.slide), [masterView, graph, words, prompted.slide]);
  const cards = useMemo(() => (masterView ? masterCards(graph).map((c) => ({ ...c, slide: masterViewSlide(graph, c.id, words) })) : []), [masterView, graph, words]);

  const selected = useMemo(() => stageSlide?.elements.filter((e) => selectedIds.includes(e.id)) ?? [], [stageSlide, selectedIds]);
  const single = selected.length === 1 ? selected[0]! : null;
  const currentLayout = slideId ? ((literals(slideLayout(graph, slideNode(graph, slideId))) as unknown as DeckLayoutParams | undefined)?.name ?? null) : null;

  // DEIXIS (docs/architecture/platform/SERVERLESS_OS.md §2g): report the selected elements (or, with nothing
  // selected, the slide being looked at), so an agent hears "they mean the title on slide 3".
  usePublishDeixisPicker(`deck:${fileId}`, (region) => {
    const hits = pickDomTargets(region, {
      selector: "[data-element-id]",
      toTarget: (node) => {
        const id = (node as HTMLElement).dataset.elementId;
        const el = id ? stageSlide?.elements.find((x) => x.id === id) : undefined;
        return el ? { node: el.id, label: `${kindOf(el.type)} on slide ${clampedIndex + 1}`, kind: kindOf(el.type) } : null;
      },
    });
    if (hits.length) return hits;
    if (selected.length) return selected.map((el) => ({ node: el.id, label: `${kindOf(el.type)} on slide ${clampedIndex + 1}`, kind: kindOf(el.type) }));
    return slideId ? [{ node: slideId, label: `slide ${clampedIndex + 1}`, kind: "slide" }] : [];
  });

  // ── mutation (always marks dirty; one undo step per gesture) ──
  const mutate = useCallback((fn: (g: DeckGraph) => DeckGraph) => {
    setGraph((g) => {
      const next = fn(g);
      if (next === g) return g;
      const h = history.current;
      const now = Date.now();
      if (now - h.at > COALESCE_MS) h.past.push(g);
      if (h.past.length > 200) h.past.shift();
      h.future = [];
      h.at = now;
      return next;
    });
    setDirty(true);
    setHistoryTick((n) => n + 1);
  }, []);
  const undo = useCallback(() => {
    const h = history.current;
    const prev = h.past.pop();
    if (!prev) return;
    setGraph((g) => (h.future.push(g), prev));
    h.at = 0;
    setDirty(true);
    setHistoryTick((n) => n + 1);
  }, []);
  const redo = useCallback(() => {
    const h = history.current;
    const next = h.future.pop();
    if (!next) return;
    setGraph((g) => (h.past.push(g), next));
    h.at = 0;
    setDirty(true);
    setHistoryTick((n) => n + 1);
  }, []);

  const patchSlide = useCallback((patch: Partial<DeckSlideParams>) => slideId && mutate((g) => setSlideParams(g, slideId, patch)), [mutate, slideId]);
  const patchElement = useCallback((id: string, patch: Partial<DeckElementParams>) => mutate((g) => setElementParams(g, id, patch)), [mutate]);
  const patchElements = useCallback(
    (targets: readonly string[], patch: Partial<DeckElementParams>) => mutate((g) => targets.reduce((acc, id) => setElementParams(acc, id, patch), g)),
    [mutate],
  );
  // A placeholder on a layout's stage (`ph:<name>`) moves the layout's placeholder; anything else is an element.
  const boxOf = useCallback(
    (g: DeckGraph, id: string, p: Partial<DeckBox>) => (id.startsWith(PLACEHOLDER_ID) && layoutName ? setPlaceholder(g, layoutName, id.slice(PLACEHOLDER_ID.length), { box: p }) : setElementBox(g, id, p)),
    [layoutName],
  );
  const patchBox = useCallback((id: string, patch: Partial<DeckBox>) => mutate((g) => boxOf(g, id, patch)), [mutate, boxOf]);
  const patchBoxes = useCallback(
    (patches: Record<string, Partial<DeckBox>>) => mutate((g) => Object.entries(patches).reduce((acc, [id, p]) => boxOf(acc, id, p), g)),
    [mutate, boxOf],
  );
  const commitText = useCallback(
    (id: string, html: string) => {
      setEditRequest(null);
      const text = parseInlineHtml(html);
      // An empty placeholder left empty stays as it was (its prompt is not text).
      if (prompted.ids.has(id) && !plainText(text).trim()) return;
      mutate((g) => setElementParams(g, id, { text } as Partial<DeckTextParams>));
    },
    [mutate, prompted.ids],
  );

  /** The ids a click on `id` selects: its outermost group's members, or itself. */
  const expand = useCallback((id: string) => (ownerId ? clickUnit(graph, ownerId, id) : [id]), [graph, ownerId]);
  const selectedGroup = useMemo(() => (ownerId ? groupSelectedBy(graph, ownerId, selectedIds) : null), [graph, ownerId, selectedIds]);
  /** The selection's units at its level (a group's members, or one element), as resolved elements. */
  const units = useMemo((): ResolvedElement[][] => {
    const byId = new Map(selected.map((e) => [e.id, e]));
    const lists = ownerId ? unitsOf(graph, ownerId, selected.map((e) => e.id)) : selected.map((e) => [e.id]);
    return lists.map((u) => u.map((id) => byId.get(id)).filter((e): e is ResolvedElement => !!e)).filter((u) => u.length);
  }, [graph, ownerId, selected]);

  const insert = useCallback(
    (type: DeckNodeType, params: DeckElementParams, edit = false) => {
      if (!canEdit || !ownerId) return;
      let newId = "";
      mutate((g) => {
        const added = addElementToGraph(g, ownerId, type, params);
        newId = added.elementId;
        return added.graph;
      });
      // The id is minted synchronously inside the updater, so it is available immediately after.
      queueMicrotask(() => {
        if (!newId) return;
        setSelectedIds([newId]);
        if (edit) setEditRequest(newId);
      });
    },
    [canEdit, mutate, ownerId],
  );

  // ── operations (./operations.ts): one panel open at a time, opened by the palette, the menu or the image tool ──
  const [openOp, setOpenOp] = useState<string | null>(null);
  const [placement, setPlacement] = useState<DeckOperationContext["placement"]>(null);
  const openOperation = useCallback((op: Operation<any, DeckOperationContext, any>) => {
    setPlacement(null);
    setOpenOp(op.id);
  }, []);

  /** A drawing tool placed its element: the box drawn, or the kind's default size centred at the click. */
  const place = useCallback(
    (kind: PlaceTool, at: { box?: DeckBox; at: { x: number; y: number } }) => {
      setTool("select");
      const type = kind === "text" ? DECK_NODE.text : kind === "image" ? DECK_NODE.image : DECK_NODE.shape;
      const base = makeElement(type, kind === "rect" || kind === "ellipse" || kind === "triangle" || kind === "line" ? kind : undefined);
      const size = base.box as DeckBox;
      const box = at.box ?? { x: Math.round(at.at.x - size.w / 2), y: Math.round(at.at.y - size.h / 2), w: size.w, h: size.h };
      // The image tool says where; Insert image asks for the picture.
      if (kind === "image") {
        setPlacement({ x: box.x, y: box.y, width: box.w, height: box.h });
        return setOpenOp("insertImage");
      }
      insert(type, { ...base, box }, kind === "text");
    },
    [insert],
  );

  // ── the library: a tile dropped on the slide (or Enter on it) places an image whose `src` is the file's ref ──
  // (`refTo`: a path from the deck's folder, else the address), written into the deck's code. Never a copy: the deck
  // reads the file where it is (useDeckImages → readSibling), and a change of that file shows here.
  const { refTo, mountLibrary } = props;
  const placeFromLibrary = useCallback(
    (address: string, at?: { x: number; y: number }) => {
      if (!canEdit) return;
      if (!LIBRARY_ACCEPTS.some((e) => address.toLowerCase().endsWith(e))) {
        toastError(t("library.notAnImage", { name: libraryName(address) }));
        return;
      }
      const base = makeElement(DECK_NODE.image) as DeckImageParams;
      const square = SQUARE.test(address);
      const size = deckSize(graph);
      const w = square ? 240 : (base.box?.w ?? 800);
      const h = square ? 240 : (base.box?.h ?? 450);
      const centre = at ?? { x: size.width / 2, y: size.height / 2 };
      const src = refTo ? refTo(address) : address;
      insert(DECK_NODE.image, { ...base, src, box: { x: Math.round(centre.x - w / 2), y: Math.round(centre.y - h / 2), w, h } });
    },
    [canEdit, graph, insert, refTo, t],
  );
  const libraryDrop = useLibraryDrop(
    (address, { clientX, clientY }) => {
      const slide = stageWrapRef.current?.querySelector<HTMLElement>("[data-slide-stage]")?.getBoundingClientRect();
      placeFromLibrary(address, slide ? { x: (clientX - slide.left) / scale, y: (clientY - slide.top) / scale } : undefined);
    },
    canEdit && !masterView,
  );

  // ── arrange: delete, duplicate, group, lock, restack, align, distribute ──
  const deleteSelected = useCallback(() => {
    if (!canEdit || !selectedIds.length || !ownerId) return;
    mutate((g) => selectedIds.reduce((acc, id) => removeElement(acc, ownerId, id), g));
    setSelectedIds([]);
  }, [canEdit, selectedIds, ownerId, mutate]);

  /** Group names not used anywhere in the deck yet ("Group 4"), as many as asked. */
  const freeGroupNames = useCallback(
    (count: number) => {
      const taken = new Set([...ids, masterId].flatMap((o) => [...groupNames(graph, o)]));
      const out: string[] = [];
      for (let n = 1; out.length < count; n++) if (!taken.has(t("groupName", { number: n }))) out.push(t("groupName", { number: n }));
      return out;
    },
    [graph, ids, masterId, t],
  );

  const duplicateSelected = useCallback(() => {
    if (!canEdit || !selected.length || !ownerId) return;
    // The copies keep the selection's groups below its level, each under a name of its own.
    const level = selectionLevel(graph, ownerId, selectedIds);
    const inner = [...new Set(selected.flatMap((el) => groupsOf(graph, el.id).slice(level)))];
    const fresh = new Map(inner.map((name, i) => [name, freeGroupNames(inner.length)[i]!]));
    const added: string[] = [];
    mutate((g) => {
      const next = selected.reduce((acc, el) => {
        const p = literals(acc.nodes[el.id]!) as unknown as DeckElementParams;
        const path = groupsOf(acc, el.id);
        const groups = [...path.slice(0, level), ...path.slice(level).map((n) => fresh.get(n)!)];
        const r = addElementToGraph(acc, ownerId, el.type, { ...p, box: { ...el.box, x: el.box.x + 24, y: el.box.y + 24 }, groups: groups.length ? groups : undefined, locked: undefined } as DeckElementParams);
        added.push(r.elementId);
        return r.graph;
      }, g);
      return normalizeGroups(next, ownerId);
    });
    queueMicrotask(() => setSelectedIds(added));
  }, [canEdit, selected, selectedIds, ownerId, graph, freeGroupNames, mutate]);

  const groupSelected = useCallback(() => {
    if (!ownerId || units.length < 2) return;
    const [name] = freeGroupNames(1);
    mutate((g) => groupElements(g, ownerId, selectedIds, name!));
  }, [ownerId, units, selectedIds, freeGroupNames, mutate]);
  const ungroupSelected = useCallback(() => ownerId && mutate((g) => ungroupElements(g, ownerId, selectedIds)), [ownerId, selectedIds, mutate]);
  const canUngroup = !!ownerId && selected.some((e) => groupsOf(graph, e.id).length > selectionLevel(graph, ownerId, selectedIds));
  const renameGroup = useCallback(
    (from: string, to: string) => {
      if (!ownerId || from === to || groupNames(graph, ownerId).has(to)) return;
      mutate((g) => elementIds(g, ownerId).reduce((acc, id) => (groupsOf(acc, id).includes(from) ? setElementParams(acc, id, { groups: groupsOf(acc, id).map((n) => (n === from ? to : n)) }) : acc), g));
    },
    [graph, ownerId, mutate],
  );
  const allLocked = selected.length > 0 && selected.every((e) => (e.params as { locked?: boolean }).locked);
  const toggleLock = useCallback(() => patchElements(selectedIds, { locked: allLocked ? undefined : true }), [selectedIds, patchElements, allLocked]);

  const restack = useCallback(
    (to: "front" | "back") => {
      if (!ownerId || !selectedIds.length) return;
      mutate((g) => restackUnits(g, ownerId, selectedIds, to));
    },
    [ownerId, selectedIds, mutate],
  );

  const align = useCallback(
    (edge: AlignEdge) => {
      if (!stageSlide || !units.length) return;
      // A group moves as one; several units align to their bounds, one unit to the slide.
      const ref = units.length === 1 ? { x: 0, y: 0, w: stageSlide.size.width, h: stageSlide.size.height } : boundsOf(selected);
      const patches: Record<string, Partial<DeckBox>> = {};
      for (const unit of units) {
        const b = boundsOf(unit);
        const dx = edge === "left" ? ref.x - b.x : edge === "right" ? ref.x + ref.w - (b.x + b.w) : edge === "hcenter" ? ref.x + (ref.w - b.w) / 2 - b.x : 0;
        const dy = edge === "top" ? ref.y - b.y : edge === "bottom" ? ref.y + ref.h - (b.y + b.h) : edge === "vmiddle" ? ref.y + (ref.h - b.h) / 2 - b.y : 0;
        for (const el of unit) patches[el.id] = { x: Math.round(el.box.x + dx), y: Math.round(el.box.y + dy) };
      }
      patchBoxes(patches);
    },
    [stageSlide, selected, units, patchBoxes],
  );

  /**
   * Distribute (Illustrator's Distribute Spacing): the units in order along the axis, the outer two kept, the space
   * between each two the same; with a spacing typed, that space from the first.
   */
  const distribute = useCallback(
    (axis: DistributeAxis) => {
      if (units.length < (spacing === null ? 3 : 2)) return;
      const h = axis === "horizontal";
      const boxes = units.map((u) => ({ u, b: boundsOf(u) })).sort((a, c) => (h ? a.b.x - c.b.x : a.b.y - c.b.y));
      const start = (b: DeckBox) => (h ? b.x : b.y), size = (b: DeckBox) => (h ? b.w : b.h);
      const first = boxes[0]!.b, last = boxes.at(-1)!.b;
      const gap = spacing ?? (start(last) + size(last) - start(first) - boxes.reduce((n, x) => n + size(x.b), 0)) / (boxes.length - 1);
      const patches: Record<string, Partial<DeckBox>> = {};
      let at = start(first);
      for (const { u, b } of boxes) {
        const d = at - start(b);
        for (const el of u) patches[el.id] = h ? { x: Math.round(el.box.x + d) } : { y: Math.round(el.box.y + d) };
        at += size(b) + gap;
      }
      patchBoxes(patches);
    },
    [units, spacing, patchBoxes],
  );

  // ── text and shape formatting (the context bar) ──
  const formatSelected = useCallback(
    (id: string, format: "h1" | "h2" | "body") =>
      patchElement(id, { fontSizePx: format === "h1" ? theme.titleSizePx : format === "h2" ? Math.round(theme.titleSizePx * 0.7) : theme.bodySizePx, bold: format !== "body" } as Partial<DeckTextParams>),
    [patchElement, theme],
  );
  const toggleMark = useCallback(
    (id: string, mark: "bold" | "italic" | "underline") => {
      const el = stageSlide?.elements.find((e) => e.id === id);
      const p = el?.params as DeckTextParams | undefined;
      const on = mark === "underline" ? (p?.underline ?? false) : (p?.[mark] ?? el?.placeholder?.[mark] ?? false);
      patchElement(id, { [mark]: !on } as Partial<DeckTextParams>);
    },
    [patchElement, stageSlide],
  );
  // The picture's source is a field of the image's inspector: replacing it goes there.
  const replaceImage = useCallback((id: string) => {
    setSelectedIds([id]);
    setRightTab("properties");
    setTimeout(() => {
      const field = document.querySelector<HTMLInputElement>("[data-image-source]");
      field?.focus();
      field?.select();
    }, 50);
  }, []);

  const paletteSelection = useMemo<DecksSelection | null>(() => {
    if (!selected.length) return null;
    if (selected.length > 1 || selectedGroup) return { kind: "several", count: selected.length, group: selectedGroup, distribute: units.length >= 3 };
    const el = selected[0]!;
    const kind = kindOf(el.type);
    if (kind === "text") {
      const p = el.params as DeckTextParams;
      const ph = el.placeholder;
      const sizePx = p.fontSizePx ?? ph?.fontSizePx ?? theme.bodySizePx;
      const format = sizePx >= theme.titleSizePx ? "h1" : sizePx >= Math.round(theme.titleSizePx * 0.7) ? "h2" : "body";
      return { kind: "text", count: 1, id: el.id, format, bold: p.bold ?? ph?.bold ?? false, italic: p.italic ?? ph?.italic ?? false, underline: p.underline ?? false };
    }
    if (kind === "image") return { kind: "image", count: 1, id: el.id };
    if (kind === "shape") return { kind: "shape", count: 1, id: el.id, shape: (el.params as DeckShapeParams).shape };
    return null;
  }, [selected, selectedGroup, theme, units]);

  const edgeLabels: Record<AlignEdge, string> = {
    left: t("align.left"),
    hcenter: t("align.hcenter"),
    right: t("align.right"),
    top: t("align.top"),
    vmiddle: t("align.vmiddle"),
    bottom: t("align.bottom"),
  };
  const paletteSource = useMemo(
    () =>
      createDecksSelectionPalette({
        labels: {
          format: t("selectionPalette.format"),
          heading1: t("selectionPalette.title"),
          heading2: t("selectionPalette.heading"),
          body: t("selectionPalette.body"),
          bold: t("selectionPalette.bold"),
          italic: t("selectionPalette.italic"),
          underline: t("selectionPalette.underline"),
          replaceWith: t("selectionPalette.replaceWith"),
          replaceUrl: t("selectionPalette.replaceUrl"),
          shape: t("selectionPalette.shape"),
          shapeRect: full("editors.decks.tools.rect.label"),
          shapeEllipse: full("editors.decks.tools.ellipse.label"),
          shapeTriangle: full("editors.decks.tools.triangle.label"),
          shapeLine: full("editors.decks.tools.line.label"),
          align: t("commands.align"),
          alignEdges: edgeLabels,
          distribute: { horizontal: t("commands.distributeHorizontal"), vertical: t("commands.distributeVertical") },
          group: t("commands.group"),
          ungroup: t("commands.ungroup"),
          duplicate: t("commands.duplicate"),
          delete: t("commands.delete"),
        },
        onFormat: formatSelected,
        onToggleBold: (id) => toggleMark(id, "bold"),
        onToggleItalic: (id) => toggleMark(id, "italic"),
        onToggleUnderline: (id) => toggleMark(id, "underline"),
        onReplaceImage: replaceImage,
        onSetShapeKind: (id, shape) => patchElement(id, { shape } as Partial<DeckShapeParams>),
        onAlign: align,
        onDistribute: distribute,
        onGroup: groupSelected,
        onUngroup: ungroupSelected,
        onDuplicate: duplicateSelected,
        onDelete: deleteSelected,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, formatSelected, toggleMark, replaceImage, patchElement, align, distribute, groupSelected, ungroupSelected, duplicateSelected, deleteSelected],
  );
  const paletteActions = useMemo(() => resolveSelectionPalette(paletteSource, paletteSelection), [paletteSource, paletteSelection]);
  const paletteKind = paletteSelection?.kind;
  useEffect(() => {
    if (paletteKind) track("selection_made", { editorId: "decks", kind: paletteKind });
  }, [paletteKind]);

  // The context bar sits under the selection's box on screen.
  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const [paletteAnchor, setPaletteAnchor] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
  const measureSelected = useCallback(() => {
    const rects = selectedIds
      .map((id) => stageWrapRef.current?.querySelector<HTMLElement>(`[data-element-id="${CSS.escape(id)}"]`)?.getBoundingClientRect())
      .filter((r): r is DOMRect => !!r);
    if (!rects.length) return setPaletteAnchor(null);
    const left = Math.min(...rects.map((r) => r.left)), top = Math.min(...rects.map((r) => r.top));
    setPaletteAnchor({ left, top, width: Math.max(...rects.map((r) => r.right)) - left, height: Math.max(...rects.map((r) => r.bottom)) - top });
  }, [selectedIds]);
  useLayoutEffect(() => {
    measureSelected();
  }, [measureSelected, stageSlide, scale]);
  useEffect(() => {
    if (!selectedIds.length) return;
    window.addEventListener("scroll", measureSelected, true);
    window.addEventListener("resize", measureSelected);
    return () => {
      window.removeEventListener("scroll", measureSelected, true);
      window.removeEventListener("resize", measureSelected);
    };
  }, [selectedIds, measureSelected]);

  // ── slides ──
  const goToSlide = useCallback((index: number) => {
    setCurrentIndex(index);
    setSelectedIds([]);
  }, []);
  const addSlide = useCallback(() => {
    if (!canEdit) return;
    mutate((g) => addSlideToGraph(g, { layout: STOCK_LAYOUT.titleAndBody, at: clampedIndex + 1 }).graph);
    goToSlide(clampedIndex + 1);
  }, [canEdit, mutate, clampedIndex, goToSlide]);
  const duplicateSlide = useCallback(
    (index: number) => {
      const id = ids[index];
      if (!canEdit || !id) return;
      mutate((g) => duplicateSlideInGraph(g, id).graph);
      goToSlide(index + 1);
    },
    [canEdit, mutate, ids, goToSlide],
  );
  const deleteSlide = useCallback(
    (index: number) => {
      const id = ids[index];
      if (!canEdit || ids.length <= 1 || !id) return;
      mutate((g) => removeSlideFromGraph(g, id));
      setCurrentIndex((ci) => (ci >= index && ci > 0 ? ci - 1 : ci));
      setSelectedIds([]);
    },
    [canEdit, mutate, ids],
  );
  const moveSlide = useCallback(
    (from: number, to: number) => {
      const id = ids[from];
      if (!canEdit || !id || to < 0 || to >= ids.length) return;
      mutate((g) => moveSlideInGraph(g, id, to));
      setCurrentIndex(to);
    },
    [canEdit, mutate, ids],
  );
  const setLayout = useCallback((name: string) => canEdit && slideId && mutate((g) => setSlideLayout(g, slideId, name)), [canEdit, mutate, slideId]);
  const setStyle = useCallback((s: DeckStyle) => canEdit && mutate((g) => setDeckStyle(g, s)), [canEdit, mutate]);

  // ── master view ──
  const openMaster = useCallback(() => {
    // The layout of the slide shown, as PowerPoint opens Slide Master on it.
    const layout = currentLayout ? layoutByName(graph, currentLayout) : undefined;
    setMasterView(layout?.id ?? masterId);
    setSelectedIds([]);
    setTool("select");
    setRightTab("master");
  }, [currentLayout, graph, masterId]);
  const closeMaster = useCallback(() => {
    setMasterView(null);
    setSelectedIds([]);
    setRightTab("properties");
  }, []);
  const showCard = useCallback((id: string) => {
    setMasterView(id);
    setSelectedIds([]);
  }, []);

  // ── save / export ──
  const doSave = useCallback(
    async (explicit = false) => {
      if (busy) return;
      setBusy(true);
      try {
        // A PowerPoint file opened here stays as it is: the deck is written as a new `<stem>.deck.tsx` beside it,
        // and that file opens (the same rule as the sheets editor's .xlsx).
        if (pptxFile) {
          const written = deckCode(stem(fileName)).writeBack("", emptyDeck(stem(fileName)), graph);
          if (written.kind === "refused") throw new Error(written.reason);
          const made = await onExportFile?.(written.text, `${stem(fileName)}.deck.tsx`, "text/plain");
          if (!made) throw new Error(t("error.cannotWriteDeck"));
          onOpenPart?.(made.id, "decks");
          setDirty(false);
          flash(setSavedFlash);
          return;
        }
        // The edit is written into the file; a new deck is named at its explicit save, and its edits are held until then.
        codeLink.code.edited(graph);
        await (explicit ? codeLink.code.save() : codeLink.code.settled());
        // An edit made during the write stays to be written.
        if (codeLink.graph.current === graph) setDirty(false);
        flash(setSavedFlash);
      } catch (err) {
        toastError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [busy, graph, codeLink, pptxFile, fileName, onExportFile, onOpenPart, t],
  );
  // One export per deck and format: Export's panel shows its losses, and Apply hands over the file it showed.
  const made = useRef<{ graph: DeckGraph; images: typeof images; files: Map<DeckExportFormat, Promise<DeckFile>> } | null>(null);
  const exportFile = useCallback(
    (format: DeckExportFormat) => {
      const now = codeLink.graph.current ?? graph;
      if (made.current?.graph !== now || made.current.images !== images) made.current = { graph: now, images, files: new Map() };
      const files = made.current.files;
      if (!files.has(format)) files.set(format, exportDeckFile(now, format, stem(fileName).replace(/\.deck$/i, ""), images));
      const file = files.get(format)!;
      file.catch(() => files.get(format) === file && files.delete(format));
      return file;
    },
    [codeLink, graph, images, fileName],
  );
  // What the deck's operations run against here: this deck, its undo history, the download.
  const opCtx = useMemo<DeckOperationContext>(
    () => ({
      graph: () => codeLink.graph.current ?? graph,
      edit: (_label, change) => {
        const next = change(codeLink.graph.current ?? graph);
        mutate(() => next);
      },
      owner: (n) => (masterView ? ownerId : (ids[n - 1] ?? null)),
      exportFile,
      deliver: async (file) => {
        for (const part of deckFileParts(file)) await onExport(part.bytes, part.name, part.contentType);
        return { name: file.name, bytes: file.bytes.byteLength, slides: file.slides, degradations: file.degradations };
      },
      slide: clampedIndex + 1,
      placement,
      select: (ids) => queueMicrotask(() => setSelectedIds(ids)),
      canEdit: canEdit && !!ownerId,
    }),
    [codeLink, graph, mutate, masterView, ownerId, ids, exportFile, onExport, clampedIndex, placement, canEdit],
  );
  // The slide an operation's `slide` field picks: the slide shown, or any slide by its number.
  const pick = useMemo<PickContext>(
    () => ({
      slide: {
        value: () => clampedIndex + 1,
        options: () => ids.map((_, i) => ({ value: i + 1, label: t("slideNumber", { number: i + 1 }) })),
      },
      // Insert image's source: a picture file of the drive, by its path from the deck's folder (the shell's picker).
      ...(pickFile
        ? {
            image: {
              value: () => undefined,
              choose: async (_multiple: boolean, value: unknown) => (await pickFile({ title: t("pickImage.title"), body: t("pickImage.body"), accept: isImageName, initialValue: typeof value === "string" && value.length < 200 ? value : "" })) ?? undefined,
            },
          }
        : {}),
    }),
    [clampedIndex, ids, t, pickFile],
  );

  // Debounced autosave. A PowerPoint file opened here is not autosaved: its save writes a NEW deck file beside it,
  // so it waits for the person's save (as an imported workbook does in the sheets editor).
  const saveRef = useRef(doSave);
  saveRef.current = doSave;
  useEffect(() => {
    if (!canEdit || !dirty || pptxFile) return;
    const timer = setTimeout(() => void saveRef.current(), 800);
    return () => clearTimeout(timer);
  }, [graph, canEdit, dirty, pptxFile]);

  // ── keys a text field keeps for itself: delete, nudge, escape, undo, select all, duplicate, save ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isAnnotating(e)) return;
      const inField = editingText || isTyping(e);
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "s") {
        if (!ownsKeys(rootRef.current)) return;
        e.preventDefault();
        if (canEdit) void doSave(true);
        return;
      }
      if (presenting || inField || !ownsKeys(rootRef.current)) return;
      if (mod && e.key.toLowerCase() === "z") return void (e.preventDefault(), e.shiftKey ? redo() : undo());
      if (mod && e.key.toLowerCase() === "a") return void (e.preventDefault(), setSelectedIds(stageSlide?.elements.filter((x) => !(x.params as { locked?: boolean }).locked).map((x) => x.id) ?? []));
      if (mod && e.key.toLowerCase() === "d") return void (e.preventDefault(), duplicateSelected());
      if (e.key === "Escape") {
        if (tool !== "select") setTool("select");
        else if (selectedIds.length) setSelectedIds([]);
        else if (masterView) closeMaster();
        return;
      }
      if (!canEdit || !selected.length) return;
      if (e.key === "Delete" || e.key === "Backspace") return void (e.preventDefault(), deleteSelected());
      if (e.key === "Enter" && single?.type === DECK_NODE.text && !masterLayout) return void (e.preventDefault(), setEditRequest(single.id));
      const step = e.shiftKey ? 10 : 1;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (!d || mod) return;
      e.preventDefault();
      const movable = selected.filter((x) => !(x.params as { locked?: boolean }).locked);
      patchBoxes(Object.fromEntries(movable.map((x) => [x.id, { x: x.box.x + d[0]!, y: x.box.y + d[1]! }])));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editingText, presenting, canEdit, selected, selectedIds, single, stageSlide, tool, masterView, masterLayout, closeMaster, deleteSelected, duplicateSelected, patchBoxes, doSave, undo, redo]);

  // ── tools and commands: the tool strip, Ctrl+K and the shell's palette reach the same handlers ──
  // The strip's modes are the declared tools (../operations.ts): their names and keys come from there.
  const glyphs: Record<StageTool, ReactNode> = {
    select: <DeckGlyph.Select />,
    text: <DeckGlyph.Text />,
    rect: <DeckGlyph.Rect />,
    ellipse: <DeckGlyph.Ellipse />,
    triangle: <DeckGlyph.Triangle />,
    line: <DeckGlyph.Line />,
    image: <DeckGlyph.Image />,
  };
  const mode = (id: StageTool): ToolMode => {
    const d = DECK_TOOLS.find((x) => x.id === id)!;
    return { id, label: full(d.label), glyph: glyphs[id], shortcut: d.shortcut, section: id === "select" ? "select" : "insert" };
  };
  const modes: ToolMode[] = [mode("select"), mode("text"), { ...mode("rect"), flyout: [mode("rect"), mode("ellipse"), mode("triangle")] }, mode("line"), mode("image")];
  const activate = useCallback((d: Tool<any>) => canEdit && setTool(d.id as StageTool), [canEdit]);
  const declared = useDeclaredCommands({ operations: DECK_OPERATIONS, tools: DECK_TOOLS, ctx: opCtx, open: openOperation, activate });

  const groups = { tools: t("groups.tools"), arrange: t("groups.arrange"), edit: t("groups.edit"), slides: t("groups.slides"), view: t("groups.view") };
  const has = selected.length > 0;
  const commandList: StudioCommand[] = [
    ...declared.map((c): StudioCommand => (c.id.startsWith("tool.") ? { ...c, group: groups.tools, enabled: canEdit } : c)),
    { id: "edit.undo", label: t("commands.undo"), group: groups.edit, enabled: history.current.past.length > 0, run: undo },
    { id: "edit.redo", label: t("commands.redo"), group: groups.edit, enabled: history.current.future.length > 0, run: redo },
    { id: "edit.duplicate", label: t("commands.duplicate"), group: groups.edit, enabled: canEdit && has, run: duplicateSelected },
    { id: "edit.delete", label: t("commands.delete"), group: groups.edit, enabled: canEdit && has, run: deleteSelected },
    { id: "arrange.group", label: t("commands.group"), group: groups.arrange, shortcut: "Mod+G", enabled: canEdit && units.length > 1, run: groupSelected },
    { id: "arrange.ungroup", label: t("commands.ungroup"), group: groups.arrange, shortcut: "Mod+Shift+G", enabled: canEdit && canUngroup, run: ungroupSelected },
    { id: "arrange.lock", label: allLocked ? t("commands.unlock") : t("commands.lock"), group: groups.arrange, shortcut: "Mod+L", enabled: canEdit && has, run: toggleLock },
    { id: "arrange.front", label: t("commands.bringToFront"), group: groups.arrange, shortcut: "Mod+Shift+]", enabled: canEdit && has, run: () => restack("front") },
    { id: "arrange.back", label: t("commands.sendToBack"), group: groups.arrange, shortcut: "Mod+Shift+[", enabled: canEdit && has, run: () => restack("back") },
    ...(Object.keys(edgeLabels) as AlignEdge[]).map((edge): StudioCommand => ({ id: `align.${edge}`, label: edgeLabels[edge], group: groups.arrange, keywords: "align", enabled: canEdit && has, run: () => align(edge) })),
    { id: "arrange.distributeHorizontal", label: t("commands.distributeHorizontal"), group: groups.arrange, keywords: "distribute spacing space evenly", enabled: canEdit && units.length >= (spacing === null ? 3 : 2), run: () => distribute("horizontal") },
    { id: "arrange.distributeVertical", label: t("commands.distributeVertical"), group: groups.arrange, keywords: "distribute spacing space evenly", enabled: canEdit && units.length >= (spacing === null ? 3 : 2), run: () => distribute("vertical") },
    { id: "slide.new", label: t("commands.newSlide"), group: groups.slides, shortcut: "Mod+M", enabled: canEdit, run: addSlide },
    { id: "slide.duplicate", label: t("commands.duplicateSlide"), group: groups.slides, enabled: canEdit, run: () => duplicateSlide(clampedIndex) },
    { id: "slide.delete", label: t("commands.deleteSlide"), group: groups.slides, enabled: canEdit && ids.length > 1, run: () => deleteSlide(clampedIndex) },
    { id: "slide.present", label: t("toolbar.present"), group: groups.slides, shortcut: "Mod+Enter", run: () => setPresenting(true) },
    masterView
      ? { id: "view.master", label: t("commands.closeMaster"), group: groups.view, keywords: "slide master layouts", run: closeMaster }
      : { id: "view.master", label: t("commands.editMaster"), group: groups.view, keywords: "slide master layouts theme", run: openMaster },
    { id: "view.properties", label: t("panels.properties"), group: groups.view, enabled: !masterView, run: () => setRightTab("properties") },
    { id: "view.layers", label: t("panels.layers"), group: groups.view, run: () => setRightTab("layers") },
    { id: "view.notes", label: t("panels.notes"), group: groups.view, enabled: !masterView, run: () => setRightTab("notes") },
  ];
  const commands = useCommands(commandList, { scope: rootRef });

  const quickActions: QuickAction[] = canEdit
    ? [
        ...(selectedGroup
          ? [{ id: "ungroup", label: t("commands.ungroup"), icon: <DeckGlyph.Group />, run: ungroupSelected }]
          : units.length > 1
            ? [{ id: "group", label: t("commands.group"), icon: <DeckGlyph.Group />, run: groupSelected }]
            : []),
        { id: "lock", label: allLocked ? t("commands.unlock") : t("commands.lock"), icon: <DeckGlyph.Lock />, run: toggleLock },
        { id: "front", label: t("commands.bringToFront"), icon: <DeckGlyph.Front />, run: () => restack("front") },
        { id: "back", label: t("commands.sendToBack"), icon: <DeckGlyph.Back />, run: () => restack("back") },
        { id: "duplicate", label: t("commands.duplicate"), icon: <DeckGlyph.Duplicate />, run: duplicateSelected },
        { id: "delete", label: t("commands.delete"), icon: <DeckGlyph.Trash />, run: deleteSelected },
      ]
    : [];

  const problems = useMemo(() => preflight(slides), [slides]);
  const showProblem = () => {
    const p = problems[0];
    if (!p) return;
    setCurrentIndex(p.slide);
    setSelectedIds([p.id]);
    setRightTab("properties");
  };
  const hintsFor: Record<"select" | "text" | "shape" | "image", Hint[]> = {
    select: [
      { keys: t("keys.click"), text: t("hints.select") },
      { keys: t("keys.shiftClick"), text: t("hints.addToSelection") },
      { keys: t("keys.drag"), text: t("hints.move") },
      { keys: t("keys.doubleClick"), text: t("hints.editText") },
    ],
    text: [
      { keys: t("keys.click"), text: t("hints.placeText") },
      { keys: t("keys.drag"), text: t("hints.drawBox") },
    ],
    shape: [
      { keys: t("keys.drag"), text: t("hints.draw") },
      { keys: t("keys.click"), text: t("hints.defaultSize") },
    ],
    image: [{ keys: t("keys.click"), text: t("hints.placeImage") }],
  };
  const hint = hintsFor[tool === "select" || tool === "text" || tool === "image" ? tool : "shape"];

  const ownedElements: LayerElement[] = ownerId ? elementIds(graph, ownerId).map((id) => ({ id, type: graph.nodes[id]!.type, params: literals(graph.nodes[id]!) as Record<string, unknown> })) : [];
  const layersPanel = (
    <Layers
      elements={ownedElements}
      selected={selectedIds}
      onSelect={setSelectedIds}
      onPatch={(targets, p) => patchElements(targets, p)}
      onOrder={(order) => ownerId && mutate((g) => setElementOrder(g, ownerId, order))}
      onRenameGroup={renameGroup}
    />
  );
  const inspector = (target: ResolvedSlide) => (
    <Inspector
      slide={target}
      theme={theme}
      selected={selected}
      editable={canEdit}
      layouts={layouts}
      currentLayout={currentLayout}
      style={style}
      quickActions={quickActions}
      onPatchElement={patchElement}
      onPatchBox={patchBox}
      onPatchSlide={patchSlide}
      onSetLayout={setLayout}
      onSetStyle={setStyle}
      onAlign={align}
      distribute={{ units: units.length, spacing, onSpacing: setSpacing, onDistribute: distribute }}
      pick={pick}
    />
  );
  const masterPanel = (
    <MasterPanel
      master={graph.nodes[masterId]!}
      layout={masterLayout}
      theme={theme}
      selectedIds={selectedIds}
      editable={canEdit}
      onSelect={setSelectedIds}
      onBackground={(background) => mutate((g) => setMasterParams(g, { background }))}
      onStyle={(role, patch) => mutate((g) => setMasterTextStyle(g, role, patch))}
      onPlaceholder={(name, patch) => layoutName && mutate((g) => setPlaceholder(g, layoutName, name, patch))}
    />
  );

  return (
    <div ref={rootRef} className="relative flex h-full min-h-0 flex-col" data-op-root="">
      {openOp &&
        (() => {
          const op = deckOperation(openOp)!;
          return (
            <OpPanel
              id={op.id}
              key={`${openOp}:${JSON.stringify(placement)}`}
              button={false}
              root={() => rootRef.current}
              open
              onOpenChange={(o) => !o && setOpenOp(null)}
              label={full(op.label)}
              at={{ x: 72, y: 56 }}
              render={(close) => (
                <OperationPanelBody
                  op={op}
                  ctx={opCtx}
                  pick={pick}
                  onDone={close}
                  {...(op.id === "export" ? { aside: (params: Record<string, unknown>) => <ExportLosses format={params.format as DeckExportFormat} file={exportFile} /> } : {})}
                />
              )}
            />
          );
        })()}
      <FocusFrame
        fileName={fileName}
        kind="Slides"
        onExit={onClose}
        onRename={canEdit ? onRename : undefined}
        onSave={canEdit ? () => void doSave(true) : undefined}
        saveState={busy ? "saving" : savedFlash ? "saved" : dirty ? "idle" : "saved"}
        canSave={canEdit}
        onUndo={canEdit ? undo : undefined}
        onRedo={canEdit ? redo : undefined}
        canUndo={history.current.past.length > 0}
        canRedo={history.current.future.length > 0}
        headerActions={
          masterView
            ? [{ id: "close-master", label: t("commands.closeMaster"), icon: <Icons.X className="h-4 w-4" />, emphasis: "labeled", onSelect: closeMaster }]
            : [{ id: "present", label: t("toolbar.present"), icon: <Icons.Play className="h-4 w-4" />, emphasis: "labeled", onSelect: () => setPresenting(true) }]
        }
        modes={canEdit && ownerId ? modes : undefined}
        activeMode={tool}
        onModeChange={(id) => setTool(id as StageTool)}
        leftPanels={[
          {
            id: "slides",
            label: masterView ? t("panels.master") : t("panels.slides"),
            icon: "slides",
            content: masterView ? (
              <MasterList cards={cards} current={masterView} onSelect={showCard} />
            ) : (
              <SlideList
                slides={slides}
                currentIndex={clampedIndex}
                editable={canEdit}
                images={images}
                onSelectSlide={goToSlide}
                onAddSlide={addSlide}
                onDuplicateSlide={duplicateSlide}
                onDeleteSlide={deleteSlide}
                onMoveSlide={moveSlide}
              />
            ),
          },
          {
            id: "library",
            label: t("panels.library"),
            icon: "library",
            content: (
              <ShellLibrary
                mount={mountLibrary}
                accepts={LIBRARY_ACCEPTS}
                onInsert={(address) => placeFromLibrary(address)}
                hide={(address) => !!refTo && refTo(address) === fileName}
                unavailable={t("library.unavailable")}
                className="flex min-h-0 flex-1 flex-col"
              />
            ),
          },
        ]}
        revealLeft="slides"
        right={
          !stageSlide ? null : masterView ? (
            rightTab === "layers" && !masterLayout ? layersPanel : !masterLayout && selected.length ? inspector(stageSlide) : masterPanel
          ) : rightTab === "layers" ? (
            layersPanel
          ) : rightTab === "notes" ? (
            <textarea
              aria-label={t("panels.notes")}
              value={stageSlide.notes ?? ""}
              onChange={(e) => patchSlide({ notes: e.target.value || undefined })}
              disabled={!canEdit}
              placeholder={t("notesPlaceholder")}
              className="text-text placeholder:text-muted h-full min-h-[12rem] w-full resize-none border-0 bg-transparent px-[var(--rdock-inset,14px)] py-3 text-[12.5px] leading-relaxed outline-none"
            />
          ) : (
            inspector(stageSlide)
          )
        }
        rightTabs={
          masterView
            ? [{ id: "master", label: t("panels.master"), icon: "slides" }, ...(masterLayout ? [] : [{ id: "layers", label: t("panels.layers"), icon: "layers" }])]
            : [
                { id: "properties", label: t("panels.properties"), icon: "sliders" },
                { id: "layers", label: t("panels.layers"), icon: "layers" },
                { id: "notes", label: t("panels.notes"), icon: "comment", dot: !!slide?.notes },
              ]
        }
        rightActiveTab={rightTab}
        onRightTabChange={(id) => setRightTab(id as typeof rightTab)}
        status={
          <StatusBar
            zoom={{
              value: scale,
              onChange: setZoom,
              onFit: () => {
                setZoom(null);
                setFitRevision((n) => n + 1);
              },
              presets: ZOOMS,
            }}
            navigator={
              masterView
                ? { index: Math.max(1, cards.findIndex((c) => c.id === masterView) + 1), count: cards.length, onChange: (i) => cards[i - 1] && showCard(cards[i - 1]!.id), label: t("status.layout") }
                : { index: clampedIndex + 1, count: slides.length, onChange: (i) => goToSlide(i - 1), label: t("status.slide") }
            }
            hints={canEdit ? hint : undefined}
            facts={slides.length === 1 ? [t("status.oneSlide")] : undefined}
          >
            <button
              type="button"
              data-preflight={problems.length ? "problems" : "ok"}
              onClick={showProblem}
              title={problems.length ? t("status.problemsHint") : t("status.noErrors")}
              className="text-text-soft hover:text-text inline-flex shrink-0 items-center gap-1.5 text-[11px]"
            >
              <span aria-hidden className={cn("h-2 w-2 rounded-full", problems.length ? "bg-bad" : "bg-good")} />
              {problems.length ? t("status.problems", { count: problems.length }) : t("status.noErrors")}
            </button>
          </StatusBar>
        }
        menu={
          [
            masterView ? { label: t("commands.closeMaster"), onSelect: closeMaster } : { label: t("commands.editMaster"), onSelect: openMaster },
            { label: t("menu.export"), icon: <Icons.Download className="h-4 w-4" />, onSelect: () => setOpenOp("export") },
          ] as DropMenuItem[]
        }
      >
        <div className="absolute inset-x-0 top-0 z-20">
          {pptxFile && <ImportNotice capability={capability} importedFrom={importedFrom} native=".deck.tsx" />}
          <CodeSourceBanners
            file={codeLink.code.file}
            problem={codeLink.code.problem}
            problemKind={codeLink.code.problemKind}
            blocked={codeLink.code.blocked}
            onOpen={onOpenPart && codeLink.code.file ? () => onOpenPart(codeLink.code.file!, "code") : undefined}
            onDismissProblem={codeLink.code.dismissProblem}
            onDismissBlocked={codeLink.code.dismissBlocked}
          />
        </div>
        {stageSlide && (
          <div ref={stageWrapRef} className="h-full" onDragOver={libraryDrop.onDragOver} onDrop={libraryDrop.onDrop} data-master-view={masterView ? (layoutName ?? "master") : undefined}>
            <SlideStage
              slide={stageSlide}
              prevSlide={!masterView && clampedIndex > 0 ? slides[clampedIndex - 1] ?? null : null}
              nextSlide={!masterView && clampedIndex < slides.length - 1 ? slides[clampedIndex + 1] ?? null : null}
              onStepSlide={!masterView ? (delta) => goToSlide(clampedIndex + delta) : undefined}
              editable={canEdit}
              selectedIds={selectedIds}
              tool={tool}
              zoom={zoom}
              onZoomChange={setZoom}
              fitRevision={fitRevision}
              onViewportChange={measureSelected}
              images={images}
              expand={expand}
              onSelect={setSelectedIds}
              onPatchBoxes={patchBoxes}
              onPlace={(kind, at) => void place(kind, at)}
              onCommitText={commitText}
              onEditingChange={setEditingText}
              editRequest={editRequest}
              onScale={setScale}
              promptIds={prompted.ids}
              canEditText={(id) => !id.startsWith(PLACEHOLDER_ID)}
            />
          </div>
        )}
        {canEdit && !editingText && (
          <SelectionPalette actions={paletteActions} anchorRect={paletteAnchor} onDismiss={() => setSelectedIds([])} editorId="decks" selectionKind={paletteSelection?.kind ?? ""} max={5} labelled />
        )}
        <ToolSearch commands={commands} />
      </FocusFrame>
      {presenting && <Present slides={slides} start={clampedIndex} images={images} onExit={() => setPresenting(false)} />}
    </div>
  );
}

// ── shells ──────────────────────────────────────────────────────────────────
function Shell({
  fileName,
  onClose,
  loading,
  message,
  url,
}: {
  fileName: string;
  onClose: () => void;
  loading?: boolean;
  message?: string;
  url?: string;
}) {
  const t = useTranslations("editors.decks.editor");
  return (
    <FocusFrame fileName={fileName} kind="Slides" onExit={onClose}>
      {loading ? (
        <LoadingScreen label={t("loading")} />
      ) : (
        <div className="grid h-full place-items-center p-6">
          <div className="text-muted flex max-w-md flex-col items-center gap-3 text-center">
            <Icons.Info className="h-7 w-7" />
            <p className="text-text text-sm">{message}</p>
            <div className="mt-1 flex items-center gap-2">
              {url && (
                <a
                  href={url}
                  download={fileName}
                  className="rounded-pill border-line bg-panel text-text hover:bg-panel-2 inline-flex items-center gap-1.5 border px-4 py-2 text-sm transition"
                >
                  <Icons.FileText className="h-3.5 w-3.5" /> {t("download")}
                </a>
              )}
              <button
                type="button"
                onClick={onClose}
                className={cn(
                  "rounded-pill border-line text-text hover:bg-panel border px-4 py-2 text-sm transition",
                )}
              >
                {t("close")}
              </button>
            </div>
          </div>
        </div>
      )}
    </FocusFrame>
  );
}

// ── helpers ───────────────────────────────────────────────────────────────────
function flash(set: (v: boolean) => void) {
  set(true);
  setTimeout(() => set(false), 1500);
}
function stem(name: string): string {
  const base = name.includes("/") ? name.slice(name.lastIndexOf("/") + 1) : name;
  return base.includes(".") ? base.slice(0, base.lastIndexOf(".")) : base || "Slides";
}
/** A node type as the short word an agent and a person both use ("deck.text" → "text"). */
function kindOf(type: string): string {
  return type.startsWith("deck.") ? type.slice(5) : type;
}
