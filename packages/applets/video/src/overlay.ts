/**
 * VIDEO 2D OVERLAYS — the one compiler from a clip to a `Scene2D`.
 *
 * Video used to carry its own 2D drawing twice. `src/textDraw.ts` and `src/ui/engine/textRenderer.ts`
 * held the SAME text algorithm — the former's own header said so: *"the browser editor's
 * ui/engine/textRenderer.ts (a verbatim-ported engine) draws text with this exact algorithm… Keep the
 * two in lock-step: any change to the layout here should mirror the browser renderer (and vice-versa)."*
 * A layout kept in step by hand is a layout with no canonical definition, and `stickerRenderer.ts` was
 * a third private canvas walker beside them.
 *
 * All three are gone. A text clip, a sticker, a caption and any other 2D overlay compile HERE into a
 * `Scene2D`; `@commandagi/2d-core/text`'s `layoutText()` decides every line break and glyph position,
 * once; and `@commandagi/2d-core/2d/backends/canvas2d` draws it. That backend's context is an
 * INTERFACE, so the browser preview, the browser exporter and the headless `eval/src/rasterize.ts`
 * (@napi-rs/canvas) run the same file over the same plan — there is no second copy left to drift.
 *
 * WHAT STAYS IN VIDEO: time. Clips, tracks, keyframes, easing, the typewriter's reveal fraction and
 * every interpolation remain video's, and this module is handed the already-resolved values for one
 * instant. Only the 2D drawing moved.
 */

import { parseCssColor, type Rgba } from "@commandagi/2d-core/color";
import {
  multiply,
  pathFromEllipse,
  pathFromPolygon,
  pathFromRect,
  pathFromRoundRect,
  rotation,
  translation,
  type Path,
  type Rect,
  type SubPath,
  type Vec2,
} from "@commandagi/2d-core/2d/geometry";
import {
  emptyScene,
  group as sceneGroup,
  pathNode,
  renderableNode,
  solid,
  textNode,
  type Scene2D,
  type SceneNode,
} from "@commandagi/2d-core/2d/scene";
import { layoutText, type FontMetricsProvider, type TextBlock } from "@commandagi/2d-core/text";
import type { Degradation } from "@commandagi/2d-core/2d/runtime";
import type { RenderableOptions, StickerOptions, TextOptions } from "./types";

/** What a compile produced, plus everything it could not honour. A degradation is never silent. */
export interface CompiledOverlay {
  scene: Scene2D;
  degradations: Degradation[];
}

export interface CompileOverlayOptions {
  /** Metrics provider for text layout. Omit for the deterministic built-in (AFM) provider — the browser
   *  and the Lambda both pass a `canvasMetricsProvider` over the context that will actually draw. */
  metrics?: FontMetricsProvider;
}

/** The frame margin a text clip is inset by, as a fraction of the frame width. */
const TEXT_MARGIN_FRACTION = 0.06;

/** Line height as a multiple of the em size. */
const TEXT_LINE_HEIGHT = 1.2;

const BLACK: Rgba = [0, 0, 0, 1];

// ── text ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * The characters a typewriter reveal shows, as text.
 *
 * The reveal budget counts NON-NEWLINE characters and is spent line by line, and every line slot is
 * kept even when it is empty — so a line that has not been typed yet still occupies its box and the
 * lines below it do not slide upward as the text arrives. That is the rule the deleted `drawTextClip`
 * implemented by skipping empty lines while still indexing `i`; expressing it as a text transform is
 * what lets the shared layout engine do the positioning.
 */
export function revealText(text: string, reveal: number): string {
  if (reveal >= 1) return text;
  const lines = text.split("\n");
  let remaining = Math.max(0, Math.ceil(reveal * lines.reduce((a, l) => a + l.length, 0)));
  return lines
    .map((line) => {
      const take = Math.min(line.length, Math.max(0, remaining));
      remaining -= line.length;
      return line.slice(0, take);
    })
    .join("\n");
}

