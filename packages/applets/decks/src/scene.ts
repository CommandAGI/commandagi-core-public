/**
 * THE DECK SCENE COMPILER — one place a slide becomes something a renderer can draw.
 *
 * A resolved slide compiles to a `Scene2D` here, and the browser stage, the SVG / HTML export, the
 * PDF writer and the PPTX writer all consume THAT, so there is one interpretation of a slide.
 *
 * ## Typography is not ours
 *
 * Deck CONTENT is ours: paragraphs, runs, bullets, links, per-run styling, and the theme/placeholder
 * inheritance that resolves them. Where a line BREAKS is not. Every text element goes through
 * `layoutText()` and the `TextLayoutPlan` it returns is the only statement about glyph positions any
 * backend is allowed to read. A backend may rasterize those glyphs differently; it may not re-break
 * the line.
 *
 * ## A degradation is never silent
 *
 * Compilation collects {@link Degradation}s — an unparseable colour, a gradient position we do not
 * model, an unresolvable embed. They are returned beside the scene and merged into the backend's
 * `RenderReport`, so a deck that exported in the wrong colour says so instead of being discovered by
 * a person six slides later.
 */

import {
  parseCssColor,
  parseCssGradient,
  type CssGradient,
  type Rgba,
} from "@commandagi/2d-core/color";
import {
  pathFromEllipse,
  pathFromPolygon,
  pathFromRect,
  pathFromRoundRect,
  type Mat2D,
  type Path,
  type Rect,
} from "@commandagi/2d-core/2d/geometry";
import {
  emptyScene,
  group as sceneGroup,
  imageNode,
  pathNode,
  renderableNode,
  textNode,
  type GradientStop,
  type ImageRef,
  type Paint,
  type Scene2D,
  type SceneNode,
  type Stroke,
} from "@commandagi/2d-core/2d/scene";
import type { Degradation } from "@commandagi/2d-core/2d/runtime";
import {
  layoutText,
  type LineBox,
  type TextLayoutPlan,
  type FontMetricsProvider,
  type StyledRun,
  type TextBlock,
  type TextStyle,
} from "@commandagi/2d-core/text";
import { bulletPrefix, type RichText, type TextParagraph } from "./richtext";
import { deckMetricsProvider } from "./fonts";
import { resolveDeck, resolveSlide, resolveThemeColor } from "./document";
import {
  DECK_NODE,
  DEFAULT_GUTTER,
  type DeckEmbedParams,
  type DeckGraph,
  type DeckImageParams,
  type DeckShapeParams,
  type DeckTextParams,
  type ResolvedElement,
  type ResolvedSlide,
  type ResolvedTheme,
} from "./types";

import { literals } from "@commandagi/document/graph";
export interface CompileSceneOptions {
  /** Metrics provider for text layout. Omit for the deck's own: base-14 AFM, and the script faces (`fonts.ts`) for Arabic. */
  metrics?: FontMetricsProvider;
  /** Hide one element — a text box being edited in place by the browser editor. */
  skipId?: string;
  /** Live image references, keyed by element node id, as the host resolved them. */
  images?: Record<string, ImageRef>;
  /** Include the master's decoration underneath the slide's own elements. Default true. */
  includeMaster?: boolean;
}

export interface CompiledSlide {
  scene: Scene2D;
  slide: ResolvedSlide;
  /** What the COMPILER could not do. A backend merges these into its report before rendering. */
  degradations: Degradation[];
}

const BLACK: Rgba = [0, 0, 0, 1];

// ── colour and paint ──────────────────────────────────────────────────────────────────────────────

/**
 * A CSS colour or gradient string, resolved against the theme, becomes a real {@link Paint}.
 *
 * `box` is what a gradient needs: CSS defines a linear gradient's line through the box centre at the
 * authored angle, with a length that depends on the box's aspect, and keeps every stop.
 */
export function toPaint(
  value: string | undefined,
  theme: ResolvedTheme,
  box: Rect,
  ctx: CompileCtx,
  nodeId: string,
  what: string,
): Paint {
  const resolved = resolveThemeColor(value, theme);
  if (value?.startsWith("theme:") && resolved === undefined) {
    ctx.degrade({
      code: "theme-role-unknown",
      detail: `${what} names theme role "${value.slice(6)}", which this deck's theme does not define`,
      severity: "substitution",
      nodeId,
    });
    return { kind: "solid", color: BLACK };
  }
  if (!resolved) return { kind: "none" };
  const solidColor = parseCssColor(resolved);
  if (solidColor) return { kind: "solid", color: solidColor };

  const gradient = parseCssGradient(resolved);
  if (gradient) return gradientPaint(gradient, resolved, box, ctx, nodeId);

  ctx.degrade({
    code: "color-unparsed",
    detail: `${what} is "${resolved}", which is not a CSS colour or gradient this parser understands`,
    severity: "substitution",
    nodeId,
  });
  return { kind: "solid", color: BLACK };
}

