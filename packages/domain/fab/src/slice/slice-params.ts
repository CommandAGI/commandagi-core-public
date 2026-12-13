/**
 * SLICING PARAMETERS — the numbers the workspace is for, checked BEFORE the STL is on the wire.
 *
 * `deployments/platform/cloudflare/api-worker/src/slice-params.ts` is the AUTHORITY. It runs on the Worker, it is what actually refuses a
 * bad request, and nothing here can weaken it: every call still round-trips, and a `400` carrying
 * `{ error: "bad_slice_params", problems: [{field, detail}] }` is surfaced per field exactly as the
 * server phrased it (see {@link sliceProblemsFrom}).
 *
 * This module is the SAME rules, evaluated in the browser, and it exists for one reason: the request
 * body is a multi-megabyte mesh. A person nudging layer height from 0.2 to 0.5 on a 0.4 mm nozzle
 * should be told at the keystroke, not after uploading 14 MB and waiting for a Lambda to decline it.
 * The relation is also the one place a slicer is silently dangerous — PrusaSlicer will happily emit a
 * program for a layer taller than the orifice, the machine will run it, and the part delaminates hours
 * later with nothing having said no.
 *
 * ## Two copies of a rule, and why that is acceptable here
 *
 * It is a duplicate, and duplicates drift. The alternative — one shared package both sides import —
 * would be better and is not available: the api Worker owns its guard, and a package cannot reach into
 * `deployments/platform/cloudflare/api-worker`. So the mitigation is structural rather than hopeful:
 *
 *   - the SERVER remains authoritative, always; this never gates the request, it only annotates it, and
 *     the workspace sends anything the server would accept;
 *   - the numbers below are the physics, stated with their derivation, so a reader can check them
 *     against the same reasoning rather than against the other file;
 *   - `slice-params.test.ts` asserts the RELATION at its exact boundaries (0.25 and 0.8 of the nozzle),
 *     so a drift in either direction fails a test rather than reaching a printer.
 *
 * ## Problems are CODES here, not sentences
 *
 * The Worker returns English prose, because it has no locale. This returns a code plus the numbers, so
 * the workspace can render the same fact in four languages under the field it belongs to. Both shapes
 * end up in the same list — see {@link SliceProblem}.
 */

/** What a caller may override on top of a profile. All optional; absent means "whatever the profile
 *  says", which is a validated machine bundle and not a default worth overriding blindly. */
export interface SliceParams {
  /** Layer height, mm. */
  layerHeightMm?: number;
  /** Infill density, percent 0-100. 0 is a hollow part; 100 is solid. */
  infillPct?: number;
  /** Hot-end temperature, °C. */
  nozzleTempC?: number;
  /** Bed temperature, °C. 0 means an unheated bed, which is a real configuration. */
  bedTempC?: number;
  /** Number of vertical shells. This, not infill, is what makes a part stiff. */
  perimeters?: number;
  /** Solid layers on the top and bottom surfaces. */
  solidLayers?: number;
  /** Generate support material. */
  supports?: boolean;
  /** Generate a brim for bed adhesion. */
  brim?: boolean;
  /** Print speed, mm/s. */
  speedMmPerSec?: number;
  /** Nozzle diameter, mm — the machine fact the layer-height relation is measured against. */
  nozzleDiameterMm?: number;
}

/** The numeric fields, in the order the workspace shows them. */
export type SliceNumberField =
  | "layerHeightMm"
  | "infillPct"
  | "nozzleTempC"
  | "bedTempC"
  | "perimeters"
  | "solidLayers"
  | "speedMmPerSec"
  | "nozzleDiameterMm";

/** Absolute limits — the envelope of any FDM machine, not of a good print. Inside these the caller is
 *  allowed to be wrong; outside them the request describes no machine. */
export const SLICE_BOUNDS: Record<SliceNumberField, readonly [number, number]> = {
  layerHeightMm: [0.02, 2],
  infillPct: [0, 100],
  nozzleTempC: [150, 500],
  bedTempC: [0, 200],
  perimeters: [1, 20],
  solidLayers: [0, 50],
  speedMmPerSec: [1, 1000],
  nozzleDiameterMm: [0.1, 2],
};

/** Fields that must be whole numbers — you cannot print 2.5 shells. */
export const SLICE_INTEGER_FIELDS: readonly SliceNumberField[] = ["perimeters", "solidLayers"];

/** A layer taller than this fraction of the nozzle cannot be pressed into the layer below it. */
export const MAX_LAYER_OF_NOZZLE = 0.8;
/** Below this fraction the extruder fights its own back-pressure and under-extrudes. */
export const MIN_LAYER_OF_NOZZLE = 0.25;

/**
 * A problem with one field, either derived here or reported by the Worker.
 *
 * `code` carries the local ones (translated under the field); `detail` carries the server's own
 * sentence verbatim (untranslated, because it is the authority's words and paraphrasing an authority is
 * how two systems come to disagree in public).
 */
export type SliceProblem =
  | { field: string; code: "not-a-number" }
  | { field: string; code: "out-of-range"; min: number; max: number; got: number }
  | { field: string; code: "not-an-integer" }
  | { field: string; code: "layer-too-thick"; layerMm: number; nozzleMm: number; fraction: number }
  | { field: string; code: "layer-too-thin"; layerMm: number; nozzleMm: number; fraction: number }
  | { field: string; code: "from-server"; detail: string };

function checkRange(out: SliceProblem[], field: SliceNumberField, value: number | undefined): void {
  if (value === undefined) return;
  if (!Number.isFinite(value)) {
    out.push({ field, code: "not-a-number" });
    return;
  }
  const [min, max] = SLICE_BOUNDS[field];
  if (value < min || value > max) out.push({ field, code: "out-of-range", min, max, got: value });
}

