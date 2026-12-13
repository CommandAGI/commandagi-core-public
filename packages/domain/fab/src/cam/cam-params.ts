/**
 * MACHINING PARAMETERS — the numbers the workspace is for, checked BEFORE the STEP is on the wire, and
 * the join that puts {@link evaluateCut} next to the fields it is about.
 *
 * `deployments/platform/cloudflare/api-worker/src/cam-params.ts` is the AUTHORITY. It runs on the Worker, it is what actually refuses a
 * bad request, and nothing here can weaken it: every call still round-trips, and a `400` carrying
 * `{ error: "bad_cam_params", problems: [{field, detail}] }` is surfaced per field exactly as the server
 * phrased it (see {@link camProblemsFrom}).
 *
 * This module is the SAME rules evaluated in the browser, for the same reason the printer's
 * `slice-params.ts` mirrors its Worker: the request body is a solid model. Somebody typing a plunge rate
 * should be told at the keystroke and not after a multi-megabyte upload.
 *
 * ## What is NOT duplicated, and why that matters
 *
 * The recommendation itself is not a copy of anything. `evaluateCut` lives in `./feeds` — this package,
 * one implementation — and the Worker imports the very same function
 * (`import { evaluateCut } from "@commandagi/app-cnc/feeds"` at the top of `deployments/platform/cloudflare/api-worker/src/cam-params.ts`).
 * So the numbers on screen and the numbers the server folds into the request come from one engine and
 * cannot drift. What IS mirrored is the thin layer around it: the bounds table, and the ratio at which a
 * stated feed is far enough from the recommendation to be worth saying something about. Both are stated
 * with their derivation below, and `cam-params.test.ts` asserts the relation at its exact boundaries.
 *
 * ## Every disagreement is reported and NONE of them is refused
 *
 * A shop that has dialled in a feed for its own machine knows more than a table does. So a stated number
 * always wins, and the workspace says where it and the recommendation part company — because the
 * alternative is a G-code file that looks fine and a spindle that stalls in the first pass. The one
 * exception is not a disagreement at all but a representable impossibility: a plunge rate above the
 * cutting feed drives a cutter's dead centre into solid stock, every value is in range, and a bounds
 * check alone passes it.
 */
import { evaluateCut, stockMaterial, type CutResult } from "./feeds";
import type { CamMachine, CamStock } from "./doc";

/** What a caller may override on top of a CAM profile, per operation. All optional; absent means the
 *  profile decides, and the profile is a machine bundle validated against real hardware. */
export interface CamParams {
  /** Cutter diameter, mm. */
  toolDiameterMm?: number;
  /** Number of cutting edges. Never sent to FreeCAD — it is what turns a chip load into a feed. */
  flutes?: number;
  /** Cutting feed rate, mm/min. */
  feedMmPerMin?: number;
  /** Plunge rate, mm/min. */
  plungeMmPerMin?: number;
  /** Spindle speed, rpm. */
  spindleRpm?: number;
  /** Depth per pass, mm. */
  stepdownMm?: number;
  /** Radial engagement as a fraction of the tool diameter, 0-1. */
  stepoverFrac?: number;
  /** Clearance height above the stock, mm. */
  safeZMm?: number;
  /** Peck depth for drilling, mm. Absent means a straight plunge. */
  peckMm?: number;
}

export type CamNumberField = keyof CamParams;

/** The machine fields validated alongside them — document-level, but the same bounds table and the same
 *  per-field report, so a bad ceiling is shown under the ceiling rather than as a mystery 400. */
export type CamMachineField = "maxSpindleRpm" | "maxFeedMmPerMin" | "spindlePowerKw";

/**
 * Absolute limits — the envelope of any 3-axis machine, not of a good cut. Inside these the caller is
 * allowed to be wrong; outside them the request describes no machine.
 *
 * The SAME numbers as `BOUNDS` in `deployments/platform/cloudflare/api-worker/src/cam-params.ts`, and `cam-params.test.ts` pins the pairs
 * that carry a physical claim rather than asserting the table against itself.
 */
