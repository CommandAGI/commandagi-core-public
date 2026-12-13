/**
 * SVG → NEST PARTS — the one import path into the nesting workspace.
 *
 * ## Why SVG, and why only SVG
 *
 * A nester eats closed outlines in millimetres. SVG is the format every CAD tool, every drawing app and
 * every laser workflow already exports that in — including this platform's own Draw editor. A raster
 * image is not a candidate (there is no outline in a PNG until somebody traces one, and a traced
 * bitmap is a different feature), and a 3D document is not one either (a solid is not a flat profile until
 * somebody picks a face, which is `packages/applets/3d-design`'s planar CAM and not this). So: one importer,
 * done properly, rather than three that each half-work.
 *
 * ## Properly means arcs
 *
 * `packages/applets/draw`'s SVG loader handles `M/L/H/V/C/S/Q/T/Z` and **not** `A`. That is defensible
 * there — a drawing that loses an arc is a drawing that looks slightly wrong. Here it is not: an arc is
 * how every rounded corner and every bolt circle in a real cut file is written, and dropping the
 * command turns a rounded rectangle into a shape with a chunk missing, which the nester would then
 * confidently place. So this parses `A/a` through the endpoint→centre conversion in the SVG spec
 * (Implementation Notes F.6.5) and flattens it like any other curve. It is also why this does not
 * import that parser: it is not exported, it emits Draw's op-graph rather than polygons, and the one
 * thing it would have saved is the half of the problem that was already easy.
 *
 * ## Rings, not elements
 *
 * A part with holes arrives two ways depending on who exported it: one `<path>` with several subpaths,
 * or a `<g>` of separate `<path>` elements. Grouping by ELEMENT gets one of those right and the other
 * wrong. So every ring in the document is collected first and grouped by CONTAINMENT afterwards: a ring
 * inside an even number of other rings is an outline, a ring inside an odd number is a hole of the
 * innermost ring containing it. That is the even-odd rule the format itself uses, and it gets a bracket
 * inside a washer inside a frame right without anyone special-casing it.
 *
 * ## Units are declared or assumed, never guessed silently
 *
 * `width="600mm" viewBox="0 0 600 400"` says one user unit is one millimetre and that is the end of it.
 * A file with no unit on its `width` is in CSS pixels by definition, so it converts at 96 dpi — but
 * that is an ASSUMPTION about what the author meant, it is wrong often enough to matter, and a part
 * cut at 26% of its intended size is scrap. So the result carries {@link SvgImport.assumedUnit} and the
 * editor says so on screen. A caller that knows better passes {@link SvgImportOptions.scaleOverride}.
 *
 * ## An OPEN path is a score line, not a broken outline
 *
 * This importer used to report every unclosed path as skipped. That is right about what an open path is
 * NOT — it has no interior, so it is not an outline, and inventing the closing segment would invent a
 * cut that frees a part nobody drew — but it was wrong about what it IS. In laser artwork an open path
 * is the normal way to draw a fold line, a score, a crease or a registration mark, and dropping them
 * loses half of what a person drew. So an open path becomes a MARK on the part that contains it: it
 * reaches the beam (as a score, by `defaultOperation` in `./params`) and it never reaches the nester's
 * hole set, because a mark removes no material to nest into.
 *
 * Closure is decided honestly: an explicit `Z`/`z`, or a first point within
 * {@link SvgImportOptions.toleranceMm} of the last — the same tolerance the curve flattener is already
 * allowed, so a gap this importer could not have drawn accurately is not a gap it will refuse to close.
 * Anything wider is open and stays open.
 *
 * ## Layers are the stroke colour, because that is where the operator set them
 *
 * Every laser front end — LightBurn, RDWorks, Glowforge, Lightburn's ancestors — maps a colour to an
 * operation, and the artwork carries it because that is the one place a person can set it while looking
 * at the geometry. So the stroke colour rides through to {@link SvgPart.layer}, normalised to a stable
 * lowercase hex key, and `BeamOverrides.layers` in `./params` is keyed by exactly that. A drawing with
 * no strokes falls back to the enclosing group's name (`inkscape:label`, then `id`), which is how
 * Inkscape and Illustrator spell the same intent.
 *
 * FILL is deliberately not consulted. A closed ring with `fill="none"` is a cut outline exactly as a
 * filled one is: the fill is how the drawing looks, not what the beam does.
 */
