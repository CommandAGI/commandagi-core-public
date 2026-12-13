/**
 * (d) — WHAT THE BOARD VIEW SHOWS FOR THE THERMAL OVERLAY, as a value rather than as a closure.
 *
 * The same extraction `ui/lib/ratsnest-view.ts` and `ui/lib/pcb-mode-view.ts` already are, and for the
 * same measured reason: a React component in this package cannot be driven by a test (no DOM, and the
 * tree pulls in three.js), so every decision that determines whether an overlay — or a REFUSAL —
 * reaches a user has to live where a test can call it. Three mutations survived a 689-test suite when
 * the equivalent code lived inside `Board3D`'s `useMemo`.
 *
 * ── WHAT IT DECIDES ─────────────────────────────────────────────────────────────────────────────────
 *
 *   • WHICH BODIES ARE IN THE DOMAIN, and what each is made of — assembled from the PROJECTION's own
 *     declarations (`PcbThreeDComponent.featureIds` says which meshes are component packages; the rest
 *     of the mesh bodies are board structure) and from the STACK's own materials. Nothing is matched on
 *     a feature NAME, and nothing invents a conductivity: a stack that states none produces a refusal
 *     naming the layer, because a thermal field over a material nobody stated is a picture of an
 *     assumption that looks exactly like a picture of a board.
 *   • THE OPERATING CONDITION IS THE CALLER'S, and it is stated in the overlay's own caption. A board
 *     does not carry one — "5 V in, 40 mA out" is a fact about the bench — so this takes it as a
 *     parameter and never synthesises one.
 *   • A REFUSAL IS RETURNED, NOT SWALLOWED. This paragraph is HISTORICAL, kept for the chain of reasons
 *     it records: a real four-layer board's coupled solve refused first at the GRID, then (after D1's
 *     sheet-vs-volume split) at a shared cell between the foil and the laminate, then (after E1's
 *     face-quantity fix removed that contest) at the sheet method's OWN `t/w <= 0.1` admissibility —
 *     the shipped board's 35 um foil on a 0.25 mm trace was 0.14, outside the window AT ANY GRID SIZE,
 *     because widening the mesh only shrinks the margin further. `demoBoard.ts`'s `SIG` is 0.4 mm now
 *     (2026-09-09), which clears it (0.0875) — but `thermal-method.ts`'s router (built once the
 *     surrounding disjoint-grid-window problem proved unfixable by any cell size) means a REAL board
 *     never reaches the coupled solve at all any more: it earns the closed-form planar extraction
 *     instead (`route: "planar-extraction"`), and the coupled/field route below is exercised only for
 *     `board: false` — a moulded interconnect, whose `h` genuinely varies along the run and for which
 *     3D solving is the baseline it always was. A refusal here is still returned, not swallowed, for
 *     whichever subject reaches this branch.
 *     `docs/records/findings/2026-09-03-a-pcb-is-not-a-coupled-thermal-domain-and-four-walls-say-so.md`,
 *     `docs/records/findings/2026-09-04-a-sheet-is-a-face-quantity-and-the-board-hits-a-fifth-wall.md`
 */

import type { DerivedAnnotation } from "@commandagi/3d-core/derived-annotations";
import {
  overlayLegend,
  type OverlayLegend,
  type PlanePatch,
} from "@commandagi/3d-core/field-overlay";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import type { Pad } from "@commandagi/3d-core/terminals";
import type { StepDegradation } from "@commandagi/3d-core/step-report";
import {
  BoardThermalOverlay,
  thermalOverlays,
  type BoardThermalBody,
  type BoardThermalInput,
} from "../../model/board-thermal-overlay";
import { conductorLayers, type LayerStack, type StackLayer } from "../../model/layer-stack";
import type { Netlist } from "../../lib/model/types";
import { readParts, type EdaPart } from "../../model/circuit";
import { isGroundNet } from "../../lib/engine/ground";
import type { OpGraph } from "@commandagi/document/graph/types";
import { boardThermalRoute, type BoardThermalRoute } from "../../model/thermal-method";
import {
  bodyThickness,
  netCopperExtent,
  solveBoardConduction,
  type BoardConductionBody,
} from "../../model/board-conduction";
import { solveBoardThermal } from "../../model/board-thermal-overlay";
import type { DissipationTarget } from "../../model/board-thermal";
import { simulateBoard } from "../../lib/engine/board-simulation";
import { readConductors } from "../../model/circuit";
import type { PreconditionFacts } from "@commandagi/3d-core/precondition";

import { literals } from "@commandagi/document/graph";
/** A feature id. */
type Id = string;

/** mm → m, once, because the sheet BC takes metres and `conductivity` is S/m. */
const MM_TO_M = 1e-3;

/**
 * THE PROJECTION'S OWN NAMES for the two copper body kinds, and the fact that this is a NAME match is
 * a known weakness rather than a design.
 *
 * `lib/model/board-3d-bridge.ts` emits exactly these three ids (`eda_top_copper`, `eda_bottom_copper`,
 * `eda_plated_barrels`) and nothing else in a projected board is copper, so the match is exact today.
 * It is still the wrong KIND of test: the projection knows which bodies it made out of copper and
 * does not say so, and the moment a body id is renamed the foil silently becomes laminate — a board
 * that reads as an insulator, with no refusal anywhere, which is this arc's whole failure class. The
 * fix is a declaration on `PcbThreeDProjection` (a `structure` record naming the copper bodies), and
 * it is recorded in `docs/records/findings/2026-09-03-a-pcb-is-not-a-coupled-thermal-domain-and-four-walls-say-so.md`
 * rather than done here because it is the projection's field to add and this surface only reads it.
 */
const COPPER_LAYER_BODY = /^eda_(top|bottom)_copper$/;
const PLATED_BARREL_BODY = /^eda_plated_barrels$/;
/** The laminate slab. On the planar route it is the body every parasitic element's I²R lands in. */
const SUBSTRATE_BODY = /^eda_board_substrate$/;
/** Drawn where material is ABSENT. Admitting it would put laminate inside the holes. */
const DRILL_BODY = /^eda_drills$/;