/**
 * Every problem, not the first — because a person correcting one at a time would round-trip the mesh
 * for each fix, and because the problems interact: a layer height wrong for the nozzle you named is a
 * different conversation from one wrong for any nozzle.
 */
export function validateSliceParams(p: SliceParams): SliceProblem[] {
  const out: SliceProblem[] = [];
  for (const field of Object.keys(SLICE_BOUNDS) as SliceNumberField[])
    checkRange(out, field, p[field]);
  for (const field of SLICE_INTEGER_FIELDS) {
    const v = p[field];
    if (v !== undefined && Number.isFinite(v) && !Number.isInteger(v))
      out.push({ field, code: "not-an-integer" });
  }

  // The relation, and the only check that needs two fields. Skipped entirely when the nozzle was not
  // named: an unchecked relation is better than one checked against a nozzle diameter we invented.
  // Also skipped when anything else is already wrong, so a half-typed number does not produce two
  // contradictory sentences under one field.
  const nozzle = p.nozzleDiameterMm;
  const layer = p.layerHeightMm;
  if (nozzle !== undefined && layer !== undefined && out.length === 0) {
    if (layer > nozzle * MAX_LAYER_OF_NOZZLE)
      out.push({
        field: "layerHeightMm",
        code: "layer-too-thick",
        layerMm: layer,
        nozzleMm: nozzle,
        fraction: MAX_LAYER_OF_NOZZLE,
      });
    else if (layer < nozzle * MIN_LAYER_OF_NOZZLE)
      out.push({
        field: "layerHeightMm",
        code: "layer-too-thin",
        layerMm: layer,
        nozzleMm: nozzle,
        fraction: MIN_LAYER_OF_NOZZLE,
      });
  }
  return out;
}

/** The query-string names `/fab/slice` reads, paired with the field each one carries. */
const QUERY_NAMES: Record<keyof SliceParams, string> = {
  layerHeightMm: "layerHeight",
  infillPct: "infill",
  nozzleTempC: "nozzleTemp",
  bedTempC: "bedTemp",
  perimeters: "perimeters",
  solidLayers: "solidLayers",
  speedMmPerSec: "speed",
  nozzleDiameterMm: "nozzleDiameter",
  supports: "supports",
  brim: "brim",
};

/**
 * Build the `/fab/slice` request path for a profile plus overrides.
 *
 * An ABSENT parameter is omitted, never sent as a default — the Worker's contract is that a parameter
 * it does not receive is taken from the validated machine bundle, and filling one in here would
 * silently override a setting somebody measured on real hardware. `false` is NOT absent (`supports=0`
 * is a real instruction) and neither is `0` (`bedTemp=0` is an unheated bed), so the test is
 * `undefined`, not falsiness.
 */
export function sliceRequestPath(profile: string, params: SliceParams, printer?: SlicePrinter | null): string {
  const q = new URLSearchParams();
  q.set("profile", profile);
  for (const key of Object.keys(QUERY_NAMES) as (keyof SliceParams)[]) {
    const v = params[key];
    if (v === undefined) continue;
    q.set(QUERY_NAMES[key], typeof v === "boolean" ? (v ? "1" : "0") : String(v));
  }
  if (printer) q.set("printer", JSON.stringify(printer));
  return `/platform/v1/fab/slice?${q.toString()}`;
}

/**
 * The printer a slice is made for: what the slicer kernel takes as `printer` (its name, build volume, nozzle and slicer
 * bundles), the twin of the local host's `slicerPrinter` (packages/runtime/local-host/slicer.mjs).
 */
export interface SlicePrinter {
  name: string;
  technology?: "sla";
  build_mm?: number[];
  nozzle_mm?: number;
  slicer_bundles: string[];
}

/** A device definition (as it declares itself) → its printer. Throws why it is not one. */
export function slicePrinterOf(definition: { name?: unknown; process?: unknown }, ref = "the device"): SlicePrinter {
  const print = (definition.process as { print?: Record<string, unknown> } | undefined)?.print;
  if (!print || typeof print !== "object") throw new Error(`${ref} declares no print process (process.print in its definition)`);
  const bundles = print.slicer_bundles;
  if (!Array.isArray(bundles) || !bundles.length) throw new Error(`${ref} names no slicer bundle (process.print.slicer_bundles)`);
  const name = typeof definition.name === "string" ? definition.name : ref;
  const build = Array.isArray(print.build_mm) ? (print.build_mm as number[]) : undefined;
  if (print.technology === "sla") return { name, technology: "sla", ...(build ? { build_mm: build } : {}), slicer_bundles: bundles as string[] };
  return { name, ...(build ? { build_mm: build } : {}), ...(typeof print.nozzle_mm === "number" ? { nozzle_mm: print.nozzle_mm } : {}), slicer_bundles: bundles as string[] };
}

/** Map a `/fab/slice` 400 body into field problems. Returns null when the body is not one — a
 *  different failure must not be re-labelled as a parameter mistake. */
export function sliceProblemsFrom(body: unknown): SliceProblem[] | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { error?: unknown; problems?: unknown };
  if (b.error !== "bad_slice_params" || !Array.isArray(b.problems)) return null;
  const out: SliceProblem[] = [];
  for (const raw of b.problems) {
    if (!raw || typeof raw !== "object") continue;
    const p = raw as { field?: unknown; detail?: unknown };
    if (typeof p.field !== "string" || typeof p.detail !== "string") continue;
    out.push({ field: p.field, code: "from-server", detail: p.detail });
  }
  return out.length ? out : null;
}

/** The problems attached to one field, for rendering under its input. */
export function problemsFor(problems: readonly SliceProblem[], field: string): SliceProblem[] {
  return problems.filter((p) => p.field === field);
}
