/**
 * AUTOPLACEMENT, RE-EXPRESSED: the optimiser's decision variables ARE the mate parameters.
 *
 * > Jacob: "we will also have an autoplacement algorithm which temporarily considers how to adjust
 * > the components within their already establishesd planes of reference (planar assembly
 * > constraint) for optimizing the objectives."
 *
 * The board's one placer is the layout placer (`lib/layout/place.ts`: net length by criticality,
 * courtyard overlap, off-board area, a soft anchor by conviction, the EMI field term; simulated
 * annealing, a legalizer, and never a result that costs more than its start). **None of that is
 * rewritten here.** What changes is what its `{x, y, rot}` MEAN.
 *
 * Before: a 2D footprint position on a board outline, living in a coordinate system parallel to the
 * 3D document, reconciled with the solid by whatever wrote both.
 *
 * Now: `x = mate.u`, `y = mate.v`, `rot = mate.rotationDeg` — the three parameters a PLANAR ASSEMBLY
 * CONSTRAINT leaves free, in the layer plane's own millimetres. `planarPlacement` puts a pad declared
 * at `(ax, ay)` at `(u + ax·cosθ − ay·sinθ, v + ax·sinθ + ay·cosθ)`, an ordinary CCW
 * rotate-then-translate in the plane's right-handed (u, v). The layout placer turns parts the way
 * KiCad does (`core/geometry.ts` `rotate`, counterclockwise on a Y-down screen), which in a
 * right-handed plane is the opposite sense, so {@link planarLayout} gives it `rot = −θ`, and the
 * write-back reads `θ = −rot`. That is the one adapter, and it is measured, not argued:
 * `planar-autoplace.convention.test.ts` compares the placer's own pad positions with the mate's closed
 * form on a plane that is not world XY, at θ = ±90° so a handedness flip is visible, and again on the
 * numbers an actual run writes back. Dropping either negation is KILLED by it.
 * {@link optimizePlanarPlacement} writes its result through `setPlanarMateParams` — the one door —
 * rather than onto `feature.placement`.
 *
 * That is what the acceptance bar means by "the optimizer's output is mate parameters", and it is
 * asserted the only way it can be: after an optimisation run, `unheldComponents(doc)` is EMPTY. An
 * optimiser that wrote placements would leave every component it moved in that list, and the next
 * rebuild would snap them all back.
 *
 * ── THE COURTYARD IS DERIVED, AND THE CLEARANCE IS NOT INVENTED ──────────────────────────────────
 *
 * `ComponentFootprint` declares pads and no courtyard. The optimiser's overlap term needs an extent,
 * so it is the pads' own bounding box grown by a clearance the CALLER states — a required parameter,
 * with no default, for the reason `layer-stack.ts` states about foil thickness: a plausible number
 * invented here would be believed. A footprint with no pads has no extent and is refused by name.
 *
 * ── AND THE BOX'S OFFSET FROM THE ORIGIN IS PART OF THE COURTYARD, NOT A ROUNDING ─────────────────
 *
 * `(u, v)` is the part's ORIGIN. The courtyard is the box its PADS occupy, and for anything that is
 * not symmetric about its origin those are different points — a two-pad land pattern at (0,0) and
 * (10,0) has its box centred 5 mm away, and every footprint `projectPcbToThreeD` produces carries
 * its pads in BOARD coordinates under an identity placement, so there the offset is the whole
 * position. This function once returned width and height only and DISCARDED that offset, and a
 * courtyard centred on `(x, y)` made parts overlap while the placer declared them clear and hang off
 * the board while it declared them inside. It is reported as {@link Courtyard.offsetMm}, kept as
 * {@link PlanarFootprint.courtyardOffset}, and becomes the placer's courtyard box. Both fixtures
 * here were symmetric 0805s (pads at −1 and +1), which is exactly why the spec's own mutation
 * ("the courtyard ignores the stated clearance") was killed while this went unseen.
 *
 * ── WHERE THE NETS COME FROM ─────────────────────────────────────────────────────────────────────
 *
 * The ratsnest term needs to know which pads are MEANT to be connected, and that is authored intent
 * — it lives in the schematic, not in the copper. Deriving it from `realisedNets` would be circular
 * and useless: before placement nothing is routed, every pad is its own net, and the term is
 * identically zero while looking like it worked. So the net assignment is an explicit INPUT, keyed
 * by pad id, and a pad the document does not carry is a dangling reference that is refused rather
 * than dropped. `model/ratsnest.ts`'s `ratsnestDiff` produces exactly this correspondence from a
 * circuit graph; a caller that has one passes it in.
 */