import {
  applyPoint,
  flattenSubPath,
  IDENTITY as IDENTITY_MAT,
  multiply,
  type Mat2D,
} from "@commandagi/2d-core/2d/geometry";
import { parseSvgPath } from "@commandagi/2d-core/2d/svgPath";
import type { Polygon } from "./nest";
import { holeAddress, markAddress, type PathAddress } from "./params";

export interface SvgImportOptions {
  /**
   * Millimetres per SVG user unit, overriding whatever the document declares. For the case where the
   * file lies (or says nothing) and the operator knows the real size.
   */
  scaleOverride?: number;
  /**
   * Max deviation of a flattened curve from the true curve, mm. Smaller is smoother and slower.
   *
   * Also the gap within which a path that never said `Z` is taken to be closed — see the header. One
   * number for both because they are the same claim: this is the distance at which this importer's
   * geometry stops being able to tell the difference.
   */
  toleranceMm?: number;
}

/**
 * One closed outline with its holes and its marks, in millimetres, Y-up, translated so its own corner
 * sits at (0,0).
 */
export interface SvgPart {
  outline: Polygon;
  holes: Polygon[];
  /**
   * Open paths that fall inside this part's outline — score lines, fold lines, crease marks. Not closed
   * regions, and never handed to the nester as voids.
   */
  marks: Polygon[];
  /** The outline's layer key: a normalised stroke colour, or the group it was drawn in. */
  layer?: string;
  /** The layer of each path whose layer DIFFERS from {@link layer}. */
  pathLayers?: Partial<Record<PathAddress, string>>;
}

export interface SvgImport {
  parts: SvgPart[];
  /** Millimetres per user unit that was actually applied. */
  mmPerUnit: number;
  /** `"mm"` when the document declared its physical size; `"px96"` when this had to assume CSS pixels. */
  assumedUnit: "mm" | "px96";
  /**
   * What was seen and could not be turned into a part or a mark — an unsupported element, a degenerate
   * ring, a mark that fell outside every part. Reported rather than dropped, for the same reason
   * `NestResult.unplaced` is: geometry that quietly does not arrive is discovered on the machine.
   *
   * `"open"` is no longer one of these. An open path is a mark now — see the header.
   */
  skipped: { what: string; count: number }[];
}

// ─── Number + unit plumbing ─────────────────────────────────────────────────────────────────────────

/** CSS absolute units, in millimetres. `px` is 1/96 in by definition; `pt` and `pc` follow from it. */
const UNIT_MM: Record<string, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  pt: 25.4 / 72,
  pc: 25.4 / 6,
  px: 25.4 / 96,
  "": 25.4 / 96,
};