/** The one thing about a PART that the board document does not carry. Stated by the caller. */
export interface PackageMaterial {
  /** W/(m·K). ~0.8 for a standard epoxy moulding compound; a metal-tabbed package is far higher. */
  thermalConductivity: number;
  /** Where the number came from, repeated in the overlay's caption. */
  source: string;
}

/** Everything about the projection this view reads. Structural, so no `src/lib` type is imported. */
export interface ProjectedBoard {
  document: ThreeDDocument;
  stack: LayerStack | null;
  /** The generated datum planes, top of the stack first. */
  planeIds: readonly string[];
  /** Each placed component: its reference designator and the body features it produced. */
  components: readonly { footprintRef: string; featureIds: readonly string[] }[];
  boardBounds: { minX: number; minY: number; maxX: number; maxY: number };
}

/**
 * THE FACTS THE ROUTE IS DECIDED ON — what the caller knows about the SUBJECT, by name.
 *
 * Derived by the caller from the geometry it holds, which is `precondition.ts`'s own contract. Nothing
 * here is defaulted: an absent fact is a REFUSAL naming it, never an assumed value.
 */
export interface BoardThermalFacts extends PreconditionFacts {
  /** Does the subject declare a laminated planar cross-section at all? `false` = a moulded part. */
  board: boolean;
  /** Does every conductor lie in ONE plane at a fixed height above its return plane? */
  coplanar: boolean;
  /** Is the return plane continuous under the whole conductor — no split, no void? */
  referencePlaneContinuous: boolean;
  /** The design's length in wavelengths at the extraction frequency. */
  electricalLength: number;
}

/** THE OPERATING CONDITION — a fact about the bench, never about the board. */
export interface BenchCondition {
  /** What the ROUTE is decided on. See {@link BoardThermalFacts}. */
  facts: BoardThermalFacts;
  /** The netlist as OPERATED. On the planar route this is the SPLICED one, parasitics and all. */
  netlist: Netlist;
  electricalLength: number;
  /** Reference designator → the body its watts land in, and where inside it. */
  targetOf(ref: string): DissipationTarget | null;
  /**
   * The body a parasitic element's watts land in — the laminate. Required on the planar route, where
   * the copper is deliberately not a body of the domain.
   */
  substrate?: Id;
  /** Refs the BENCH brought with it, which dissipate off the board. See `BoardConductionInput`. */
  offBoard?: readonly string[];
  /** Cells along the longest padded axis of the thermal domain. See {@link BOARD_GRID_CELLS}. */
  gridCells?: number;
  /** Where the current enters and leaves the copper. The FIELD route's electrical half needs these. */
  electrodes: BoardThermalInput["electrodes"];
  ambientK: number;
  packages: PackageMaterial;
  tolerance?: number;
  maxIterations?: number;
}

/** Everything surface (d) draws or says for one render of one board. */
export interface ThermalView {
  /** The overlay, or none — already filtered to a FRESH read. */
  annotations: readonly DerivedAnnotation[];
  /** The legend beside it: range, trust and every warning, from ONE derivation. */
  legend: OverlayLegend | null;
  /** What the run could not do, in the closed degradation vocabulary. */
  degradations: readonly StepDegradation[];
  /** Watts that reached a body, and watts that had no body to reach. */
  appliedW: number;
  unplaced: readonly { ref: string; watts: number }[];
  /** Why there is no overlay, in the refusal's own words. */
  refusal: string | null;
  /**
   * WHICH METHOD ANSWERED, or would have. `"none"` means nobody asked — a real state, not a refusal.
   *
   * Surfaced because a reader looking at a temperature field over a board has to be able to tell
   * whether it came from a volumetric solve or from the extraction stack: they are different claims
   * about the same picture, and only one of them has the copper's own Joule term in it.
   */
  route: BoardThermalRoute["route"] | "none";
  /** The precondition clause that failed, when the route is `"refused"`. */
  clause: string | null;
}

const EMPTY = {
  annotations: [] as readonly DerivedAnnotation[],
  legend: null,
  degradations: [] as readonly StepDegradation[],
  appliedW: 0,
  unplaced: [] as readonly { ref: string; watts: number }[],
  clause: null,
} as const;

/**
 * THE DOMAIN, assembled from what the projection DECLARES.
 *
 * A body is a component package when a component says so, and board structure otherwise. Board
 * structure takes the stack's own material — the conductor plies' for copper, the dielectric plies'
 * for everything else — and a stack that states no thermal conductivity is a REFUSAL naming the layer.
 */
