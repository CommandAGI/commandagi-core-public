/**
 * THE DECK DOCUMENT — building, editing and RESOLVING a deck graph.
 *
 * Every mutator here is a pure `graph → graph`, which is what makes undo, the agent tools, the node
 * dock and the eval harness one code path: an edit is a value, not a method on a mutable deck.
 *
 * The other half of this file is {@link resolveSlide}, and it is the deck's whole domain logic. A
 * slide states almost nothing: it points at a layout, the layout at a master, the master at a theme.
 * Resolution walks that chain once and produces a {@link ResolvedSlide} in which every box, colour and
 * face is present — which is the ONLY thing the scene compiler and the export backends ever read.
 * Putting it here rather than in each backend is why "the deck exported with different colours than it
 * displayed" is not a bug this design can have.
 */

import { nanoid } from "nanoid";
import type { GraphNode, OpGraph, PortBinding } from "@commandagi/document/graph/types";
import {
  orderedBindings,
  setVariadicBindings,
  type VariadicPortSet,
} from "@commandagi/document/graph/variadic";
import {
  DECK_GRAPH_KIND,
  DECK_NODE,
  DEFAULT_SLIDE_SIZE,
  ELEMENTS_PORT,
  LAYOUT_PORT,
  MASTER_PORT,
  NO_TRANSITION,
  SCENE_PORT_TYPE,
  SLIDES_PORT,
  THEME_PORT,
  isElementType,
  type DeckBox,
  type DeckDocParams,
  type DeckElementParams,
  type DeckGraph,
  type DeckImageParams,
  type DeckLayoutParams,
  type DeckMasterParams,
  type DeckNodeType,
  type DeckShapeParams,
  type DeckSlideParams,
  type DeckTextParams,
  type DeckThemeParams,
  type DeckStyle,
  type PlaceholderRole,
  type TextStyleDef,
  TEXT_STYLE_KEYS,
  type PlaceholderDef,
  type ResolvedElement,
  type ResolvedSlide,
  type ResolvedTheme,
} from "./types";
import { emptyRichText, richTextFromPlain, type RichText } from "./richtext";

import { literals, wire, wireOf } from "@commandagi/document/graph";
// ── variadic declarations ─────────────────────────────────────────────────────────────────────────

/** The deck's ordered slide list. Declared once and shared by every helper that reads or writes it. */
export const SLIDE_SET: VariadicPortSet = {
  id: SLIDES_PORT,
  name: "Slide",
  type: SCENE_PORT_TYPE,
  min: 0,
  count: 0,
};

/** A slide's (or a master's) ordered element list, back to front. */
export const ELEMENT_SET: VariadicPortSet = {
  id: ELEMENTS_PORT,
  name: "Element",
  type: SCENE_PORT_TYPE,
  min: 0,
  count: 0,
};

// ── ids ───────────────────────────────────────────────────────────────────────────────────────────

export const deckId = (): string => `deck_${nanoid(8)}`;
export const slideId = (): string => `sl_${nanoid(8)}`;
export const elementId = (): string => `el_${nanoid(8)}`;
export const layoutId = (): string => `ly_${nanoid(8)}`;

// ── defaults ──────────────────────────────────────────────────────────────────────────────────────

const SANS = "Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
const SERIF = '"Source Serif 4", "Iowan Old Style", Georgia, "Liberation Serif", serif';

/** The deck's styles: each a whole theme (its name is the style's), so a style is one edit for every slide. */
export const DECK_STYLES: Record<DeckStyle, DeckThemeParams> = {
  plain: { name: "plain", background: "#ffffff", text: "#0a0a0a", accent: "#2563eb", palette: { muted: "#6b7280", body: "#374151" }, fontFamily: SANS, bodySizePx: 28, titleSizePx: 48, lineHeight: 1.25 },
  ink: { name: "ink", background: "#121315", text: "#f4f4f1", accent: "#f2c14e", palette: { muted: "#9b9b96", body: "#d9d9d4" }, fontFamily: SANS, bodySizePx: 28, titleSizePx: 48, lineHeight: 1.25 },
  editorial: { name: "editorial", background: "#f6f1e9", text: "#2c1e31", accent: "#d9673a", palette: { muted: "#7b6f74", body: "#40353f" }, fontFamily: SANS, headingFamily: SERIF, bodySizePx: 28, titleSizePx: 52, lineHeight: 1.3 },
  signal: { name: "signal", background: "#ffffff", text: "#111111", accent: "#e11d48", palette: { muted: "#6b6b6b", body: "#2a2a2a" }, fontFamily: SANS, bodySizePx: 28, titleSizePx: 56, lineHeight: 1.2 },
};