/** A length attribute (`"600mm"`, `"23.5"`, `"8in"`) as millimetres, or null when it is not a length. */
function lengthMm(v: string | undefined): number | null {
  if (!v) return null;
  const m = /^\s*([+-]?[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?)\s*([a-z%]*)\s*$/.exec(v);
  if (!m) return null;
  const n = parseFloat(m[1]!);
  const unit = (m[2] ?? "").toLowerCase();
  // A percentage is relative to a viewport this importer does not have, so it is not a physical size.
  if (unit === "%") return null;
  const k = UNIT_MM[unit];
  if (k === undefined) return null;
  return n * k;
}

const numbers = (s: string): number[] =>
  (s.match(/[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/g) ?? []).map(Number);

// ─── Layers ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * The CSS basic colour keywords, which is what a drawing tool's swatch row actually emits.
 *
 * Sixteen keywords plus the three aliases people type. Not the full 148-name list: the rest arrive as
 * their own name, which is still a stable key — the point of normalising is that `#F00`, `#ff0000` and
 * `red` are ONE layer, not that every possible spelling becomes hex.
 */
const NAMED_COLOURS: Record<string, string> = {
  black: "#000000",
  silver: "#c0c0c0",
  gray: "#808080",
  grey: "#808080",
  white: "#ffffff",
  maroon: "#800000",
  red: "#ff0000",
  purple: "#800080",
  fuchsia: "#ff00ff",
  magenta: "#ff00ff",
  green: "#008000",
  lime: "#00ff00",
  olive: "#808000",
  yellow: "#ffff00",
  navy: "#000080",
  blue: "#0000ff",
  teal: "#008080",
  aqua: "#00ffff",
  cyan: "#00ffff",
  orange: "#ffa500",
};

/**
 * A stroke colour (or a group name) as a stable layer key.
 *
 * `#F00`, `#ff0000`, `rgb(255,0,0)` and `red` are the same layer and must produce the same key, or the
 * operator sets "cut" on the red layer and half their red geometry engraves. Hex, lowercase, six
 * digits. Alpha is dropped: `#ff000080` is the red layer drawn faintly, not a different layer.
 *
 * A value that is not a colour at all (a group id, `url(#grad)`, a keyword this table does not carry)
 * comes back lowercased and otherwise untouched — still stable, just not hex.
 */
export function layerKey(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const v = raw.trim().toLowerCase();
  // `none` is not a layer, it is the absence of a stroke. `currentcolor`/`inherit` name a value this
  // importer cannot resolve without a cascade it does not implement, so they are absent too.
  if (!v || v === "none" || v === "transparent" || v === "currentcolor" || v === "inherit")
    return undefined;
  const named = NAMED_COLOURS[v];
  if (named) return named;
  const hex = /^#([0-9a-f]+)$/.exec(v);
  if (hex) {
    const h = hex[1]!;
    if (h.length === 3 || h.length === 4) return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`;
    if (h.length === 6 || h.length === 8) return `#${h.slice(0, 6)}`;
    return v;
  }
  const rgb = /^rgba?\(([^)]*)\)$/.exec(v);
  if (rgb) {
    const parts = rgb[1]!.split(/[\s,/]+/).filter(Boolean);
    if (parts.length >= 3) {
      const channel = (s: string): number | null => {
        const pct = s.endsWith("%");
        const n = parseFloat(pct ? s.slice(0, -1) : s);
        if (!Number.isFinite(n)) return null;
        return Math.max(0, Math.min(255, Math.round(pct ? (n * 255) / 100 : n)));
      };
      const ch = parts.slice(0, 3).map(channel);
      if (ch.every((c) => c !== null))
        return `#${ch.map((c) => c!.toString(16).padStart(2, "0")).join("")}`;
    }
    return v;
  }
  return v;
}

/** One declaration out of a `style` attribute. CSS in `style` wins over the presentation attribute. */
function styleProp(style: string | undefined, prop: string): string | undefined {
  if (!style) return undefined;
  for (const decl of style.split(";")) {
    const colon = decl.indexOf(":");
    if (colon < 0) continue;
    if (decl.slice(0, colon).trim().toLowerCase() === prop) return decl.slice(colon + 1).trim();
  }
  return undefined;
}

// ─── Transforms ─────────────────────────────────────────────────────────────────────────────────────

/** A 2D affine transform as SVG writes it: `[a b c d e f]`, mapping (x,y) → (ax+cy+e, bx+dy+f). */
type Mat = Mat2D;
const IDENTITY: Mat = IDENTITY_MAT;

// `Mat` IS `@commandagi/2d-core`'s `Mat2D` — the same six numbers in the same `[a b c d e f]` order,
// which is not a coincidence: both take it from SVG, and Canvas2D and PDF use it too. So the
// composition and application below are the substrate's, and this file keeps only the tuple/point
// shim, because everything else here speaks `[x, y]` pairs rather than `{x, y}`.
const mul = (m: Mat, n: Mat): Mat => multiply(m, n);

function apply(m: Mat, x: number, y: number): [number, number] {
  const p = applyPoint(m, { x, y });
  return [p.x, p.y];
}


/** Parse a `transform` attribute — the full list, applied left to right as the spec requires. */
export function parseTransform(spec: string): Mat {
  let out = IDENTITY;
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(spec))) {
    const fn = m[1]!.toLowerCase();
    const a = numbers(m[2]!);
    switch (fn) {
      case "matrix": {
        if (a.length >= 6) {
          const m6: Mat = [a[0]!, a[1]!, a[2]!, a[3]!, a[4]!, a[5]!];
          out = mul(out, m6);
        }
        break;
      }
      case "translate":
        out = mul(out, [1, 0, 0, 1, a[0] ?? 0, a[1] ?? 0]);
        break;
      case "scale": {
        const sx = a[0] ?? 1;
        out = mul(out, [sx, 0, 0, a[1] ?? sx, 0, 0]);
        break;
      }
      case "rotate": {
        const rad = ((a[0] ?? 0) * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const rot: Mat = [cos, sin, -sin, cos, 0, 0];
        // `rotate(deg cx cy)` rotates about a point, which is a translate/rotate/translate sandwich.
        if (a.length >= 3) {
          const cx = a[1]!;
          const cy = a[2]!;
          out = mul(mul(mul(out, [1, 0, 0, 1, cx, cy]), rot), [1, 0, 0, 1, -cx, -cy]);
        } else out = mul(out, rot);
        break;
      }
      case "skewx":
        out = mul(out, [1, 0, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 1, 0, 0]);
        break;
      case "skewy":
        out = mul(out, [1, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0]);
        break;
      default:
        // An unknown transform function would silently displace geometry. Ignoring it is not safer than
        // failing, so it fails: the caller sees the file name and the function it could not apply.
        throw new Error(`svg: unsupported transform "${fn}()"`);
    }
  }
  return out;
}