export function thermalDomain(
  board: ProjectedBoard,
  packages: PackageMaterial,
): { bodies: BoardThermalBody[]; refusal: string | null } {
  const stack = board.stack;
  if (!stack)
    return {
      bodies: [],
      refusal:
        "this board states no cross-section, so nothing in it has a material and a temperature field " +
        "over it would be a field over numbers nobody wrote down.",
    };
  // THE TOP AND BOTTOM COPPER BODIES ARE DIFFERENT PLIES, and each is bound to ITS OWN — never a
  // single "representative" ply reused for both. `conductorLayers` returns top of the stack first
  // (its own documented contract, in `layer-stack.ts`), so the first entry is the outer ply
  // `eda_top_copper` projects and the last is the outer ply `eda_bottom_copper` projects — by
  // POSITION in the stack, not by a PCB-specific `"F.Cu"`/`"B.Cu"` name, so this keeps working for an
  // `ic` stack too. On an asymmetric stack (1 oz top / 2 oz bottom, a routine spec) the two plies'
  // THICKNESS genuinely differ, even though their bulk MATERIAL is the same object by design
  // (`demoBoard.ts` points every conductor layer at one shared `COPPER` `LayerMaterial`). Before this
  // fix both copper bodies read the FIRST conductor ply's thickness, silently, on any board where they
  // differ — see
  // `docs/records/findings/2026-09-03-thermal-domain-bound-both-copper-bodies-to-one-plys-thickness.md`.
  const conductorPlies = conductorLayers(stack);
  const topPly = conductorPlies[0];
  const bottomPly = conductorPlies[conductorPlies.length - 1];
  const dielectric = stack.layers.find((l) => l.role === "dielectric")?.material;
  const missing: string[] = [];
  if (
    !((topPly?.material?.thermalConductivity ?? 0) > 0) ||
    !((bottomPly?.material?.thermalConductivity ?? 0) > 0)
  )
    missing.push("the conductor plies");
  if (!((dielectric?.thermalConductivity ?? 0) > 0)) missing.push("the dielectric plies");
  if (missing.length)
    return {
      bodies: [],
      refusal:
        `the ${stack.domain} stack "${stack.id}" states no thermal conductivity for ${missing.join(" or ")}. ` +
        `Every body of a thermal domain states what it is made of or the solve is refused: a field over ` +
        `an assumed material is a picture of the assumption, and it looks exactly like a picture of a board.`,
    };
  // ── THE FOIL IS A SHEET, AND THE TWO FACTS THAT MAKES IT NEED ─────────────────────────────────────
  //
  // A finished foil is tens of microns and the coupled family's grid is millimetres, so the copper
  // claims NO CELL as a volume and the kernel refuses it by name ("thinner than the grid can
  // resolve"). The thin-conductor sheet boundary condition is the answer and it is a SPECIALISED
  // method: it declares the thickness instead of meshing it, and `checkPrecondition` admits it only
  // on facts that are PRESENT. Two of them come off the cross-section and nowhere else —
  //
  //   • the ply's own finished THICKNESS, in metres (`sheetThicknessM` matches `conductivity`'s S/m;
  //     a mixed-unit pair on one binding is how a factor of 1000 reaches an answer that still looks
  //     plausible), and
  //   • the conductor's RELATIVE PERMEABILITY, because the second clause's window is a skin depth
  //     and `sqrt(1/(pi f mu_r mu_0 sigma))` cannot be formed without it.
  //
  // Absent is MISSING and not "fine", so this REFUSES rather than supplying either on the board's
  // behalf: a nominal foil thickness and an assumed mu_r = 1 are both numbers nobody stated, and the
  // second is false for a nickel or ferrite-loaded plating in exactly the regime the clause exists to
  // catch.
  const sheetMissing: string[] = [];
  if (!((topPly?.thickness ?? 0) > 0) || !((bottomPly?.thickness ?? 0) > 0))
    sheetMissing.push("a finished thickness");
  if (
    !((topPly?.material?.relativePermeability ?? 0) > 0) ||
    !((bottomPly?.material?.relativePermeability ?? 0) > 0)
  )
    sheetMissing.push("a relative permeability");
  if (sheetMissing.length)
    return {
      bodies: [],
      refusal:
        `the ${stack.domain} stack "${stack.id}" states ${sheetMissing.join(" and ")} for none of its ` +
        `conductor plies. A foil is tens of microns and this grid is millimetres, so the copper enters ` +
        `the domain as a thin-conductor SHEET rather than as a mesh — and a sheet is a specialised ` +
        `method whose window is "thin against the width" and "thin against the skin depth". Neither ` +
        `question can be asked of a ply whose thickness or permeability nobody wrote down, and ` +
        `answering them from a nominal figure would admit the method on a fact nobody supplied.`,
    };

  const packageOf = new Map<Id, string>();
  for (const component of board.components)
    for (const feature of component.featureIds) packageOf.set(feature, component.footprintRef);

  const bodies: BoardThermalBody[] = [];
  for (const id of Object.keys(board.document.features).sort()) {
    const feature = board.document.features[id];
    if (feature?.type !== "meshBody" || DRILL_BODY.test(id)) continue;
    if (packageOf.has(id)) {
      bodies.push({ feature: id, material: { thermalConductivity: packages.thermalConductivity } });
      continue;
    }
    // Board structure. The COPPER shells conduct electrically as well, and they are the only bodies
    // that do — a mask, a silkscreen and the laminate are insulators and are stated as such by having
    // no `conductivity` rather than by a zero somebody typed.
    //
    // A PLATED BARREL IS COPPER AND IS NOT AN ELECTRICAL CONDUCTOR HERE, and the split is deliberate.
    // The cross-section states the finished thickness of every copper PLY; it states nothing about
    // the wall thickness of a plated through-hole, and the projection draws that barrel at a
    // hard-coded 0.04 mm wall — a rendering constant, not a process figure. A sheet admitted on that
    // number would be a sheet resistance derived from how the viewer decided to draw a cylinder. So a
    // barrel carries copper's THERMAL conductivity, which is a property of the metal and is stated,
    // and no electrical one, which would need a thickness that is not.
    const copperMatch = COPPER_LAYER_BODY.exec(id);
    const isBarrel = PLATED_BARREL_BODY.test(id);
    bodies.push({
      feature: id,
      material: copperMatch
        ? (() => {
            // THE PLY THIS BODY IS ACTUALLY MADE OF — top for `eda_top_copper`, bottom for
            // `eda_bottom_copper` — never a single ply reused for both. This is the fix: every fact
            // bound here (thickness AND material) comes off that body's own ply.
            const ply = (copperMatch[1] === "top" ? topPly : bottomPly)!;
            const plyMaterial = ply.material!;
            return {
              thermalConductivity: plyMaterial.thermalConductivity!,
              ...(plyMaterial.conductivity !== undefined
                ? { conductivity: plyMaterial.conductivity }
                : {}),
              sheetThicknessM: ply.thickness! * MM_TO_M,
              relativePermeability: plyMaterial.relativePermeability!,
            };
          })()
        : isBarrel
          ? { thermalConductivity: topPly!.material!.thermalConductivity! }
          : { thermalConductivity: dielectric!.thermalConductivity! },
    });
  }
  // These features hold the canonical copper. Rendered pad meshes are not a replacement for their
  // rebuilt material bodies; accepting only those pads would silently solve a shorter conductor list.
  const unrebuilt = Object.values(board.document.features).filter(
    (feature) =>
      feature.type === "pcbTrace" ||
      feature.type === "copperPour" ||
      feature.type === "generateVia",
  );
  return {
    bodies,
    refusal:
      unrebuilt.length === 0
        ? null
        : `The coupled field domain has ${unrebuilt.length} unrebuilt conductor feature(s) (${[...new Set(unrebuilt.map((feature) => feature.type))].join(", ")}). ` +
          `Their material meshes are not supplied to this consumer, so solving only the pad render meshes would omit declared copper. Rebuild and supply the complete conductor domain before a field solve.`,
  };
}

