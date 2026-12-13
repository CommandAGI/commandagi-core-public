/**
 * A DECK WHOSE SOURCE OF TRUTH IS CODE — the decks editor's edits, written back into the `.deck.tsx`, `.deck.py` or
 * `.deck.rs` that declares the deck (docs/formats.md § code as the source of truth: the general engine).
 *
 * The file runs in the sandbox and declares the deck's own graph (the SDK's `office`): `deck.doc`, its slides, and
 * their elements, each node with `meta.source`. A slide names its layout by name; `deckFromCode` gives the declared
 * graph the deck's stock theme, master and layouts (`createDeck`) and binds each slide to its layout. `writeBackDeck`
 * compares the deck as the file declared it with the edited one — slides and elements by id, in order — and says each
 * difference to the general write-back, which writes it in the file's language: a moved box rewrites its `x` and `y`,
 * a resized one its `w` and `h`, typed text the element's content (texts and marks), a new slide or element is a new
 * element after the one before it, a deleted one loses its lines. Nothing else in the file changes.
 *
 * The deck's style (`<deck style="ink">`) names one of the curated themes (`DECK_STYLES`): picking a style writes
 * that one attribute.
 *
 * A `<master>` says how the deck's master and layouts differ from the stock ones (`createDeck`): its background, its
 * text style of each role (`<textStyle role>`), the placeholders of a layout by name (`<layout name><placeholder
 * name …>`, each saying only what differs), and the master's own elements. An edit in master view writes the
 * difference there: a `<master>` is written when the code has none, a `<textStyle>` or `<placeholder>` when the
 * code does not say it yet. Groups are `<group name>` elements holding elements and groups; grouping, ungrouping and
 * restacking cut each element (with its edits) and write it where it now is.
 *
 * Refused, by name: what the code computes (`x={col * 200}`, a slide made in a loop), and what the vocabulary has
 * no words for yet: a theme of its own, a stock layout removed, an embed, a transition, a run's own colour, size
 * or font, a list paragraph.
 *
 * PURE: text and graphs in, text or a refusal out.
 */

import { codeSource, refuse, sourceLanguage, type ElementSource, type SourceElement, type SourceLanguage } from "@commandagi/document/code/source";
import { CodeRefusal, SourceEdits, writeBack, type CodeFile, type NewElement, type WriteBack, type Written } from "@commandagi/document/code/write-back";
import { SIGNATURES } from "@commandagi/document/code/signatures";
import type { CodeRunOutput } from "@commandagi/document/code";
import { literals, wire } from "@commandagi/document/graph";
import type { GraphNode, OpGraph } from "@commandagi/document/graph/types";
import { blankDeck, createDeck, DECK_STYLES, docNode, elementIds, layoutByName, layoutNodes, masterNode, slideIds, styleOfTheme, themeNode } from "./document";
import { flatten, groupTree, type GroupNode } from "./groups";
import { DECK_NODE, LAYOUT_PORT, MASTER_PORT, TEXT_STYLE_KEYS, THEME_PORT, type DeckBox, type DeckGraph, type DeckLayoutParams, type DeckMasterParams, type DeckStyle, type PlaceholderDef, type PlaceholderRole, type TextStyleDef } from "./types";
import type { RichText, TextRun } from "./richtext";

/** The element tags, by node type. */
const TAGS: Record<string, string> = { [DECK_NODE.text]: "text", [DECK_NODE.shape]: "shape", [DECK_NODE.image]: "image" };
/** Each element param the code says, and the attribute that says it (the box is x, y, w, h and rotation). */
const PROPS: Record<string, string> = {
  placeholder: "placeholder", z: "z", visible: "visible", opacity: "opacity", label: "label",
  fontSizePx: "fontSize", color: "color", bold: "bold", italic: "italic", underline: "underline", align: "align", valign: "valign",
  fontFamily: "fontFamily", lineHeight: "lineHeight", overflow: "overflow",
  shape: "shape", fill: "fill", stroke: "stroke", strokeWidth: "strokeWidth", cornerRadius: "cornerRadius",
  src: "src", fit: "fit", alt: "alt", locked: "locked", columns: "columns", gutter: "gutter", inset: "inset",
};
const BOX = ["x", "y", "w", "h", "rotation"] as const;
const SLIDE_PROPS = ["name", "notes", "background", "hidden"] as const;
const DOC_PROPS = ["name", "width", "height", "dpi"] as const;
/** The deck's own nodes, which a deck in code takes from its style and its `<master>` (createDeck's, changed). */
const STOCK_TYPES = new Set<string>([DECK_NODE.theme, DECK_NODE.master, DECK_NODE.layout]);
/** A text style's params and the attributes that say them. */
const STYLE_ATTRS: Record<(typeof TEXT_STYLE_KEYS)[number], string> = { fontSizePx: "fontSize", color: "color", bold: "bold", italic: "italic", fontFamily: "fontFamily", lineHeight: "lineHeight", align: "align" };
/** A placeholder's params beyond its text style, and the attributes that say them. */
const PLACEHOLDER_ATTRS: [string, string][] = [["role", "role"], ["box.x", "x"], ["box.y", "y"], ["box.w", "w"], ["box.h", "h"], ...Object.entries(STYLE_ATTRS), ["valign", "valign"], ["prompt", "prompt"]];