// ─── Path data ──────────────────────────────────────────────────────────────────────────────────────

type Pt = [number, number];

/** Points on one subpath, plus whether the source actually closed it. */
export interface RawRing {
  pts: Pt[];
  closed: boolean;
}

/**
 * SVG path data → subpaths, flattened to polylines at `tol`.
 *
 * The parsing is `@commandagi/2d-core`'s and so is the flattening. This file used to carry both — a
 * full command loop, a bezier flattener, and an endpoint-to-centre elliptical-arc conversion — about
 * 250 lines, none of it laser-specific, and `@commandagi/app-draw`'s SVG import had grown its own,
 * differently wrong, copy of the same thing. What is laser-specific is the OUTPUT SHAPE: a cut path is
 * a polyline of `[x, y]` pairs, because that is what nesting, kerf offsetting and G-code all consume.
 *
 * A path the parser could not fully read now REPORTS rather than throwing: the old loop threw on an
 * unsupported command, which meant one stray byte in an exported SVG lost the whole import instead of
 * the one subpath it belonged to.
 */
export function parsePathData(d: string, tol: number): RawRing[] {
  const { path, issues } = parseSvgPath(d);
  if (issues.length > 0) {
    // Named, not swallowed: an importer that silently drops geometry is how a part reaches a cutter
    // with a piece missing.
    console.warn(
      `svg: ${issues.length} problem(s) in path data — ${issues.map((i) => `${i.code} at ${i.at}`).join(", ")}`,
    );
  }
  return path.subpaths.map((sp) => ({
    pts: flattenSubPath(sp, tol).map((v): Pt => [v.x, v.y]),
    closed: sp.closed === true,
  }));
}

// ─── Elements ───────────────────────────────────────────────────────────────────────────────────────

const ELLIPSE_STEPS = 64;

function ellipseRing(cx: number, cy: number, rx: number, ry: number): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i < ELLIPSE_STEPS; i++) {
    const a = (i / ELLIPSE_STEPS) * 2 * Math.PI;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return pts;
}

/**
 * A rounded rect's outline, as points.
 *
 * Written as PATH DATA and run through the one parser, rather than calling an arc converter this file
 * used to own. Four `A` commands with rx/ry and sweep=1 is exactly what an `<rect rx ry>` means, and
 * expressing it that way means the corners of a rounded rect and the corners of an imported path go
 * through identical code — which they did not before, and which is the whole reason the arc conversion
 * was duplicated here in the first place.
 */
function roundedRectRing(
  x: number,
  y: number,
  w: number,
  h: number,
  rx: number,
  ry: number,
  tol: number,
): Pt[] {
  if (rx <= 0 || ry <= 0) {
    return [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ];
  }
  const r1 = Math.min(rx, w / 2);
  const r2 = Math.min(ry, h / 2);
  const a = `A${r1} ${r2} 0 0 1`;
  const d =
    `M${x + r1} ${y}` +
    `L${x + w - r1} ${y}${a} ${x + w} ${y + r2}` +
    `L${x + w} ${y + h - r2}${a} ${x + w - r1} ${y + h}` +
    `L${x + r1} ${y + h}${a} ${x} ${y + h - r2}` +
    `L${x} ${y + r2}${a} ${x + r1} ${y}` +
    "Z";
  return parsePathData(d, tol)[0]?.pts ?? [];
}