import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { documentPads, padId, type PadId } from "@commandagi/3d-core/terminals";
import {
  planarMateOf,
  planarMates,
  setPlanarMateParams,
  type PlanarMate,
} from "@commandagi/3d-core/planar-mate";
import type { Box } from "../lib/core/geometry";
import { DEFAULT_RULE, DEFAULT_WEIGHTS, type ConstraintModel, type NetKind, type NetRule } from "../lib/layout/constraints";
import type { LayoutPart } from "../lib/layout/geometry";
import { placeParts, type PlaceOptions, type PlaceResult } from "../lib/layout/place";

type Id = string;

export class PlanarAutoplaceError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "PlanarAutoplaceError";
  }
}

/** What the caller states about the problem. Nothing here has a default that invents a number. */
export interface PlanarAutoplaceOptions {
  /** The datum plane to optimise ON. Only components held on THIS plane take part. */
  plane: Id;
  /** The board outline, in the plane's own (u, v) millimetres. */
  board: Box;
  /**
   * Extra millimetres around a footprint's pad bounding box — the courtyard the overlap term keeps
   * apart. Required: a fab's minimum component-to-component clearance is a number a process states.
   */
  courtyardClearanceMm: number;
  /** Which net each pad is MEANT to be on. Pads the map omits contribute nothing to the ratsnest. */
  nets?: Readonly<Record<PadId, string>>;
  /** Per-net kind (noisy, sensitive …), criticality and current, by net NAME: what a `<netclass>` states. */
  netRules?: Readonly<Record<string, { kind?: NetKind; criticality?: number; current?: number }>>;
  /** Conviction per component, 0 = free, 1 = pinned. */
  intent?: Readonly<Record<Id, number>>;
  /** The placer's seed and effort. */
  placer?: Pick<PlaceOptions, "seed" | "movesPerPart">;
}

/**
 * IPC-7351B's NOMINAL (density level B) courtyard excess for a chip component: 0.25 mm per side.
 *
 * The standard states three: Most material / Level A = 0.5 mm, Nominal / Level B = 0.25 mm, Least /
 * Level C = 0.1 mm. A surface that has to offer autoplacement before the board states its own fab
 * class states THIS one and names it — `footprintCourtyard` refuses a missing clearance outright, and
 * a surface passing an unnamed 0 would silently let every part touch.
 */
export const IPC7351B_NOMINAL_COURTYARD_EXCESS_MM = 0.25;

/** One component's courtyard, in the plane's own millimetres. */
export interface Courtyard {
  widthMm: number;
  heightMm: number;
  /**
   * The box CENTRE relative to the part's origin, in the part's own frame, before rotation.
   *
   * `[0, 0]` means the origin IS the courtyard centre — true of a symmetric chip part and false of
   * every connector, SOT-23, QFN with a thermal pad, and of every footprint the KiCad projection
   * produces. See the module header.
   */
  offsetMm: [number, number];
}

/**
 * A footprint's courtyard: the bounding box of its pads (each grown by its own declared `size`),
 * plus the caller's clearance on every side.
 *
 * `FootprintPad.size` is optional, and a pad with none contributes only its centre — which is the
 * honest reading, not a guess at a land pattern.
 */
export function footprintCourtyard(
  pads: readonly { at: [number, number]; size?: [number, number] }[],
  clearanceMm: number,
  component: Id,
): Courtyard {
  if (pads.length === 0) {
    throw new PlanarAutoplaceError(
      "footprint-has-no-pads",
      `"${component}" declares a footprint with no pads, so it has no extent. The overlap term keeps ` +
        `courtyards apart and a courtyard derived from nothing would be a point — every part would ` +
        `stack on the origin and the optimiser would report success.`,
    );
  }
  if (!Number.isFinite(clearanceMm) || clearanceMm < 0) {
    throw new PlanarAutoplaceError(
      "courtyard-clearance-invalid",
      `courtyard clearance is ${clearanceMm} mm. A component-to-component clearance is a number a ` +
        `fabrication process states; it is required here and never invented.`,
    );
  }
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  for (const pad of pads) {
    const hw = (pad.size?.[0] ?? 0) / 2;
    const hh = (pad.size?.[1] ?? 0) / 2;
    minU = Math.min(minU, pad.at[0] - hw);
    maxU = Math.max(maxU, pad.at[0] + hw);
    minV = Math.min(minV, pad.at[1] - hh);
    maxV = Math.max(maxV, pad.at[1] + hh);
  }
  return {
    widthMm: maxU - minU + 2 * clearanceMm,
    heightMm: maxV - minV + 2 * clearanceMm,
    // The clearance is symmetric, so it grows the box without moving its centre.
    offsetMm: [(minU + maxU) / 2, (minV + maxV) / 2],
  };
}