export const DEFAULT_THEME: DeckThemeParams = DECK_STYLES.plain;

/** The style a theme is, or null for a theme of its own. */
export function styleOfTheme(theme: Partial<DeckThemeParams>): DeckStyle | null {
  const name = theme.name as DeckStyle;
  const style = DECK_STYLES[name];
  if (!style) return null;
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  return (Object.keys(style) as (keyof DeckThemeParams)[]).every((k) => same(theme[k], style[k])) &&
    (Object.keys(theme) as (keyof DeckThemeParams)[]).every((k) => k in style || theme[k] === undefined)
    ? name
    : null;
}

/** The deck in another style: its theme replaced whole. */
export function setDeckStyle(graph: DeckGraph, style: DeckStyle): DeckGraph {
  const n = themeNode(graph);
  if (!n) return graph;
  const inputs: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(n.inputs)) if (v && typeof v === "object" && "wire" in (v as object)) inputs[k] = v;
  return { ...graph, nodes: { ...graph.nodes, [n.id]: { ...n, inputs: { ...inputs, ...DECK_STYLES[style] } } } };
}

/** The layout names every deck ships with. A template may add more; these are always present. */
export const STOCK_LAYOUT = {
  title: "Title",
  titleAndBody: "Title and body",
  sectionHeader: "Section header",
  blank: "Blank",
} as const;

function stockLayouts(): DeckLayoutParams[] {
  const title: PlaceholderDef = {
    name: "title",
    role: "title",
    box: { x: 120, y: 250, w: 1040, h: 160 },
    align: "center",
    valign: "middle",
    fontSizePx: 72,
    bold: true,
    prompt: "Click to add a title",
  };
  const subtitle: PlaceholderDef = {
    name: "subtitle",
    role: "subtitle",
    box: { x: 120, y: 430, w: 1040, h: 90 },
    align: "center",
    valign: "middle",
    fontSizePx: 32,
    color: "theme:muted",
    prompt: "Click to add a subtitle",
  };
  const heading: PlaceholderDef = {
    name: "title",
    role: "title",
    box: { x: 96, y: 72, w: 1088, h: 120 },
    align: "left",
    valign: "top",
    fontSizePx: 48,
    bold: true,
    prompt: "Click to add a title",
  };
  const body: PlaceholderDef = {
    name: "body",
    role: "body",
    box: { x: 96, y: 220, w: 1088, h: 420 },
    align: "left",
    valign: "top",
    fontSizePx: 28,
    color: "theme:body",
    prompt: "Click to add content",
  };
  const section: PlaceholderDef = {
    name: "title",
    role: "title",
    box: { x: 120, y: 300, w: 1040, h: 120 },
    align: "left",
    valign: "middle",
    fontSizePx: 60,
    bold: true,
    prompt: "Click to add a section title",
  };
  return [
    { name: STOCK_LAYOUT.title, placeholders: [title, subtitle] },
    { name: STOCK_LAYOUT.titleAndBody, placeholders: [heading, body] },
    { name: STOCK_LAYOUT.sectionHeader, placeholders: [section] },
    { name: STOCK_LAYOUT.blank, placeholders: [] },
  ];
}

// ── node construction ─────────────────────────────────────────────────────────────────────────────

function node(
  id: string,
  type: DeckNodeType,
  params: Record<string, unknown>,
  wires: Record<string, PortBinding | null> = {},
): GraphNode {
  const inputs: GraphNode["inputs"] = { ...params };
  for (const [port, b] of Object.entries(wires)) inputs[port] = b ? wire(b.node, b.port) : null;
  return { id, type, inputs };
}

const bind = (id: string): PortBinding => ({ node: id, port: "out" });