/** One element's tag, attributes, the transform stack above it, and the layer it inherits. */
interface Element {
  tag: string;
  attrs: Record<string, string>;
  matrix: Mat;
  /** Normalised stroke colour, else the enclosing group's name. See the header. */
  layer?: string;
}

/** What an element inherits from its ancestors. */
interface Inherited {
  matrix: Mat;
  /** Nearest ancestor-or-self stroke, already normalised. */
  stroke?: string;
  /** Nearest ancestor group name — `inkscape:label`, else `id`. */
  group?: string;
}

/**
 * Walk the markup, resolving nested `transform`s.
 *
 * A regex scanner rather than DOMParser: this module is the ENGINE half of the package and must run in
 * the api worker, in a test under `node --test`, and in the eval Lambdas — none of which have a DOM.
 * SVG is XML, so a well-formed document has no `<` inside an attribute value and tags cannot overlap,
 * which is exactly the property that makes tag scanning sound here and unsound for HTML.
 */
function walk(svg: string): { root: Record<string, string>; elements: Element[] } {
  const source = svg.replace(/<!--[\s\S]*?-->/g, "");
  const attrsOf = (raw: string): Record<string, string> => {
    const out: Record<string, string> = {};
    const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(raw))) out[m[1]!.toLowerCase()] = m[3] ?? m[4] ?? "";
    return out;
  };

  const elements: Element[] = [];
  let root: Record<string, string> = {};
  const stack: Inherited[] = [{ matrix: IDENTITY }];
  const tagRe = /<(\/?)([a-zA-Z_:][-a-zA-Z0-9_:.]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(source))) {
    const closing = m[1] === "/";
    const tag = m[2]!.toLowerCase().replace(/^.*:/, "");
    const selfClosing = m[4] === "/";
    if (closing) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const attrs = attrsOf(m[3] ?? "");
    const inherited = stack[stack.length - 1]!;
    const parent = inherited.matrix;
    const local = attrs.transform ? mul(parent, parseTransform(attrs.transform)) : parent;
    // A stroke on the element wins over one on its group, which is what CSS inheritance does; a group
    // NAME is only consulted when nothing in the tree set a stroke at all.
    const stroke = layerKey(styleProp(attrs.style, "stroke") ?? attrs.stroke) ?? inherited.stroke;
    const group =
      tag === "g"
        ? (layerKey(attrs["inkscape:label"] ?? attrs.id) ?? inherited.group)
        : inherited.group;
    const context: Inherited = {
      matrix: local,
      ...(stroke === undefined ? {} : { stroke }),
      ...(group === undefined ? {} : { group }),
    };
    if (tag === "svg" && Object.keys(root).length === 0) root = attrs;
    // A `<defs>` subtree is a template, not drawn geometry; nesting into it would nest its templates.
    if (tag === "defs" || tag === "clippath" || tag === "mask" || tag === "symbol") {
      // Skip to the matching close by not pushing — a self-closing one needs nothing, and a paired one
      // is handled by consuming until its close tag.
      if (!selfClosing) {
        const close = new RegExp(`</\\s*(?:[a-zA-Z_:][-a-zA-Z0-9_:.]*:)?${tag}\\s*>`, "i");
        const rest = source.slice(tagRe.lastIndex);
        const hit = close.exec(rest);
        if (hit) tagRe.lastIndex += hit.index + hit[0].length;
      }
      continue;
    }
    const layer = stroke ?? group;
    elements.push({ tag, attrs, matrix: local, ...(layer === undefined ? {} : { layer }) });
    if (!selfClosing) stack.push(context);
  }
  return { root, elements };
}

// ─── Rings → parts ──────────────────────────────────────────────────────────────────────────────────

/** Twice the signed area. Sign carries winding; magnitude is used for the outline/hole ordering. */
function shoelace2(ring: readonly Pt[]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
    a += ring[j]![0] * ring[i]![1] - ring[i]![0] * ring[j]![1];
  return a;
}