export type DeclaredDeck = DeckGraph;

/** A layout's placeholders with the code's own over the stock ones, by name: each says only what differs. */
function mergePlaceholders(stock: readonly PlaceholderDef[], own: readonly Partial<PlaceholderDef>[], layout: string): PlaceholderDef[] {
  const out = stock.map((ph) => {
    const o = own.find((x) => x.name === ph.name);
    return o ? ({ ...ph, ...o, box: { ...ph.box, ...(o.box ?? {}) } } as PlaceholderDef) : ph;
  });
  for (const o of own) {
    if (stock.some((ph) => ph.name === o.name)) continue;
    const b = o.box as Partial<DeckBox> | undefined;
    if (!o.role || !b || [b.x, b.y, b.w, b.h].some((v) => v === undefined)) throw new Error(`the placeholder ${o.name} of the layout ${layout} is not a stock one: it needs a role and x, y, w and h`);
    out.push(o as PlaceholderDef);
  }
  return out;
}

/**
 * The declared graph as a whole deck: the stock theme (of its style), master and layouts with what its `<master>`
 * says over them, and each slide bound to its layout.
 */
export function deckFromCode(declared: OpGraph): DeckGraph {
  const doc = declared.nodes.doc;
  if (!doc || doc.type !== DECK_NODE.doc) throw new Error("the file declares no <deck>");
  const p = literals(doc) as { name?: string; width?: number; height?: number; dpi?: number; style?: DeckStyle };
  const stock = createDeck({ name: p.name ?? "Deck", ...(p.width ? { width: p.width } : {}), ...(p.height ? { height: p.height } : {}), ...(p.dpi ? { dpi: p.dpi } : {}), theme: DECK_STYLES[p.style ?? "plain"] });
  const nodes: Record<string, GraphNode> = {};
  for (const n of Object.values(stock.nodes)) if (n.type !== DECK_NODE.doc) nodes[n.id] = n;
  const master = masterNode(stock);
  let added = layoutNodes(stock).length;
  for (const n of Object.values(declared.nodes)) {
    if (n.type === DECK_NODE.master) {
      // The stock master's name and theme, with what the code says over them.
      nodes[master.id] = { ...master, inputs: { ...master.inputs, ...n.inputs }, ...(n.meta ? { meta: n.meta } : {}) };
    } else if (n.type === DECK_NODE.layout) {
      const own = literals(n) as { name: string; placeholders?: Partial<PlaceholderDef>[] };
      const base = layoutByName(stock, own.name);
      const placeholders = mergePlaceholders(base ? (literals(base) as unknown as DeckLayoutParams).placeholders : [], own.placeholders ?? [], own.name);
      const id = base?.id ?? `layout-${added++}`;
      nodes[id] = { id, type: DECK_NODE.layout, inputs: { name: own.name, placeholders, [MASTER_PORT]: wire(master.id, "out") }, ...(n.meta ? { meta: n.meta } : {}) };
    } else if (n.type === DECK_NODE.doc) {
      // The print resolution a deck says, or the stock one (96, CSS px).
      // The style is the theme's, not the doc's: the doc keeps only what it says itself.
      const { style: _style, ...inputs } = n.inputs;
      nodes[n.id] = { ...n, inputs: { dpi: 96, ...inputs, [THEME_PORT]: wire("theme", "out") } };
    } else nodes[n.id] = n;
  }
  const graph: DeckGraph = { id: declared.id, nodes, outputs: ["doc"], meta: { ...stock.meta, ...declared.meta } };
  for (const n of Object.values(nodes)) {
    if (n.type !== DECK_NODE.slide || typeof n.inputs[LAYOUT_PORT] !== "string") continue;
    const layout = layoutByName(graph, n.inputs[LAYOUT_PORT] as string);
    if (!layout) throw new Error(`slide ${n.id}: there is no layout called ${String(n.inputs[LAYOUT_PORT])} (the layouts are ${layoutNodes(graph).map((l) => (literals(l) as { name: string }).name).join(", ")})`);
    nodes[n.id] = { ...n, inputs: { ...n.inputs, [LAYOUT_PORT]: wire(layout.id, "out") } };
  }
  return graph;
}

/** The deck an empty file declares: what "New deck" makes, one title slide (its first edit writes the file). */
export function emptyDeck(name: string): DeckGraph {
  return blankDeck(name);
}

// ── What a deck means ──────────────────────────────────────────────────────────────────────────────────────────

const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));

/** A rich text with its runs merged and nothing that means nothing (empty runs, false flags). */
function richMeaning(rt: RichText | undefined): unknown {
  return (rt?.paragraphs ?? [{ runs: [] }]).map((p) => {
    const runs: TextRun[] = [];
    for (const r of p.runs) {
      if (!r.text) continue;
      const style = Object.fromEntries(Object.entries(r).filter(([k, v]) => k !== "text" && v !== undefined && v !== false));
      const prev = runs.at(-1);
      if (prev && canonical(Object.fromEntries(Object.entries(prev).filter(([k]) => k !== "text"))) === canonical(style)) prev.text += r.text;
      else runs.push({ ...style, text: r.text } as TextRun);
    }
    return { runs, ...(p.listLevel ? { listLevel: p.listLevel, bullet: p.bullet } : {}) };
  });
}