/** The `TextBlock` a text clip lays out as — the ONE description of its typography. */
export function textBlockOf(opts: TextOptions, frameWidth: number, frameHeight: number, reveal = 1): TextBlock {
  const margin = frameWidth * TEXT_MARGIN_FRACTION;
  return {
    runs: [
      {
        text: revealText(opts.text, reveal),
        style: {
          font: {
            family: opts.fontFamily,
            weight: opts.bold ? 700 : 400,
            style: opts.italic ? "italic" : "normal",
          },
          sizePx: opts.fontSize,
          lineHeight: TEXT_LINE_HEIGHT,
          color: parseCssColor(opts.color) ?? BLACK,
        },
      },
    ],
    align: opts.align,
    direction: "auto",
    width: Math.max(1, frameWidth - margin * 2),
    height: frameHeight,
    verticalAlign: "middle",
    overflow: "visible",
  };
}

/**
 * Compile a text clip to a `Scene2D` covering the whole frame (it composites 1:1, no extra scaling).
 *
 * Two things changed relative to the deleted algorithm, and both are the point of doing this:
 * lines now WRAP inside the margin box instead of running silently off the frame, and glyphs sit on a
 * real baseline derived from the face's metrics rather than on a `textBaseline = "middle"` guess. Both
 * are decisions of the one layout engine, so the preview, the export and the Lambda make them alike.
 */
export function compileTextClip(
  opts: TextOptions,
  frameWidth: number,
  frameHeight: number,
  reveal = 1,
  options: CompileOverlayOptions = {},
): CompiledOverlay {
  const degradations: Degradation[] = [];
  const scene = emptyScene({ x: 0, y: 0, width: frameWidth, height: frameHeight });

  if (opts.background && opts.background !== "transparent") {
    const bg = parseCssColor(opts.background);
    if (bg) scene.background = solid(bg);
    else
      degradations.push({
        code: "color-unparseable",
        detail: `text clip background "${opts.background}" is not a colour this parser understands; the frame is left transparent`,
        severity: "dropped",
      });
  }

  const block = textBlockOf(opts, frameWidth, frameHeight, reveal);
  const layout = layoutText(block, { provider: options.metrics });
  const fill = parseCssColor(opts.color);
  if (!fill)
    degradations.push({
      code: "color-unparseable",
      detail: `text colour "${opts.color}" is not a colour this parser understands; black is used`,
      severity: "substitution",
      nodeId: "text",
    });

  const strokeColor = opts.strokeWidth > 0 ? parseCssColor(opts.strokeColor) : null;
  if (opts.strokeWidth > 0 && !strokeColor)
    degradations.push({
      code: "color-unparseable",
      detail: `text stroke colour "${opts.strokeColor}" is not a colour this parser understands; the outline is dropped`,
      severity: "dropped",
      nodeId: "text",
    });

  scene.nodes.push(
    textNode(
      "text",
      layout,
      { x: frameWidth * TEXT_MARGIN_FRACTION, y: 0 },
      {
        fill: solid(fill ?? BLACK),
        stroke: strokeColor
          ? { paint: solid(strokeColor), width: opts.strokeWidth, join: "round", cap: "round" }
          : undefined,
        source: { domain: "video", node: "text" },
        label: layout.plainText,
      },
    ),
  );

  if (layout.missingCodepoints.length)
    degradations.push({
      code: "glyphs-missing",
      detail: `no available face has a glyph for ${layout.missingCodepoints
        .map((c) => `U+${c.toString(16).toUpperCase().padStart(4, "0")}`)
        .join(", ")}`,
      severity: "dropped",
      nodeId: "text",
    });

  return { scene, degradations };
}

// ── stickers ──────────────────────────────────────────────────────────────────────────────────────

/**
 * The path a non-glyph sticker draws, in a space centred on the origin with `r` as its half-extent.
 *
 * These are the same shapes the deleted `StickerRenderer` traced straight onto a canvas; as `Path`
 * values they are also hit-testable, exportable to SVG/PDF, and measurable — which a sequence of
 * `ctx.lineTo` calls never was.
 */
