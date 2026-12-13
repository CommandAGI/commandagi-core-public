/**
 * THE NEST DOCUMENT — what a nest in code (`.nest.tsx`) declares, and what the laser's design surface edits.
 *
 * ## Why a nesting layout is its own document
 *
 * A nest is not a drawing and it is not a toolpath. It is the *question* — these outlines, this stock,
 * this beam — plus the answer a nester computed from it. The parts came from somewhere else (an SVG a
 * CAD tool exported), and the G-code goes somewhere else (a machine), and neither of those files can
 * hold what is actually being authored here: how many of each part, which rotations the material
 * permits, how wide the beam is, how much of the sheet edge the clamps eat.
 *
 * Reusing `gcode` for this was never an option — a toolpath is the OUTPUT, and a document you cannot
 * edit back into its inputs is a dead end. Reusing `3d` would have made a flat parts pile into a solid
 * model. So this document kind exists. A nest carries numbers — a few hundred coordinate pairs, five machine
 * parameters and a sheet size — so a person or an agent reads and writes its code without a library.
 *
 * ## The result is NOT stored
 *
 * {@link NestDoc} holds inputs only. The placements are recomputed from them by
 * `@commandagi/app-lasers/nest`, because a stored layout and a stored kerf that disagree is a file
 * that cuts parts the wrong size and looks fine on screen. Deriving costs milliseconds; the other way
 * costs material.
 *
 * ## Neither is the KERF, and that is the same rule one level down
 *
 * The document holds no kerf and no hand-typed beam numbers. It holds {@link NestDoc.stock} — a material,
 * a thickness and a machine — and everything the beam does is derived from those by `./materials`. A stored kerf that disagrees with
 * the stored material is precisely the failure the paragraph above is about: it nests wrong, it looks
 * right, and the parts come off the bed the wrong size. `./materials` can compute the kerf from the
 * three facts a person actually knows, so the file holds those three facts.
 *
 * {@link NestDocOptions.kerfOverrideMm} is still there, because an operator who has measured their own
 * machine's slot knows better than any model. It overrides the NUMBER and never the refusal: see
 * {@link docKerfMm}.
 *
 * ## Marks are a third list
 *
 * A part is an outline, some holes and some MARKS — score lines, fold lines, engraved logos. A hole is
 * removed material, so the nester may place another part inside it. A mark removes nothing. Putting the
 * two in one list is how a part ends up nested into a fold line: it "fits", the layout looks tighter,
 * and two parts are cut on top of each other. So `marks` is its own field, the projection into the
 * solver goes through {@link nestableVoids}, and the decision itself lives in exactly one place —
 * `isNestableVoid` in `./params`, never re-derived here as `address !== "outline"`.
 */
import { beamFor, laserMaterial, nestKerfFor, type LaserMachine } from "./materials";
import type { NestOptions, NestPart, NestReserved, NestResult, NestSheet, Polygon } from "./nest";
import { nest } from "./nest";
import {
  holeAddress,
  isNestableVoid,
  markAddress,
  resolveBeam,
  validateBeamPatch,
  type BeamOverrides,
  type BeamPatch,
  type JobStock,
  type PathAddress,
  type ResolvedBeam,
  DEFAULT_ENGRAVE_DPI,
} from "./params";
import {
  DITHERS,
  MAX_DPI,
  MIN_DPI,
  planRaster,
  rasterSection,
  resampleGray,
  type Dither,
  type GrayImage,
  type RasterPlan,
  type ScanParams,
} from "./raster";

/** How this part's geometry got here — carried so the parts list can say, and never used to re-read it. */
export interface NestPartSource {
  /** The file name it was imported from, exactly as the Drive spelled it. */
  file: string;
  /** The unit the importer had to assume, when the source did not declare one. See `./svg`. */
  assumedUnit?: "mm" | "px96";
}

/**
 * One part in the document. A superset of {@link NestPart}: the engine needs `id`/`outline`/`holes`/
 * `quantity`/`rotations`, and the document adds what a PERSON needs — a name to recognise it by, where
 * it came from, the marks drawn on it and the layer its paths were drawn on.
 */