/** An element's params as they mean (the box's parts by name, text normalised). */
function elementMeaning(n: GraphNode): Record<string, unknown> {
  const p = literals(n) as Record<string, unknown>;
  const out: Record<string, unknown> = { type: n.type };
  for (const [k, v] of Object.entries(p)) {
    // An unlocked element says nothing of a lock.
    if (v === undefined || (k === "locked" && !v)) continue;
    if (k === "box") for (const [bk, bv] of Object.entries((v ?? {}) as Record<string, unknown>)) bv !== undefined && (out[`box.${bk}`] = bv);
    else if (k === "text") out.text = richMeaning(v as RichText);
    else out[k] = v;
  }
  return out;
}
const layoutName = (g: DeckGraph, slide: GraphNode) => {
  const w = slide.inputs[LAYOUT_PORT] as { wire?: { node: string } } | string | undefined;
  if (typeof w === "string") return w;
  const l = w?.wire ? g.nodes[w.wire.node] : undefined;
  return l ? String((literals(l) as { name?: string }).name ?? "") : "";
};
function slideMeaning(g: DeckGraph, id: string): Record<string, unknown> {
  const s = g.nodes[id]!;
  const p = literals(s) as Record<string, unknown>;
  return {
    layout: layoutName(g, s),
    ...Object.fromEntries(SLIDE_PROPS.filter((k) => p[k] !== undefined && p[k] !== false && p[k] !== "").map((k) => [k, p[k]])),
    ...(p.transition ? { transition: p.transition } : {}),
    elements: elementIds(g, id).map((e) => elementMeaning(g.nodes[e]!)),
  };
}
const stockMeaning = (g: DeckGraph, types: ReadonlySet<string> = STOCK_TYPES) =>
  canonical(Object.values(g.nodes).filter((n) => types.has(n.type)).map((n) => [n.type, literals(n)]).sort((a, b) => canonical(a).localeCompare(canonical(b))));
const THEME_TYPES = new Set<string>([DECK_NODE.theme]);
const styleOf = (g: DeckGraph) => styleOfTheme(literals(themeNode(g)!) as Record<string, unknown>);

/** What a deck means, as one comparable value (the round trip's invariant: a written file declares the edited deck). */
export function deckMeaning(g: DeckGraph): string {
  const d = literals(docNode(g)) as Record<string, unknown>;
  const master = masterNode(g).id;
  return canonical({
    doc: Object.fromEntries(DOC_PROPS.filter((k) => d[k] !== undefined).map((k) => [k, d[k]])),
    slides: slideIds(g).map((id) => slideMeaning(g, id)),
    stock: stockMeaning(g),
    master: elementIds(g, master).map((e) => elementMeaning(g.nodes[e]!)),
  });
}

/** The evaluated deck with the slide and element ids of the edited one, by place, so the view keeps its selection. */
export function adoptDeckIds(evaluated: DeckGraph, edited: DeckGraph): DeckGraph {
  const rename = new Map<string, string>();
  const a = slideIds(evaluated), b = slideIds(edited);
  const owners: [string, string][] = a.flatMap((id, i): [string, string][] => (b[i] ? [[id, b[i]!]] : []));
  owners.push([masterNode(evaluated).id, masterNode(edited).id]);
  for (const [id, to] of owners) {
    if (id !== to) rename.set(id, to);
    const ea = elementIds(evaluated, id), eb = elementIds(edited, to);
    ea.forEach((e, k) => eb[k] && rename.set(e, eb[k]!));
  }
  const taken = new Set(Object.keys(evaluated.nodes).filter((id) => !rename.has(id)));
  for (const [from, to] of [...rename]) if (taken.has(to)) rename.delete(from);
  if (!rename.size) return evaluated;
  const id = (x: string) => rename.get(x) ?? x;
  const nodes: Record<string, GraphNode> = {};
  for (const n of Object.values(evaluated.nodes)) {
    const inputs: Record<string, unknown> = {};
    for (const [port, v] of Object.entries(n.inputs)) {
      const w = v as { wire?: { node: string; port: string } };
      inputs[port] = w && typeof w === "object" && w.wire ? { ...w, wire: { ...w.wire, node: id(w.wire.node) } } : v;
    }
    nodes[id(n.id)] = { ...n, id: id(n.id), inputs };
  }
  return { ...evaluated, nodes };
}