/** A fresh deck: a doc, a theme, one master and the four stock layouts, with no slides yet. */
export function createDeck(
  opts?: Partial<DeckDocParams> & { theme?: Partial<DeckThemeParams> },
): DeckGraph {
  const params: DeckDocParams & Record<string, unknown> = {
    name: opts?.name ?? "Untitled",
    width: opts?.width ?? DEFAULT_SLIDE_SIZE.width,
    height: opts?.height ?? DEFAULT_SLIDE_SIZE.height,
    dpi: opts?.dpi ?? 96,
  };
  const themeParams: DeckThemeParams = { ...DEFAULT_THEME, ...opts?.theme };

  const nodes: Record<string, GraphNode> = {
    theme: node("theme", DECK_NODE.theme, { ...themeParams }),
    master: node(
      "master",
      DECK_NODE.master,
      { name: "Default" },
      { [THEME_PORT]: bind("theme") },
    ),
    doc: node("doc", DECK_NODE.doc, params, { [THEME_PORT]: bind("theme") }),
  };
  stockLayouts().forEach((ly, i) => {
    const id = `layout-${i}`;
    nodes[id] = node(id, DECK_NODE.layout, { ...ly }, { [MASTER_PORT]: bind("master") });
  });

  return {
    id: deckId(),
    nodes,
    outputs: ["doc"],
    meta: { domain: DECK_GRAPH_KIND, name: params.name },
  };
}

// ── reading the document ──────────────────────────────────────────────────────────────────────────

/** The document root. Throws when the graph is not a deck — every caller would otherwise have to
 *  invent a meaning for "no root", and inventing one is how a corrupt file renders as an empty deck. */
export function docNode(graph: DeckGraph): GraphNode {
  const found = Object.values(graph.nodes).find((n) => n.type === DECK_NODE.doc);
  if (!found) throw new Error("not a deck document: no deck.doc node");
  return found;
}

export function docParams(graph: DeckGraph): DeckDocParams {
  const p = literals(docNode(graph)) as Partial<DeckDocParams>;
  return {
    name: typeof p.name === "string" ? p.name : "Untitled",
    width: p.width && p.width > 0 ? p.width : DEFAULT_SLIDE_SIZE.width,
    height: p.height && p.height > 0 ? p.height : DEFAULT_SLIDE_SIZE.height,
    ...(p.dpi != null ? { dpi: p.dpi } : {}),
  };
}

export function deckSize(graph: DeckGraph): { width: number; height: number } {
  const { width, height } = docParams(graph);
  return { width, height };
}

function single(n: GraphNode, port: string): string | undefined {
  return wireOf(n, port)?.node;
}

/** The theme node a document (or a master) resolves against, following its `theme` wire. */
export function themeNode(graph: DeckGraph, from?: GraphNode): GraphNode | undefined {
  const start = from ?? docNode(graph);
  const id = single(start, THEME_PORT);
  const n = id ? graph.nodes[id] : undefined;
  if (n?.type === DECK_NODE.theme) return n;
  return Object.values(graph.nodes).find((x) => x.type === DECK_NODE.theme);
}

export function resolvedTheme(graph: DeckGraph, from?: GraphNode): ResolvedTheme {
  const p = literals(themeNode(graph, from)) as Partial<DeckThemeParams>;
  return {
    name: p.name ?? DEFAULT_THEME.name,
    background: p.background ?? DEFAULT_THEME.background,
    text: p.text ?? DEFAULT_THEME.text,
    accent: p.accent ?? DEFAULT_THEME.accent,
    palette: { ...DEFAULT_THEME.palette, ...p.palette },
    fontFamily: p.fontFamily ?? DEFAULT_THEME.fontFamily,
    ...(p.headingFamily ? { headingFamily: p.headingFamily } : {}),
    bodySizePx: p.bodySizePx ?? DEFAULT_THEME.bodySizePx,
    titleSizePx: p.titleSizePx ?? DEFAULT_THEME.titleSizePx,
    ...(p.lineHeight != null
      ? { lineHeight: p.lineHeight }
      : { lineHeight: DEFAULT_THEME.lineHeight }),
  };
}

/** The slide node ids, in presentation order. */
export function slideIds(graph: DeckGraph): string[] {
  return orderedBindings(docNode(graph), SLIDE_SET)
    .map((b) => b?.node)
    .filter((id): id is string => !!id && graph.nodes[id]?.type === DECK_NODE.slide);
}

export function slideNode(graph: DeckGraph, id: string): GraphNode {
  const n = graph.nodes[id];
  if (!n || n.type !== DECK_NODE.slide) throw new Error(`no slide "${id}" in deck "${graph.id}"`);
  return n;
}