/** The rectangle of the top copper plane the overlay covers — the board's own outline, inset. */
export function boardPatch(board: ProjectedBoard, nu = 41, nv = 31, insetMm = 0.5): PlanePatch {
  const b = board.boardBounds;
  return {
    uMin: b.minX + insetMm,
    uMax: b.maxX - insetMm,
    vMin: b.minY + insetMm,
    vMax: b.maxY - insetMm,
    nu,
    nv,
  };
}

/**
 * THE BULK DOMAIN — the substrate and the component packages, and NOTHING ELSE.
 *
 * ── WHAT IS EXCLUDED, AND WHY EACH ONE ──────────────────────────────────────────────────────────
 *
 *   • THE COPPER SHELLS. That is the whole point of this route: a domain with no 35 µm feature in
 *     it, so not one of the four walls the coupled family put up applies. It is also forced — a
 *     35 µm shell at `h ≈ 0.25 mm` claims a cell only if a cell CENTRE happens to fall in a 0.035 mm
 *     band, and every column shares one z-grid, so a copper body here would be a coin flip on grid
 *     alignment rather than a model.
 *   • THE PLATED BARRELS, for the same reason and one more: their wall thickness is a rendering
 *     constant (0.04 mm), not a process figure.
 *   • THE DRILL BODIES. `eda_drills` is drawn where material is ABSENT. Admitting it would put
 *     laminate inside the holes and, worse, would put two bodies on the same cells.
 *
 * The masks stay: they are real dielectric, they are thick enough for this grid, and they are what
 * the board's outer surface is made of.
 *
 * IT IS A NAME MATCH, and that is a known weakness rather than a design — the same one
 * {@link COPPER_LAYER_BODY} already carries, and with the same fix recorded: the projection knows
 * which bodies it made out of copper and does not say so. See that constant's docblock.
 */
export function conductionDomain(
  board: ProjectedBoard,
  packages: PackageMaterial,
): { bodies: BoardConductionBody[]; substrate: Id | null; refusal: string | null } {
  const stack = board.stack;
  if (!stack)
    return {
      bodies: [],
      substrate: null,
      refusal:
        "this board states no cross-section, so nothing in it has a material and a temperature field " +
        "over it would be a field over numbers nobody wrote down.",
    };
  const dielectric = stack.layers.find((l) => l.role === "dielectric")?.material;
  if (!((dielectric?.thermalConductivity ?? 0) > 0))
    return {
      bodies: [],
      substrate: null,
      refusal:
        `the ${stack.domain} stack "${stack.id}" states no thermal conductivity for its dielectric ` +
        `plies, and the dielectric IS the domain on this route: the copper is deliberately absent and ` +
        `every watt lands in the laminate. A field over an assumed material is a picture of the ` +
        `assumption, and it looks exactly like a picture of a board.`,
    };

  const packageOf = new Map<Id, string>();
  for (const component of board.components)
    for (const feature of component.featureIds) packageOf.set(feature, component.footprintRef);

  const bodies: BoardConductionBody[] = [];
  let substrate: Id | null = null;
  for (const id of Object.keys(board.document.features).sort()) {
    if (board.document.features[id]?.type !== "meshBody") continue;
    if (packageOf.has(id)) {
      bodies.push({ feature: id, thermalConductivity: packages.thermalConductivity });
      continue;
    }
    if (COPPER_LAYER_BODY.test(id) || PLATED_BARREL_BODY.test(id) || DRILL_BODY.test(id)) continue;
    if (SUBSTRATE_BODY.test(id)) substrate = id;
    bodies.push({ feature: id, thermalConductivity: dielectric!.thermalConductivity! });
  }
  if (substrate === null)
    return {
      bodies: [],
      substrate: null,
      refusal:
        "this projection produced no board substrate body, so the copper's own watts have nowhere to " +
        "land. On this route the copper is not a body of the domain and every parasitic element's " +
        "dissipation is attributed to the laminate instead.",
    };
  return { bodies, substrate, refusal: null };
}