/** What the decks editor gives `useCodeSession` for the deck in code `fileName`; `name` names an empty file's deck. */
export function deckCode(name: string, fileName = `${name}.deck.tsx`) {
  const language: SourceLanguage = sourceLanguage(fileName) ?? "tsx";
  return {
    /** What a run declared (null: the file is empty). */
    declared: (run: CodeRunOutput | null): DeckGraph => (run ? deckFromCode(run.graph) : emptyDeck(name)),
    writeBack: (text: string, before: DeckGraph, after: DeckGraph) => writeBackDeck(text, before, after, name, { language }),
    same: (a: DeckGraph, b: DeckGraph) => deckMeaning(a) === deckMeaning(b),
    adopt: adoptDeckIds,
  };
}

// ── The deck as elements ───────────────────────────────────────────────────────────────────────────────────────

/** A rich text as the content of a `text`: its runs as texts and marks, a `p` (or a `li`) per paragraph. */
export function richTextContent(rt: RichText | undefined, what: string, at?: string): (NewElement | string)[] {
  const paragraphs = rt?.paragraphs ?? [];
  const run = (r: TextRun): NewElement | string => {
    let s: NewElement | string = r.text;
    const mark = (tag: string, props: [string, unknown][] = []) => (s = { tag, props, children: [s] });
    if (r.strike) mark("s");
    if (r.underline) mark("u");
    if (r.italic) mark("i");
    if (r.bold) mark("b");
    if (r.color !== undefined || r.sizePx !== undefined || r.fontFamily !== undefined)
      mark("span", [["color", r.color], ["size", r.sizePx], ["font", r.fontFamily]].filter(([, v]) => v !== undefined) as [string, unknown][]);
    if (r.link) mark("a", [["href", r.link]]);
    return s;
  };
  const para = (p: RichText["paragraphs"][number]) => p.runs.filter((r) => r.text).map(run);
  // One paragraph with no list is the text's own children; anything else is a `<p>` or a `<li>` per paragraph.
  if (paragraphs.length <= 1 && !paragraphs[0]?.listLevel) return paragraphs[0] ? para(paragraphs[0]) : [];
  return paragraphs.map((p): NewElement =>
    p.listLevel
      ? { tag: "li", props: [["bullet", p.bullet && p.bullet !== "disc" ? p.bullet : undefined], ["level", p.listLevel > 1 ? p.listLevel : undefined]].filter(([, v]) => v !== undefined) as [string, unknown][], children: para(p) }
      : { tag: "p", props: [], children: para(p) },
  );
}

/** An element's attributes as written: its box, then its params in a fixed order. */
function elementProps(n: GraphNode, what: string): [string, unknown][] {
  const p = literals(n) as Record<string, unknown>;
  // A shape says its kind first (`shape="ellipse"`); a rectangle, the default, does not.
  const props: [string, unknown][] = n.type === DECK_NODE.shape && p.shape !== "rect" && p.shape !== undefined ? [["shape", p.shape]] : [];
  const box = (p.box ?? {}) as Record<string, unknown>;
  for (const k of BOX) if (box[k] !== undefined && !(k === "rotation" && box[k] === 0)) props.push([k, box[k]]);
  for (const [k, v] of Object.entries(p)) {
    if (k === "box" || k === "text" || k === "groups" || v === undefined) continue;
    const prop = PROPS[k];
    if (!prop) throw refuse("decksProp", { what, prop: k }, n.id);
    if (v === false || k === "shape") continue;
    props.push([prop, v]);
  }
  return props;
}

function elementElement(n: GraphNode, what: string): NewElement {
  const tag = TAGS[n.type];
  if (!tag) throw refuse("decksNodeKind", { what, kind: n.type.replace("deck.", "") }, n.id);
  const props = elementProps(n, what);
  if (tag !== "text") return { tag, props };
  return { tag, props, children: richTextContent((literals(n) as { text?: RichText }).text, what, n.id) };
}

function slideProps(g: DeckGraph, id: string): [string, unknown][] {
  const s = g.nodes[id]!;
  const p = literals(s) as Record<string, unknown>;
  if (p.transition && (p.transition as { kind?: string }).kind !== "none") throw refuse("decksSlideTransition", { n: slideIds(g).indexOf(id) + 1 }, id);
  return [["layout", layoutName(g, s)], ...SLIDE_PROPS.filter((k) => p[k] !== undefined && p[k] !== false && p[k] !== "").map((k): [string, unknown] => [k, p[k]])];
}

/** An owner's elements as written: each element, and each group as a `<group name>` holding its own. */
function ownedElements(g: DeckGraph, ownerId: string, what: string): NewElement[] {
  const ids = elementIds(g, ownerId);
  const write = (n: GroupNode): NewElement =>
    n.kind === "element"
      ? elementElement(g.nodes[n.id]!, `the ${TAGS[g.nodes[n.id]!.type] ?? "element"} ${ids.indexOf(n.id) + 1} of ${what}`)
      : { tag: "group", props: [["name", n.name]], children: n.children.map(write) };
  return groupTree(g, ownerId).map(write);
}

function slideElement(g: DeckGraph, id: string): NewElement {
  return { tag: "slide", props: slideProps(g, id), children: ownedElements(g, id, `slide ${slideIds(g).indexOf(id) + 1}`) };
}

// ── The master ─────────────────────────────────────────────────────────────────────────────────────────────────