export interface NestDocPart {
  id: string;
  /** What the parts list calls it. User-editable; `id` is what the engine and the placements speak. */
  label: string;
  outline: Polygon;
  /**
   * Interior boundaries that are CUT OUT. Removed material, so the nester may place another part inside
   * one — which is exactly why {@link marks} is a different field and not an entry here.
   */
  holes?: Polygon[];
  /**
   * Geometry drawn ON the part and never cut through: score lines, fold lines, engraved outlines.
   *
   * Typed as {@link Polygon} because that is what a list of points is called in this engine, but a mark
   * is NOT a closed region and nothing may treat it as one — it has no interior, no area and no inside
   * to nest into. Two points is a legal mark (a straight score line); an outline still needs three.
   */
  marks?: Polygon[];
  quantity: number;
  /**
   * Rotations this part may be placed at, in degrees. **Absent means "the document's default"** — it is
   * not the same as `[0,90,180,270]` written out, because the default is a setting the operator changes
   * for the whole sheet and a per-part list is a claim about THIS part's material grain.
   */
  rotations?: readonly number[];
  /**
   * The layer this part's OUTLINE was drawn on — an SVG stroke colour (`#ff0000`) or a group id, as the
   * drawing tool spelled it. The key {@link BeamOverrides.layers} is looked up by, and the default for
   * every path in the part that does not name its own.
   */
  layer?: string;
  /**
   * Per-path layer, for the paths whose layer DIFFERS from {@link layer} — a part whose outline is red
   * and whose fold line is blue, which is how every laser front end has expressed "cut this, score
   * that" for twenty years. Only the differences are stored: the same fact spelled twice is the thing
   * that goes stale.
   */
  pathLayers?: Partial<Record<PathAddress, string>>;
  source?: NestPartSource;
}

/** The nesting solver's settings, as the document stores them. */
export interface NestDocOptions {
  /** Grid pitch, mm. See {@link NestOptions.resolutionMm}. */
  resolutionMm: number;
  /** Additional clear gap between neighbours, on top of the kerf. */
  spacingMm: number;
  /** Rotation vocabulary for parts that name none. */
  rotations: readonly number[];
  /** Stop after this many sheets; anything still unplaced is reported. */
  maxSheets: number;
  /**
   * A measured kerf, overriding the one {@link docKerfMm} derives from the stock.
   *
   * **Absent is the normal case** and is not the same as zero: absent means "ask the material", and a
   * stored 0 means "this beam removes no width", which is never true of a cut. An operator who has
   * measured their own machine's slot knows better than the model and may say so here — but this
   * overrides a NUMBER, never a refusal. See {@link docKerfMm}.
   */
  kerfOverrideMm?: number;
}

/**
 * An image burned onto the stock, line by line (`./raster`): a logo on a sign, a photo on a board. It sits on the
 * FIRST sheet, in sheet mm, and the nester leaves its rectangle free, so no part is cut out of it.
 *
 * Power and feed are derived from the stock, as every other beam number is, unless the file says otherwise: an
 * absent `powerPct` means "the material's engrave power", not zero.
 */
export interface NestDocEngrave {
  id: string;
  /** The image file: a ref from the nest's folder (`logo.png`). Pixels are not code; the file holds none. */
  src: string;
  /** The lower-left corner on the sheet, mm. */
  xMm: number;
  yMm: number;
  /** The size on the sheet, mm. The image fills it; the editor keeps the image's aspect when it sets one. */
  widthMm: number;
  heightMm: number;
  /** Scan resolution: dots per inch along a line and lines per inch. */
  dpi: number;
  /** Tone as power (`none`), or as dots (`ordered`, `floyd-steinberg`): see `./raster` § dither. */
  dither: Dither;
  /** Power of the darkest pixel, %. Absent: the stock's engrave power. */
  powerPct?: number;
  /** The lasing threshold, % (the lightest pixel that still burns). Absent: 0. */
  minPowerPct?: number;
  /** Feed while burning, mm/min. Absent: the stock's engrave feed. */
  feedMmMin?: number;
  /** Repeat the whole raster. Absent: 1. */
  passes?: number;
}

export interface NestDoc {
  sheet: Required<NestSheet>;
  options: NestDocOptions;
  /**
   * What is on the bed: a material, a thickness and the machine. THE source of every beam parameter —
   * `./materials` derives feeds, powers, pass counts and the kerf from these three facts, and
   * {@link overrides} adjusts the result rather than replacing it.
   */
  stock: JobStock;
  /** The layer / part / path parameter tables. See `./params` for the cascade they feed. */
  overrides: BeamOverrides;
  parts: NestDocPart[];
  /** Images burned on the first sheet. See {@link NestDocEngrave}. Absent: none. */
  engraves?: NestDocEngrave[];
  /**
   * Rapid clearance height, mm — how far the head lifts to travel between cuts.
   *
   * It sits HERE rather than in `stock.machine` or in a {@link BeamPatch} for a reason. It is a fact about the GANTRY, not about the beam: no
   * per-path override of it would mean anything (a score and a cut travel at the same height), so it
   * has no business in the cascade. And `LaserMachine` in `./materials` holds exactly what the beam
   * model READS — power, spot, feed envelope, duty — so a clearance height nothing in that model
   * consults would turn a model input into a junk drawer. It is a property of the document's machine
   * setup, so it lives on the document, beside `stock`.
   */
  safeZMm: number;
}

