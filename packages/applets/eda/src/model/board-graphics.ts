/** Native board/footprint artwork. KiCad forms are decoded once at exchange/container boundaries. */
import type { OpGraph } from "@commandagi/document/graph";
import { BOARD_NODE_TYPE, isPartType } from "./circuit";
import {
  graphicsFromForms,
  isUnlocked,
  mirroredOnBack,
  placeBoardGraphic,
  ptsOf,
  fieldAt,
  fieldRot,
  withFieldAt,
  withFieldRot,
  textsFromForms,
  textStyleOf,
  type FormPlacement,
} from "../lib/model/kicad-forms";
import type { GraphicView, TextView } from "../lib/model/types";
import { arcToPolyline, rotate, type Pt } from "../lib/core/geometry";
import {
  atom,
  child,
  fieldNum,
  fieldStr,
  head,
  isList,
  node,
  str,
  strOf,
  sym,
  uuidOf,
  type SList,
  type SNode,
} from "../lib/core/sexpr";

import { literals } from "@commandagi/document/graph";
type WithoutNode<T> = T extends unknown ? Omit<T, "node"> : never;
/** Only unknown exchange children survive here: native fields are never read from these extras. */
type ExchangeExtras = { exchangeExtras?: SNode[] };
/**
 * A polygon with arc segments keeps its points in order, an arc giving its start, mid and end; `arcStarts` lists
 * where each arc's three points begin. Moving the points moves the arcs, and the exchange writes the arcs back.
 */
export type BoardGraphic = WithoutNode<GraphicView> & ExchangeExtras & { arcStarts?: number[] };
export type BoardText = Omit<TextView, "node" | "text"> &
  ExchangeExtras & { sizeX: number } & (
    | { text: string; field?: never }
    | { text?: never; field: "reference" | "value" }
  );
type TextFields = { reference?: string; value?: string };
/**
 * An ALIGNED DIMENSION: the measured distance between two points, drawn on a drawing layer. The
 * measured text is derived from the points, never stored.
 */
export interface BoardDimension extends ExchangeExtras {
  id: string;
  points: readonly [{ x: number; y: number }, { x: number; y: number }];
  /** Offset of the dimension line from the measured points, perpendicular to them, mm. */
  height: number;
  layer: string;
  widthMm: number;
  textSize: number;
}
export interface BoardArtwork {
  graphics: BoardGraphic[];
  texts: BoardText[];
  /** Board-level only. */
  dimensions?: BoardDimension[];
}

/**
 * Where a footprint's `field` text sits, in its own frame: its KiCad 8 `property "Reference"`/`"Value"`, else its
 * older `fp_text reference`/`value` (an artwork text of that field); none when it has neither.
 */
export function footprintFieldAt(p: { foreign?: readonly unknown[]; boardArtwork?: BoardArtwork }, field: "reference" | "value"): Pt | undefined {
  const at = fieldAt((p.foreign ?? []) as SNode[], field === "reference" ? "Reference" : "Value");
  if (at) return at;
  const text = p.boardArtwork?.texts.find((t) => t.field === field);
  return text ? { x: text.at.x, y: text.at.y } : undefined;
}

/** The footprint with its `field` text at `at` (its own frame), in whichever form holds the text. */
export function withFootprintFieldAt<P extends { foreign?: readonly unknown[]; boardArtwork?: BoardArtwork }>(p: P, field: "reference" | "value", at: Pt): P {
  const name = field === "reference" ? "Reference" : "Value";
  if (fieldAt((p.foreign ?? []) as SNode[], name)) return { ...p, foreign: withFieldAt((p.foreign ?? []) as SNode[], name, at) };
  const art = p.boardArtwork;
  if (!art?.texts.some((t) => t.field === field)) return p;
  return { ...p, boardArtwork: { ...art, texts: art.texts.map((t) => (t.field === field ? { ...t, at: { ...t.at, x: at.x, y: at.y } } : t)) } };
}

/** Where a footprint's reference text sits, in its own frame (`footprintFieldAt`). */
export const footprintReferenceAt = (p: { foreign?: readonly unknown[]; boardArtwork?: BoardArtwork }) => footprintFieldAt(p, "reference");