// Built on first use: the api worker imports this module, and a Worker may not make random ids (createDeck's) at load.
let stockDeck: DeckGraph | undefined;
const stock = (): DeckGraph => (stockDeck ??= createDeck());
const placeholdersOf = (layout: GraphNode | undefined): PlaceholderDef[] => ((literals(layout) as unknown as DeckLayoutParams | undefined)?.placeholders ?? []) as PlaceholderDef[];
const field = (ph: PlaceholderDef | undefined, k: string): unknown => (k.startsWith("box.") ? (ph?.box as unknown as Record<string, unknown> | undefined)?.[k.slice(4)] : (ph as unknown as Record<string, unknown> | undefined)?.[k]);
/** The attributes of `now` that differ from `was` (a placeholder), as written. */
const placeholderDiff = (was: PlaceholderDef | undefined, now: PlaceholderDef): [string, unknown][] =>
  PLACEHOLDER_ATTRS.filter(([k]) => canonical(field(was, k) ?? null) !== canonical(field(now, k) ?? null)).map(([k, attr]) => [attr, field(now, k)]);
const styleAttrs = (style: TextStyleDef | undefined): [string, unknown][] => Object.entries(STYLE_ATTRS).map(([k, attr]) => [attr, (style as Record<string, unknown> | undefined)?.[k]]);

/** The `<master>` a deck needs to say how its master differs from the stock one, or null when it does not. */
function masterElement(g: DeckGraph): NewElement | null {
  const m = masterNode(g);
  const p = literals(m) as unknown as DeckMasterParams;
  const children: NewElement[] = [];
  for (const [role, style] of Object.entries(p.textStyles ?? {})) children.push({ tag: "textStyle", props: [["role", role], ...styleAttrs(style)] });
  for (const layout of layoutNodes(g)) {
    const name = (literals(layout) as unknown as DeckLayoutParams).name;
    const stockLayout = layoutByName(stock(), name);
    const stockPlaceholders = placeholdersOf(stockLayout);
    const own = placeholdersOf(layout).flatMap((ph): NewElement[] => {
      const diff = placeholderDiff(stockPlaceholders.find((s) => s.name === ph.name), ph);
      return diff.length ? [{ tag: "placeholder", props: [["name", ph.name], ...diff] }] : [];
    });
    if (own.length || !stockLayout) children.push({ tag: "layout", props: [["name", name]], children: own });
  }
  children.push(...ownedElements(g, m.id, "the master"));
  if (!children.length && p.background === undefined) return null;
  return { tag: "master", props: [["background", p.background]], children };
}

/** The master's and the layouts' edits written into the deck's `<master>` (written now when the code has none). */
function writeMaster(e: SourceEdits, before: DeckGraph, after: DeckGraph, root: SourceElement): void {
  const mb = masterNode(before), ma = masterNode(after);
  const pb = literals(mb) as unknown as DeckMasterParams, pa = literals(ma) as unknown as DeckMasterParams;
  const names = (g: DeckGraph) => layoutNodes(g).map((l) => (literals(l) as unknown as DeckLayoutParams).name).sort();
  const removed = layoutNodes(before).filter(l => !names(after).includes((literals(l) as unknown as DeckLayoutParams).name));
  if (removed.some(l => layoutByName(stock(), (literals(l) as unknown as DeckLayoutParams).name))) throw refuse("decksLayouts");
  const roles = [...new Set([...Object.keys(pb.textStyles ?? {}), ...Object.keys(pa.textStyles ?? {})])].filter((r) => canonical(pb.textStyles?.[r as PlaceholderRole] ?? null) !== canonical(pa.textStyles?.[r as PlaceholderRole] ?? null));
  const layouts = layoutNodes(after).flatMap((la) => {
    const name = (literals(la) as unknown as DeckLayoutParams).name;
    const lb = layoutByName(before, name);
    const changed = placeholdersOf(la).flatMap((ph) => {
      const was = placeholdersOf(lb).find((x) => x.name === ph.name);
      const diff = placeholderDiff(was, ph);
      return diff.length ? [{ name: ph.name, diff, isNew: !was }] : [];
    });
    if (placeholdersOf(lb).some((ph) => !placeholdersOf(la).some((x) => x.name === ph.name))) throw refuse("decksPlaceholderRemoved", { name });
    return changed.length || !lb ? [{ name, lb, changed }] : [];
  });
  const decorated = canonical(elementIds(before, mb.id).map((x) => [x, elementMeaning(before.nodes[x]!)])) !== canonical(elementIds(after, ma.id).map((x) => [x, elementMeaning(after.nodes[x]!)]));
  if ((pb.background ?? null) === (pa.background ?? null) && !roles.length && !layouts.length && !removed.length && !decorated) return;

  const msrc = mb.meta?.source as ElementSource | undefined;
  if (!msrc) {
    // The code says nothing of the master yet: a `<master>` before the first slide, saying what differs from stock.
    const el = masterElement(after);
    if (!el) return;
    const first = e.childrenOf(root)[0];
    if (first) e.insertBefore(first, el);
    else e.insert(root, null, el);
    return;
  }
  const what = "the master";
  const mel = e.element(msrc, what);
  const sources = (mb.meta?.sources ?? {}) as Record<string, ElementSource | undefined>;
  const prepend = (item: NewElement) => {
    const first = e.childrenOf(mel)[0];
    if (first) e.insertBefore(first, item);
    else e.insert(mel, null, item);
  };
  if ((pb.background ?? null) !== (pa.background ?? null)) e.setProp(msrc, what, "background", pa.background);
  for (const role of roles as PlaceholderRole[]) {
    const src = sources[`textStyle:${role}`];
    const was = styleAttrs(pb.textStyles?.[role]), now = styleAttrs(pa.textStyles?.[role]);
    if (!src) prepend({ tag: "textStyle", props: [["role", role], ...now] });
    else now.forEach(([attr, v], i) => canonical(was[i]![1] ?? null) !== canonical(v ?? null) && e.setProp(src, `the master's ${role} text style`, attr, v));
  }
  for (const l of removed) e.remove(l.meta?.source, `the layout ${(literals(l) as unknown as DeckLayoutParams).name}`);
  for (const { name, lb, changed } of layouts) {
    const lsrc = lb?.meta?.source as ElementSource | undefined;
    if (!lsrc) {
      e.insert(mel, null, { tag: "layout", props: [["name", name]], children: changed.map((c) => ({ tag: "placeholder", props: [["name", c.name], ...c.diff] })) });
      continue;
    }
    const lel = e.element(lsrc, `the layout ${name}`);
    const own = (lb?.meta?.sources ?? {}) as Record<string, ElementSource | undefined>;
    for (const c of changed) {
      const psrc = own[`placeholder:${c.name}`];
      if (!psrc) e.insert(lel, null, { tag: "placeholder", props: [["name", c.name], ...c.diff] });
      else for (const [attr, v] of c.diff) e.setProp(psrc, `the ${c.name} placeholder of the layout ${name}`, attr, v);
    }
  }
  if (decorated) writeOwner(e, before, after, mb.id, mel, what);
}