/** Stock sizes a laser bed actually comes in — the presets the sheet control offers. */
export const SHEET_PRESETS: readonly { id: string; widthMm: number; heightMm: number }[] = [
  // Two desktop diode/CO2 beds, the two common hobby-CO2 beds, and the two sheet-goods sizes a
  // large-format cutter is fed from. Millimetres throughout: this whole engine is mm, and a preset that
  // silently meant inches is the kind of thing that is only discovered after the cut.
  { id: "a4", widthMm: 297, heightMm: 210 },
  { id: "a3", widthMm: 420, heightMm: 297 },
  { id: "k40", widthMm: 300, heightMm: 200 },
  { id: "co2-600x400", widthMm: 600, heightMm: 400 },
  { id: "co2-900x600", widthMm: 900, heightMm: 600 },
  { id: "ply-1220x610", widthMm: 1220, heightMm: 610 },
];

/** The document an empty nest starts as: real stock, a real machine, and no parts yet. */
export function emptyNestDoc(): NestDoc {
  return {
    sheet: { widthMm: 600, heightMm: 400, marginMm: 5 },
    options: {
      resolutionMm: 1,
      spacingMm: 1,
      rotations: [0, 90, 180, 270],
      maxSheets: 8,
    },
    // 3 mm plywood on a 40 W CO2 tube, which is the most common thing anyone points a laser at. Note
    // that no feed, power or kerf appears here: they are DERIVED from these three facts.
    stock: {
      materialId: "plywood",
      thicknessMm: 3,
      machine: { powerW: 40, spotMm: 0.1, maxFeedMmMin: 6000, minFeedMmMin: 200, maxDutyPct: 85 },
    },
    overrides: {},
    parts: [],
    safeZMm: 5,
  };
}

// ─── Reading ────────────────────────────────────────────────────────────────────────────────────────
//
// Hand-written and TOTAL, throwing on the first thing it cannot account for. There is no partial
// recovery and no defaulting-around-a-bad-value: a nest whose kerf failed to read would nest at
// kerf 0 and cut every part undersized, silently, which is exactly the failure mode this codebase
// treats as worse than a crash. The editor catches the throw and shows the message.

function fail(what: string): never {
  throw new Error(`nest: ${what}`);
}

function num(
  v: unknown,
  path: string,
  opts: { min?: number; gt?: number; max?: number } = {},
): number {
  if (typeof v !== "number" || !Number.isFinite(v)) fail(`${path} must be a finite number`);
  if (opts.gt !== undefined && v <= opts.gt) fail(`${path} must be greater than ${opts.gt}`);
  if (opts.min !== undefined && v < opts.min) fail(`${path} must be at least ${opts.min}`);
  if (opts.max !== undefined && v > opts.max) fail(`${path} must be at most ${opts.max}`);
  return v;
}

/** A list of points. `minPoints` is 3 for a region and 2 for a mark — see {@link NestDocPart.marks}. */
function points(v: unknown, path: string, minPoints: number): Polygon {
  if (!Array.isArray(v) || v.length < minPoints)
    fail(`${path} must have at least ${minPoints} points`);
  return v.map((pt, i) => {
    if (!Array.isArray(pt) || pt.length !== 2) fail(`${path}[${i}] must be [x, y]`);
    return [num(pt[0], `${path}[${i}][0]`), num(pt[1], `${path}[${i}][1]`)] as const;
  });
}

/** A closed region — an outline or a hole. Two points enclose nothing, so two points is not a region. */
function polygon(v: unknown, path: string): Polygon {
  return points(v, path, 3);
}

function rotations(v: unknown, path: string): readonly number[] {
  if (!Array.isArray(v) || v.length === 0) fail(`${path} must be a non-empty array of degrees`);
  return v.map((d, i) => num(d, `${path}[${i}]`));
}

/** The shape {@link PathAddress} takes on the wire. Kept next to the parser, checked by the tests. */
const PATH_ADDRESS_RE = /^(?:outline|hole:\d+|mark:\d+)$/;