/** The element node ids of a slide or a master, back to front. */
export function elementIds(graph: DeckGraph, ownerId: string): string[] {
  const owner = graph.nodes[ownerId];
  if (!owner) return [];
  return orderedBindings(owner, ELEMENT_SET)
    .map((b) => b?.node)
    .filter(
      (id): id is string => !!id && !!graph.nodes[id] && isElementType(graph.nodes[id]!.type),
    );
}

/** The layout nodes, in document order (the order the layout picker shows). */
export function layoutNodes(graph: DeckGraph): GraphNode[] {
  return Object.keys(graph.nodes)
    .sort()
    .map((k) => graph.nodes[k]!)
    .filter((n) => n.type === DECK_NODE.layout);
}

export function layoutByName(graph: DeckGraph, name: string): GraphNode | undefined {
  return layoutNodes(graph).find((n) => (literals(n) as unknown as DeckLayoutParams).name === name);
}

/** The layout a slide is on, following its `layout` wire. */
export function slideLayout(graph: DeckGraph, slide: GraphNode): GraphNode | undefined {
  const id = single(slide, LAYOUT_PORT);
  const n = id ? graph.nodes[id] : undefined;
  return n?.type === DECK_NODE.layout ? n : undefined;
}

/** The master a layout is on, following its `master` wire. */
export function layoutMaster(
  graph: DeckGraph,
  layout: GraphNode | undefined,
): GraphNode | undefined {
  if (!layout) return undefined;
  const id = single(layout, MASTER_PORT);
  const n = id ? graph.nodes[id] : undefined;
  return n?.type === DECK_NODE.master ? n : undefined;
}

// ── mutating: slides ──────────────────────────────────────────────────────────────────────────────

function writeSlides(graph: DeckGraph, bindings: (PortBinding | null)[]): DeckGraph {
  return setVariadicBindings(graph, docNode(graph).id, SLIDE_SET, bindings);
}

function writeElements(
  graph: DeckGraph,
  ownerId: string,
  bindings: (PortBinding | null)[],
): DeckGraph {
  return setVariadicBindings(graph, ownerId, ELEMENT_SET, bindings);
}

export interface AddSlideOptions {
  /** The layout name (one of {@link STOCK_LAYOUT}, or any layout in the deck). */
  layout?: string;
  /** 0-based insertion index; appended when absent. */
  at?: number;
  params?: DeckSlideParams;
  id?: string;
}

/** The element on this slide that instances the layout placeholder `name`: the one a person types into. */
export function placeholderElement(graph: DeckGraph, slideId: string, name: string): string | undefined {
  return elementIds(graph, slideId).find(
    (id) => (graph.nodes[id]!.inputs as { placeholder?: string }).placeholder === name,
  );
}

/**
 * Add a slide on a layout, and return the graph plus the new slide's id.
 *
 * A new slide is its layout's empty slide: one empty text element per placeholder the layout offers, so the stage
 * shows each prompt ("Click to add a title") and the person types into the box the layout placed. PowerPoint's New
 * Slide does the same, and a slide that arrived with nothing on it would make every author place the title by hand.
 */
export function addSlide(
  graph: DeckGraph,
  opts: AddSlideOptions = {},
): { graph: DeckGraph; slideId: string } {
  const id = opts.id ?? slideId();
  const layout = opts.layout
    ? layoutByName(graph, opts.layout)
    : layoutByName(graph, STOCK_LAYOUT.titleAndBody);
  const slide = node(
    id,
    DECK_NODE.slide,
    { ...(opts.params ?? {}) },
    layout ? { [LAYOUT_PORT]: bind(layout.id) } : {},
  );
  let next: DeckGraph = { ...graph, nodes: { ...graph.nodes, [id]: slide } };
  const bindings = orderedBindings(docNode(next), SLIDE_SET);
  const at = opts.at == null ? bindings.length : Math.max(0, Math.min(bindings.length, opts.at));
  bindings.splice(at, 0, bind(id));
  next = writeSlides(next, bindings);
  for (const ph of layout ? (literals(layout) as unknown as DeckLayoutParams).placeholders : []) {
    next = addElement(next, id, DECK_NODE.text, { placeholder: ph.name, text: emptyRichText() }).graph;
  }
  return { graph: next, slideId: id };
}

/** Remove a slide and every element it owns. */
export function removeSlide(graph: DeckGraph, id: string): DeckGraph {
  const owned = elementIds(graph, id);
  const bindings = orderedBindings(docNode(graph), SLIDE_SET).filter((b) => b?.node !== id);
  let next = writeSlides(graph, bindings);
  const nodes = { ...next.nodes };
  delete nodes[id];
  for (const el of owned) delete nodes[el];
  return { ...next, nodes };
}