/** The footprint with its reference text at `at` (its own frame). */
export const withFootprintReferenceAt = <P extends { foreign?: readonly unknown[]; boardArtwork?: BoardArtwork }>(p: P, at: Pt): P => withFootprintFieldAt(p, "reference", at);

/** Where a footprint's `field` text is turned, in its own frame (degrees); none when it has no such text. */
export function footprintFieldRot(p: { foreign?: readonly unknown[]; boardArtwork?: BoardArtwork }, field: "reference" | "value"): number | undefined {
  const rot = fieldRot((p.foreign ?? []) as SNode[], field === "reference" ? "Reference" : "Value");
  if (rot !== undefined) return rot;
  return p.boardArtwork?.texts.find((t) => t.field === field)?.rot;
}

/** The footprint with its `field` text turned to `rot` degrees (its own frame), in whichever form holds the text. */
export function withFootprintFieldRotation<P extends { foreign?: readonly unknown[]; boardArtwork?: BoardArtwork }>(p: P, field: "reference" | "value", rot: number): P {
  const name = field === "reference" ? "Reference" : "Value";
  if (fieldRot((p.foreign ?? []) as SNode[], name) !== undefined) return { ...p, foreign: withFieldRot((p.foreign ?? []) as SNode[], name, rot) };
  const art = p.boardArtwork;
  if (!art?.texts.some((t) => t.field === field)) return p;
  return { ...p, boardArtwork: { ...art, texts: art.texts.map((t) => (t.field === field ? { ...t, rot } : t)) } };
}

/** Where a footprint's reference text is turned, in its own frame (`footprintFieldRot`). */
export const footprintReferenceRot = (p: { foreign?: readonly unknown[]; boardArtwork?: BoardArtwork }) => footprintFieldRot(p, "reference");

/** The footprint with its reference text turned to `rot` degrees (its own frame). */
export const withFootprintReferenceRotation = <P extends { foreign?: readonly unknown[]; boardArtwork?: BoardArtwork }>(p: P, rot: number): P => withFootprintFieldRotation(p, "reference", rot);

const graphicKinds = new Set(["line", "arc", "circle", "rect", "poly"]);
const bases = new Set([...graphicKinds, "text"]);
export function isBoardArtworkTag(tag: string | null | undefined): boolean {
  return !!tag && (tag.startsWith("gr_") || tag.startsWith("fp_")) && bases.has(tag.slice(3));
}

function stripFields(items: readonly SNode[], fields: ReadonlySet<string>): SNode[] {
  return items.filter((item) => !fields.has(head(item) ?? "")).map((item) => structuredClone(item));
}
const geometric = new Set([
  "start",
  "mid",
  "end",
  "center",
  "pts",
  "layer",
  "uuid",
  "tstamp",
  "fill",
  "width",
  "at",
]);
function extras(form: SList, text: boolean): SNode[] {
  const out = stripFields(
    form.items.slice(text ? (head(form) === "fp_text" ? 3 : 2) : 1),
    geometric,
  );
  for (let i = out.length - 1; i >= 0; i--) {
    const item = out[i]!;
    if (head(item) === "stroke" && isList(item))
      item.items = [sym("stroke"), ...stripFields(item.items.slice(1), new Set(["width"]))];
    if (head(item) === "effects" && isList(item)) {
      const font = child(item, "font");
      if (font)
        font.items = [
          sym("font"),
          ...stripFields(font.items.slice(1), new Set(["size", "thickness"])),
        ];
    }
  }
  return out;
}

function decode(forms: readonly SList[], prefix: "gr_" | "fp_"): BoardArtwork {
  const graphics = graphicsFromForms(forms, { prefix });
  const texts = textsFromForms(forms, { tag: prefix === "gr_" ? "gr_text" : "fp_text" });
  return {
    graphics: graphics.map(({ form, ...graphic }) => ({
      ...graphic,
      exchangeExtras: extras(form, false),
    })),
    texts: texts.map(({ form: textForm, ...text }) => {
      const form = textForm,
        effects = child(form, "effects"),
        font = effects ? child(effects, "font") : undefined;
      const { text: literal, ...geometry } = text;
      const field =
        prefix === "fp_" &&
        (text.kind.toLowerCase() === "reference" || text.kind.toLowerCase() === "value")
          ? (text.kind.toLowerCase() as "reference" | "value")
          : undefined;
      return {
        ...geometry,
        ...(field ? { field } : { text: literal }),
        sizeX: font ? fieldNum(font, "size", 0, text.size) : text.size,
        exchangeExtras: extras(form, true),
      };
    }),
  };
}