function beamPatch(v: unknown, path: string): BeamPatch {
  if (typeof v !== "object" || v === null || Array.isArray(v)) fail(`${path} must be an object`);
  const po = v as Record<string, unknown>;
  const patch: BeamPatch = {};
  // Copied field by field rather than spread: a spread would carry an unknown key straight into the
  // machine's parameters, and `validateBeamPatch` only checks the fields it knows about.
  if (po.operation !== undefined) {
    if (typeof po.operation !== "string") fail(`${path}.operation must be a string`);
    patch.operation = po.operation as BeamPatch["operation"];
  }
  for (const key of ["feedMmMin", "powerPct", "passes", "dpi"] as const) {
    if (po[key] === undefined) continue;
    if (typeof po[key] !== "number") fail(`${path}.${key} must be a number`);
    patch[key] = po[key] as number;
  }
  if (po.label !== undefined) {
    if (typeof po.label !== "string") fail(`${path}.label must be a string`);
    patch.label = po.label;
  }
  // The bounds live in `./params` with the cascade that applies them, not restated here. A patch that
  // is out of range is refused for the same reason a bad kerf is: it reaches a machine otherwise.
  const errors = validateBeamPatch(patch);
  if (errors.length) fail(`${path}.${errors[0]!.field} ${errors[0]!.detail}`);
  return patch;
}

function patchTable(v: unknown, path: string, key: (k: string) => void): Record<string, BeamPatch> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) fail(`${path} must be an object`);
  const out: Record<string, BeamPatch> = {};
  for (const [k, patch] of Object.entries(v as Record<string, unknown>)) {
    if (!k) fail(`${path} has an empty key`);
    key(k);
    out[k] = beamPatch(patch, `${path}["${k}"]`);
  }
  return out;
}

function pathLayerTable(v: unknown, path: string): Partial<Record<PathAddress, string>> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) fail(`${path} must be an object`);
  const out: Partial<Record<PathAddress, string>> = {};
  for (const [k, layer] of Object.entries(v as Record<string, unknown>)) {
    if (!PATH_ADDRESS_RE.test(k))
      fail(`${path} key "${k}" must be "outline", "hole:<n>" or "mark:<n>"`);
    if (typeof layer !== "string" || !layer) fail(`${path}["${k}"] must be a non-empty string`);
    out[k as PathAddress] = layer;
  }
  return out;
}

function overrideTables(v: unknown): BeamOverrides {
  // Absent means "no overrides", which is unambiguous — unlike an absent kerf, which would have meant
  // "a beam that removes no width". Absent is allowed; a non-object is not.
  if (v === undefined) return {};
  if (typeof v !== "object" || v === null || Array.isArray(v)) fail("overrides must be an object");
  const o = v as Record<string, unknown>;
  const out: BeamOverrides = {};
  if (o.layers !== undefined) out.layers = patchTable(o.layers, "overrides.layers", () => {});
  if (o.parts !== undefined) out.parts = patchTable(o.parts, "overrides.parts", () => {});
  if (o.paths !== undefined) {
    out.paths = patchTable(o.paths, "overrides.paths", (k) => {
      // `<partId>/<address>`. Part ids carry no slash (see `uniquePartId`), so the last one splits it.
      const slash = k.lastIndexOf("/");
      const address = slash < 0 ? "" : k.slice(slash + 1);
      if (slash <= 0 || !PATH_ADDRESS_RE.test(address))
        fail(
          `overrides.paths key "${k}" must be "<partId>/outline", "<partId>/hole:<n>" or "<partId>/mark:<n>"`,
        );
    });
  }
  // A key naming a part that is no longer in the document is STALE, not malformed, and is left alone:
  // deleting a part must not make the file unopenable, and the cascade simply never looks it up.
  return out;
}