/** Move a slide to a new 0-based index. */
export function moveSlide(graph: DeckGraph, id: string, toIndex: number): DeckGraph {
  const bindings = orderedBindings(docNode(graph), SLIDE_SET);
  const from = bindings.findIndex((b) => b?.node === id);
  if (from < 0) return graph;
  const to = Math.max(0, Math.min(bindings.length - 1, toIndex));
  if (from === to) return graph;
  const [moved] = bindings.splice(from, 1);
  bindings.splice(to, 0, moved ?? null);
  return writeSlides(graph, bindings);
}

/** Duplicate a slide (and its elements) directly after it. */
export function duplicateSlide(
  graph: DeckGraph,
  id: string,
): { graph: DeckGraph; slideId: string } {
  const src = slideNode(graph, id);
  const newId = slideId();
  const nodes = { ...graph.nodes };
  const copies: PortBinding[] = [];
  for (const elId of elementIds(graph, id)) {
    const el = graph.nodes[elId]!;
    const copyId = elementId();
    nodes[copyId] = { ...el, id: copyId, inputs: structuredClone(el.inputs) };
    copies.push(bind(copyId));
  }
  nodes[newId] = {
    ...src,
    id: newId,
    inputs: structuredClone(src.inputs),
  };
  let next: DeckGraph = { ...graph, nodes };
  next = writeElements(next, newId, copies);
  const bindings = orderedBindings(docNode(next), SLIDE_SET);
  const at = bindings.findIndex((b) => b?.node === id);
  bindings.splice(at < 0 ? bindings.length : at + 1, 0, bind(newId));
  return { graph: writeSlides(next, bindings), slideId: newId };
}

export function setSlideParams(
  graph: DeckGraph,
  id: string,
  patch: Partial<DeckSlideParams>,
): DeckGraph {
  const n = slideNode(graph, id);
  return { ...graph, nodes: { ...graph.nodes, [id]: { ...n, inputs: { ...n?.inputs, ...patch } } } };
}

/** Put a slide on a different layout. The slide's placeholder-bound elements re-inherit immediately. */
export function setSlideLayout(graph: DeckGraph, id: string, layoutName: string): DeckGraph {
  const n = slideNode(graph, id);
  const layout = layoutByName(graph, layoutName);
  if (!layout) throw new Error(`no layout named "${layoutName}" in deck "${graph.id}"`);
  return {
    ...graph,
    nodes: {
      ...graph.nodes,
      [id]: { ...n, inputs: { ...n.inputs, [LAYOUT_PORT]: wire(layout.id, "out") } },
    },
  };
}

// ── mutating: elements ────────────────────────────────────────────────────────────────────────────

export interface AddElementOptions {
  at?: number;
  id?: string;
}

/** Add an element to a slide (or a master) and return the graph plus the element's id. */
export function addElement(
  graph: DeckGraph,
  ownerId: string,
  type: DeckNodeType,
  params: DeckElementParams,
  opts: AddElementOptions = {},
): { graph: DeckGraph; elementId: string } {
  if (!isElementType(type)) throw new Error(`"${type}" is not a deck element type`);
  const id = opts.id ?? elementId();
  const el = node(id, type, { ...params } as Record<string, unknown>);
  let next: DeckGraph = { ...graph, nodes: { ...graph.nodes, [id]: el } };
  const bindings = orderedBindings(next.nodes[ownerId]!, ELEMENT_SET);
  const at = opts.at == null ? bindings.length : Math.max(0, Math.min(bindings.length, opts.at));
  bindings.splice(at, 0, bind(id));
  next = writeElements(next, ownerId, bindings);
  return { graph: next, elementId: id };
}

export function removeElement(graph: DeckGraph, ownerId: string, id: string): DeckGraph {
  const bindings = orderedBindings(graph.nodes[ownerId]!, ELEMENT_SET).filter(
    (b) => b?.node !== id,
  );
  const next = writeElements(graph, ownerId, bindings);
  const nodes = { ...next.nodes };
  delete nodes[id];
  return { ...next, nodes };
}