/** An aligned `(dimension …)` with two measured points. Other dimension types stay exchange forms. */
function isAlignedDimension(form: SList): boolean {
  const type = child(form, "type");
  return head(form) === "dimension" && strOf(type?.items[1]) === "aligned" && ptsOf(form).length === 2;
}

/** The measured text is derived from the points, so the form's `gr_text` is not read. */
const DIMENSION_NATIVE = new Set(["type", "layer", "uuid", "tstamp", "pts", "height", "gr_text"]);

function decodeDimension(form: SList, index: number): BoardDimension {
  const [a, b] = ptsOf(form);
  const style = child(form, "style");
  const text = child(form, "gr_text");
  const effects = text ? child(text, "effects") : undefined;
  const font = effects ? child(effects, "font") : undefined;
  const exchangeExtras = form.items
    .slice(1)
    .filter((item) => !DIMENSION_NATIVE.has(head(item) ?? ""))
    .map((item) => {
      const copy = structuredClone(item);
      if (head(copy) === "style" && isList(copy))
        copy.items = copy.items.filter((field) => head(field) !== "thickness");
      return copy;
    });
  return {
    id: uuidOf(form) || `dimension${index}`,
    points: [a!, b!],
    height: fieldNum(form, "height", 0, 0),
    layer: fieldStr(form, "layer"),
    widthMm: style ? fieldNum(style, "thickness", 0, 0.2) : 0.2,
    textSize: font ? fieldNum(font, "size", 1, fieldNum(font, "size", 0, 1)) : 1,
    ...(exchangeExtras.length ? { exchangeExtras } : {}),
  };
}

/** The dimension line, offset from the measured points by its height. */
function dimensionLine(d: BoardDimension): { a: Pt; b: Pt; length: number } {
  const [p, q] = d.points;
  const length = Math.hypot(q.x - p.x, q.y - p.y);
  const n = length > 0 ? { x: -(q.y - p.y) / length, y: (q.x - p.x) / length } : { x: 0, y: 0 };
  return {
    a: { x: p.x + n.x * d.height, y: p.y + n.y * d.height },
    b: { x: q.x + n.x * d.height, y: q.y + n.y * d.height },
    length,
  };
}

/** The text an aligned dimension shows: its length in millimetres, in KiCad's default format. */
export function dimensionText(d: BoardDimension): string {
  return `${dimensionLine(d).length.toFixed(4)} mm`;
}

