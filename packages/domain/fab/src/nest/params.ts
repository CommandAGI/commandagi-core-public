/**
 * PER-PATH BEAM PARAMETERS — the cascade, and the addressing that makes it possible.
 *
 * A real laser job is not one operation. A single part is routinely an outer profile that is CUT, a
 * fold line that is SCORED, an interior window that is cut but must go first, and a logo that is
 * ENGRAVED at some DPI — four different beam settings on one outline, and every laser front end in
 * existence (LightBurn, RDWorks, Glowforge) expresses that the same way: the artwork carries a colour
 * or a layer, and a table maps colour to operation and parameters.
 *
 * So that is the model here, with one addition. Four scopes, most specific wins:
 *
 *   1. **The document** — a material, a thickness and a machine. Everything else is derived from those
 *      by `./materials`, so the common case is that a person picks "6 mm plywood, 40 W" and never types
 *      a feed rate at all.
 *   2. **The layer** — keyed by whatever the artwork carried (an SVG stroke colour, a group id). This is
 *      the one people actually use, because it is set in the drawing tool where the geometry is.
 *   3. **The part** — this bracket engraves darker than the rest.
 *   4. **The path** — this one line inside this one part.
 *
 * Anything a scope does not say, it inherits. A patch is PARTIAL on purpose: overriding a layer's power
 * must not silently reset its feed to a default, which is what a full-object override at every level
 * would do, and is the reason a cascade beats a flat "settings per path" map.
 *
 * ## Why a mark is not a hole
 *
 * The document model had `outline` and `holes`, and a score line is neither. A hole is a void: material
 * is removed, so another part may be nested INSIDE it — that is the single biggest material saving the
 * nester offers. A score line removes nothing. Nesting a part inside a fold line would place two parts
 * on top of each other, and the fact that it "fits" is an artefact of the mark having been mistaken for
 * a void.
 *
 * So marks are a third list, they never reach the nester's hole set, and {@link isNestableVoid} is the
 * one place that distinction is decided.
 */
import {
  LASER_OPERATIONS,
  beamFor,
  type BeamSettings,
  type LaserMachine,
  type LaserOperation,
} from "./materials.js";

/**
 * Which path inside a part, as a stable string.
 *
 * Strings rather than indices into a tuple because they survive a round trip through JSON, a diff and a
 * person reading the file — `"hole:2"` says what it is where `[1, 2]` does not. `outline` is the profile
 * that frees the part; `hole:<n>` is an interior void; `mark:<n>` is geometry that is drawn on the part
 * and never cut through.
 */
export type PathAddress = "outline" | `hole:${number}` | `mark:${number}`;

export function holeAddress(index: number): PathAddress {
  return `hole:${index}`;
}
export function markAddress(index: number): PathAddress {
  return `mark:${index}`;
}

/**
 * Does this path remove material the nester may place another part into?
 *
 * Only a hole. See the header — this is the whole reason marks are a separate list, and putting the
 * decision in one named function is what keeps some future caller from re-deriving it as
 * `address !== "outline"`.
 */
export function isNestableVoid(address: PathAddress): boolean {
  return address.startsWith("hole:");
}

/**
 * A PARTIAL override. Every field optional — see the header on why a full object at every level would
 * be a worse design rather than a simpler one.
 */
export interface BeamPatch {
  operation?: LaserOperation;
  feedMmMin?: number;
  powerPct?: number;
  passes?: number;
  /**
   * Scan resolution for an engrave, dots per inch. Meaningless for a cut or a score, which follow a
   * path rather than scanning one — carried here anyway so a layer can say "engrave at 500" in one
   * place, and reported as ignored rather than silently dropped when the operation is not an engrave.
   */
  dpi?: number;
  /** Human label, so a layer reads as "Cut through" rather than as a hex colour. */
  label?: string;
}

/** What the document knows about the job as a whole. */
export interface JobStock {
  materialId: string;
  thicknessMm: number;
  machine: LaserMachine;
}

/** The parameter tables a nest carries, outside the geometry. */
export interface BeamOverrides {
  /** Keyed by the layer the artwork carried — an SVG stroke colour (`#ff0000`) or a group id. */
  layers?: Record<string, BeamPatch>;
  /** Keyed by part id. */
  parts?: Record<string, BeamPatch>;
  /** Keyed by `<partId>/<PathAddress>`. */
  paths?: Record<string, BeamPatch>;
}

export function pathKey(partId: string, address: PathAddress): string {
  return `${partId}/${address}`;
}

/**
 * What a path defaults to before anybody overrides anything.
 *
 * The outline is what frees the part, so it cuts. A hole is a void, so it cuts. A mark exists to be
 * seen and not cut through, so it scores — and a mark that was defaulted to `cut` would sever a fold
 * line, which is a part in two pieces rather than a part that folds.
 */
export function defaultOperation(address: PathAddress): LaserOperation {
  return address.startsWith("mark:") ? "score" : "cut";
}