function jobStock(v: unknown): JobStock {
  if (typeof v !== "object" || v === null || Array.isArray(v)) fail("stock is missing");
  const o = v as Record<string, unknown>;
  if (typeof o.materialId !== "string" || !o.materialId)
    fail("stock.materialId must be a non-empty string");
  // An unknown id is a TYPO, and every beam parameter in the document is derived from it — there is
  // nothing to fall back to. A known-but-hazardous material parses fine on purpose: the refusal belongs
  // on the path to the machine (`docKerfMm`, `resolveDocBeam`), where it carries the safety sentence,
  // and not on the path to opening the file, where it would stop the person changing the material.
  if (!laserMaterial(o.materialId))
    fail(`stock.materialId "${o.materialId}" is not a material this build knows`);
  const m = o.machine;
  if (typeof m !== "object" || m === null || Array.isArray(m)) fail("stock.machine is missing");
  const mo = m as Record<string, unknown>;
  const machine: LaserMachine = { powerW: num(mo.powerW, "stock.machine.powerW", { gt: 0 }) };
  if (mo.spotMm !== undefined) machine.spotMm = num(mo.spotMm, "stock.machine.spotMm", { gt: 0 });
  if (mo.maxFeedMmMin !== undefined)
    machine.maxFeedMmMin = num(mo.maxFeedMmMin, "stock.machine.maxFeedMmMin", { gt: 0 });
  if (mo.minFeedMmMin !== undefined)
    machine.minFeedMmMin = num(mo.minFeedMmMin, "stock.machine.minFeedMmMin", { gt: 0 });
  if (mo.maxDutyPct !== undefined)
    machine.maxDutyPct = num(mo.maxDutyPct, "stock.machine.maxDutyPct", { gt: 0, max: 100 });
  return {
    materialId: o.materialId,
    thicknessMm: num(o.thicknessMm, "stock.thicknessMm", { gt: 0 }),
    machine,
  };
}

/**
 * Read a nest document from what its code declares (plain data). Throws with a path-shaped message on anything it
 * cannot account for, so a nest in code says no more and no less than this model holds.
 */
export function readNestDoc(raw: unknown): NestDoc {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) fail("root must be an object");
  const o = raw as Record<string, unknown>;

  const s = o.sheet;
  if (typeof s !== "object" || s === null) fail("sheet is missing");
  const sheetObj = s as Record<string, unknown>;
  const sheet = {
    widthMm: num(sheetObj.widthMm, "sheet.widthMm", { gt: 0 }),
    heightMm: num(sheetObj.heightMm, "sheet.heightMm", { gt: 0 }),
    marginMm: num(sheetObj.marginMm ?? 0, "sheet.marginMm", { min: 0 }),
  };

  const op = o.options;
  if (typeof op !== "object" || op === null) fail("options is missing");
  const opObj = op as Record<string, unknown>;
  const options: NestDocOptions = {
    resolutionMm: num(opObj.resolutionMm, "options.resolutionMm", { gt: 0 }),
    spacingMm: num(opObj.spacingMm ?? 0, "options.spacingMm", { min: 0 }),
    rotations: rotations(opObj.rotations ?? [0, 90, 180, 270], "options.rotations"),
    maxSheets: num(opObj.maxSheets ?? 8, "options.maxSheets", { gt: 0 }),
  };
  // Absent, not zero — see `NestDocOptions.kerfOverrideMm`. A stored 0 is a claim that this beam
  // removes no width, which is a claim, so it is allowed and kept; it is simply not the default.
  if (opObj.kerfOverrideMm !== undefined)
    options.kerfOverrideMm = num(opObj.kerfOverrideMm, "options.kerfOverrideMm", { min: 0 });
  // A kerf stated as fact would disagree with the stock it is derived from.
  if (opObj.kerfMm !== undefined)
    fail("options.kerfMm is not read — the kerf is derived from `stock`; use options.kerfOverrideMm to override the number");

  const stock = jobStock(o.stock);
  const overrides = overrideTables(o.overrides);
  const safeZMm = num(o.safeZMm, "safeZMm", { min: 0 });

  if (!Array.isArray(o.parts)) fail("parts must be an array");
  const seen = new Set<string>();
  const parts: NestDocPart[] = o.parts.map((p, i) => {
    if (typeof p !== "object" || p === null) fail(`parts[${i}] must be an object`);
    const po = p as Record<string, unknown>;
    if (typeof po.id !== "string" || !po.id) fail(`parts[${i}].id must be a non-empty string`);
    // Duplicate ids are not a cosmetic problem: `NestResult.placements` and `unplaced` are keyed by
    // `partId`, so two parts sharing one id makes every report about them ambiguous.
    if (seen.has(po.id)) fail(`parts[${i}].id "${po.id}" is used twice`);
    seen.add(po.id);
    const src = po.source;
    const layer = po.layer;
    if (layer !== undefined && (typeof layer !== "string" || !layer))
      fail(`parts[${i}].layer must be a non-empty string`);
    return {
      id: po.id,
      label: typeof po.label === "string" && po.label ? po.label : po.id,
      outline: polygon(po.outline, `parts[${i}].outline`),
      ...(Array.isArray(po.holes) && po.holes.length
        ? { holes: po.holes.map((h, j) => [...polygon(h, `parts[${i}].holes[${j}]`)]) }
        : {}),
      // Two points is a mark; see `NestDocPart.marks`. A cut region still needs three, which is why
      // this is a different call and not the same one with a looser bound.
      ...(Array.isArray(po.marks) && po.marks.length
        ? { marks: po.marks.map((m, j) => [...points(m, `parts[${i}].marks[${j}]`, 2)]) }
        : {}),
      quantity: Math.round(num(po.quantity ?? 1, `parts[${i}].quantity`, { min: 1 })),
      ...(po.rotations === undefined
        ? {}
        : { rotations: rotations(po.rotations, `parts[${i}].rotations`) }),
      ...(layer === undefined ? {} : { layer: layer as string }),
      ...(po.pathLayers === undefined
        ? {}
        : { pathLayers: pathLayerTable(po.pathLayers, `parts[${i}].pathLayers`) }),
      ...(typeof src === "object" && src !== null
        ? {
            source: {
              file: String((src as Record<string, unknown>).file ?? ""),
              ...((src as Record<string, unknown>).assumedUnit === "px96"
                ? { assumedUnit: "px96" as const }
                : {}),
            },
          }
        : {}),
    };
  });

  // A `pathLayers` key naming a path the part does not have is not stale — the paths it addresses are
  // in the same object — so it is malformed, and it would silently colour nothing.
  parts.forEach((p, i) => {
    for (const address of Object.keys(p.pathLayers ?? {}) as PathAddress[]) {
      const [kind, index] = address.split(":");
      if (kind === "outline") continue;
      const have = (kind === "hole" ? p.holes : p.marks)?.length ?? 0;
      if (Number(index) >= have)
        fail(
          `parts[${i}].pathLayers names "${address}" but the part has ${have} ${kind === "hole" ? "holes" : "marks"}`,
        );
    }
  });

  if (o.engraves !== undefined && !Array.isArray(o.engraves)) fail("engraves must be an array");
  const engraves = ((o.engraves as unknown[] | undefined) ?? []).map((e, i) => engrave(e, `engraves[${i}]`));
  for (const e of engraves) {
    // One namespace: a part and an engrave are both nodes of the nest's code, named by their id.
    if (seen.has(e.id)) fail(`engrave id "${e.id}" is used twice`);
    seen.add(e.id);
  }

  return { sheet, options, stock, overrides, parts, ...(engraves.length ? { engraves } : {}), safeZMm };
}