/** Readers refuse unnormalized exchange forms and conflicting geometry hidden in extras. */
export function assertBoardArtworkNormalized(graph: OpGraph): void {
  for (const entry of Object.values(graph.nodes)) {
    const board = entry.type === BOARD_NODE_TYPE;
    if (!board && !isPartType(entry.type)) continue;
    const prefix = board ? "gr_" : "fp_";
    if (
      ((literals(entry).foreign ?? []) as SList[]).some(
        (form) => head(form)?.startsWith(prefix) && isBoardArtworkTag(head(form)),
      )
    )
      throw new Error(
        `"${entry.id}" has unnormalized board graphic forms; decode the document before reading native artwork`,
      );
    if (board && ((literals(entry).foreign ?? []) as SList[]).some(isAlignedDimension))
      throw new Error(
        `"${entry.id}" has unnormalized dimension forms; decode the document before reading native artwork`,
      );
    const artwork = literals(entry).boardArtwork as BoardArtwork | undefined;
    if (artwork && (!Array.isArray(artwork.graphics) || !Array.isArray(artwork.texts)))
      throw new Error(`"${entry.id}" has invalid native board artwork collections`);
    if (artwork?.dimensions !== undefined && (!board || !Array.isArray(artwork.dimensions)))
      throw new Error(`"${entry.id}" has invalid native dimensions`);
    const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
    const point = (p: { x: number; y: number }): boolean => !!p && finite(p.x) && finite(p.y);
    for (const graphic of artwork?.graphics ?? []) {
      const count = graphic.kind === "arc" ? 3 : graphic.kind === "poly" ? null : 2;
      if (
        !graphicKinds.has(graphic.kind) ||
        !Array.isArray(graphic.points) ||
        (count === null ? graphic.points.length < 2 : graphic.points.length !== count) ||
        !graphic.points.every(point) ||
        !finite(graphic.widthMm) ||
        graphic.widthMm < 0 ||
        typeof graphic.layer !== "string" ||
        !graphic.layer ||
        typeof graphic.id !== "string" ||
        !graphic.id ||
        ((graphic.kind === "circle" || graphic.kind === "rect" || graphic.kind === "poly") &&
          typeof graphic.filled !== "boolean")
      )
        throw new Error(`"${entry.id}" has invalid native graphic geometry`);
      if (graphic.arcStarts !== undefined) {
        // Each arc takes three consecutive points; arcs do not overlap.
        let next = 0;
        if (
          graphic.kind !== "poly" ||
          !Array.isArray(graphic.arcStarts) ||
          !graphic.arcStarts.every((i) => {
            const ok = Number.isInteger(i) && i >= next && i + 3 <= graphic.points.length;
            next = i + 3;
            return ok;
          })
        )
          throw new Error(`"${entry.id}" has invalid arc segments in a native polygon`);
      }
    }
    for (const d of artwork?.dimensions ?? []) {
      if (
        typeof d.id !== "string" ||
        !d.id ||
        !Array.isArray(d.points) ||
        d.points.length !== 2 ||
        !d.points.every(point) ||
        !finite(d.height) ||
        !finite(d.widthMm) ||
        d.widthMm < 0 ||
        !finite(d.textSize) ||
        d.textSize <= 0 ||
        typeof d.layer !== "string" ||
        !d.layer
      )
        throw new Error(`"${entry.id}" has invalid native dimension geometry`);
    }
    for (const text of artwork?.texts ?? []) {
      if (
        !point(text.at) ||
        !finite(text.rot) ||
        !finite(text.size) ||
        !finite(text.sizeX) ||
        !finite(text.thickness) ||
        text.size < 0 ||
        text.sizeX < 0 ||
        text.thickness < 0 ||
        typeof text.id !== "string" ||
        !text.id ||
        typeof text.layer !== "string" ||
        !text.layer ||
        typeof text.kind !== "string" ||
        (text.field !== undefined
          ? board || !["reference", "value"].includes(text.field) || text.text !== undefined
          : typeof text.text !== "string")
      )
        throw new Error(`"${entry.id}" has invalid native text or field authority`);
    }
    for (const element of [
      ...(artwork?.graphics ?? []),
      ...(artwork?.texts ?? []),
      ...(artwork?.dimensions ?? []),
    ]) {
      for (const extra of element.exchangeExtras ?? []) {
        const fonts =
          head(extra) === "effects" && isList(extra)
            ? extra.items.filter((item) => head(item) === "font")
            : [];
        if (
          geometric.has(head(extra) ?? "") ||
          (head(extra) === "stroke" && child(extra, "width")) ||
          fonts.some((font) => child(font, "size") || child(font, "thickness"))
        )
          throw new Error(`"${element.id}" hides native artwork fields in exchange extras`);
      }
    }
  }
}

/** Explicit one-time normalization at import and package decode. The document has one authority. */
export function normalizeBoardArtwork(graph: OpGraph): OpGraph {
  let nodes = graph.nodes;
  for (const entry of Object.values(graph.nodes)) {
    const board = entry.type === BOARD_NODE_TYPE;
    if (!board && !isPartType(entry.type)) continue;
    const prefix = board ? "gr_" : "fp_";
    const foreign = (literals(entry).foreign ?? []) as SList[];
    const supported = foreign.filter(
      (form) => head(form)?.startsWith(prefix) && isBoardArtworkTag(head(form)),
    );
    const dimensions = board ? foreign.filter(isAlignedDimension) : [];
    if (!supported.length && !dimensions.length) continue;
    const existing = literals(entry).boardArtwork as BoardArtwork | undefined;
    if (supported.length && existing !== undefined)
      throw new Error(`"${entry.id}" declares both native board artwork and carried graphic forms`);
    const artwork = existing ?? decode(supported, prefix);
    if (nodes === graph.nodes) nodes = { ...nodes };
    const params = {
      ...entry.inputs,
      boardArtwork: dimensions.length
        ? {
            ...artwork,
            dimensions: [
              ...(artwork.dimensions ?? []),
              ...dimensions.map((form, i) => decodeDimension(form, i)),
            ],
          }
        : artwork,
      foreign: foreign.filter((form) => !supported.includes(form) && !dimensions.includes(form)),
    };
    nodes[entry.id] = { ...entry, inputs: params };
  }
  const normalized = nodes === graph.nodes ? graph : { ...graph, nodes };
  assertBoardArtworkNormalized(normalized);
  return normalized;
}