/** Ray-cast containment of a point in a ring. */
function pointInRing(ring: readonly Pt[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * A probe point ON ring `r`'s own boundary — the midpoint of its longest edge.
 *
 * A BOUNDARY point, not an interior one, and that distinction is the whole algorithm. Containment here
 * asks "is ring A inside ring B", and the obvious probe — A's centroid — gets concentric rings exactly
 * backwards: the centroid of a 60 mm frame lies inside the 40 mm hole cut out of it, so the frame reads
 * as contained by its own hole and every part in the document comes out inverted. A point on A's
 * boundary cannot be inside B unless A itself is, which is the property the even-odd grouping needs.
 *
 * The LONGEST edge rather than the first, because the midpoint of a long edge is the least likely point
 * to coincide with a vertex of another ring — the one case where ray casting has no defined answer.
 * Rings that genuinely share an edge (two parts drawn abutting) are still ambiguous; a drawing like that
 * is ambiguous to a human too, and the nester would have refused to place them touching anyway.
 */
function boundaryProbe(ring: readonly Pt[]): Pt {
  let best = 0;
  let bestLen = -1;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > bestLen) {
      bestLen = len;
      best = i;
    }
  }
  const a = ring[best]!;
  const b = ring[(best + 1) % ring.length]!;
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

/** A probe point on an OPEN path — the midpoint of its longest real segment.
 *
 *  {@link boundaryProbe} wraps from the last point back to the first, which for an open path is a
 *  segment the author never drew: on an L-shaped fold line that fictitious closing segment is the
 *  longest one there is, and its midpoint can sit outside the part entirely. */
function openProbe(pts: readonly Pt[]): Pt {
  let best = 0;
  let bestLen = -1;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > bestLen) {
      bestLen = len;
      best = i;
    }
  }
  const a = pts[best]!;
  const b = pts[best + 1] ?? a;
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

/** One subpath as the importer collected it: its points, whether the source closed it, and its layer. */
export interface ImportRing {
  pts: readonly Pt[];
  /** Closed by an explicit `Z` or by first ≈ last. An OPEN ring is a mark — see the header. */
  closed: boolean;
  layer?: string;
}

/**
 * Group rings into parts by CONTAINMENT depth — even depth is an outline, odd depth is a hole of the
 * innermost ring containing it, and an OPEN ring is a mark on the innermost part containing it. See the
 * header for why this is done over the whole document rather than per element.
 *
 * `orphanMarks` is an open path that fell inside no part. It is returned rather than dropped for the
 * same reason `skipped` exists: geometry that quietly does not arrive is discovered on the machine. It
 * cannot become a part of its own — a mark has no outline, so there is nothing to nest.
 */
export function ringsToParts(rings: readonly ImportRing[]): {
  parts: SvgPart[];
  orphanMarks: ImportRing[];
} {
  const usable = rings.filter(
    (r) => r.closed && r.pts.length >= 3 && Math.abs(shoelace2(r.pts)) > 1e-9,
  );
  const opens = rings.filter((r) => !r.closed && r.pts.length >= 2);
  const probes = usable.map((r) => boundaryProbe(r.pts));
  // `containers[i]` = indices of every ring that contains ring i.
  const containers = usable.map((_, i) =>
    usable
      .map((r, j) => (j === i ? -1 : pointInRing(r.pts, probes[i]![0], probes[i]![1]) ? j : -1))
      .filter((j) => j >= 0),
  );
  const copy = (pts: readonly Pt[]): Polygon => pts.map(([x, y]) => [x, y] as const);

  const parts = new Map<number, SvgPart>();
  /** Layer per path, before the ones equal to the part's own layer are pruned. */
  const layers = new Map<number, Partial<Record<PathAddress, string>>>();
  const order: number[] = [];
  for (let i = 0; i < usable.length; i++) {
    if (containers[i]!.length % 2 !== 0) continue;
    const ring = usable[i]!;
    parts.set(i, {
      outline: copy(ring.pts),
      holes: [],
      marks: [],
      ...(ring.layer === undefined ? {} : { layer: ring.layer }),
    });
    layers.set(i, {});
    order.push(i);
  }

  /** The innermost part outline containing this point, or -1. */
  const innermostContaining = (candidates: readonly number[]): number => {
    let best = -1;
    let bestDepth = -1;
    for (const j of candidates) {
      const depth = containers[j]!.length;
      if (depth > bestDepth) {
        bestDepth = depth;
        best = j;
      }
    }
    return best;
  };

  for (let i = 0; i < usable.length; i++) {
    if (containers[i]!.length % 2 === 0) continue;
    const owner = innermostContaining(containers[i]!);
    const part = parts.get(owner);
    if (!part) continue;
    const index = part.holes.length;
    part.holes.push(copy(usable[i]!.pts));
    const layer = usable[i]!.layer;
    if (layer !== undefined) layers.get(owner)![holeAddress(index)] = layer;
  }

  const orphanMarks: ImportRing[] = [];
  for (const mark of opens) {
    const probe = openProbe(mark.pts);
    // Only OUTLINES are candidates: `parts` holds exactly the even-depth rings, so a mark drawn inside
    // a window falls to the island in that window if there is one, and to the frame if there is not.
    const owner = innermostContaining(
      order.filter((j) => pointInRing(usable[j]!.pts, probe[0], probe[1])),
    );
    const part = parts.get(owner);
    if (!part) {
      orphanMarks.push(mark);
      continue;
    }
    const index = part.marks.length;
    part.marks.push(copy(mark.pts));
    if (mark.layer !== undefined) layers.get(owner)![markAddress(index)] = mark.layer;
  }

  for (const i of order) {
    const part = parts.get(i)!;
    // Only the DIFFERENCES survive: a hole drawn in the same colour as its outline is on the part's
    // layer already, and storing it again is the same fact spelled twice.
    const table = Object.fromEntries(
      Object.entries(layers.get(i)!).filter(([, v]) => v !== part.layer),
    ) as Partial<Record<PathAddress, string>>;
    if (Object.keys(table).length) part.pathLayers = table;
  }

  return { parts: order.map((i) => parts.get(i)!), orphanMarks };
}