export function thermalView(input: {
  overlay: BoardThermalOverlay;
  board: ProjectedBoard;
  /** Absent means the surface was not asked to solve — a real state, and not a refusal. */
  bench: BenchCondition | undefined;
}): ThermalView {
  const { overlay, board, bench } = input;
  if (!bench) return { ...EMPTY, refusal: null, route: "none" };
  const plane = board.planeIds[0];
  if (!plane)
    return {
      ...EMPTY,
      route: "none",
      refusal:
        "this board's cross-section generated no copper layer plane, so there is no surface to draw a " +
        "temperature field on.",
    };

  // ── THE ROUTE IS ASKED FIRST, and it is asked of the FACTS ──────────────────────────────────────
  //
  // Before any domain is assembled and before anything is solved, because the three outcomes are three
  // different states of the SUBJECT rather than three levels of effort. See `model/thermal-method.ts`.
  const route = boardThermalRoute(bench.facts);
  if (route.route === "refused")
    return { ...EMPTY, route: "refused", clause: route.clause, refusal: route.detail };

  try {
    const refreshed =
      route.route === "planar-extraction"
        ? (() => {
            const { bodies, substrate, refusal } = conductionDomain(board, bench.packages);
            if (refusal) throw new Error(refusal);
            const holder = bench.substrate ?? substrate!;
            return overlay.refresh({
              doc: board.document,
              bodies,
              plane,
              solve: () =>
                solveBoardConduction({
                  doc: board.document,
                  bodies,
                  substrate: holder,
                  netlist: bench.netlist,
                  electricalLength: bench.electricalLength,
                  targetOf: bench.targetOf,
                  ...(bench.offBoard ? { offBoard: bench.offBoard } : {}),
                  ...(bench.gridCells !== undefined ? { gridCells: bench.gridCells } : {}),
                  ambientK: bench.ambientK,
                  plane,
                  patch: boardPatch(board),
                  ...(bench.tolerance !== undefined ? { tolerance: bench.tolerance } : {}),
                  ...(bench.maxIterations !== undefined
                    ? { maxIterations: bench.maxIterations }
                    : {}),
                }),
            });
          })()
        : (() => {
            const { bodies, refusal } = thermalDomain(board, bench.packages);
            if (refusal) throw new Error(refusal);
            return overlay.refresh({
              doc: board.document,
              bodies,
              plane,
              solve: () =>
                solveBoardThermal({
                  doc: board.document,
                  bodies,
                  netlist: bench.netlist,
                  electricalLength: bench.electricalLength,
                  bodyOf: (ref) => bench.targetOf(ref)?.bodyId ?? null,
                  electrodes: bench.electrodes,
                  ambientK: bench.ambientK,
                  plane,
                  patch: boardPatch(board),
                  ...(bench.tolerance !== undefined ? { tolerance: bench.tolerance } : {}),
                  ...(bench.maxIterations !== undefined
                    ? { maxIterations: bench.maxIterations }
                    : {}),
                }),
            });
          })();
    const annotations = thermalOverlays(refreshed.read);
    const field = annotations.find((a) => a.type === "derivedFieldOverlay");
    return {
      annotations,
      legend: field ? overlayLegend(field) : null,
      degradations: refreshed.run?.report.degradations ?? [],
      appliedW: refreshed.run?.dissipation.appliedW ?? 0,
      unplaced: refreshed.run?.dissipation.unplaced ?? [],
      refusal: null,
      route: route.route,
      clause: null,
    };
  } catch (error) {
    // A REFUSAL IS SHOWN, NOT SWALLOWED. "No overlay" and "no heat" are the same picture and only one
    // of them is true, so whatever stopped the solve is rendered in its own words.
    return {
      ...EMPTY,
      route: route.route,
      refusal: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * THE TWO ELECTRODES OF A TWO-TERMINAL POWER PATH, read off the part's OWN DECLARED PIN FUNCTION —
 * never off the SPELLING of a pad id.
 *
 * ── WHAT THIS REPLACES, AND WHY THAT WAS A DEFECT RATHER THAN A SIMPLIFICATION ─────────────────────
 *
 * The board view's earlier control sorted a part's pads lexicographically by pad id and took the
 * first/last as "input"/"output". That is right for a 5-pin SOT-23 only because every one of its
 * terminal numbers is a single digit, so a STRING sort and a NUMERIC sort happen to agree — and it is
 * WRONG for the first part with ten or more pins, because string sort puts `"10"` before `"2"`.
 * Nothing about that failure shows up on this board, which is exactly the class of defect this arc
 * exists to close: a confident, plausible, wrong answer with no test anywhere near it.
 *
 * ── THE DERIVATION, AND WHY IT REFUSES RATHER THAN GUESSES ─────────────────────────────────────────
 *
 * The part's SYMBOL already declares which pin is which: {@link EdaSymPin.type} is `power_out` for
 * the pin that leaves the copper carrying the regulated rail, so that one is unambiguous. `power_in`
 * is declared for every pin that ENTERS the copper — which, on almost any regulator, means BOTH the
 * supply pin and its ground return, so `power_in` alone cannot tell them apart. The supply is the one
 * `power_in` pin that is not a declared ground name, reusing {@link isGroundNet} — the one table this
 * package already keeps for exactly that judgement — rather than inventing a second one here.
 *
 * A part whose symbol does not declare exactly one non-ground `power_in` pin and exactly one
 * `power_out` pin is REFUSED, by name, rather than guessed at: the control above this lets a user pick
 * ANY part with two or more pads, most of which (a connector, a passive, an op-amp with no declared
 * power roles at all) are not a two-terminal power path and have no principled "in"/"out" to name.
 */
export function electrodesForPart(
  ref: string,
  part: EdaPart | undefined,
  pads: readonly Pad[],
): { supplyPad: Pad; outputPad: Pad } | { refusal: string } {
  if (!part)
    return {
      refusal:
        `"${ref}" is not a part this document declares, so its pins carry no declared function and ` +
        `there is nowhere principled to put an electrode.`,
    };
  const pins = powerPinsOf(ref, part);
  if ("refusal" in pins) return pins;
  const supplyPad = pads.find((pad) => pad.terminal === pins.supply);
  const outputPad = pads.find((pad) => pad.terminal === pins.output);
  if (!supplyPad || !outputPad)
    return {
      refusal:
        `"${ref}"'s declared power pin(s) (${pins.supply} in, ${pins.output} out) produced ` +
        `no pad on this board's copper, so there is nowhere on the copper for an electrode to sit.`,
    };
  return { supplyPad, outputPad };
}

/**
 * A PART'S THREE POWER TERMINALS, off its symbol's DECLARED pin functions — one derivation, two
 * consumers.
 *
 * `electrodesForPart` needs them to place electrodes on the copper; `benchFromBoard` needs them to
 * attach a supply, a pass element and a load to the right NET PIECES of the spliced netlist. A second
 * copy of "which pin is VIN" is how the electrode and the source come to sit on different pads of the
 * same part.
 *
 * `power_in` is declared for every pin that ENTERS the copper, which on almost any regulator means the
 * supply AND its ground return, so the supply is the one `power_in` pin that is not a declared ground
 * name and the GROUND is the one that is — reusing {@link isGroundNet}, the one table this package
 * already keeps for exactly that judgement.
 */
export function powerPinsOf(
  ref: string,
  part: EdaPart,
): { supply: string; output: string; ground: string | null } | { refusal: string } {
  const supply = part.params.pins.filter(
    (pin) => pin.sym?.type === "power_in" && !isGroundNet(pin.name ?? pin.number),
  );
  const output = part.params.pins.filter((pin) => pin.sym?.type === "power_out");
  const ground = part.params.pins.filter(
    (pin) => pin.sym?.type === "power_in" && isGroundNet(pin.name ?? pin.number),
  );
  if (supply.length !== 1 || output.length !== 1)
    return {
      refusal:
        `"${ref}" declares ${supply.length} non-ground power-input pin(s) and ${output.length} ` +
        `power-output pin(s). A two-electrode thermal run needs EXACTLY one of each — picking one ` +
        `arbitrarily would put the electrodes on the wrong physical pads. Its symbol must declare one ` +
        `"power_in" pin that is not a ground name and one "power_out" pin.`,
    };
  return {
    supply: supply[0]!.number,
    output: output[0]!.number,
    ground: ground.length === 1 ? ground[0]!.number : null,
  };
}

/**
 * THE OPERATING CONDITION OF A BOARD, as five numbers a person states plus where the rail enters.
 *
 * ── WHY IT IS TYPED IN RATHER THAN READ OFF THE BOARD ───────────────────────────────────────────────
 *
 * A board does not carry an operating condition and should not: "5 V in, 3.3 V out, 40 mA" is a fact
 * about the BENCH. The document has no field for a supply, a load or an ambient, and inventing one
 * would make every thermal picture a picture of a default nobody chose.
 *
 * ── WHY THE PASS ELEMENT IS A RESISTOR, AND WHY IT IS SPLICED INTO THE BOARD'S OWN NETLIST ─────────
 *
 * A linear regulator at its operating point IS a resistance dropping `Vin - Vout` at the load current;
 * `P = (Vin - Vout) * I` is not a simplification, it is what the dissipation of one is. That is also
 * the one device class whose terminal current the MNA solution carries, so the wattage is EXACT rather
 * than unaccounted.
 *
 * What is NEW here, and what surface (d) on a board actually rests on, is the netlist it is spliced
 * INTO: `simulateBoard` cuts every net into the graph its tracks actually form and inserts the
 * extracted R and L. So the load current flows through the copper's own resistances — measured by
 * Hammerstad-Jensen on a cross-section whose precondition this board satisfies — and every parasitic
 * resistor's I²R is a real term in the same operating point. That is the chain clause 1 names, end to
 * end, with no step of it invented here.
 */
export interface BoardBench {
  /** The op-graph the projection came from — the board as authored. */
  graph: OpGraph;
  /** Reference designator of the linear regulator whose drop is the bench's own model. */
  ref: string;
  supplyV: number;
  outputV: number;
  loadA: number;
  ambientK: number;
  packages: PackageMaterial;
  /**
   * Which copper layer the return current flows in. REQUIRED, for the reason `simulateBoard` states:
   * guessing "the nearest copper layer" gives a two-layer board and a four-layer one different answers
   * for identical tracks, and the difference looks like a result.
   */
  referencePlaneLayer: string;
  /** The frequency the extraction is done at. Skin effect, and nothing else, depends on it. */
  frequencyHz: number;
  /** Cells along the longest padded axis of the thermal domain. See {@link BOARD_GRID_CELLS}. */
  gridCells?: number;
  /** The design's electrical length in wavelengths — `ELECTRICALLY_SHORT`'s one fact. */
  electricalLength: number;
  /**
   * WHERE THE RAIL ENTERS THE BOARD — the `(ref, pin)` the bench's supply source attaches to.
   *
   * A CONTROL, not a derivation: attaching the source at the regulator's own input pad would short
   * out every millimetre of copper between the connector and the regulator, which is exactly the
   * copper whose I²R this route exists to put in the picture, so SOME pin farther out on the same net
   * has to be named. Until 2026-09-09 `benchFromBoard` chose it itself — the farthest pin on the
   * supply net, measured over `simulateBoard`'s own pin locations — and on a board with two supply
   * entries (a jumpered rail, a test point wired in parallel) that guess picks one silently. This
   * package's engine states a fact once it is told, and does not choose among several honest answers
   * on the caller's behalf; `defaultSupplyEntry` (below) is that same farthest-pin heuristic, moved to
   * where a CHOICE belongs — the surface presenting it, as the value a picker would let a person
   * override, not a fact the kernel asserts.
   */
  entry: { ref: string; pin: string };
  /** Where the rail enters and leaves the copper. The FIELD route's electrical half needs these. */
  electrodes: BenchCondition["electrodes"];
  tolerance?: number;
  maxIterations?: number;
}

/** The watts a linear regulator dissipates at that condition. The datasheet's own closed form. */
export function regulatorDissipationW(bench: {
  supplyV: number;
  outputV: number;
  loadA: number;
}): number {
  return (bench.supplyV - bench.outputV) * bench.loadA;
}

/**
 * THE BENCH'S OWN THREE ELEMENTS, and their refs are not decoration.
 *
 * `circuitFromNetlist` dispatches on the WHOLE reference-designator prefix — the letters before the
 * digits — because `RL` is the IEEE designator for a RELAY and a converter reading the first letter
 * alone would simulate every relay as a resistor. So `RPASS` is the prefix `RPASS`, which names no
 * device, and a bench spelled that way is silently DROPPED FROM THE CIRCUIT: measured, and the whole
 * board then reported 0 W of dissipation with every element present in the netlist.
 *
 * A trailing non-letter is what makes the prefix one letter. These match the shape `spliceParasitics`
 * already mints (`R_<net>_<seq>`) and cannot collide with it, because `parasiticNets` is consulted
 * first and never holds them.
 */
/**
 * THE RESOLUTION A BOARD'S THERMAL DOMAIN IS ASKED FOR, and it is not `computeGrid`'s default.
 *
 * MEASURED on `Demos/Rail monitor.pcb.tsx`: at the interactive tier's 40 cells the cell is ~1.35 mm and
 * an SOT-23-5 package is 1.1 mm tall, so whether it claims a cell at all is decided by whether a cell
 * CENTRE happens to fall inside it — and when it does not, the kernel REFUSES its watts by name
 * (correctly) and there is no picture. 64 cells puts the cell at ~0.85 mm, which resolves the package
 * and the 1.6 mm laminate, and costs ~0.4 s against ~0.18 s.
 *
 * It is a REQUEST rather than a change to the kernel's policy, which is what `GridRequest` exists for.
 */
export const BOARD_GRID_CELLS = 64;

const BENCH_SUPPLY = "V_BENCH";
const BENCH_PASS = "R_BENCH_PASS";
const BENCH_LOAD = "R_BENCH_LOAD";

/** The spliced net that holds one `(ref, pin)` node, or `null` when the netlist has no such node. */
export function netPieceHolding(netlist: Netlist, ref: string, pin: string): string | null {
  for (const net of netlist.nets)
    for (const node of net.nodes) if (node.ref === ref && node.pin === pin) return net.name;
  return null;
}

/**
 * A DEFAULT SUGGESTION for {@link BoardBench.entry} — the farthest pin on the regulator's own supply
 * net, measured over `simulateBoard`'s own pin locations. NOT called by `benchFromBoard`: this is the
 * heuristic a SURFACE presenting the control can use to pre-fill it (`Board3D.tsx` does), the same way
 * a form pre-fills a default a person is free to change. On a board with two supply entries (a
 * jumpered rail, a parallel test point) this picks one, silently — which is exactly why it stayed out
 * of the engine once the entry became a control the caller can override.
 *
 * `null` when nothing on the board can suggest one (no copper reaches the regulator's own supply
 * pin), in which case a caller has to state {@link BoardBench.entry} outright.
 */
export function defaultSupplyEntry(
  sim: Pick<ReturnType<typeof simulateBoard>, "copper">,
  ref: string,
  supplyPin: string,
): { ref: string; pin: string } | null {
  const supplyCopper = sim.copper.find((c) => c.pins.some((p) => p.ref === ref && p.pin === supplyPin));
  const at = supplyCopper?.pins.find((p) => p.ref === ref && p.pin === supplyPin);
  if (!supplyCopper || !at) return null;
  let entry: { ref: string; pin: string } | null = null;
  let best = -1;
  for (const p of supplyCopper.pins) {
    if (p.ref === ref) continue;
    const d = Math.hypot(p.atMm.x - at.atMm.x, p.atMm.y - at.atMm.y);
    if (d > best) {
      best = d;
      entry = { ref: p.ref, pin: p.pin };
    }
  }
  return entry;
}

/**
 * THE BENCH OVER A REAL BOARD — the spliced netlist, the facts the route is decided on, and where
 * every watt lands.
 *
 * ── WHERE THE SUPPLY ENTERS, AND WHY IT IS NOT THE REGULATOR'S OWN PIN BY DEFAULT ────────────────
 *
 * Attaching the source at the regulator's input pad would short out every millimetre of copper between
 * the connector and the regulator — which is exactly the copper whose I²R this route exists to put in
 * the picture. So a real bench states SOME other pin on the same net: {@link BoardBench.entry}, a
 * CONTROL the caller declares (see its own docblock for why this stopped being a derivation this
 * function performed itself). This function only validates it — the pin must actually be on the
 * regulator's own supply net or its own — never chooses among candidates on the caller's behalf.
 */
export function benchFromBoard(
  board: ProjectedBoard,
  bench: BoardBench,
): BenchCondition | { refusal: string } {
  if (!(bench.loadA > 0))
    return {
      refusal:
        `a load current of ${bench.loadA} A dissipates nothing anywhere, so there would be no field to ` +
        `draw. State the current the board is being run at.`,
    };
  if (!(bench.supplyV > bench.outputV))
    return {
      refusal:
        `a linear regulator cannot output ${bench.outputV} V from ${bench.supplyV} V: it DROPS the ` +
        `difference, and a negative drop is a source of power rather than a sink of it. The kernel ` +
        `refuses a negative wattage outright, which is what makes that refusal mean "a sign error ` +
        `reached the seam".`,
    };
  const stack = board.stack;
  if (!stack)
    return {
      refusal:
        "this board states no cross-section, so there is nothing for a planar closed form to " +
        "integrate over and no material for a field to be over.",
    };
  const component = board.components.find((c) => c.footprintRef === bench.ref);
  // ALL of the regulator's OWN bodies, not just the first — a footprint that links more than one 3D
  // model is more than one body by construction (`board-3d-bridge.ts`'s `linkedPartFeature` loop), and
  // `conductionDomain`/`thermalDomain` mesh every one of them at the package's thermal conductivity.
  // Picking only the first would leave the rest cold with no source term, silently.
  const componentBodies = component?.featureIds ?? [];
  const body: string | readonly string[] | undefined =
    componentBodies.length === 0
      ? undefined
      : componentBodies.length === 1
        ? componentBodies[0]
        : componentBodies;
  if (!body)
    return {
      refusal:
        `"${bench.ref}" is not a placed component of this board, or its footprint produced no body, so ` +
        `there is nowhere for its watts to land. The kernel REFUSES a body its grid never rasterized ` +
        `rather than spreading them somewhere plausible.`,
    };
  const part = readParts(bench.graph).find((p) => p.params.ref === bench.ref);
  if (!part) return { refusal: `"${bench.ref}" is not a part this document declares.` };
  const pins = powerPinsOf(bench.ref, part);
  if ("refusal" in pins) return pins;
  if (pins.ground === null)
    return {
      refusal:
        `"${bench.ref}" declares no ground pin (a "power_in" pin whose name is a ground name), so the ` +
        `bench supply and the load have no return to attach to. Attaching them to a net picked some ` +
        `other way would be a circuit nobody drew.`,
    };

  const { bodies, substrate, refusal: domainRefusal } = conductionDomain(board, bench.packages);
  if (domainRefusal) return { refusal: domainRefusal };
  void bodies;

  const sim = simulateBoard(bench.graph, stack, {
    frequencyHz: bench.frequencyHz,
    referencePlaneLayer: bench.referencePlaneLayer,
  });

  // ── THE FACTS, each from the ONE place that knows it ────────────────────────────────────────────
  const conductors = readConductors(bench.graph);
  const facts: BoardThermalFacts = {
    // A LAMINATED CROSS-SECTION IS STATED. A moulded interconnect declares its copper on an unwrapped
    // atlas and has no ply stack; this one has.
    board: true,
    // EVERY CONDUCTOR IS ON ITS LAYER'S OWN DATUM PLANE. `ConductorMount` says it in its own words:
    // *"No `mount` means the run's points are BOARD MILLIMETRES on the layer's generated datum
    // plane"*, and a `mount` of kind `unwrap` means they are coordinates in a FLATTENED ATLAS of a
    // curved surface. One run on an atlas and the cross-section is not constant along it.
    coplanar: conductors.every(
      (c) => c.params.kind === "via" || !("mount" in c.params && c.params.mount),
    ),
    // MEASURED OFF THE POURS, by the splice itself — several nets pouring the reference layer is a
    // SPLIT PLANE, which is the single most common cause of a planar extraction being confidently
    // wrong. This is the same value `spliceParasitics` handed to `extractTrack`.
    referencePlaneContinuous: sim.splice.referencePlane.pouring.length <= 1,
    electricalLength: bench.electricalLength,
  };

  const spliced = sim.board;
  const supplyNet = netPieceHolding(spliced, bench.ref, pins.supply);
  const outputNet = netPieceHolding(spliced, bench.ref, pins.output);
  const groundNet = netPieceHolding(spliced, bench.ref, pins.ground);
  if (!supplyNet || !outputNet || !groundNet)
    return {
      refusal:
        `"${bench.ref}"'s power pins (${pins.supply} in, ${pins.output} out, ${pins.ground} return) ` +
        `are not all on the board's netlist, so the bench supply and load have nowhere to attach.`,
    };

  // WHERE THE SUPPLY ENTERS — a CONTROL now (see BoardBench.entry's docblock), validated rather than
  // chosen: it has to be a real pin the splice put SOMEWHERE on the netlist. It is ordinarily a
  // DIFFERENT net PIECE than `supplyNet` — `spliceParasitics` cuts the physical rail at every
  // parasitic resistor it inserts, and the whole point of a farther-out entry is that the extracted
  // copper resistance sits electrically BETWEEN it and the regulator's own pin, joined by those
  // resistors rather than by net-name identity.
  const entry = bench.entry;
  const entryNet = netPieceHolding(spliced, entry.ref, entry.pin);
  if (!entryNet)
    return {
      refusal:
        `the declared supply entry "${entry.ref}" pin "${entry.pin}" is not on this board's netlist ` +
        `at all, so there is nowhere for the bench source to attach.`,
    };

  const passOhm = regulatorDissipationW(bench) / (bench.loadA * bench.loadA);
  const netlist: Netlist = {
    nets: spliced.nets.map((n) => {
      const nodes = [...n.nodes];
      if (n.name === entryNet) nodes.push({ ref: BENCH_SUPPLY, pin: "1" });
      if (n.name === groundNet)
        nodes.push({ ref: BENCH_SUPPLY, pin: "2" }, { ref: BENCH_LOAD, pin: "2" });
      if (n.name === supplyNet) nodes.push({ ref: BENCH_PASS, pin: "1" });
      if (n.name === outputNet)
        nodes.push({ ref: BENCH_PASS, pin: "2" }, { ref: BENCH_LOAD, pin: "1" });
      return { ...n, nodes };
    }),
    components: [
      ...spliced.components,
      {
        ref: BENCH_SUPPLY,
        value: String(bench.supplyV),
        footprint: "",
        libId: "bench",
        uuidPath: "",
      },
      // The pass element, as the RESISTANCE that dissipates `regulatorDissipationW` at this current:
      // R = P / I². Written through that function rather than as `(Vin - Vout) / I` so the number the
      // caption quotes and the number the solver receives cannot be two arithmetics.
      { ref: BENCH_PASS, value: String(passOhm), footprint: "", libId: "bench", uuidPath: "" },
      // The load. It is not on this board, and the overlay reports its watts as unplaced.
      {
        ref: BENCH_LOAD,
        value: String(bench.outputV / bench.loadA),
        footprint: "",
        libId: "bench",
        uuidPath: "",
      },
    ],
  };

  // ── WHERE EACH WATT LANDS ──────────────────────────────────────────────────────────────────────
  //
  // ALL of a component's bodies, never just `featureIds[0]`. A footprint that links more than one 3D
  // model produces more than one body (`board-3d-bridge.ts`'s `linkedPartFeature` loop pushes one
  // feature id per linked model reference), and `conductionDomain`/`thermalDomain` mesh every one of
  // them into the domain at the package's own thermal conductivity. Handing the whole component's
  // watts to `featureIds[0]` alone leaves its OTHER bodies meshed, solved and thermally coupled to
  // their neighbours with no source term of their own — no refusal, no test, and total watts still
  // balance at the seam (the watts are on a body of the right component, just not all of them), so
  // `refuseSeamImbalance` cannot see it. `applyBoardDissipation` splits a multi-body target's watts
  // evenly across every body it names, so the map has to hand it every body, not the first.
  const bodyOfRef = new Map(
    board.components.map((c): [string, string | readonly string[] | undefined] => [
      c.footprintRef,
      c.featureIds.length === 0
        ? undefined
        : c.featureIds.length === 1
          ? c.featureIds[0]!
          : c.featureIds,
    ]),
  );
  const slab = bodyThickness(board.document, substrate!);
  const copperByNet = new Map(sim.copper.map((c) => [c.net, c.conductors]));
  const regionOfNet = new Map<string, ReturnType<typeof netCopperExtent>>();
  const targetOf = (ref: string): DissipationTarget | null => {
    // THE PASS ELEMENT IS THE REGULATOR. Two namespaces joined by an explicit mapping: `RPASS` is the
    // solver's name for it and the body it heats is the regulator's package.
    if (ref === BENCH_PASS) return { bodyId: body };
    // A PARASITIC IS THE COPPER'S OWN I²R, and the copper is not a body of this domain — so it lands
    // in the SUBSTRATE, at that net's own extent. Never smeared over the slab.
    const net = sim.splice.parasiticNets.get(ref);
    if (net !== undefined) {
      if (!regionOfNet.has(net))
        regionOfNet.set(net, netCopperExtent(copperByNet.get(net) ?? [], slab));
      const region = regionOfNet.get(net) ?? null;
      // A NET WHOSE COPPER THIS DOCUMENT CANNOT LOCATE IS NOT PLACED. Returning the substrate with no
      // region would smear it, which is the one thing this branch exists to prevent.
      return region === null ? null : { bodyId: substrate!, region };
    }
    const placed = bodyOfRef.get(ref);
    return placed === undefined ? null : { bodyId: placed };
  };

  return {
    facts,
    netlist,
    electricalLength: bench.electricalLength,
    targetOf,
    substrate: substrate!,
    // THE LOAD IS THE BENCH'S. It dissipates, it has no body on this board, and saying "the field is
    // cooler than the board by 132 mW" about it would be false.
    offBoard: [BENCH_LOAD],
    gridCells: bench.gridCells ?? BOARD_GRID_CELLS,
    electrodes: bench.electrodes,
    ambientK: bench.ambientK,
    packages: bench.packages,
    ...(bench.tolerance !== undefined ? { tolerance: bench.tolerance } : {}),
    ...(bench.maxIterations !== undefined ? { maxIterations: bench.maxIterations } : {}),
  };
}