/** An owner's elements in this paint order (back to front); ids it does not hold are ignored, ids left out keep their place at the front. */
export function setElementOrder(graph: DeckGraph, ownerId: string, ids: readonly string[]): DeckGraph {
  const held = orderedBindings(graph.nodes[ownerId]!, ELEMENT_SET).map((b) => b?.node).filter((x): x is string => !!x);
  const order = [...ids.filter((id) => held.includes(id)), ...held.filter((id) => !ids.includes(id))];
  return writeElements(graph, ownerId, order.map(bind));
}

/** Move an element within its owner's paint order (0 = backmost). */
export function moveElement(
  graph: DeckGraph,
  ownerId: string,
  id: string,
  toIndex: number,
): DeckGraph {
  const bindings = orderedBindings(graph.nodes[ownerId]!, ELEMENT_SET);
  const from = bindings.findIndex((b) => b?.node === id);
  if (from < 0) return graph;
  const to = Math.max(0, Math.min(bindings.length - 1, toIndex));
  if (from === to) return graph;
  const [moved] = bindings.splice(from, 1);
  bindings.splice(to, 0, moved ?? null);
  return writeElements(graph, ownerId, bindings);
}

export function setElementParams(
  graph: DeckGraph,
  id: string,
  patch: Partial<DeckElementParams>,
): DeckGraph {
  const n = graph.nodes[id];
  if (!n) return graph;
  return { ...graph, nodes: { ...graph.nodes, [id]: { ...n, inputs: { ...n?.inputs, ...patch } } } };
}

/** Patch only an element's box, merging with whatever it already states. */
export function setElementBox(graph: DeckGraph, id: string, patch: Partial<DeckBox>): DeckGraph {
  const n = graph.nodes[id];
  if (!n) return graph;
  const box = { ...((literals(n) as { box?: Partial<DeckBox> }).box ?? {}), ...patch };
  return { ...graph, nodes: { ...graph.nodes, [id]: { ...n, inputs: { ...n?.inputs, box } } } };
}

export function setDocParams(graph: DeckGraph, patch: Partial<DeckDocParams>): DeckGraph {
  const n = docNode(graph);
  const nodes = { ...graph.nodes, [n.id]: { ...n, inputs: { ...n?.inputs, ...patch } } };
  const meta = patch.name ? { ...graph.meta, name: patch.name } : graph.meta;
  return { ...graph, nodes, ...(meta ? { meta } : {}) };
}

export function setThemeParams(graph: DeckGraph, patch: Partial<DeckThemeParams>): DeckGraph {
  const n = themeNode(graph);
  if (!n) return graph;
  return {
    ...graph,
    nodes: { ...graph.nodes, [n.id]: { ...n, inputs: { ...n?.inputs, ...patch } } },
  };
}

// ── mutating: the master and its layouts ─────────────────────────────────────────────────────────────────

/** The master's node (every deck has one). */
export function masterNode(graph: DeckGraph): GraphNode {
  const m = Object.values(graph.nodes).find((n) => n.type === DECK_NODE.master);
  if (!m) throw new Error(`no master in deck "${graph.id}"`);
  return m;
}

/** Patch the master's own params (its background). */
export function setMasterParams(graph: DeckGraph, patch: Partial<Pick<DeckMasterParams, "background">>): DeckGraph {
  const m = masterNode(graph);
  return { ...graph, nodes: { ...graph.nodes, [m.id]: { ...m, inputs: { ...m.inputs, ...patch } } } };
}

/** Patch the master's text style of a role (an undefined value takes that key away). */
export function setMasterTextStyle(graph: DeckGraph, role: PlaceholderRole, patch: Partial<TextStyleDef>): DeckGraph {
  const m = masterNode(graph);
  const styles = { ...((literals(m) as unknown as DeckMasterParams).textStyles ?? {}) };
  const style: Record<string, unknown> = { ...styles[role], ...patch };
  for (const k of Object.keys(style)) if (style[k] === undefined) delete style[k];
  if (Object.keys(style).length) styles[role] = style as TextStyleDef;
  else delete styles[role];
  return { ...graph, nodes: { ...graph.nodes, [m.id]: { ...m, inputs: { ...m.inputs, textStyles: Object.keys(styles).length ? styles : undefined } } } };
}