// ─── The importer ───────────────────────────────────────────────────────────────────────────────────

/** Parse an SVG document into nestable parts. Throws on markup it cannot account for. */
export function importSvgParts(svg: string, options: SvgImportOptions = {}): SvgImport {
  const tol = options.toleranceMm ?? 0.05;
  const { root, elements } = walk(svg);
  if (!Object.keys(root).length) throw new Error("svg: no <svg> element");

  const viewBox = numbers(root.viewbox ?? "");
  const vbW = viewBox.length === 4 ? viewBox[2]! : null;
  const widthMm = lengthMm(root.width);

  // Millimetres per user unit. Declared physical width over viewBox width when both exist; a physical
  // width with no viewBox means user units ARE that unit; otherwise CSS pixels.
  let mmPerUnit: number;
  let assumedUnit: "mm" | "px96";
  if (options.scaleOverride !== undefined) {
    if (!(options.scaleOverride > 0)) throw new Error("svg: scaleOverride must be positive");
    mmPerUnit = options.scaleOverride;
    assumedUnit = "mm";
  } else if (widthMm !== null && vbW) {
    mmPerUnit = widthMm / vbW;
    assumedUnit = "mm";
  } else if (widthMm !== null && !vbW) {
    // `width="600mm"` with no viewBox: the user-unit grid IS millimetres only if height agrees, which
    // it does by construction here (there is nothing else to scale against).
    mmPerUnit = 1;
    assumedUnit = "mm";
  } else {
    mmPerUnit = UNIT_MM.px!;
    assumedUnit = "px96";
  }

  const skipped = new Map<string, number>();
  const skip = (what: string) => skipped.set(what, (skipped.get(what) ?? 0) + 1);

  const rings: ImportRing[] = [];
  const num = (el: Element, name: string, dflt = 0): number => {
    const v = el.attrs[name];
    if (v === undefined) return dflt;
    const parsed = parseFloat(v);
    return Number.isFinite(parsed) ? parsed : dflt;
  };
  /** The closure gap, in post-transform user units. See the header on why it is the curve tolerance. */
  const closeGap = tol / mmPerUnit;

  for (const el of elements) {
    const push = (raw: Pt[], declaredClosed: boolean) => {
      const pts = raw.map(([x, y]) => apply(el.matrix, x, y));
      // A path that walked back to where it started and never said `Z` is closed — every drawing tool
      // emits one, and the gap is measured AFTER the transform because that is where the geometry is.
      const first = pts[0];
      const last = pts[pts.length - 1];
      let closed = declaredClosed;
      if (!closed && first && last && pts.length > 2) {
        closed = Math.hypot(last[0] - first[0], last[1] - first[1]) <= closeGap;
      }
      // A closed ring must not repeat its first point as its last: that is a zero-length edge, and the
      // longest-edge probe and the shoelace both do better without it.
      if (closed && first && last && pts.length > 3) {
        if (Math.hypot(last[0] - first[0], last[1] - first[1]) <= closeGap) pts.pop();
      }
      if (pts.length < (closed ? 3 : 2)) {
        skip("degenerate");
        return;
      }
      rings.push({ pts, closed, ...(el.layer === undefined ? {} : { layer: el.layer }) });
    };
    switch (el.tag) {
      case "path": {
        const d = el.attrs.d;
        if (!d) {
          skip("degenerate");
          break;
        }
        for (const ring of parsePathData(d, tol / mmPerUnit)) push(ring.pts, ring.closed);
        break;
      }
      case "rect": {
        const w = num(el, "width");
        const h = num(el, "height");
        if (w <= 0 || h <= 0) {
          skip("degenerate");
          break;
        }
        const rx = num(el, "rx", num(el, "ry", 0));
        const ry = num(el, "ry", rx);
        push(roundedRectRing(num(el, "x"), num(el, "y"), w, h, rx, ry, tol / mmPerUnit), true);
        break;
      }
      case "circle": {
        const r = num(el, "r");
        if (r <= 0) {
          skip("degenerate");
          break;
        }
        push(ellipseRing(num(el, "cx"), num(el, "cy"), r, r), true);
        break;
      }
      case "ellipse": {
        const rx = num(el, "rx");
        const ry = num(el, "ry");
        if (rx <= 0 || ry <= 0) {
          skip("degenerate");
          break;
        }
        push(ellipseRing(num(el, "cx"), num(el, "cy"), rx, ry), true);
        break;
      }
      case "polygon": {
        const n = numbers(el.attrs.points ?? "");
        const pts: Pt[] = [];
        for (let i = 0; i + 1 < n.length; i += 2) pts.push([n[i]!, n[i + 1]!]);
        push(pts, true);
        break;
      }
      case "polyline": {
        // Still deliberately not closed for you — inventing the closing segment is inventing a cut that
        // would free a part nobody drew. It becomes a MARK instead: an open path in laser artwork is a
        // score line, and reporting it as unusable lost half of what the drawing said.
        const n = numbers(el.attrs.points ?? "");
        const pts: Pt[] = [];
        for (let i = 0; i + 1 < n.length; i += 2) pts.push([n[i]!, n[i + 1]!]);
        push(pts, false);
        break;
      }
      case "line":
        push(
          [
            [num(el, "x1"), num(el, "y1")],
            [num(el, "x2"), num(el, "y2")],
          ],
          false,
        );
        break;
      case "text":
      case "image":
      case "use":
        skip(el.tag);
        break;
      default:
        break;
    }
  }

  // SVG's Y grows DOWNWARD; a laser bed's grows up. Reading the numbers straight across would MIRROR
  // every part — invisible on a symmetric shape and scrap on an asymmetric one — so the sign is
  // flipped. Any reflection of the y values does it; the constant only translates, and each part is
  // normalized to its own corner below, so `-y` is the whole correction.
  const scaled: ImportRing[] = rings.map((r) => ({
    ...r,
    pts: r.pts.map(([x, y]): Pt => [x * mmPerUnit, -y * mmPerUnit]),
  }));

  const grouped = ringsToParts(scaled);
  for (let i = 0; i < grouped.orphanMarks.length; i++) skip("mark outside every part");

  const parts = grouped.parts.map((p) => {
    // Translate each part so its own lower-left corner is the origin. Purely a translation, so nothing
    // about the geometry changes — it just makes a part a self-contained thing rather than a fragment
    // that only means something at its original position in a drawing that is no longer here. The marks
    // move with it, because a fold line that stayed behind would be a fold line in the wrong place.
    let minX = Infinity;
    let minY = Infinity;
    for (const [x, y] of p.outline) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
    }
    const shift = (poly: Polygon): Polygon => poly.map(([x, y]) => [x - minX, y - minY] as const);
    return {
      ...p,
      outline: shift(p.outline),
      holes: p.holes.map(shift) as Polygon[],
      marks: p.marks.map(shift) as Polygon[],
    };
  });

  return {
    parts,
    mmPerUnit,
    assumedUnit,
    skipped: [...skipped.entries()]
      .map(([what, count]) => ({ what, count }))
      .sort((a, b) => a.what.localeCompare(b.what)),
  };
}
