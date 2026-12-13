/**
 * PAINT'S OPERATOR IMPLEMENTATION — the brush.
 *
 * A brush stroke is the one genuinely new thing Paint adds. Everything else about a Paint document —
 * ordered stack, groups, masks, clip-to-previous, blend, opacity, raster placement, preview scaling,
 * export flattening — is shared, and now shared in fact rather than in prose.
 *
 * The stroke is an IMPLEMENTATION of a semantic operator (`paint.stroke`), so it is selected by policy,
 * named in every render report, and can gain a WebGPU sibling without a document changing shape.
 */

import { photoOperators } from "./photo/operators";
import { type OperatorRegistry, type OperatorImplementation } from "@commandagi/2d-core/operators";
import type { Surface2D } from "@commandagi/2d-core/image";
import { EMPTY_RECT, unionRect, type PixelRect } from "@commandagi/2d-core/image";
import { renderStroke, type StrokeParams } from "./brush";
import { registerChainOperators, strokeWithin } from "./chain-ops";
import { asSelection, selectionSupport } from "./select";
import { registerFxOperator } from "./fx/styles";

/** The operator id a `paint.stroke` node compiles to. */
export const PAINT_STROKE_OPERATOR = "paint.stroke";

const strokeCpu: OperatorImplementation = {
  id: "paint/stroke-cpu",
  operator: PAINT_STROKE_OPERATOR,
  version: "1",
  backend: "cpu-exact",
  sampleFormats: ["rgba32f"],
  colorSpaces: ["srgb"],
  // The stamp geometry is exact and the pseudo-randomness is seeded from the stroke itself, so two
  // renders of one document are byte-identical — which is what lets an eval Lambda check a `.paint.tsx`.
  expectedError: { metric: "max-abs-channel", value: 0 },
  deterministic: true,
  dataLocality: "local",
  // A DEPOSIT stroke composites a stamp over the pixel it lands on and reads nothing else, so its reach
  // is zero. A SMUDGE stroke drags pixels: each stamp samples a disc of the backdrop the width of the
  // brush, so it reads up to a brush radius away and a tiled render must inflate by that much or the
  // smear stops dead at the tile boundary.
  support: (params) => {
    const brush = (params as unknown as StrokeParams).brush;
    const own = brush?.kind === "smudge" ? Math.max(1, brush.size / 2) : 0;
    const sel = selectionSupport(asSelection(params.selection));
    return sel === "global" ? sel : Math.max(own, sel);
  },
  // WHERE A STROKE CAN CHANGE A PIXEL, and it is what makes a brush stroke cost one tile instead of a
  // document. `support` (above) is why a tiled render is CORRECT; this is why it is CHEAP: every
  // completed stroke in a `.paint.tsx` is a live `effect` node over the chain beneath it, so without a
  // footprint the plan digest — and therefore every tile's cache key — changed on every stamp, and a
  // 20000x20000 canvas re-rendered for a 40x40 edit.
  //
  // The rect is derived from what `renderDepositStroke` and `renderSmudgeStroke` actually bound their
  // write loops by, not from a guess at what a brush "looks like":
  //
  //   baseR    = max(1, size/2 * (0.25 + 0.75*pressure))   <= max(1, size/2)
  //   r        = baseR * (1 + jitter*0.4)                  <= baseR * 1.4
  //   centre   = stamp +- jitter * baseR * 0.25            <= baseR * 0.25
  //   the loop = centre +- (r + 2)
  //
  // so nothing is touched further than `baseR * 1.65 + 2` from a stamp centre, and every stamp centre
  // lies on the resampled path (plus its mirror image). One pixel of slack on top, because being
  // generous costs a recomputation and being tight by one costs a stale tile forever.
  bounds: (params) => strokeBounds(params as unknown as StrokeParams),
  // THE WINDOW MATTERS HERE, and it is the reason `OperatorRunContext` exists at all. A stroke's points
  // and its mirror axis are in DOCUMENT pixels; the surface handed to `run` may be a 64x64 tile whose
  // top-left corner is at (256, 512). Translating the stroke into the window's frame is the whole of
  // what is needed — everything downstream is already in surface coordinates.
  run(input: Surface2D, params: Record<string, unknown>, context): Surface2D {
    const sel = asSelection(params.selection);
    const painted = paintStroke(input, params as unknown as StrokeParams, context);
    return sel ? strokeWithin(input, painted, sel, context) : painted;
  },
};

function paintStroke(input: Surface2D, stroke: StrokeParams, context: { origin: { x: number; y: number }; scale: number }): Surface2D {
  const { x, y } = context.origin;
  if (x === 0 && y === 0 && context.scale === 1) return renderStroke(input, stroke);
  const k = context.scale;
  return renderStroke(input, {
    ...stroke,
    points: stroke.points.map((p) => ({ ...p, x: (p.x - x) * k, y: (p.y - y) * k })),
    brush: { ...stroke.brush, size: stroke.brush.size * k },
    mirror: stroke.mirror
      ? { ...stroke.mirror, center: (stroke.mirror.center - (stroke.mirror.axis === "x" ? x : y)) * k }
      : stroke.mirror,
  });
}

/**
 * The document-space rect a stroke can write into. Exported so a UI can mark exactly that region dirty
 * without re-deriving the brush's geometry — one answer, one place.
 *
 * A stroke with no points writes nothing, which is an ordinary state (a tap that never moved is
 * committed as a single point, but an empty chain is what a freshly created node holds).
 */
export function strokeBounds(stroke: StrokeParams): PixelRect {
  const points = stroke.points ?? [];
  if (points.length === 0) return EMPTY_RECT;
  const size = stroke.brush?.size ?? 1;
  // `baseR` at FULL pressure, because pressure only ever shrinks it.
  const pad = Math.max(1, size / 2) * 1.65 + 3;

  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of points) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  let rect: PixelRect = {
    x0: Math.floor(x0 - pad),
    y0: Math.floor(y0 - pad),
    x1: Math.ceil(x1 + pad),
    y1: Math.ceil(y1 + pad),
  };

  // Symmetry doubles the stamp set at evaluate time rather than baking it into `points`, so the
  // footprint has to be doubled here too — a mirrored stroke that only declared its own half would
  // leave the reflected half stale, which is the kind of defect that looks like a deliberate effect.
  const m = stroke.mirror;
  if (m) {
    const c2 = 2 * m.center;
    const reflected: PixelRect =
      m.axis === "x"
        ? { x0: Math.floor(c2 - rect.x1), y0: rect.y0, x1: Math.ceil(c2 - rect.x0), y1: rect.y1 }
        : { x0: rect.x0, y0: Math.floor(c2 - rect.y1), x1: rect.x1, y1: Math.ceil(c2 - rect.y0) };
    rect = unionRect(rect, reflected);
  }
  return rect;
}

/** Paint's operator catalog: the photo's (the core operators, adjustments and filters), the brush stroke, and the
 *  bucket, gradient, move and selection (`./chain-ops`). */
export function paintOperators(): OperatorRegistry {
  const registry = photoOperators();
  registry.defineOperator({
    id: PAINT_STROKE_OPERATOR,
    summary: "Paint one brush stroke onto its backdrop.",
    params: { brush: "object", points: "object", color: "object", mirror: "object", selection: "object" },
    intrinsicallyDeterministic: true,
  });
  registry.register(strokeCpu);
  return registerFxOperator(registerChainOperators(registry));
}