function engrave(v: unknown, path: string): NestDocEngrave {
  if (typeof v !== "object" || v === null || Array.isArray(v)) fail(`${path} must be an object`);
  const o = v as Record<string, unknown>;
  const known = ["id", "src", "xMm", "yMm", "widthMm", "heightMm", "dpi", "dither", "powerPct", "minPowerPct", "feedMmMin", "passes"];
  for (const k of Object.keys(o)) if (!known.includes(k)) fail(`${path}.${k} is not read (an engrave has ${known.join(", ")})`);
  if (typeof o.id !== "string" || !o.id) fail(`${path}.id must be a non-empty string`);
  if (typeof o.src !== "string" || !o.src) fail(`${path}.src must name the image file`);
  const dither = o.dither ?? "none";
  if (!DITHERS.includes(dither as Dither)) fail(`${path}.dither must be one of ${DITHERS.join(", ")}`);
  const out: NestDocEngrave = {
    id: o.id,
    src: o.src,
    xMm: num(o.xMm, `${path}.xMm`, { min: 0 }),
    yMm: num(o.yMm, `${path}.yMm`, { min: 0 }),
    widthMm: num(o.widthMm, `${path}.widthMm`, { gt: 0 }),
    heightMm: num(o.heightMm, `${path}.heightMm`, { gt: 0 }),
    dpi: num(o.dpi ?? DEFAULT_ENGRAVE_DPI, `${path}.dpi`, { min: MIN_DPI, max: MAX_DPI }),
    dither: dither as Dither,
  };
  if (o.powerPct !== undefined) out.powerPct = num(o.powerPct, `${path}.powerPct`, { gt: 0, max: 100 });
  if (o.minPowerPct !== undefined) out.minPowerPct = num(o.minPowerPct, `${path}.minPowerPct`, { min: 0, max: 100 });
  if (o.feedMmMin !== undefined) out.feedMmMin = num(o.feedMmMin, `${path}.feedMmMin`, { gt: 0 });
  if (o.passes !== undefined) out.passes = Math.round(num(o.passes, `${path}.passes`, { min: 1 }));
  return out;
}