/** One component as the placer sees it: its mate's three parameters, its courtyard, and its pads with their nets. */
export interface PlanarFootprint {
  id: Id;
  /** The mate's `u`, `v` and `rotationDeg`: the decision variables. */
  x: number;
  y: number;
  rot: number;
  /** The courtyard's extent (mm), before rotation. */
  w: number;
  h: number;
  /** Where the courtyard's centre is from the origin, in the part's own frame ({@link Courtyard.offsetMm}). */
  courtyardOffset: [number, number];
  /** The net numbers its pads are on (`netNumbers`), sorted. */
  nets: number[];
  /** Its pads in the part's frame, each with the net it is meant to be on. */
  pads: { terminal: string; at: [number, number]; size?: [number, number]; net: string | null }[];
  intent?: number;
}

export interface PlanarAutoplaceProblem {
  footprints: PlanarFootprint[];
  board: Box;
  /** Net name → number. Sorted, so a run is reproducible. */
  netNumbers: Map<string, number>;
  netRules: NonNullable<PlanarAutoplaceOptions["netRules"]>;
  /** The mates whose parameters the decision variables ARE, in the same order as `footprints`. */
  mates: PlanarMate[];
}

/**
 * BUILD THE PROBLEM. Every decision variable is read off a mate; nothing is read off a placement.
 *
 * The footprint order is the mates' declaration order filtered to this plane, which makes a run
 * reproducible for a given document — the placer is seeded and deterministic, so a stable input
 * order is the other half of that.
 */
export function planarAutoplaceProblem(
  doc: ThreeDDocument,
  options: PlanarAutoplaceOptions,
): PlanarAutoplaceProblem {
  if (!doc.planes?.[options.plane]) {
    throw new PlanarAutoplaceError(
      "autoplace-plane-missing",
      `cannot autoplace on datum plane "${options.plane}": it is not in this document.`,
    );
  }
  const padIds = new Set<PadId>(documentPads(doc).map((pad) => pad.id));

  const assignment = options.nets ?? {};
  const dangling = Object.keys(assignment).filter((pad) => !padIds.has(pad));
  if (dangling.length) {
    throw new PlanarAutoplaceError(
      "autoplace-net-names-unknown-pad",
      `the net assignment names ${dangling.length} pad(s) this document does not produce ` +
        `(${dangling.slice(0, 5).join(", ")}${dangling.length > 5 ? ", …" : ""}). A correspondence ` +
        `that does not bind is a difference nobody can compute; it is refused rather than dropped, ` +
        `because dropping it would silently remove those nets from the objective.`,
    );
  }

  const netNumbers = new Map<string, number>();
  for (const [i, name] of [...new Set(Object.values(assignment))].sort().entries()) {
    netNumbers.set(name, i);
  }

  const footprints: PlanarFootprint[] = [];
  const mates: PlanarMate[] = [];
  for (const mate of planarMates(doc)) {
    if (mate.plane !== options.plane) continue;
    const feature = doc.features[mate.component];
    if (!feature || feature.type !== "externalPart" || !feature.footprint) continue;
    const courtyard = footprintCourtyard(
      feature.footprint.pads,
      options.courtyardClearanceMm,
      mate.component,
    );
    const pads = feature.footprint.pads.map((pad) => ({
      terminal: pad.terminal,
      at: pad.at,
      ...(pad.size ? { size: pad.size } : {}),
      net: assignment[padId(mate.component, pad.layer, pad.terminal)] ?? null,
    }));
    footprints.push({
      id: mate.component,
      // THE DECISION VARIABLES. Not a projection of the placement — the mate's own parameters.
      x: mate.u,
      y: mate.v,
      rot: mate.rotationDeg,
      w: courtyard.widthMm,
      h: courtyard.heightMm,
      // WHERE THAT BOX IS. Omitting it makes every term that reasons about where the part is —
      // overlap, off-board — evaluate a box centred on the origin instead of on the pads.
      courtyardOffset: courtyard.offsetMm,
      nets: [...new Set(pads.flatMap((p) => (p.net === null ? [] : [netNumbers.get(p.net)!])))].sort((a, b) => a - b),
      pads,
      ...(options.intent?.[mate.component] !== undefined
        ? { intent: options.intent[mate.component] }
        : {}),
    });
    mates.push(mate);
  }

  return { footprints, board: options.board, netNumbers, netRules: options.netRules ?? {}, mates };
}

/** A turn in degrees, in [0, 360). */
const turn = (deg: number) => ((deg % 360) + 360) % 360;