export function stickerPath(kind: StickerOptions["kind"], r: number): Path {
  switch (kind) {
    case "rect":
      return pathFromRect({ x: -r, y: -r * 0.7, width: r * 2, height: r * 1.4 });
    case "ellipse":
      return pathFromEllipse(0, 0, r, r * 0.78);
    case "triangle":
      return pathFromPolygon([
        { x: 0, y: -r },
        { x: r, y: r },
        { x: -r, y: r },
      ]);
    case "star": {
      const pts: Vec2[] = [];
      for (let i = 0; i < 10; i++) {
        const ang = (Math.PI / 5) * i - Math.PI / 2;
        const rad = i % 2 === 0 ? r : r * 0.45;
        pts.push({ x: Math.cos(ang) * rad, y: Math.sin(ang) * rad });
      }
      return pathFromPolygon(pts);
    }
    case "heart":
      return {
        subpaths: [
          {
            start: { x: 0, y: r * 0.6 },
            segments: [
              { c1: { x: -r * 1.3, y: -r * 0.3 }, c2: { x: -r * 0.5, y: -r }, to: { x: 0, y: -r * 0.35 } },
              { c1: { x: r * 0.5, y: -r }, c2: { x: r * 1.3, y: -r * 0.3 }, to: { x: 0, y: r * 0.6 } },
            ],
            closed: true,
          },
        ],
      };
    case "arrow":
      return pathFromPolygon([
        { x: -r, y: -r * 0.3 },
        { x: r * 0.3, y: -r * 0.3 },
        { x: r * 0.3, y: -r * 0.7 },
        { x: r, y: 0 },
        { x: r * 0.3, y: r * 0.7 },
        { x: r * 0.3, y: r * 0.3 },
        { x: -r, y: r * 0.3 },
      ]);
    case "speech": {
      const body = pathFromRoundRect({ x: -r, y: -r * 0.8, width: r * 2, height: r * 1.3 }, 16);
      const tail: SubPath = {
        start: { x: -r * 0.3, y: r * 0.5 },
        segments: [{ to: { x: -r * 0.5, y: r } }, { to: { x: 0, y: r * 0.5 } }],
        closed: true,
      };
      return { subpaths: [...body.subpaths, tail] };
    }
    default:
      return pathFromEllipse(0, 0, r, r);
  }
}

/** Compile a sticker / clip-art annotation to a frame-sized `Scene2D`. */
export function compileStickerClip(
  opts: StickerOptions,
  frameWidth: number,
  frameHeight: number,
  options: CompileOverlayOptions = {},
): CompiledOverlay {
  const degradations: Degradation[] = [];
  const scene = emptyScene({ x: 0, y: 0, width: frameWidth, height: frameHeight });
  const size = Math.min(frameWidth, frameHeight) * 0.7;

  if (opts.kind === "emoji" || opts.kind === "svg") {
    // A glyph, not geometry: it goes through the SAME layout engine as a title, centred in the frame.
    const block: TextBlock = {
      runs: [
        {
          text: opts.content,
          style: {
            font: { family: "serif", weight: 400, style: "normal" },
            sizePx: size,
            lineHeight: 1,
            color: parseCssColor(opts.fill) ?? BLACK,
          },
        },
      ],
      align: "center",
      direction: "auto",
      width: Math.max(1, frameWidth),
      height: frameHeight,
      verticalAlign: "middle",
      overflow: "visible",
    };
    const layout = layoutText(block, { provider: options.metrics });
    scene.nodes.push(
      textNode("sticker", layout, { x: 0, y: 0 }, { source: { domain: "video", node: "sticker" } }),
    );
    if (opts.kind === "svg")
      degradations.push({
        code: "sticker-svg-as-glyph",
        detail: "an `svg` sticker's content is drawn as text, which is what the canvas renderer it replaced also did; real SVG path content needs a parser this package does not have",
        severity: "approximation",
        nodeId: "sticker",
      });
    if (layout.missingCodepoints.length)
      degradations.push({
        code: "glyphs-missing",
        detail: `no available face has a glyph for the sticker content`,
        severity: "dropped",
        nodeId: "sticker",
      });
    return { scene, degradations };
  }

  const fill = parseCssColor(opts.fill);
  if (!fill)
    degradations.push({
      code: "color-unparseable",
      detail: `sticker fill "${opts.fill}" is not a colour this parser understands; black is used`,
      severity: "substitution",
      nodeId: "sticker",
    });
  const strokeColor = opts.strokeWidth > 0 ? parseCssColor(opts.stroke) : null;
  if (opts.strokeWidth > 0 && !strokeColor)
    degradations.push({
      code: "color-unparseable",
      detail: `sticker stroke "${opts.stroke}" is not a colour this parser understands; the outline is dropped`,
      severity: "dropped",
      nodeId: "sticker",
    });

  const shape: SceneNode = pathNode("sticker-shape", stickerPath(opts.kind, size / 2), {
    fill: solid(fill ?? BLACK),
    stroke: strokeColor
      ? { paint: solid(strokeColor), width: opts.strokeWidth, join: "round" }
      : undefined,
    source: { domain: "video", node: "sticker" },
  });
  scene.nodes.push(
    sceneGroup("sticker", [shape], { transform: translation(frameWidth / 2, frameHeight / 2) }),
  );
  return { scene, degradations };
}