/** Patch a layout's placeholder, by the layout's and the placeholder's names (a box patch merges into its box). */
export function setPlaceholder(graph: DeckGraph, layoutName: string, name: string, patch: Partial<Omit<PlaceholderDef, "box">> & { box?: Partial<DeckBox> }): DeckGraph {
  const layout = layoutByName(graph, layoutName);
  if (!layout) throw new Error(`no layout named "${layoutName}" in deck "${graph.id}"`);
  const p = literals(layout) as unknown as DeckLayoutParams;
  const placeholders = p.placeholders.map((ph) => (ph.name === name ? { ...ph, ...patch, box: { ...ph.box, ...(patch.box ?? {}) } } : ph));
  return { ...graph, nodes: { ...graph.nodes, [layout.id]: { ...layout, inputs: { ...layout.inputs, placeholders } } } };
}

// ── element factories ─────────────────────────────────────────────────────────────────────────────

export function textElement(
  text: RichText | string,
  params: Partial<DeckTextParams> = {},
): DeckTextParams {
  return {
    text: typeof text === "string" ? richTextFromPlain(text) : text,
    ...params,
  };
}

export function imageElement(
  src: string,
  box: DeckBox,
  params: Partial<DeckImageParams> = {},
): DeckImageParams {
  return { src, box, fit: "contain", ...params };
}

export function shapeElement(
  shape: DeckShapeParams["shape"],
  box: DeckBox,
  params: Partial<DeckShapeParams> = {},
): DeckShapeParams {
  return { shape, box, strokeWidth: 0, ...params };
}

/** A NEW element of the given kind, with the defaults an editor's "insert" menu uses. */
export function makeElement(
  type: DeckNodeType,
  shape?: DeckShapeParams["shape"],
): DeckElementParams {
  switch (type) {
    case DECK_NODE.text:
      return textElement("Text", { box: { x: 200, y: 200, w: 640, h: 120 }, fontSizePx: 36 });
    case DECK_NODE.image:
      return imageElement("", { x: 240, y: 160, w: 800, h: 450 });
    case DECK_NODE.shape:
      // The style's accent, so a new shape belongs to the deck's style.
      return shape === "line"
        ? shapeElement("line", { x: 300, y: 340, w: 680, h: 40 }, { stroke: "theme:accent", strokeWidth: 4 })
        : shapeElement(shape ?? "rect", { x: 300, y: 220, w: 680, h: 320 }, { fill: "theme:accent" });
    case DECK_NODE.embed:
      return { locator: "", box: { x: 240, y: 160, w: 800, h: 450 }, fit: "contain" };
    default:
      throw new Error(`"${type}" is not a deck element type`);
  }
}

// ── resolution ────────────────────────────────────────────────────────────────────────────────────

const FULL_BOX: DeckBox = { x: 0, y: 0, w: 0, h: 0 };

/** `theme:<role>` → the theme's colour for that role; anything else passes through untouched. */
export function resolveThemeColor(
  value: string | undefined,
  theme: ResolvedTheme,
): string | undefined {
  if (!value) return undefined;
  if (!value.startsWith("theme:")) return value;
  const role = value.slice("theme:".length);
  switch (role) {
    case "text":
      return theme.text;
    case "accent":
      return theme.accent;
    case "background":
      return theme.background;
    default:
      return theme.palette[role];
  }
}

/**
 * A layout's placeholder with the master's text style of its role under it: what the layout says wins, and the
 * master's style fills in the rest (PowerPoint's master title style).
 */
export function placeholderWithStyle(ph: PlaceholderDef, master: GraphNode | undefined): PlaceholderDef {
  const style = ((literals(master) as unknown as DeckMasterParams | undefined)?.textStyles ?? {})[ph.role];
  if (!style) return ph;
  const merged: PlaceholderDef = { ...ph };
  for (const k of TEXT_STYLE_KEYS) if (merged[k] === undefined && style[k] !== undefined) (merged as unknown as Record<string, unknown>)[k] = style[k];
  return merged;
}