/**
 * THE PROBLEM AS THE LAYOUT PLACER READS IT: each footprint a part at `(u, v)` turned by `−θ` (see the
 * module header), its courtyard the box at its offset, its pads with their nets; a constraint model
 * with the nets' rules and the components' conviction; and the parts it may move (a pinned one,
 * intent 1, stays where it is).
 */
export function planarLayout(problem: PlanarAutoplaceProblem): { parts: LayoutPart[]; model: ConstraintModel; movable: string[] } {
  const parts: LayoutPart[] = problem.footprints.map((f) => ({
    ref: f.id,
    id: f.id,
    pads: f.pads.map((p) => ({
      number: p.terminal,
      local: { x: p.at[0], y: p.at[1] },
      localRot: 0,
      w: p.size?.[0] ?? 0,
      h: p.size?.[1] ?? 0,
      shape: "rect",
      roundrectRatio: 0,
      layers: "all" as const,
      net: p.net,
    })),
    courtyard: {
      minX: f.courtyardOffset[0] - f.w / 2,
      minY: f.courtyardOffset[1] - f.h / 2,
      maxX: f.courtyardOffset[0] + f.w / 2,
      maxY: f.courtyardOffset[1] + f.h / 2,
    },
    placed: true,
    x: f.x,
    y: f.y,
    rot: turn(-f.rot),
    side: "top",
  }));
  const rules = new Map<string, NetRule>();
  for (const name of problem.netNumbers.keys()) {
    const r = problem.netRules[name] ?? {};
    rules.set(name, {
      net: name,
      classes: [],
      kind: r.kind ?? "signal",
      ...DEFAULT_RULE,
      criticality: r.criticality ?? DEFAULT_RULE.criticality,
      ...(r.current !== undefined ? { current: r.current } : {}),
    });
  }
  const model: ConstraintModel = {
    constraints: [],
    netClasses: [],
    diffPairs: [],
    groups: [],
    keepouts: [],
    thermals: [],
    buses: [],
    weights: { ...DEFAULT_WEIGHTS },
    rules,
    conviction: new Map(problem.footprints.flatMap((f) => (f.intent ? [[f.id, f.intent] as const] : []))),
    problems: [],
    minima: {},
    viaInPad: false,
  };
  return { parts, model, movable: problem.footprints.filter((f) => (f.intent ?? 0) < 1).map((f) => f.id) };
}

export interface PlanarAutoplaceRun {
  doc: ThreeDDocument;
  result: PlaceResult;
  /** How much the placer's cost fell, as a fraction of where it started (0 when it found nothing better). */
  improvement: number;
  /** What each component's three parameters went from and to. The whole of what changed. */
  moves: {
    component: Id;
    from: { u: number; v: number; rotationDeg: number };
    to: { u: number; v: number; rotationDeg: number };
  }[];
}

/**
 * RUN THE PLACER AND WRITE ITS RESULT BACK AS MATE PARAMETERS.
 *
 * Every write goes through `setPlanarMateParams`, which re-derives the placement — so the component
 * bodies, the projected pads and (through a pad pin) the routed traces all follow, and
 * `unheldComponents(doc)` is empty afterwards. A placer that wrote `feature.placement` would leave
 * every moved component in that list and the next rebuild would undo the whole run.
 */
export function optimizePlanarPlacement(
  doc: ThreeDDocument,
  options: PlanarAutoplaceOptions,
): PlanarAutoplaceRun {
  const problem = planarAutoplaceProblem(doc, options);
  if (problem.footprints.length === 0) {
    throw new PlanarAutoplaceError(
      "autoplace-nothing-held",
      `no component with a footprint is held on datum plane "${options.plane}" by a planar assembly ` +
        `constraint, so there is nothing to optimise. Enter PCB mode first — the constraint is what ` +
        `establishes the plane of reference the decision variables live in.`,
    );
  }
  const { parts, model, movable } = planarLayout(problem);
  // The courtyard already holds the caller's clearance, and the outline is the plane's: no channel, no edge gap.
  const result = placeParts(parts, problem.board, model, { ...(options.placer ?? {}), parts: movable, channel: 0, edgeGap: 0 });

  let next = doc;
  const moves: PlanarAutoplaceRun["moves"] = [];
  for (const placement of result.placements) {
    const before = planarMateOf(next, placement.ref);
    if (!before) continue;
    const to = { u: placement.x, v: placement.y, rotationDeg: turn(-placement.rot) };
    next = setPlanarMateParams(next, placement.ref, to);
    moves.push({
      component: placement.ref,
      from: { u: before.u, v: before.v, rotationDeg: before.rotationDeg },
      to,
    });
  }
  const improvement = result.before.total > 0 ? (result.before.total - result.after.total) / result.before.total : 0;
  return { doc: next, result, improvement, moves };
}