// ─── Paths, and which of them are voids ─────────────────────────────────────────────────────────────

/** One addressable path of a part: the address the cascade is keyed by, and the geometry it names. */
export interface NestDocPath {
  address: PathAddress;
  polygon: Polygon;
}

/**
 * Every path of a part, in the order the addresses number them.
 *
 * The single enumeration of "what is there to cut, score or engrave on this part" — the parameter
 * cascade, the emitter and the canvas all want it, and three loops that each rebuild `hole:${i}` from
 * an array index is three chances to disagree about what `hole:2` means.
 */
export function partPaths(part: NestDocPart): NestDocPath[] {
  return [
    { address: "outline" as PathAddress, polygon: part.outline },
    ...(part.holes ?? []).map((polygon, i) => ({ address: holeAddress(i), polygon })),
    ...(part.marks ?? []).map((polygon, i) => ({ address: markAddress(i), polygon })),
  ];
}

/**
 * The paths of this part that the NESTER may treat as removed material.
 *
 * The filter is `isNestableVoid` from `./params` and nothing else. Writing the test inline — as
 * `part.holes ?? []`, which is the same answer today — is how a mark reaches the hole set the first
 * time somebody makes marks share the holes array for a UI's convenience, and a part nested into a
 * fold line is two parts cut on top of each other.
 */
export function nestableVoids(part: NestDocPart): Polygon[] {
  return partPaths(part)
    .filter((p) => isNestableVoid(p.address))
    .map((p) => p.polygon);
}

// ─── Running the nester ─────────────────────────────────────────────────────────────────────────────

/** The document's parts as the engine wants them — the projection that keeps `label`/`source`/`marks`
 *  out of the solver, which has no business knowing what a part is called or what is drawn on it. */
export function docToNestParts(doc: NestDoc): NestPart[] {
  return doc.parts.map((p) => {
    const holes = nestableVoids(p);
    return {
      id: p.id,
      outline: p.outline,
      ...(holes.length ? { holes } : {}),
      quantity: p.quantity,
      ...(p.rotations ? { rotations: p.rotations } : {}),
    };
  });
}

/**
 * The kerf this job nests at, mm.
 *
 * Derived from the stock unless the operator measured their own. The derivation runs FIRST and
 * unconditionally, which is the whole design of this function: `nestKerfFor` is what refuses a
 * hazardous material, and a hand-typed kerf must override a NUMBER and never a safety refusal. Ordering
 * it the other way would let `kerfOverrideMm: 0.2` nest a sheet of PVC.
 */
export function docKerfMm(doc: NestDoc): number {
  const derived = nestKerfFor(doc.stock.materialId, doc.stock.thicknessMm, doc.stock.machine);
  return doc.options.kerfOverrideMm ?? derived;
}

/** Nest this document. The one call the editor makes; every control on screen is an input to it. */
export function runNest(doc: NestDoc): NestResult {
  const options: NestOptions = {
    resolutionMm: doc.options.resolutionMm,
    spacingMm: doc.options.spacingMm,
    rotations: doc.options.rotations,
    maxSheets: doc.options.maxSheets,
    kerfMm: docKerfMm(doc),
    reserved: (doc.engraves ?? []).flatMap((engrave) =>
      Array.from({ length: doc.options.maxSheets ?? 8 }, (_, sheet) => engraveArea(engrave, sheet)),
    ),
  };
  return nest(docToNestParts(doc), doc.sheet, options);
}

// ─── Engraves ───────────────────────────────────────────────────────────────────────────────────────

/** The rectangle an engrave takes on each sheet. */
export function engraveArea(e: NestDocEngrave, sheet = 0): NestReserved {
  return { sheet, minX: e.xMm, minY: e.yMm, maxX: e.xMm + e.widthMm, maxY: e.yMm + e.heightMm };
}

/** The engrave's dots: its size on the sheet at its DPI, one image pixel per dot. */
export function engravePixels(e: NestDocEngrave): { widthPx: number; heightPx: number } {
  return {
    widthPx: Math.max(1, Math.round((e.widthMm / 25.4) * e.dpi)),
    heightPx: Math.max(1, Math.round((e.heightMm / 25.4) * e.dpi)),
  };
}

/**
 * The scan settings of one engrave on this stock. Throws `LaserMaterialRefused` for a hazardous material, as
 * every path to the machine does.
 */