export const CAM_BOUNDS: Record<CamNumberField | CamMachineField, readonly [number, number]> = {
  toolDiameterMm: [0.1, 50],
  flutes: [1, 12],
  feedMmPerMin: [1, 20000],
  plungeMmPerMin: [1, 10000],
  spindleRpm: [100, 80000],
  stepdownMm: [0.01, 50],
  stepoverFrac: [0.01, 1],
  safeZMm: [0.1, 200],
  peckMm: [0.05, 50],
  maxSpindleRpm: [100, 80000],
  maxFeedMmPerMin: [1, 20000],
  spindlePowerKw: [0.05, 50],
};

/** Fields that must be whole numbers — you cannot have two and a half cutting edges. */
export const CAM_INTEGER_FIELDS: readonly (CamNumberField | CamMachineField)[] = ["flutes"];

/**
 * A stated feed or speed this far from the recommendation is worth saying something about.
 *
 * Two, matching `FEED_DISAGREEMENT` on the Worker. Not a tuning knob: at twice the recommended feed each
 * tooth takes twice the bite it was sized for, and at half of it the chip is thin enough that the edge
 * starts rubbing — which is the failure `evaluateCut`'s own header is about, and the one that does not
 * announce itself.
 */
export const DISAGREEMENT_RATIO = 2;

/**
 * A problem with one field, either derived here or reported by the Worker.
 *
 * `code` carries the local ones (translated under the field); `detail` carries the server's own sentence
 * verbatim (untranslated, because it is the authority's words and paraphrasing an authority is how two
 * systems come to disagree in public).
 */
export type CamProblem =
  | { field: string; code: "not-a-number" }
  | { field: string; code: "out-of-range"; min: number; max: number; got: number }
  | { field: string; code: "not-an-integer" }
  | { field: string; code: "plunge-over-feed"; plunge: number; feed: number }
  | { field: string; code: "from-server"; detail: string };

function checkRange(
  out: CamProblem[],
  field: CamNumberField | CamMachineField,
  value: number | undefined | null,
): void {
  if (value === undefined || value === null) return;
  if (!Number.isFinite(value)) {
    out.push({ field, code: "not-a-number" });
    return;
  }
  const [min, max] = CAM_BOUNDS[field];
  if (value < min || value > max) out.push({ field, code: "out-of-range", min, max, got: value });
}

/**
 * Every problem with ONE operation's parameters, not the first — a person correcting them one at a time
 * would round-trip the solid for each fix, and the problems interact.
 */
export function validateCamParams(p: CamParams): CamProblem[] {
  const out: CamProblem[] = [];
  for (const field of Object.keys(CAM_BOUNDS) as CamNumberField[]) {
    if (field in p) checkRange(out, field, p[field]);
  }
  for (const field of CAM_INTEGER_FIELDS) {
    const v = (p as Record<string, number | undefined>)[field];
    if (v !== undefined && Number.isFinite(v) && !Number.isInteger(v))
      out.push({ field, code: "not-an-integer" });
  }
  // The relation, and the reason a bounds check alone is not enough. Skipped when anything else is
  // already wrong, so a half-typed number does not produce two contradictory sentences under one field.
  if (
    out.length === 0 &&
    p.plungeMmPerMin !== undefined &&
    p.feedMmPerMin !== undefined &&
    p.plungeMmPerMin > p.feedMmPerMin
  ) {
    out.push({
      field: "plungeMmPerMin",
      code: "plunge-over-feed",
      plunge: p.plungeMmPerMin,
      feed: p.feedMmPerMin,
    });
  }
  return out;
}

/** The machine's own ceilings, checked against the same table. Separate because they are document-level
 *  facts and a bad one is wrong for every operation at once. */