/** Project local native geometry onto the board. `owner` is the document node the artwork is on. */
export function projectBoardArtwork(
  artwork: BoardArtwork | undefined,
  idPrefix: string,
  owner: string,
  place?: FormPlacement,
  fields: TextFields = {},
): { graphics: GraphicView[]; texts: TextView[] } {
  const tx = (p: { x: number; y: number }) => {
    if (!place) return { ...p };
    const r = rotate(p, place.rot);
    return { x: place.x + r.x, y: place.y + r.y };
  };
  const graphics: GraphicView[] = (artwork?.graphics ?? []).map((g) => {
    const { exchangeExtras: _, arcStarts, ...value } = g;
    const identity = { id: `${idPrefix}${g.id}`, node: owner };
    const placed = placeBoardGraphic({ ...value, ...identity } as GraphicView, place);
    // Views draw and check a polygon as corners, so its arcs are walked into short chords here; the native
    // points keep the arcs.
    if (placed.kind !== "poly" || !arcStarts?.length) return placed;
    const starts = new Set(arcStarts);
    const walked: Pt[] = [];
    for (let i = 0; i < placed.points.length; i++) {
      if (!starts.has(i)) walked.push(placed.points[i]!);
      else {
        walked.push(...arcToPolyline(placed.points[i]!, placed.points[i + 1]!, placed.points[i + 2]!));
        i += 2;
      }
    }
    return { ...placed, points: walked };
  });
  // KiCad's text variables a footprint's own text may hold (`${REFERENCE}` on F.Fab).
  const expand = (text: string) => (place ? text.replace(/\$\{REFERENCE\}/g, fields.reference ?? "").replace(/\$\{VALUE\}/g, fields.value ?? "") : text);
  const texts: TextView[] = (artwork?.texts ?? []).map((t) => {
    const { exchangeExtras, sizeX, ...value } = t;
    return {
      ...value,
      text: t.field ? (fields[t.field] ?? "") : expand(t.text),
      id: `${idPrefix}${t.id}`,
      node: owner,
      at: tx(t.at),
      rot: t.rot + (place?.rot ?? 0),
      ...(sizeX !== t.size ? { sizeX } : {}),
      ...textStyleOf(exchangeExtras ?? []),
      // Back-layer text reads from the back: it is drawn mirrored, as the export writes it (`mirroredOnBack`).
      ...(t.layer.startsWith("B.") ? { mirror: true } : {}),
      // KiCad keeps a footprint's text upright unless the text is `(unlocked yes)`.
      ...(place ? { keepUpright: !isUnlocked(exchangeExtras ?? []) } : {}),
    };
  });
  for (const d of artwork?.dimensions ?? []) {
    const { a, b } = dimensionLine(d);
    const [p, q] = d.points;
    const line = (id: string, points: readonly [Pt, Pt]): GraphicView => ({
      id,
      node: owner,
      kind: "line",
      points,
      widthMm: d.widthMm,
      layer: d.layer,
    });
    graphics.push(
      line(`${idPrefix}${d.id}`, [a, b]),
      line(`${idPrefix}${d.id}#from`, [p, a]),
      line(`${idPrefix}${d.id}#to`, [q, b]),
    );
    texts.push({
      id: `${idPrefix}${d.id}#text`,
      node: owner,
      text: dimensionText(d),
      at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      rot: (Math.atan2(-(b.y - a.y), b.x - a.x) * 180) / Math.PI,
      layer: d.layer,
      size: d.textSize,
      thickness: d.widthMm,
      kind: "dimension",
    });
  }
  return { graphics, texts };
}