export function engraveParams(doc: NestDoc, e: NestDocEngrave): ScanParams {
  const advice = beamFor(doc.stock.materialId, doc.stock.thicknessMm, "engrave", doc.stock.machine);
  const m = doc.stock.machine;
  return {
    dpi: e.dpi,
    widthMm: e.widthMm,
    heightMm: e.heightMm,
    originXMm: e.xMm,
    originYMm: e.yMm,
    minPowerPct: e.minPowerPct ?? 0,
    maxPowerPct: e.powerPct ?? advice.settings.powerPct,
    engraveFeedMmMin: e.feedMmMin ?? advice.settings.feedMmMin,
    travelMmMin: m.maxFeedMmMin ?? 6000,
    safeZMm: doc.safeZMm,
    ...(m.spotMm !== undefined ? { spotMm: m.spotMm } : {}),
    passes: e.passes ?? 1,
    dither: e.dither,
  };
}

/** What an engrave will do, with the image it burns: the image at the scan size, the plan and every warning. */
export interface EngravePlan {
  /** The image brought to the scan resolution — the dots the preview shows. */
  image: GrayImage;
  params: ScanParams;
  plan: RasterPlan;
  /** `./raster`'s warnings, and this document's: an engrave off the usable sheet, an image stretched. */
  warnings: string[];
}

export function planEngrave(doc: NestDoc, e: NestDocEngrave, source: GrayImage): EngravePlan {
  const { widthPx, heightPx } = engravePixels(e);
  const image = resampleGray(source, widthPx, heightPx);
  const params = engraveParams(doc, e);
  const plan = planRaster(image, params);
  const warnings = [...plan.warnings];
  const { widthMm: w, heightMm: h, marginMm: m } = doc.sheet;
  if (e.xMm < m || e.yMm < m || e.xMm + e.widthMm > w - m || e.yMm + e.heightMm > h - m)
    warnings.push(`${e.id} is not inside the sheet's usable area (${m} mm margin): the head may run into the clamps or off the stock.`);
  const sourceAspect = source.widthPx / source.heightPx;
  const boxAspect = e.widthMm / e.heightMm;
  if (Math.abs(sourceAspect / boxAspect - 1) > 0.01)
    warnings.push(`${e.src} is ${source.widthPx}x${source.heightPx} px, but ${e.id} is ${e.widthMm} x ${e.heightMm} mm: the image is stretched to fill it.`);
  return { image, params, plan, warnings };
}

/** One engrave as a section of a sheet's program (see `./raster` `rasterSection`). */
export function engraveSection(doc: NestDoc, e: NestDocEngrave, source: GrayImage): string[] {
  const { image, params } = planEngrave(doc, e, source);
  return rasterSection(image, params, `engrave ${e.id} (${e.src})`);
}

// ─── The parameter cascade, for one path of one part ────────────────────────────────────────────────

/** The layer key the cascade looks this path up by: its own if it has one, else the part's. */
export function pathLayer(part: NestDocPart, address: PathAddress): string | undefined {
  return part.pathLayers?.[address] ?? part.layer;
}

/**
 * Resolve one path's beam settings against this document.
 *
 * The document half of `resolveBeam`: it knows the stock, the override tables and which layer the part
 * carried, so no caller has to assemble those three from four places and get the layer lookup subtly
 * different. Throws for an unknown part id, and lets `LaserMaterialRefused` through unchanged — this is
 * a path to the machine, and that is where the refusal belongs.
 */
export function resolveDocBeam(doc: NestDoc, partId: string, address: PathAddress): ResolvedBeam {
  const part = doc.parts.find((p) => p.id === partId);
  if (!part) throw new Error(`nest: no part "${partId}"`);
  return resolveBeam(doc.stock, doc.overrides, partId, address, pathLayer(part, address));
}

/** Total instances asked for, across every part — the denominator the parts list reports against. */
export function totalQuantity(doc: NestDoc): number {
  return doc.parts.reduce((n, p) => n + p.quantity, 0);
}

/** Axis-aligned bounds of a part INCLUDING its holes (holes are interior, so this is the outline's). */
export function partBounds(part: NestDocPart): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of part.outline) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * A part id that is unique within `doc`, derived from `base`.
 *
 * Derived rather than random on purpose: a nest is code people diff, and `bracket-2` says
 * what `p_k3n9x1` does not. The suffix only appears on an actual collision.
 */
export function uniquePartId(doc: NestDoc, base: string): string {
  const slug = base.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "part";
  const taken = new Set(doc.parts.map((p) => p.id));
  if (!taken.has(slug)) return slug;
  for (let i = 2; ; i++) if (!taken.has(`${slug}-${i}`)) return `${slug}-${i}`;
}