const VOCABULARY = { signatures: SIGNATURES.office, module: "office" } as const;

/** The deck's `style` attribute: absent for the plain style; a theme that is no style is refused. */
function deckStyleProp(g: DeckGraph): DeckStyle | undefined {
  const style = styleOf(g);
  if (!style) throw refuse("decksOwnTheme");
  return style === "plain" ? undefined : style;
}

/** A file that was empty, as the deck it now declares, in `language`. */
export function deckFile(g: DeckGraph, name: string, language: SourceLanguage = "tsx"): string {
  const file = codeSource(language, "", VOCABULARY);
  if ("error" in file) throw new CodeRefusal(file.error, undefined, file.said);
  const d = literals(docNode(g)) as Record<string, unknown>;
  const props: [string, unknown][] = [
    ["name", d.name ?? name],
    ["width", d.width !== 1280 ? d.width : undefined],
    ["height", d.height !== 720 ? d.height : undefined],
    ["dpi", d.dpi !== undefined && d.dpi !== 96 ? d.dpi : undefined],
    ["style", deckStyleProp(g)],
  ];
  const master = masterElement(g);
  return file.file({ tag: "deck", props, children: [...(master ? [master] : []), ...slideIds(g).map((id) => slideElement(g, id))] }, [
    `${name}: a deck in code. The decks editor writes each edit to this file; edit it here as well.`,
  ]);
}

// ── Writing the difference back ────────────────────────────────────────────────────────────────────────────────

/**
 * The file's text with the edit `before` → `after` written into it, or why it cannot be. `before` is the deck the
 * file's text declared (`deckFromCode`; for Python and Rust its `meta.sourceMap` is the run's map); `after` is the deck
 * after the edit. `name` names a file that was empty; `file` says its language.
 */
export function writeBackDeck(text: string, before: DeckGraph, after: DeckGraph, name = "Deck", file: CodeFile = {}): WriteBack {
  return writeBack(() => write(text, before, after, name, file.language ?? "tsx", file.map ?? before.meta?.sourceMap));
}

/** Index pairs of a longest common subsequence of two id lists. */
function lcs(a: string[], b: string[]): Set<string> {
  const n = a.length, m = b.length;
  const t = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
  const out = new Set<string>();
  for (let i = 0, j = 0; i < n && j < m; )
    if (a[i] === b[j]) (out.add(a[i]!), i++, j++);
    else if (t[i + 1]![j]! >= t[i]![j + 1]!) i++;
    else j++;
  return out;
}