function nested(items: SNode[], tag: string): SList {
  let found = items.find((n) => head(n) === tag) as SList | undefined;
  if (!found) {
    found = node(tag);
    items.push(found);
  }
  return found;
}
const at = (tag: string, p: { x: number; y: number }) => node(tag, atom(p.x), atom(p.y));
/** Exchange writer: known fields always come from native values, never from extras. */
export function boardArtworkForms(
  artwork: BoardArtwork | undefined,
  prefix: "gr_" | "fp_",
  fields: TextFields = {},
): SList[] {
  const out: SList[] = [];
  for (const g of artwork?.graphics ?? []) {
    // The geometry comes first: KiCad's parser reads a line's `(start …)` and `(end …)` (an arc's start, mid and
    // end, a circle's centre and end) as the first forms after the tag and refuses anything before them
    // ("Expecting 'start'"); the exchange extras (the stroke's type, a fill) follow, as pcbnew writes them.
    const items: SNode[] = [sym(`${prefix}${g.kind}`)];
    if (g.kind === "poly") {
      const starts = new Set(g.arcStarts ?? []);
      const parts: SNode[] = [];
      for (let i = 0; i < g.points.length; i++) {
        if (!starts.has(i)) parts.push(at("xy", g.points[i]!));
        else {
          parts.push(node("arc", at("start", g.points[i]!), at("mid", g.points[i + 1]!), at("end", g.points[i + 2]!)));
          i += 2;
        }
      }
      items.push(node("pts", ...parts));
    }
    else if (g.kind === "circle") items.push(at("center", g.points[0]), at("end", g.points[1]));
    else if (g.kind === "arc")
      items.push(at("start", g.points[0]), at("mid", g.points[1]), at("end", g.points[2]));
    else items.push(at("start", g.points[0]), at("end", g.points[1]));
    items.push(...structuredClone(g.exchangeExtras ?? []));
    nested(items, "stroke").items.push(node("width", atom(g.widthMm)));
    items.push(node("layer", str(g.layer)), node("uuid", str(g.id)));
    if ("filled" in g) items.push(node("fill", sym(g.filled ? "solid" : "none")));
    out.push({ kind: "list", items });
  }
  for (const d of artwork?.dimensions ?? []) {
    const extras = structuredClone(d.exchangeExtras ?? []);
    if (!extras.some((item) => head(item) === "format"))
      extras.unshift(
        node(
          "format",
          node("prefix", str("")),
          node("suffix", str("")),
          node("units", atom(3)),
          node("units_format", atom(1)),
          node("precision", atom(4)),
        ),
      );
    const style = nested(extras, "style");
    if (style.items.length === 1)
      style.items.push(
        node("arrow_length", atom(1.27)),
        node("text_position_mode", atom(0)),
        node("extension_height", atom(0.58642)),
        node("extension_offset", atom(0)),
        sym("keep_text_aligned"),
      );
    style.items.splice(1, 0, node("thickness", atom(d.widthMm)));
    const { a, b } = dimensionLine(d);
    out.push(
      node(
        "dimension",
        node("type", sym("aligned")),
        node("layer", str(d.layer)),
        node("uuid", str(d.id)),
        node("pts", at("xy", d.points[0]), at("xy", d.points[1])),
        node("height", atom(d.height)),
        ...extras,
        node(
          "gr_text",
          str(dimensionText(d)),
          node("at", atom((a.x + b.x) / 2), atom((a.y + b.y) / 2), atom(0)),
          node("layer", str(d.layer)),
          node(
            "effects",
            node(
              "font",
              node("size", atom(d.textSize), atom(d.textSize)),
              node("thickness", atom(d.widthMm)),
            ),
          ),
        ),
      ),
    );
  }
  for (const t of artwork?.texts ?? []) {
    const items: SNode[] = [
      sym(`${prefix}text`),
      ...(prefix === "fp_" ? [sym(t.kind)] : []),
      str(t.field ? (fields[t.field] ?? "") : t.text),
      ...structuredClone(t.exchangeExtras ?? []),
    ];
    items.push(
      node("at", atom(t.at.x), atom(t.at.y), atom(t.rot)),
      node("layer", str(t.layer)),
      node("uuid", str(t.id)),
    );
    const font = nested(nested(items, "effects").items, "font");
    font.items.push(
      node("size", atom(t.sizeX), atom(t.size)),
      node("thickness", atom(t.thickness)),
    );
    out.push(mirroredOnBack({ kind: "list", items }));
  }
  return out;
}