/** CSS's gradient-line geometry: through the centre, at the authored angle, spanning the box. */
function gradientPaint(
  g: CssGradient,
  source: string,
  box: Rect,
  ctx: CompileCtx,
  nodeId: string,
): Paint {
  const stops: GradientStop[] = g.stops.map((s) => ({ offset: s.offset, color: s.color }));
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  if (g.kind === "radial") {
    // `parseCssGradient` drops a radial prelude (`circle at 20% 30%`, `closest-side`), so anything but
    // the default farthest-corner circle at the centre is an approximation and must say so.
    if (/\bat\b|closest|farthest|circle|ellipse/i.test(source)) {
      ctx.degrade({
        code: "gradient-shape-approximated",
        detail: `radial gradient "${source}" is drawn as a centred farthest-corner circle; its shape/size/position prelude is not modelled`,
        severity: "approximation",
        nodeId,
      });
    }
    return {
      kind: "radial",
      center: { x: cx, y: cy },
      radius: Math.hypot(box.width / 2, box.height / 2),
      stops,
    };
  }
  // 0 turns = "to top"; the angle runs clockwise. Screen space is y-down.
  const theta = g.angleTurns * Math.PI * 2;
  const dx = Math.sin(theta);
  const dy = -Math.cos(theta);
  const length = Math.abs(box.width * dx) + Math.abs(box.height * dy);
  return {
    kind: "linear",
    from: { x: cx - (dx * length) / 2, y: cy - (dy * length) / 2 },
    to: { x: cx + (dx * length) / 2, y: cy + (dy * length) / 2 },
    stops,
  };
}

// ── compile context ───────────────────────────────────────────────────────────────────────────────

export interface CompileCtx {
  degradations: Degradation[];
  degrade(d: Degradation): void;
  options: CompileSceneOptions;
}

function makeCtx(options: CompileSceneOptions): CompileCtx {
  const degradations: Degradation[] = [];
  return {
    degradations,
    degrade: (d) => degradations.push(d),
    options,
  };
}

// ── geometry ──────────────────────────────────────────────────────────────────────────────────────

const rectOf = (e: ResolvedElement): Rect => ({
  x: e.box.x,
  y: e.box.y,
  width: e.box.w,
  height: e.box.h,
});