export interface ResolvedBeam {
  settings: BeamSettings;
  /** Which scope supplied each field — what a UI shows to explain where a number came from. */
  from: Record<keyof Omit<BeamPatch, "label">, "stock" | "layer" | "part" | "path">;
  /** Engrave scan resolution, dots per inch. Only present for an engrave. */
  dpi?: number;
  label?: string;
  notes: string[];
}

/** The default engrave resolution when nothing names one. 254 DPI is exactly 0.1 mm per line, which is
 *  a round number in the units this whole engine works in rather than a round number in inches. */
export const DEFAULT_ENGRAVE_DPI = 254;

/**
 * Resolve one path's beam settings through the cascade.
 *
 * The stock-derived answer is computed for whichever operation finally wins, not for the default one —
 * a layer that says `operation: "engrave"` must get engrave energy, and computing the cut recipe first
 * and then relabelling it would give a decorative pass enough power to sever the part.
 */
export function resolveBeam(
  stock: JobStock,
  overrides: BeamOverrides,
  partId: string,
  address: PathAddress,
  layer?: string,
): ResolvedBeam {
  const layerPatch = (layer && overrides.layers?.[layer]) || {};
  const partPatch = overrides.parts?.[partId] || {};
  const pathPatch = overrides.paths?.[pathKey(partId, address)] || {};

  // Operation first and separately: everything else is derived FROM it. See the doc comment.
  const operation =
    pathPatch.operation ?? partPatch.operation ?? layerPatch.operation ?? defaultOperation(address);

  const advice = beamFor(stock.materialId, stock.thicknessMm, operation, stock.machine);
  const notes = [...advice.notes];

  const pick = <K extends "feedMmMin" | "powerPct" | "passes">(
    key: K,
  ): [number, "stock" | "layer" | "part" | "path"] => {
    if (pathPatch[key] !== undefined) return [pathPatch[key]!, "path"];
    if (partPatch[key] !== undefined) return [partPatch[key]!, "part"];
    if (layerPatch[key] !== undefined) return [layerPatch[key]!, "layer"];
    return [advice.settings[key], "stock"];
  };
  const [feedMmMin, feedFrom] = pick("feedMmMin");
  const [powerPct, powerFrom] = pick("powerPct");
  const [passes, passesFrom] = pick("passes");

  const dpiPatch = pathPatch.dpi ?? partPatch.dpi ?? layerPatch.dpi;
  const dpiFrom =
    pathPatch.dpi !== undefined
      ? "path"
      : partPatch.dpi !== undefined
        ? "part"
        : layerPatch.dpi !== undefined
          ? "layer"
          : "stock";
  if (dpiPatch !== undefined && operation !== "engrave") {
    // Not dropped in silence: somebody set a DPI on a layer and it will not be used, and the reason
    // (this path cuts, it does not scan) is worth one sentence.
    notes.push(
      `a scan resolution of ${dpiPatch} DPI was set on this path but it ${operation}s, which follows the path rather than scanning it — the resolution is ignored.`,
    );
  }

  const operationFrom =
    pathPatch.operation !== undefined
      ? "path"
      : partPatch.operation !== undefined
        ? "part"
        : layerPatch.operation !== undefined
          ? "layer"
          : "stock";

  return {
    settings: { ...advice.settings, operation, feedMmMin, powerPct, passes },
    from: {
      operation: operationFrom,
      feedMmMin: feedFrom,
      powerPct: powerFrom,
      passes: passesFrom,
      dpi: dpiFrom,
    },
    dpi: operation === "engrave" ? (dpiPatch ?? DEFAULT_ENGRAVE_DPI) : undefined,
    label: pathPatch.label ?? partPatch.label ?? layerPatch.label,
    notes,
  };
}

/** Bounds a patch must be inside before it reaches a machine. Absent fields are not checked — that is
 *  what makes it a patch. */
export function validateBeamPatch(patch: BeamPatch): { field: string; detail: string }[] {
  const errors: { field: string; detail: string }[] = [];
  const range = (field: "feedMmMin" | "powerPct" | "passes" | "dpi", lo: number, hi: number) => {
    const v = patch[field];
    if (v === undefined) return;
    if (!Number.isFinite(v)) {
      errors.push({ field, detail: "must be a number" });
      return;
    }
    if (v < lo || v > hi)
      errors.push({ field, detail: `must be between ${lo} and ${hi}, got ${v}` });
  };
  range("feedMmMin", 1, 60000);
  range("powerPct", 0, 100);
  range("passes", 1, 20);
  range("dpi", 25, 2540);
  if (
    patch.passes !== undefined &&
    Number.isFinite(patch.passes) &&
    !Number.isInteger(patch.passes)
  ) {
    errors.push({ field: "passes", detail: "must be a whole number of passes" });
  }
  if (patch.operation !== undefined && !LASER_OPERATIONS.includes(patch.operation)) {
    errors.push({
      field: "operation",
      detail: `must be one of ${LASER_OPERATIONS.join(", ")}`,
    });
  }
  return errors;
}