function write(text: string, before: DeckGraph, after: DeckGraph, name: string, language: SourceLanguage, map: unknown): string {
  // An empty file declares the empty deck: saving it untouched still writes that deck's code.
  if (deckMeaning(before) === deckMeaning(after) && (text.trim() || docNode(before).meta?.source)) return text;
  const styleChanged = stockMeaning(before, THEME_TYPES) !== stockMeaning(after, THEME_TYPES);
  const docSrc = docNode(before).meta?.source as ElementSource | undefined;
  if (!docSrc) {
    if (text.trim()) {
      const empty = codeSource(language, "", VOCABULARY);
      throw refuse("noRoot", { tag: "error" in empty ? "<deck>" : empty.label("deck") });
    }
    return deckFile(after, name, language);
  }
  const e = new SourceEdits(text, { language, map, ...VOCABULARY });
  const root = e.element(docSrc, "the deck");
  const db = literals(docNode(before)) as Record<string, unknown>, da = literals(docNode(after)) as Record<string, unknown>;
  for (const k of DOC_PROPS) if (canonical(db[k]) !== canonical(da[k])) e.setProp(docSrc, "the deck", k, da[k]);
  if (styleChanged) e.setProp(docSrc, "the deck", "style", deckStyleProp(after));
  writeMaster(e, before, after, root);

  const sb = slideIds(before), sa = slideIds(after);
  const kept = lcs(sb.filter((id) => sa.includes(id)), sa.filter((id) => sb.includes(id)));
  const srcOf = (g: DeckGraph, id: string) => g.nodes[id]?.meta?.source as ElementSource | undefined;
  const slideWhat = (id: string) => `slide ${sb.indexOf(id) + 1}`;

  // A slide that moved is edited where it was written and then cut as the file wrote it, so a comment or a line break
  // inside it travels with it; one that left the deck is removed.
  const movedText = new Map<string, Written>();
  for (const id of sb) {
    if (!kept.has(id)) {
      const el = e.element(srcOf(before, id), slideWhat(id), id), moved = sa.includes(id);
      if (moved) writeSlide(e, before, after, id, slideWhat(id));
      e.removeElement(el, slideWhat(id), id);
      if (moved) movedText.set(id, e.cut(el));
      continue;
    }
    writeSlide(e, before, after, id, slideWhat(id));
  }
  // New and moved slides go after the slide before them that stays in the file.
  const first = e.childrenOf(root)[0] ?? null;
  let anchor: SourceElement | null = null;
  for (const id of sa) {
    if (kept.has(id)) {
      anchor = e.element(srcOf(before, id), slideWhat(id), id);
      continue;
    }
    insertAt(e, root, anchor, first, movedText.get(id) ?? slideElement(after, id));
  }
  return e.text();
}

function writeSlide(e: SourceEdits, before: DeckGraph, after: DeckGraph, id: string, what: string): void {
  const s = before.nodes[id]!.meta?.source;
  const el = e.element(s, what, id);
  const pb = literals(before.nodes[id]!) as Record<string, unknown>, pa = literals(after.nodes[id]!) as Record<string, unknown>;
  if (canonical(pb.transition ?? null) !== canonical(pa.transition ?? null)) slideProps(after, id);
  if (layoutName(before, before.nodes[id]!) !== layoutName(after, after.nodes[id]!)) e.setProp(s, what, "layout", layoutName(after, after.nodes[id]!), id);
  for (const k of SLIDE_PROPS) {
    const a = pa[k] === false || pa[k] === "" ? undefined : pa[k], b = pb[k] === false || pb[k] === "" ? undefined : pb[k];
    if (canonical(a ?? null) !== canonical(b ?? null)) e.setProp(s, what, k, a, id);
  }
  writeOwner(e, before, after, id, el, what);
}

/**
 * An owner's elements (a slide's, the master's) written back: each kept element edited in place, then the tree of
 * groups compared part by part — an element by id, a group by name (a group renamed keeps its members) — and what
 * left its place cut and written where it is now, as it was written (with its edits); a new one written anew.
 */