// ── live 2D documents ─────────────────────────────────────────────────────────────────────────────

/**
 * Where a referenced artboard sits in the frame at ONE instant, already resolved.
 *
 * The values are resolved, not authored: `renderablePlacementAt` in `./renderableClip.ts` produces
 * them from the clip's transform and its keyframe tracks at a given time. Keeping them a parameter is
 * the rule this whole module is built on — video owns time, and the compiler is only ever handed the
 * answer for one instant.
 */
export interface RenderablePlacement {
  /** The box in FRAME coordinates the artboard is fitted into. */
  rect: Rect;
  /** Clockwise degrees about the box centre. */
  rotation: number;
  /** 0..1, multiplied into the node. */
  opacity: number;
}

/** The whole frame, unrotated, opaque — what a host whose compositor applies the transform passes. */
export function fullFramePlacement(frameWidth: number, frameHeight: number): RenderablePlacement {
  return { rect: { x: 0, y: 0, width: frameWidth, height: frameHeight }, rotation: 0, opacity: 1 };
}

/**
 * Compile a clip that INSTANCES a live 2D document into a frame-sized `Scene2D`.
 *
 * The scene holds exactly ONE node and it is a `renderable`: a locator, a digest and a view id. The
 * source's shapes, text and images are NOT copied in — not here and not at insertion time — so the
 * artboard stays editable and an edit to it changes this frame with nothing in the `.vid.tsx` rewritten.
 * That is the whole difference between this and an import, and it is what
 * `docs/architecture/platform/GRAPHICS_2D.md` calls cross-app composition.
 *
 * Resolution is somebody else's job. The backend asks its `ResourceResolver.renderable` for the
 * source's scene at draw time (`renderOverlay`'s `renderable` option is how video injects one), and
 * when nothing answers, the backend reports `renderable-unresolved` — a named degradation, never a
 * blank frame that looks like an empty artboard.
 *
 * ### The placement is applied exactly ONCE
 *
 * A host with a compositor of its own (the browser preview and exporter composite the frame-sized
 * overlay canvas with the clip's animated transform, exactly as they do a title) passes
 * {@link fullFramePlacement} and lets that compositor place it. A host without one — the headless
 * Lambda, a thumbnail, a test — passes the resolved placement from `renderablePlacementAt` and the
 * placement lands here. Both spend the same numbers; neither spends them twice.
 */
export function compileRenderableClip(
  opts: RenderableOptions,
  frameWidth: number,
  frameHeight: number,
  placement: RenderablePlacement = fullFramePlacement(frameWidth, frameHeight),
  _options: CompileOverlayOptions = {},
): CompiledOverlay {
  const degradations: Degradation[] = [];
  const scene = emptyScene({ x: 0, y: 0, width: frameWidth, height: frameHeight });

  if (!opts.ref.locator) {
    degradations.push({
      code: "renderable-locator-missing",
      detail: "a renderable clip names no source document, so there is nothing to resolve",
      severity: "dropped",
      nodeId: "renderable",
    });
    return { scene, degradations };
  }

  const { rect } = placement;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const spin = placement.rotation
    ? multiply(
        multiply(translation(cx, cy), rotation((placement.rotation * Math.PI) / 180)),
        translation(-cx, -cy),
      )
    : undefined;

  scene.nodes.push(
    renderableNode("renderable", opts.ref, rect, {
      fit: opts.fit,
      ...(opts.crop ? { crop: opts.crop } : {}),
      ...(spin ? { transform: spin } : {}),
      ...(placement.opacity < 1 ? { opacity: Math.max(0, placement.opacity) } : {}),
      source: { domain: "video", document: opts.ref.locator, node: "renderable" },
      label: opts.ref.view ? `${opts.ref.locator}#${opts.ref.view}` : opts.ref.locator,
      role: "img",
    }),
  );

  return { scene, degradations };
}