export function validateCamMachine(m: CamMachine): CamProblem[] {
  const out: CamProblem[] = [];
  checkRange(out, "maxSpindleRpm", m.maxSpindleRpm);
  checkRange(out, "maxFeedMmPerMin", m.maxFeedMmPerMin);
  checkRange(out, "spindlePowerKw", m.spindlePowerKw);
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// The feeds engine, where the numbers are
// ─────────────────────────────────────────────────────────────────────────────

/** Where a stated number and the recommendation part company. Never fatal — see the header. */
export type CamDisagreement =
  | { field: "spindleRpm"; code: "rpm-differs"; stated: number; recommended: number }
  | { field: "feedMmPerMin"; code: "feed-too-fast"; stated: number; recommended: number }
  | { field: "feedMmPerMin"; code: "feed-too-slow"; stated: number; recommended: number };

export interface CamAdvice {
  /** What the feeds engine said, when a material and a tool diameter made it answerable. */
  recommendation: CutResult | null;
  /** Why it is not answerable, when it is not. A stated absence, never an empty panel. */
  blocked: "no-material" | "no-tool-diameter" | "engine-refused" | null;
  /** The engine's own refusal, when it refused. Its words: it names the input to change. */
  refusal: string | null;
  /** Disagreements between what was stated and what was recommended. */
  disagreements: CamDisagreement[];
}

/**
 * Run the feeds engine for one operation, and say where the operator's numbers and its numbers differ.
 *
 * A no-op without a material and a tool diameter — both are needed before there is anything to compute,
 * and inventing either would produce a confident recommendation for a cut nobody described. The same
 * condition the Worker's `adviseCam` applies, for the same reason.
 */
export function adviseCut(p: CamParams, stock: CamStock, machine: CamMachine): CamAdvice {
  const empty: CamAdvice = {
    recommendation: null,
    blocked: null,
    refusal: null,
    disagreements: [],
  };
  const material = stockMaterial(stock.materialId);
  if (!material) return { ...empty, blocked: "no-material" };
  if (p.toolDiameterMm === undefined || !Number.isFinite(p.toolDiameterMm))
    return { ...empty, blocked: "no-tool-diameter" };

  let recommendation: CutResult;
  try {
    recommendation = evaluateCut({
      tool: { diameterMm: p.toolDiameterMm, flutes: p.flutes ?? 2 },
      materialId: material.id,
      // The depth and width this cut will actually take, so the power and removal-rate numbers describe
      // THIS job rather than a nominal one. The same two fallbacks the Worker applies, so the panel and
      // the request cannot describe two different cuts.
      depthOfCutMm: p.stepdownMm ?? p.toolDiameterMm / 2,
      widthOfCutMm:
        p.stepoverFrac !== undefined ? p.stepoverFrac * p.toolDiameterMm : p.toolDiameterMm,
      limits: {
        maxSpindleRpm: machine.maxSpindleRpm ?? undefined,
        maxFeedMmPerMin: machine.maxFeedMmPerMin ?? undefined,
        spindlePowerKw: machine.spindlePowerKw ?? undefined,
      },
    });
  } catch (err) {
    // The engine refuses inputs that describe no cut, and its refusal names the input to change. That
    // is information, not a reason to guess.
    return {
      ...empty,
      blocked: "engine-refused",
      refusal: err instanceof Error ? err.message : String(err),
    };
  }

  const disagreements: CamDisagreement[] = [];
  if (
    p.spindleRpm !== undefined &&
    Number.isFinite(p.spindleRpm) &&
    recommendation.spindleRpm > 0
  ) {
    const ratio = p.spindleRpm / recommendation.spindleRpm;
    if (ratio > DISAGREEMENT_RATIO || ratio < 1 / DISAGREEMENT_RATIO)
      disagreements.push({
        field: "spindleRpm",
        code: "rpm-differs",
        stated: p.spindleRpm,
        recommended: recommendation.spindleRpm,
      });
  }
  if (
    p.feedMmPerMin !== undefined &&
    Number.isFinite(p.feedMmPerMin) &&
    recommendation.feedMmPerMin > 0
  ) {
    const ratio = p.feedMmPerMin / recommendation.feedMmPerMin;
    if (ratio > DISAGREEMENT_RATIO)
      disagreements.push({
        field: "feedMmPerMin",
        code: "feed-too-fast",
        stated: p.feedMmPerMin,
        recommended: recommendation.feedMmPerMin,
      });
    else if (ratio < 1 / DISAGREEMENT_RATIO)
      disagreements.push({
        field: "feedMmPerMin",
        code: "feed-too-slow",
        stated: p.feedMmPerMin,
        recommended: recommendation.feedMmPerMin,
      });
  }
  return { recommendation, blocked: null, refusal: null, disagreements };
}

// ─────────────────────────────────────────────────────────────────────────────
// The controller
// ─────────────────────────────────────────────────────────────────────────────

/**
 * THE POST-PROCESSORS `/fab/cam` WILL EMIT FOR — the one CAM parameter that is not a number, and the one
 * that describes the MACHINE rather than the cut.
 *
 * A post-processor is the dialect of G-code a controller understands. It used to be `CAM_POST` in the
 * cam-eval Lambda's environment, read once at module load, so the dialect the whole service could emit
 * was fixed at deploy time and a user on a GRBL router and a user on a LinuxCNC mill could not both be
 * served. It is a first-class choice now, and a workspace that offered no way to say it would be putting
 * the weld back.
 *
 * ## This is a THIRD copy, and that is stated rather than hidden
 *
 * The list lives in `deployments/platform/cloudflare/api-worker/src/cam-params.ts` (which validates it and is the authority) and in
 * `deployments/workloads/functions/cam-eval/profiles.py` (which resolves it), and `cam-params.test.ts` on the Worker already
 * fails when those two drift. This copy exists because a `packages/applets/*` cannot import `deployments/platform/cloudflare/api-worker` —
 * the same wall `slice-params.ts` hit — and the honest fix is the opposite direction: the Worker ALREADY
 * imports `evaluateCut` from this package, so this list belongs here and `deployments/platform/cloudflare/api-worker` should import it.
 * That is a one-line change on a file this workspace was not permitted to touch, and it is written down
 * in `docs/records/questions/` rather than left to be rediscovered.
 *
 * The mitigation is structural, not hopeful: the Worker refuses an unknown post BY NAME and returns the
 * whole accepted list in `{field: "post", detail: …}`, which this workspace renders under the post field
 * verbatim. So a drift in either direction is loud, arrives at the control that is wrong, and names the
 * correct answer — rather than silently emitting a program in a dialect the machine will not run.
 *
 * The LABELS stay English (.old/docs/product/I18N.md §1c): they are controller and product names, and a
 * translated "Mach3 / Mach4" is a controller nobody can find in their own firmware.
 */
export const CAM_POSTS: readonly { id: string; label: string }[] = [
  { id: "grbl", label: "GRBL (Shapeoko, X-Carve, 3018, most hobby routers)" },
  { id: "refactored_grbl", label: "GRBL — refactored post (same controller, newer generator)" },
  { id: "linuxcnc", label: "LinuxCNC / EMC2" },
  { id: "refactored_linuxcnc", label: "LinuxCNC — refactored post" },
  { id: "mach3_mach4", label: "Mach3 / Mach4" },
  { id: "refactored_mach3_mach4", label: "Mach3 / Mach4 — refactored post" },
  { id: "centroid", label: "Centroid" },
  { id: "refactored_centroid", label: "Centroid — refactored post" },
  { id: "fanuc", label: "Fanuc" },
  { id: "heidenhain", label: "Heidenhain" },
  { id: "philips", label: "Philips" },
  { id: "dynapath", label: "Dynapath" },
  { id: "uccnc", label: "UCCNC" },
  { id: "estlcam", label: "Estlcam" },
  { id: "opensbp", label: "ShopBot (OpenSBP)" },
  { id: "nccad", label: "nccad" },
  { id: "comparams", label: "ComParams" },
  { id: "fablin", label: "Fablin" },
  { id: "KineticNCBeamicon2", label: "KinetiC-NC / Beamicon2" },
  { id: "marlin", label: "Marlin (3-axis firmware, CNC mode)" },
  { id: "smoothie", label: "Smoothieware" },
  { id: "rrf", label: "RepRapFirmware" },
  { id: "jtech", label: "J Tech Photonics laser (GRBL, M3/M5 beam control)" },
  { id: "fangling", label: "Fangling plasma" },
  { id: "wedm", label: "Wire EDM" },
  { id: "rml", label: "Roland RML-1" },
  { id: "dxf", label: "DXF (toolpath as 2D geometry, not a controller)" },
  { id: "generic", label: "Generic / starting point for a custom post" },
];

// ─────────────────────────────────────────────────────────────────────────────
// The wire
// ─────────────────────────────────────────────────────────────────────────────

/** The query-string names `/fab/cam` reads, paired with the field each one carries. */
const QUERY_NAMES: Record<CamNumberField, string> = {
  toolDiameterMm: "toolDiameter",
  flutes: "flutes",
  feedMmPerMin: "feed",
  plungeMmPerMin: "plunge",
  spindleRpm: "rpm",
  stepdownMm: "stepdown",
  stepoverFrac: "stepover",
  safeZMm: "safeZ",
  peckMm: "peck",
};

export interface CamRequest {
  op: string;
  profile: string;
  params: CamParams;
  stock: CamStock;
  machine: CamMachine;
}

/**
 * Build the `/fab/cam` request path for one operation.
 *
 * An ABSENT parameter is omitted, never sent as a default: the Worker's contract is that a parameter it
 * does not receive is taken from the validated machine bundle, and filling one in here would silently
 * override a setting somebody measured on real hardware. `0` is not absent either — the test is
 * `undefined`, not falsiness.
 *
 * `material` and the three machine ceilings ARE always sent when known, and they are the whole point:
 * they are what let `adviseCam` fill in a spindle speed and a feed for a caller who did not state them,
 * and what make the answer one this machine can actually run. `post` names the CONTROLLER, is stated
 * because a document always names one, and is refused by name on the far side if this build knows an id
 * the service does not.
 */
export function camRequestPath(req: CamRequest): string {
  const q = new URLSearchParams();
  q.set("op", req.op);
  q.set("profile", req.profile);
  q.set("post", req.machine.post);
  for (const key of Object.keys(QUERY_NAMES) as CamNumberField[]) {
    const v = req.params[key];
    if (v === undefined) continue;
    q.set(QUERY_NAMES[key], String(v));
  }
  q.set("material", req.stock.materialId);
  if (req.machine.maxSpindleRpm !== null) q.set("maxRpm", String(req.machine.maxSpindleRpm));
  if (req.machine.maxFeedMmPerMin !== null) q.set("maxFeed", String(req.machine.maxFeedMmPerMin));
  if (req.machine.spindlePowerKw !== null) q.set("spindleKw", String(req.machine.spindlePowerKw));
  // The service's program is held to the travel on the far side (`holdTravel`); absent is not stated.
  if (req.machine.travelMm) q.set("travel", req.machine.travelMm.join(","));
  return `/platform/v1/fab/cam?${q.toString()}`;
}

/** Map a `/fab/cam` 400 body into field problems. Returns null when the body is not one — a different
 *  failure must not be re-labelled as a parameter mistake. */
export function camProblemsFrom(body: unknown): CamProblem[] | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { error?: unknown; problems?: unknown };
  if (b.error !== "bad_cam_params" || !Array.isArray(b.problems)) return null;
  const out: CamProblem[] = [];
  for (const raw of b.problems) {
    if (!raw || typeof raw !== "object") continue;
    const p = raw as { field?: unknown; detail?: unknown };
    if (typeof p.field !== "string" || typeof p.detail !== "string") continue;
    out.push({ field: p.field, code: "from-server", detail: p.detail });
  }
  return out.length ? out : null;
}

/** The problems attached to one field, for rendering under its input. */
export function problemsFor(problems: readonly CamProblem[], field: string): CamProblem[] {
  return problems.filter((p) => p.field === field);
}

/**
 * What one `/fab/cam` call answered — narrowed to what the workspace shows.
 *
 * `unvalidated` is `boolean | undefined` on the wire and the workspace treats an ABSENT one as TRUE.
 * That is deliberate and it is the safe direction: the flag means "these toolpaths have never been
 * confirmed against a real part", it defaults to true on the service, and a response shape that lost it
 * must not read as a claim that somebody checked.
 */
export interface CamOk {
  status: "ok";
  gcode: string;
  lines: number;
  unvalidated?: boolean;
  machining?: Record<string, number | string | undefined>;
  notes?: string[];
  recommendation?: CutResult;
  post?: string;
}

/** True unless the response explicitly said false. See {@link CamOk}. */
export function isUnvalidated(body: { unvalidated?: boolean }): boolean {
  return body.unvalidated !== false;
}