function writeOwner(e: SourceEdits, before: DeckGraph, after: DeckGraph, ownerId: string, ownerEl: SourceElement, what: string): void {
  const eb = elementIds(before, ownerId), ea = elementIds(after, ownerId);
  const elWhat = (x: string) => `the ${TAGS[before.nodes[x]?.type ?? ""] ?? "element"} ${eb.indexOf(x) + 1} of ${what}`;
  for (const x of eb) if (ea.includes(x)) writeElement(e, before.nodes[x]!, after.nodes[x]!, elWhat(x));

  const groupSrc = (before.nodes[ownerId]!.meta?.sources ?? {}) as Record<string, ElementSource | undefined>;
  const tb = groupTree(before, ownerId), ta = groupTree(after, ownerId);
  const members = (nodes: readonly GroupNode[], out = new Map<string, string>()) => {
    for (const n of nodes) if (n.kind === "group") (out.set(n.name, canonical(flatten(n.children).sort())), members(n.children, out));
    return out;
  };
  const mb = members(tb), ma = members(ta);
  // A group renamed (a name gone, a new one with the same members) is the same group: its name is rewritten.
  const renamed = new Map<string, string>();
  for (const [name, set] of ma) {
    if (mb.has(name)) continue;
    const was = [...mb].find(([n, s]) => s === set && !ma.has(n) && ![...renamed.values()].includes(n));
    if (!was) continue;
    renamed.set(name, was[0]);
    e.setProp(groupSrc[`group:${was[0]}`], `the group ${was[0]} of ${what}`, "name", name);
  }
  const keyA = (n: GroupNode) => (n.kind === "element" ? `el:${n.id}` : `group:${renamed.get(n.name) ?? n.name}`);
  const keyB = (n: GroupNode) => (n.kind === "element" ? `el:${n.id}` : `group:${n.name}`);
  const parents = (nodes: readonly GroupNode[], key: (n: GroupNode) => string, parent = "", out = new Map<string, string>()) => {
    for (const n of nodes) {
      out.set(key(n), parent);
      if (n.kind === "group") parents(n.children, key, key(n), out);
    }
    return out;
  };
  const pb = parents(tb, keyB), pa = parents(ta, keyA);
  const twins = new Map<string, GroupNode>();
  const index = (nodes: readonly GroupNode[]) => nodes.forEach((n) => (twins.set(keyB(n), n), n.kind === "group" && index(n.children)));
  index(tb);
  const groupWhat = (name: string) => `the group ${name} of ${what}`;
  const elementOf = (n: GroupNode): SourceElement =>
    n.kind === "element" ? e.element(before.nodes[n.id]!.meta?.source, elWhat(n.id), n.id) : e.element(groupSrc[`group:${n.name}`], groupWhat(n.name));

  /** Whether a part's children are as they were, in order, each in its place: its element moves as written. */
  const clean = (a: GroupNode): boolean => {
    if (a.kind === "element") return true;
    const b = twins.get(keyA(a));
    return !!b && b.kind === "group" && b.children.length === a.children.length && a.children.every((c, i) => keyA(c) === keyB(b.children[i]!) && clean(c));
  };
  const written = (a: GroupNode): Written => {
    if (twins.has(keyA(a)) && clean(a)) return e.cut(elementOf(twins.get(keyA(a))!));
    if (a.kind === "element") return elementElement(after.nodes[a.id]!, `the new ${TAGS[after.nodes[a.id]!.type] ?? "element"} of ${what}`);
    return { tag: "group", props: [["name", a.name]], children: a.children.map(written) };
  };
  const place = (aKids: readonly GroupNode[], bKids: readonly GroupNode[], parentEl: SourceElement, parentKey: string) => {
    const stayedB = bKids.map(keyB).filter((k) => pa.get(k) === parentKey);
    const stayedA = aKids.map(keyA).filter((k) => pb.get(k) === parentKey);
    const stable = lcs(stayedB, stayedA);
    for (const c of bKids) if (!stable.has(keyB(c))) e.removeElement(elementOf(c), c.kind === "element" ? elWhat(c.id) : groupWhat(c.name), c.kind === "element" ? c.id : undefined);
    // New parts before the first that stays. With no part staying, they go last: an anchor this write removes takes
    // the place held for them with it, so a slide whose every element is grouped would be written out empty.
    const first = bKids.find((c) => stable.has(keyB(c))) ?? bKids[0];
    for (let i = 0; i < aKids.length; ) {
      const k = keyA(aKids[i]!);
      if (stable.has(k)) {
        const a = aKids[i]!, b = twins.get(k)!;
        if (a.kind === "group" && b.kind === "group") place(a.children, b.children, elementOf(b), k);
        i++;
        continue;
      }
      let j = i;
      while (j < aKids.length && !stable.has(keyA(aKids[j]!))) j++;
      const prev = i > 0 ? elementOf(twins.get(keyA(aKids[i - 1]!))!) : null;
      const items = aKids.slice(i, j).map(written);
      if (prev) for (const w of items) e.insert(parentEl, prev, w);
      else if (first && stable.has(keyB(first))) for (const w of items) e.insertBefore(elementOf(first), w);
      else for (const w of items) e.insert(parentEl, null, w);
      i = j;
    }
  };
  place(ta, tb, ownerEl, "");
}

/** Write `child` into `parent` after `at`; with no `at`, before its first child `first` (or as its only one). */
function insertAt(e: SourceEdits, parent: SourceElement, at: SourceElement | null, first: SourceElement | null, child: Written): void {
  if (at) e.insert(parent, at, child);
  else if (first) e.insertBefore(first, child);
  else e.insert(parent, null, child);
}

function writeElement(e: SourceEdits, b: GraphNode, a: GraphNode, what: string): void {
  const mb = elementMeaning(b), ma = elementMeaning(a);
  if (canonical(mb) === canonical(ma)) return;
  const s = b.meta?.source;
  if (a.type !== b.type) throw refuse("decksKindChanged", { what }, a.id);
  for (const k of new Set([...Object.keys(mb), ...Object.keys(ma)])) {
    // The groups an element is in are where it is written (`writeOwner`), not an attribute.
    if (k === "type" || k === "groups" || canonical(mb[k]) === canonical(ma[k])) continue;
    if (k === "text") {
      e.replaceContent(s, what, richTextContent((literals(a) as { text?: RichText }).text, what, a.id), a.id);
      continue;
    }
    const prop = k.startsWith("box.") ? k.slice(4) : PROPS[k];
    if (!prop) throw refuse("decksProp", { what, prop: k }, a.id);
    const v = ma[k];
    e.setProp(s, what, prop, v === false || (k === "box.rotation" && v === 0) ? undefined : v, a.id);
  }
}