/** A box rotation, about the box's own centre — which is what a slide editor's rotate handle means. */
function rotationTransform(rect: Rect, degrees: number | undefined): Mat2D | undefined {
  if (!degrees) return undefined;
  const r = (degrees * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  return [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
}

function shapePath(shape: DeckShapeParams["shape"], rect: Rect, cornerRadius?: number): Path {
  switch (shape) {
    case "ellipse":
      return pathFromEllipse(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
        rect.width / 2,
        rect.height / 2,
      );
    case "triangle":
      return pathFromPolygon([
        { x: rect.x + rect.width / 2, y: rect.y },
        { x: rect.x + rect.width, y: rect.y + rect.height },
        { x: rect.x, y: rect.y + rect.height },
      ]);
    case "line":
      return pathFromPolygon(
        [
          { x: rect.x, y: rect.y + rect.height / 2 },
          { x: rect.x + rect.width, y: rect.y + rect.height / 2 },
        ],
        false,
      );
    case "rect":
    default:
      return cornerRadius && cornerRadius > 0
        ? pathFromRoundRect(rect, cornerRadius)
        : pathFromRect(rect);
  }
}

// ── text frames ───────────────────────────────────────────────────────────────────────────────────

/** A text frame's columns: the box less its inset, split by the gutter. One column when it says none. */
export function textFrame(p: Pick<DeckTextParams, "columns" | "gutter" | "inset">, rect: Rect): { columns: Rect[] } {
  const inset = Math.max(0, Math.min(p.inset ?? 0, rect.width / 2, rect.height / 2));
  const inner: Rect = { x: rect.x + inset, y: rect.y + inset, width: rect.width - 2 * inset, height: rect.height - 2 * inset };
  const n = Math.max(1, Math.floor(p.columns ?? 1));
  if (n === 1) return { columns: [inner] };
  const gutter = Math.max(0, p.gutter ?? DEFAULT_GUTTER);
  const width = Math.max(1, (inner.width - gutter * (n - 1)) / n);
  return { columns: Array.from({ length: n }, (_, k) => ({ x: inner.x + k * (width + gutter), y: inner.y, width, height: inner.height })) };
}

/** A column's share of a plan: its lines, moved up so the first is at the column's top. */
function columnPlan(plan: TextLayoutPlan, lines: LineBox[]): TextLayoutPlan {
  const dy = -(lines[0]?.y ?? 0);
  const moved = lines.map((l) => ({
    ...l,
    y: l.y + dy,
    runs: l.runs.map((r) => ({ ...r, baseline: r.baseline + dy, glyphs: r.glyphs.map((g) => ({ ...g, y: g.y + dy })) })),
  }));
  return { ...plan, lines: moved, height: moved.reduce((h, l) => h + l.height, 0) };
}

// ── text ──────────────────────────────────────────────────────────────────────────────────────────

/** The theme font's FIRST family, quotes stripped — the single face name PPTX and PDF want. */
export function primaryFamily(stack: string | undefined, fallback = "Helvetica"): string {
  const first = (stack ?? "").split(",")[0] ?? "";
  return first.replace(/["']/g, "").trim() || fallback;
}

/** Every field a text element's runs inherit, resolved through element → placeholder → theme. */
export interface ResolvedTextStyle {
  fontFamily: string;
  fontSizePx: number;
  color: Rgba;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  lineHeight: number | undefined;
  align: NonNullable<DeckTextParams["align"]>;
  valign: NonNullable<DeckTextParams["valign"]>;
  overflow: NonNullable<DeckTextParams["overflow"]>;
}

export function resolveTextStyle(
  e: ResolvedElement,
  theme: ResolvedTheme,
  ctx: CompileCtx,
): ResolvedTextStyle {
  const p = e.params as DeckTextParams;
  const ph = e.placeholder;
  const heading = ph?.role === "title" || ph?.role === "subtitle";
  const colorSource =
    resolveThemeColor(p.color, theme) ?? resolveThemeColor(ph?.color, theme) ?? theme.text;
  const parsed = parseCssColor(colorSource);
  if (!parsed) {
    ctx.degrade({
      code: "color-unparsed",
      detail: `text colour "${colorSource}" is not a CSS colour; black substituted`,
      severity: "substitution",
      nodeId: e.id,
    });
  }
  return {
    fontFamily:
      p.fontFamily ??
      ph?.fontFamily ??
      (heading ? (theme.headingFamily ?? theme.fontFamily) : theme.fontFamily),
    fontSizePx: p.fontSizePx ?? ph?.fontSizePx ?? (heading ? theme.titleSizePx : theme.bodySizePx),
    color: parsed ?? BLACK,
    bold: p.bold ?? ph?.bold ?? false,
    italic: p.italic ?? ph?.italic ?? false,
    underline: p.underline ?? false,
    lineHeight: p.lineHeight ?? ph?.lineHeight ?? theme.lineHeight,
    align: p.align ?? ph?.align ?? "left",
    valign: p.valign ?? ph?.valign ?? "top",
    overflow: p.overflow ?? "visible",
  };
}

function styleOf(
  base: ResolvedTextStyle,
  run: {
    bold?: boolean;
    italic?: boolean;
    color?: string;
    sizePx?: number;
    fontFamily?: string;
    underline?: boolean;
    strike?: boolean;
    link?: string;
  },
  theme: ResolvedTheme,
  ctx: CompileCtx,
  nodeId: string,
): TextStyle {
  const bold = run.bold ?? base.bold;
  const italic = run.italic ?? base.italic;
  let color = base.color;
  if (run.color) {
    const c = parseCssColor(resolveThemeColor(run.color, theme) ?? run.color);
    if (c) color = c;
    else
      ctx.degrade({
        code: "color-unparsed",
        detail: `run colour "${run.color}" is not a CSS colour; the element colour was used`,
        severity: "substitution",
        nodeId,
      });
  }
  const family = run.fontFamily ?? base.fontFamily;
  return {
    font: {
      family: primaryFamily(family, family),
      weight: bold ? 700 : 400,
      style: italic ? "italic" : "normal",
    },
    sizePx: run.sizePx ?? base.fontSizePx,
    ...(base.lineHeight != null ? { lineHeight: base.lineHeight } : {}),
    color,
    ...((run.underline ?? base.underline) ? { underline: true } : {}),
    ...(run.strike ? { strikethrough: true } : {}),
    ...(run.link ? { link: run.link } : {}),
  };
}

/**
 * A {@link RichText} becomes the `runs` of ONE {@link TextBlock}.
 *
 * Paragraphs are joined with `\n`, which the layout engine treats as a hard break — so paragraph
 * structure survives into the plan without this file deciding anything about lines. A list paragraph
 * gets its bullet as a real run, measured like any other text.
 */
export function textBlockOf(
  rt: RichText,
  base: ResolvedTextStyle,
  box: Rect,
  theme: ResolvedTheme,
  ctx: CompileCtx,
  nodeId: string,
): TextBlock {
  const runs: StyledRun[] = [];
  const baseStyle = styleOf(base, {}, theme, ctx, nodeId);
  let ordinal = 0;
  rt.paragraphs.forEach((p: TextParagraph, i) => {
    if (i > 0) runs.push({ text: "\n", style: baseStyle });
    if (p.listLevel) {
      ordinal = p.bullet === "number" ? ordinal + 1 : 0;
      const indent = " ".repeat(Math.max(0, p.listLevel - 1));
      const prefix = indent + bulletPrefix(p, ordinal);
      if (prefix) runs.push({ text: prefix, style: baseStyle });
    } else {
      ordinal = 0;
    }
    for (const r of p.runs) {
      if (!r.text) continue;
      runs.push({ text: r.text, style: styleOf(base, r, theme, ctx, nodeId) });
    }
  });
  if (!runs.length) runs.push({ text: "", style: baseStyle });

  return {
    runs,
    align: base.align,
    direction: "auto",
    width: box.width,
    height: box.height,
    verticalAlign: base.valign,
    overflow: base.overflow,
  };
}

// ── elements → scene nodes ────────────────────────────────────────────────────────────────────────

function elementNode(e: ResolvedElement, theme: ResolvedTheme, ctx: CompileCtx): SceneNode | null {
  const rect = rectOf(e);
  const transform = rotationTransform(rect, e.box.rotation);
  const base = {
    ...(transform ? { transform } : {}),
    ...(e.opacity !== 1 ? { opacity: e.opacity } : {}),
    ...(e.label ? { label: e.label } : {}),
    source: { domain: "deck", node: e.id },
  };

  switch (e.type) {
    case DECK_NODE.text: {
      const p = e.params as DeckTextParams;
      const style = resolveTextStyle(e, theme, ctx);
      const frame = textFrame(p, rect);
      const text = { fill: { kind: "solid", color: style.color } as Paint, role: e.placeholder?.role ?? "text" };
      const overflows = () =>
        ctx.degrade({
          code: "text-overflows-box",
          detail: `text element "${e.id}" does not fit its ${Math.round(rect.width)}×${Math.round(rect.height)} box and is drawn overflowing`,
          severity: "info",
          nodeId: e.id,
        });
      if (frame.columns.length === 1) {
        const inner = frame.columns[0]!;
        const layout = layoutText(textBlockOf(p.text, style, inner, theme, ctx, e.id), { provider: ctx.options.metrics ?? deckMetricsProvider() });
        if (layout.overflowed && style.overflow === "visible") overflows();
        return textNode(e.id, layout, { x: inner.x, y: inner.y }, { ...base, ...text });
      }
      // Columns: the text laid out once at a column's width, its lines poured down one column, then the next.
      const col = frame.columns[0]!;
      const block = textBlockOf(p.text, style, col, theme, ctx, e.id);
      const flowing = layoutText({ ...block, height: undefined, verticalAlign: "top", overflow: "visible" }, { provider: ctx.options.metrics ?? deckMetricsProvider() });
      const poured: LineBox[][] = [[]];
      let used = 0;
      for (const line of flowing.lines) {
        if (used + line.height > col.height + 1e-6 && poured.at(-1)!.length && poured.length < frame.columns.length) {
          poured.push([]);
          used = 0;
        }
        poured.at(-1)!.push(line);
        used += line.height;
      }
      if (used > col.height + 1e-6) overflows();
      const children = poured.map((lines, k) => {
        const plan = columnPlan(flowing, lines);
        const at = frame.columns[k]!;
        return textNode(`${e.id}#${k + 1}`, plan, { x: at.x, y: at.y }, { ...text, source: base.source });
      });
      return sceneGroup(e.id, children, base);
    }
    case DECK_NODE.shape: {
      const p = e.params as DeckShapeParams;
      const isLine = p.shape === "line";
      const fill = toPaint(
        p.fill ?? (isLine ? undefined : theme.accent),
        theme,
        rect,
        ctx,
        e.id,
        "shape fill",
      );
      const strokeWidth = p.strokeWidth ?? 0;
      const strokePaint = toPaint(p.stroke, theme, rect, ctx, e.id, "shape stroke");
      // A line is a STROKE, not a fill: the deck model has always spelled its colour as `fill`, so a
      // line's stroke paint comes from `fill` and its width from `strokeWidth` (min 1, or it vanishes).
      const stroke: Stroke | undefined = isLine
        ? { paint: fill.kind === "none" ? strokePaint : fill, width: Math.max(1, strokeWidth) }
        : strokeWidth > 0 && strokePaint.kind !== "none"
          ? { paint: strokePaint, width: strokeWidth }
          : undefined;
      return pathNode(e.id, shapePath(p.shape, rect, p.cornerRadius), {
        ...base,
        ...(isLine ? {} : { fill }),
        ...(stroke ? { stroke } : {}),
        role: "shape",
      });
    }
    case DECK_NODE.image: {
      const p = e.params as DeckImageParams;
      const ref = ctx.options.images?.[e.id] ?? { id: p.src || e.id };
      if (!p.src && !ctx.options.images?.[e.id]) {
        ctx.degrade({
          code: "image-source-missing",
          detail: `image element "${e.id}" has no source`,
          severity: "dropped",
          nodeId: e.id,
        });
        return null;
      }
      return imageNode(e.id, ref, rect, {
        ...base,
        fit: p.fit ?? "contain",
        ...(p.alt ? { label: p.alt } : {}),
        role: "img",
      });
    }
    case DECK_NODE.embed: {
      const p = e.params as DeckEmbedParams;
      if (!p.locator) {
        ctx.degrade({
          code: "embed-locator-missing",
          detail: `embed element "${e.id}" names no source document`,
          severity: "dropped",
          nodeId: e.id,
        });
        return null;
      }
      return renderableNode(
        e.id,
        {
          locator: p.locator,
          ...(p.digest ? { digest: p.digest } : {}),
          ...(p.fileKind ? { fileKind: p.fileKind } : {}),
          ...(p.view ? { view: p.view } : {}),
          representation: p.representation ?? "auto",
        },
        rect,
        { ...base, fit: p.fit ?? "contain", role: "img" },
      );
    }
    default:
      return null;
  }
}

// ── the slide compiler ────────────────────────────────────────────────────────────────────────────

/** Compile ONE resolved slide into a `Scene2D`. */
export function compileSlideScene(
  slide: ResolvedSlide,
  options: CompileSceneOptions = {},
): CompiledSlide {
  const ctx = makeCtx(options);
  const bounds: Rect = { x: 0, y: 0, width: slide.size.width, height: slide.size.height };
  const scene = emptyScene(bounds);
  scene.unit = "px";
  scene.dpi = 96;
  scene.source = { domain: "deck", node: slide.id };

  const bg = toPaint(slide.background, slide.theme, bounds, ctx, slide.id, "slide background");
  if (bg.kind !== "none") scene.background = bg;

  const build = (elements: ResolvedElement[]): SceneNode[] =>
    elements
      .filter((e) => e.id !== options.skipId)
      .map((e) => elementNode(e, slide.theme, ctx))
      .filter((n): n is SceneNode => !!n);

  if (options.includeMaster !== false && slide.masterElements.length) {
    const master = build(slide.masterElements);
    if (master.length)
      scene.nodes.push(
        sceneGroup(`${slide.id}/master`, master, {
          label: "Master",
          source: { domain: "deck", node: slide.id },
        }),
      );
  }
  scene.nodes.push(...build(slide.elements));

  return { scene, slide, degradations: ctx.degradations };
}

/** Compile a slide by id, straight from the graph. */
export function sceneForSlide(
  graph: DeckGraph,
  slideId: string,
  options: CompileSceneOptions = {},
): CompiledSlide {
  return compileSlideScene(resolveSlide(graph, slideId), options);
}

/** Compile every slide, in presentation order. Hidden slides are compiled too — skipping them is a
 *  PRESENTATION decision, and an exporter that drops one must report it, which it cannot do if the
 *  compiler has already thrown it away. */
export function compileDeck(graph: DeckGraph, options: CompileSceneOptions = {}): CompiledSlide[] {
  return resolveDeck(graph).map((s) => compileSlideScene(s, options));
}

/**
 * The resolved typography of a text element, for a UI that must MATCH the rendered slide without
 * rendering it — the in-place editing overlay, which is a `contentEditable` positioned over the box.
 *
 * Degradations are discarded here on purpose: the overlay is transient chrome and the same element's
 * real render, one frame away, reports them. Any other caller must go through {@link resolveTextStyle}
 * with a live context so nothing is lost.
 */
export function resolvedTextStyleOf(e: ResolvedElement, theme: ResolvedTheme): ResolvedTextStyle {
  return resolveTextStyle(e, theme, makeCtx({}));
}