function resolveElement(
  graph: DeckGraph,
  id: string,
  index: number,
  layout: GraphNode | undefined,
  master: GraphNode | undefined,
): ResolvedElement | null {
  const n = graph.nodes[id];
  if (!n || !isElementType(n.type)) return null;
  const params = literals(n) as unknown as DeckElementParams;
  if (params.visible === false) return null;

  const placeholders = ((literals(layout) as unknown as DeckLayoutParams | undefined)?.placeholders ??
    []) as PlaceholderDef[];
  const found = params.placeholder
    ? placeholders.find((p) => p.name === params.placeholder)
    : undefined;
  const ph = found ? placeholderWithStyle(found, master) : undefined;
  const own = params.box ?? {};
  const base = ph?.box ?? FULL_BOX;
  const box: DeckBox = {
    x: own.x ?? base.x,
    y: own.y ?? base.y,
    w: own.w ?? base.w,
    h: own.h ?? base.h,
    ...((own.rotation ?? base.rotation) ? { rotation: own.rotation ?? base.rotation } : {}),
  };
  return {
    id,
    type: n.type as DeckNodeType,
    box,
    z: params.z ?? index,
    opacity: params.opacity ?? 1,
    ...(params.label ? { label: params.label } : {}),
    ...(ph ? { placeholder: ph } : {}),
    params,
  };
}

export function resolveElements(
  graph: DeckGraph,
  ownerId: string,
  layout: GraphNode | undefined,
  master: GraphNode | undefined = layoutMaster(graph, layout),
): ResolvedElement[] {
  return elementIds(graph, ownerId)
    .map((id, i) => resolveElement(graph, id, i, layout, master))
    .filter((e): e is ResolvedElement => !!e)
    .sort((a, b) => a.z - b.z);
}

/**
 * Fold a slide's master, layout and theme into it. THE function every backend reads from.
 *
 * The background fallback chain — slide, then master, then theme — is stated once here, which is what
 * makes the browser stage, the PDF, the PPTX and the HTML export agree about what colour a slide is.
 */
export function resolveSlide(graph: DeckGraph, id: string): ResolvedSlide {
  const slide = slideNode(graph, id);
  const params = literals(slide) as unknown as DeckSlideParams;
  const layout = slideLayout(graph, slide);
  const master = layoutMaster(graph, layout);
  const theme = resolvedTheme(graph, master ?? docNode(graph));
  const masterParams = (literals(master) ?? {}) as unknown as DeckMasterParams;

  return {
    id,
    index: slideIds(graph).indexOf(id),
    ...(params.name ? { name: params.name } : {}),
    ...(params.notes ? { notes: params.notes } : {}),
    hidden: params.hidden === true,
    transition: params.transition ?? NO_TRANSITION,
    background:
      resolveThemeColor(params.background, theme) ??
      resolveThemeColor(masterParams.background, theme) ??
      theme.background,
    theme,
    masterElements: master ? resolveElements(graph, master.id, layout, master) : [],
    elements: resolveElements(graph, id, layout, master),
    size: deckSize(graph),
  };
}

/** Every slide, resolved, in presentation order. */
export function resolveDeck(graph: DeckGraph): ResolvedSlide[] {
  return slideIds(graph).map((id) => resolveSlide(graph, id));
}

// ── high-level authoring ──────────────────────────────────────────────────────────────────────────

/**
 * A deck from an OUTLINE — a title, a subtitle, and one content slide per heading.
 *
 * This is the shape every template and every seeded fixture in the repo actually wanted, expressed
 * once, so no generator assembles a deck from `blankDeck()` and slide helpers by hand.
 */
export function deckFromOutline(
  title: string,
  subtitle: string,
  headings: readonly string[],
): DeckGraph {
  let graph = createDeck({ name: title });
  const titled = addSlide(graph, { layout: STOCK_LAYOUT.title });
  graph = titled.graph;
  graph = setPlaceholderText(graph, titled.slideId, "title", richTextFromPlain(title));
  if (subtitle) graph = setPlaceholderText(graph, titled.slideId, "subtitle", richTextFromPlain(subtitle));
  for (const heading of headings) {
    const added = addSlide(graph, { layout: STOCK_LAYOUT.titleAndBody });
    graph = setPlaceholderText(added.graph, added.slideId, "title", richTextFromPlain(heading));
  }
  return graph;
}

/** Fill a slide's layout placeholder with text; a slide without that placeholder is left as it is. */
function setPlaceholderText(graph: DeckGraph, slideId: string, name: string, text: RichText): DeckGraph {
  const el = placeholderElement(graph, slideId, name);
  return el ? setElementParams(graph, el, { text }) : graph;
}

/**
 * What "New deck" creates: one title slide whose title and subtitle are the layout's empty placeholders, so the
 * editor shows their prompts and the title is the one the person types, not the deck's name.
 */
export function blankDeck(name = "Untitled"): DeckGraph {
  return addSlide(createDeck({ name }), { layout: STOCK_LAYOUT.title }).graph;
}
