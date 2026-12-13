/**
 * THE CIRCUIT'S CONDUCTORS, LOWERED INTO 3D BODIES — the one place copper becomes geometry.
 *
 * ── WHAT THIS REPLACES ────────────────────────────────────────────────────────────────────────────
 *
 * `EdaCopper` was a flat 2D list hanging off a net's params — `tracks: {start, end, width, layer}[]`,
 * `arcs`, `vias`, and `zones` riding as verbatim KiCad `SList` s-expressions. Everything that wanted
 * copper read that list and re-derived what it needed from it: the 3D projection built merged
 * per-layer MESHES, the parasitic extraction rebuilt a segment graph, the renderer drew capsules. Three
 * consumers, three derivations, one shape that could not express a conductor on a curved surface.
 *
 * Here there is ONE lowering. A conductor node becomes a sketch and a conductor FEATURE in an ordinary
 * 3D document, and `@commandagi/app-3d-design`'s `conductorPlan` — the same function the CAD
 * editor's rebuild calls — turns it into the region and the thickness a body is made from. Everything
 * downstream reads that plan. There is no second ladder here: `route` and `offset` are consumed from
 * `@commandagi/2d-core/geometry` through that one door and are not re-implemented anywhere in this
 * package.
 *
 * ── WHY THE LOWERING LIVES IN `app-eda` AND NOT IN `app-3d-design` ───────────────────────────────
 *
 * The same reason `model/layer-planes.ts` does: `app-eda` depends on `app-3d-design` and not the
 * reverse. The 3D package knows what a conductor IS; it does not know what a `.kicad_pcb` layer stack
 * is, or that a board's copper is filed under nets. The DERIVATION between them belongs on this side.
 *
 * ── WHAT IS REFUSED, AND NAMED ───────────────────────────────────────────────────────────────────
 *
 * Circular copper uses the shared analytic three-point centreline and the same offset/body ladder.
 *
 * PURE: graph + stack in, a 3D document and plans out. No DOM, no IO, no kernel.
 */

import type { ThreeDDocument } from "@commandagi/3d-core/types";
import type {
  CopperLayerRef,
  CopperPourFeature,
  GenerateViaFeature,
  PcbTraceFeature,
  PlaneRef,
  SketchFeature,
} from "@commandagi/3d-core/types";
import type { ConductorElectrical } from "@commandagi/3d-core/materials";
import type { ConductorPlan } from "@commandagi/3d-core/conductor";
import {
  COPPER_CONDUCTIVITY_S_PER_M,
  conductorPlan,
  viaPlan,
  type ViaPlan,
} from "@commandagi/3d-core/conductor";
import { emptySketch, insertPoint, type Sketch } from "@commandagi/2d-core/sketch";
import { withResolvedDatumPlanes } from "@commandagi/3d-core/datum-planes";
import { bindTraceEndpoint } from "@commandagi/3d-core/binding";
import { padId } from "@commandagi/3d-core/terminals";
import type { GeometryRefusal } from "@commandagi/2d-core/geometry";

import {
  readConductors,
  readParts,
  type EdaConductor,
  type EdaConductorNode,
  type Pt2,
} from "./circuit";
import type { LayerStack, StackLayer } from "./layer-stack";
import { derivedLayers, generateLayerPlanes } from "./layer-planes";
import type { OpGraph } from "@commandagi/document/graph";

import { literals } from "@commandagi/document/graph";
/** One conductor's lowering: the features it authored, and the plan they produce — or the refusal. */
export interface LoweredConductor {
  /** The `eda.conductor` node id. The join key back to the document and to its net. */
  id: string;
  source: EdaConductor;
  /** The conductor feature's id in the generated document. */
  featureId: string;
  /** The 2D→3D plan, for a run or a pour. */
  plan?: ConductorPlan;
  /** The barrel plan, for a via. */
  barrels?: ViaPlan;
  /** Why this conductor produced no body. Present exactly when neither plan is. */
  refusal?: string;
}

export interface LoweringOptions {
  /**
   * The document the features are authored into.
   *
   * Its `planes` must already hold the RESOLVED layer planes — see {@link boardPlaneDocument}, which
   * is the only correct way to build one. Passing a document whose datum-plane features exist but
   * have not been resolved makes every conductor on it report `layer-plane-missing`.
   */
  doc: ThreeDDocument;
  /** Layer name → the datum plane that layer's sketches are drawn on. */
  planeOf: ReadonlyMap<string, string>;
  /** The cross-section, which is where a layer's finished copper thickness comes from. */
  stack: LayerStack;
}

/**
 * THE ELECTRICAL DECLARATION FOR ONE COPPER LAYER, read from the cross-section. Module-private: it is
 * a step of the lowering, and every caller reaches it through {@link lowerConductors}.
 *
 * A conductor REFUSES rather than defaults on every one of these (`unstatedConductorProperty`), so
 * this reads what the stack states and states nothing it does not. A layer with no thickness produces
 * no conductor, by the same rule that makes the board's solid not derivable — see `./layer-stack`.
 *
 * The conductivity falls back to ANNEALED COPPER only when the stack's own material states none, and
 * that is not a silent default: `COPPER_CONDUCTIVITY_S_PER_M` is IEC 60028's 100 % IACS value, the
 * one number a board house quotes when it quotes nothing else, and it is named in the report the
 * caller gets. A `dk` the stack does not state is refused, because the dielectric around a trace is
 * exactly the number an invented value would make plausible and wrong.
 */
function layerElectrical(stack: LayerStack, layerName: string): ConductorElectrical | string {
  const index = stack.layers.findIndex((l) => l.name === layerName);
  const layer = index < 0 ? undefined : stack.layers[index];
  if (!layer) return `the cross-section "${stack.id}" does not describe layer "${layerName}"`;
  if (layer.role !== "conductor")
    return `layer "${layerName}" has role "${layer.role}" — copper cannot live on it`;
  if (layer.thickness === undefined)
    return `layer "${layerName}" states no thickness, so a conductor on it has no finished thickness`;
  const dk = nearestDielectric(stack, index);
  if (dk === undefined)
    return (
      `the cross-section "${stack.id}" states no dielectric constant next to layer "${layerName}", so the ` +
      `permittivity around its copper is unknown. A Dk invented here would be believed.`
    );
  return {
    conductivitySPerM: layer.material?.conductivity ?? COPPER_CONDUCTIVITY_S_PER_M,
    finishedThicknessMm: layer.thickness,
    dielectricEpsR: dk,
  };
}

/**
 * The Dk of the dielectric this conductor sits against, searching outward from the layer.
 *
 * Outward from the CONDUCTOR rather than "the first dielectric in the stack": on a four-layer board
 * the inner layers sit against different plies, and reading the topmost one would give every layer
 * the same number. Nothing is averaged and nothing is interpolated — the nearest stated one, or none.
 */
function nearestDielectric(stack: LayerStack, from: number): number | undefined {
  const dkOf = (l: StackLayer | undefined): number | undefined =>
    l && (l.role === "dielectric" || l.role === "substrate") ? l.material?.dk : undefined;
  for (let d = 1; d < stack.layers.length; d++) {
    const below = dkOf(stack.layers[from + d]);
    if (below !== undefined) return below;
    const above = dkOf(stack.layers[from - d]);
    if (above !== undefined) return above;
  }
  return undefined;
}

/**
 * Ordinary PCB coordinates have Y downward; the right-handed 3D layer planes have Y upward.
 * Reflection is its own inverse, so both the lowering and the planar electrical reader use this
 * same boundary. Explicit unwrap coordinates already belong to their atlas and must not be flipped.
 */
export function conductorToBoardPoint(source: EdaConductor, point: Pt2): Pt2 {
  const mount = source.kind === "run" || source.kind === "pour" ? source.mount : undefined;
  return mount ? { x: point.x, y: point.y } : { x: point.x, y: -point.y };
}

/**
 * A sketch holding one conductor's points, in the mount's own (u, v) millimetres.
 *
 * The mount arrives as a `PlaneRef` rather than a plane id, because those (u, v) are a DATUM PLANE's
 * for an ordinary board and an UNWRAPPED ATLAS's for a conductor on a moulded surface — and W16 put
 * the atlas inline on the sketch's own plane reference precisely so a caller hands one value over
 * instead of branching. `conductorPlan` then reads that reference; nothing here tests the kind.
 */
function pointSketch(
  id: string,
  plane: PlaneRef,
  points: readonly { x: number; y: number; id?: string }[],
): {
  feature: SketchFeature;
  ids: string[];
} {
  // Built through graphics' own editing (`insertPoint`), not by writing records: the sketch document and
  // how an entity enters it are @commandagi/2d-core/sketch's (S11), so this lowering cannot drift from
  // what every other sketch surface writes — and `check-graphics-substrate` rule 6 forbids a second model.
  const sketch: Sketch = emptySketch();
  const ids: string[] = [];
  for (const [index, p] of points.entries()) {
    ids.push(insertPoint(sketch, p.x, p.y, p.id === undefined ? `${id}_p${index}` : `${id}_named_${p.id}`));
  }
  return {
    feature: { id, name: id, type: "sketch", plane, sketch },
    ids,
  };
}

/**
 * LOWER EVERY CONDUCTOR IN THE DOCUMENT into the 3D document, and plan each one.
 *
 * The document is mutated in place — it is the caller's own fresh projection, and threading a new
 * copy per conductor through a board with a thousand of them is the sort of thing that turns a
 * projection into a profiler entry.
 */
export function lowerConductors(graph: OpGraph, options: LoweringOptions): LoweredConductor[] {
  const out: LoweredConductor[] = [];
  for (const conductor of readConductors(graph)) {
    out.push(lowerConductor(conductor, options));
  }
  return out;
}

/**
 * One conductor, lowered.
 *
 * MODULE-PRIVATE. The board-wide {@link lowerConductors} is the door, and a per-conductor entry point
 * whose only outside references are tests is a well-tested pure function nothing calls.
 */
function lowerConductor(conductor: EdaConductorNode, options: LoweringOptions): LoweredConductor {
  const { doc, planeOf, stack } = options;
  const source = conductor.params;
  const id = conductor.node.id;
  const featureId = `cu_${id}`;
  const refuse = (detail: string): LoweredConductor => ({ id, source, featureId, refusal: detail });

  if (source.kind === "run" || source.kind === "arc") {
    const namedPoints = source.points.flatMap((point) =>
      point.id === undefined ? [] : [point.id],
    );
    if (new Set(namedPoints).size !== namedPoints.length)
      return refuse(`conductor "${id}" has ambiguous run point identities`);
  }

  const layerNames =
    source.kind === "run" || source.kind === "arc" ? [source.layer] : source.layers;
  if (layerNames.length === 0) return refuse(`conductor "${id}" names no copper layer`);

  // WHERE THE SKETCH IS MOUNTED — the conductor's own declaration, or the layer's datum plane.
  //
  // An UNWRAP mount is a conductor on a moulded surface, and its `layer` names a copper layer that
  // has NO plane: the atlas is the only account of where the copper lies, and it rides inline on the
  // sketch's `PlaneRef` (W16). Demanding a datum plane for it would refuse the one case
  // `conductorPlan`'s unwrap arm exists to serve — which, until the document could carry a mount, had
  // no production caller at all and was reachable only from a test fixture (W5, clause 4).
  const mount = source.kind === "run" || source.kind === "pour" ? source.mount : undefined;
  const layers: CopperLayerRef[] = [];
  for (const name of layerNames) {
    if (mount) {
      // The layer is still NAMED — it is what the cross-section states this copper's thickness and
      // permittivity from — it simply has no plane, and `CopperLayerRef.plane` is optional for
      // exactly this reason.
      layers.push({ name });
      continue;
    }
    const plane = planeOf.get(name);
    if (!plane)
      return refuse(
        `conductor "${id}" is on copper layer "${name}", for which the cross-section generated no datum ` +
          `plane. Copper cannot be placed at an elevation the stack does not state.`,
      );
    layers.push({ name, plane });
  }
  const electrical = layerElectrical(stack, layerNames[0]!);
  if (typeof electrical === "string") return refuse(`conductor "${id}": ${electrical}`);

  if (mount && source.kind === "via") {
    // Unreachable by the type, and stated anyway: a BARREL joins parallel planes at declared offsets,
    // which is what gives it a length. There is nothing for it to join on a curved surface.
    return refuse(`conductor "${id}" is a via, which cannot be mounted on an unwrapped surface`);
  }
  const planeRef: PlaneRef = mount
    ? { type: "unwrap", domain: mount.domain }
    : { type: "datum", plane: layers[0]!.plane! };
  const sketchId = `s_${featureId}`;
  const { feature: sketch, ids } = pointSketch(
    sketchId,
    planeRef,
    source.points.map((point) => ({
      ...conductorToBoardPoint(source, point),
      ...("id" in point && typeof point.id === "string" ? { id: point.id } : {}),
    })),
  );
  doc.features[sketchId] = sketch;

  const named = (result: ConductorPlan | GeometryRefusal): LoweredConductor =>
    "kind" in result
      ? refuse(`${result.code}: ${result.detail}`)
      : { id, source, featureId, plan: result };

  switch (source.kind) {
    case "run":
    case "arc": {
      const feature: PcbTraceFeature = {
        id: featureId,
        name: `Run ${source.layer}`,
        type: "pcbTrace",
        path: { sketch: sketchId, points: ids },
        layer: layers[0]!,
        rule: source.kind === "run" ? source.rule : "any",
        ...(source.kind === "arc" ? { centreline: "arc-through-three-points" as const } : {}),
        width: source.widthMm,
        conductor: electrical,
        operation: "new",
      };
      doc.features[featureId] = feature;
      return named(conductorPlan(doc, feature));
    }
    case "pour": {
      const feature: CopperPourFeature = {
        id: featureId,
        name: `Pour ${source.layers.join("-")}`,
        type: "copperPour",
        path: { sketch: sketchId, points: ids },
        layer: layers[0]!,
        // A pour's boundary is drawn, not routed: its corners are where the author put them, so the
        // angle rule that shapes a RUN has nothing to insert here.
        rule: "any",
        conductor: electrical,
        operation: "new",
      };
      doc.features[featureId] = feature;
      return named(conductorPlan(doc, feature));
    }
    case "via": {
      const feature: GenerateViaFeature = {
        id: featureId,
        name: `Via ${source.layers.join("-")}`,
        type: "generateVia",
        at: { sketch: sketchId, points: ids },
        layers,
        drillMm: source.drillMm,
        padDiameterMm: source.padDiameterMm,
        conductor: electrical,
        operation: "new",
      };
      doc.features[featureId] = feature;
      const plan = viaPlan(doc, feature);
      if ("kind" in plan) return refuse(`${plan.code}: ${plan.detail}`);
      return { id, source, featureId, barrels: plan };
    }
  }
}

/** Layer name → generated datum plane, from the stack the document was built with. */
export function layerPlaneMap(stack: LayerStack): Map<string, string> {
  const out = new Map<string, string>();
  for (const layer of derivedLayers(stack)) {
    if (layer.planeId) out.set(layer.name, layer.planeId);
  }
  return out;
}

/**
 * A DOCUMENT CARRYING NOTHING BUT THE CROSS-SECTION'S LAYER PLANES, RESOLVED.
 *
 * Two steps, and skipping the second is a trap this package has already paid for: `generateLayerPlanes`
 * authors datum-plane FEATURES, while a conductor resolves its layer through `doc.planes`, the
 * RESOLVED map. A document whose planes had been generated and not resolved reports
 * `layer-plane-missing` for every conductor on it — geometry that exists, reported as absent.
 * `withResolvedDatumPlanes` is the join, and it is the same arithmetic the kernel rebuild uses rather
 * than a second copy of it.
 *
 * `datumOffsetMm: 0` puts offset 0 of the cross-section at the builtin XY plane, which is the truth
 * for a document whose geometry is authored from the copper. A projection that anchors its board
 * somewhere else states its own offset — see `lib/model/board-3d-bridge.ts`.
 */
export function boardPlaneDocument(stack: LayerStack): {
  doc: ThreeDDocument;
  planeOf: Map<string, string>;
} {
  const doc: ThreeDDocument = {
    id: `planes:${stack.id}`,
    name: "Layer planes",
    units: "mm",
    planes: {
      plane_xy: {
        id: "plane_xy",
        name: "Board (XY)",
        origin: [0, 0, 0],
        normal: [0, 0, 1],
        xAxis: [1, 0, 0],
        builtin: "XY",
      },
    },
    features: {},
    presentation: { order: [] },
    parameters: {},
    bodyMeta: {},
  };
  const generated = generateLayerPlanes(doc, stack, { base: "plane_xy", datumOffsetMm: 0 });
  return { doc: withResolvedDatumPlanes(generated.doc), planeOf: layerPlaneMap(stack) };
}

// ── The declared bindings: circuit terminals → the 3D binding graph ────────────────────────────────

/** One conductor's binding pass: what bound, and every declared terminal that could not. */
export interface ConductorBindingReport {
  /** How many `(point, pad)` bindings were written. */
  bound: number;
  /** Declared terminals that produced no binding, and the sentence saying why. */
  refusals: { conductor: string; reason: string }[];
}

/**
 * BIND EVERY DECLARED CONDUCTOR TERMINAL TO ITS PAD — the join that makes copper REALISE something.
 *
 * ── Why this exists, measured ──────────────────────────────────────────────────────────────────────
 *
 * `realisedNets` is a union-find over DECLARED bindings and the pads a barrel's own copper joins, and
 * `lowerConductor` wrote no bindings at all. So a circuit carrying a fully routed board projected into
 * a document whose every net was unrouted and whose every conductor was `RatsnestDiff.unbound` — a
 * state that field was added to REPORT (an imported board really does declare no bindings), never to
 * be the only answer this package could give. Surface (c) could therefore draw a crosshair and could
 * not ever stop drawing one, which is a picture that cannot be wrong and cannot be right.
 *
 * ── It resolves a DECLARATION; it never tests a coincidence ────────────────────────────────────────
 *
 * The input is {@link EdaConductorTerminal} — `(ref, pin socket)` or `(via node id)` — and the output
 * goes through `bindTraceEndpoint`, the ONE writer of a {@link TerminalBinding}, which refuses a pad
 * on another layer, a point the run does not pass through and a bind that would cycle. Grep this
 * function for a distance and you will not find one: WHICH pad a point lands on is stated by the
 * document, and this only turns the document's names into the projection's ids.
 *
 * `refusals` rather than a throw, for the same reason `ConductorProjection.refusals` is a list: one
 * conductor naming a part that is not on the board must not take the whole projection down, and a
 * silent skip is what made the absence invisible in the first place.
 */
export function bindConductorTerminals(
  doc: ThreeDDocument,
  graph: OpGraph,
): ConductorBindingReport {
  const out: ConductorBindingReport = { bound: 0, refusals: [] };

  /** Reference designator → the part node, and the part node → the placement that realises it. */
  const parts = readParts(graph);
  const partsOfRef = new Map<string, typeof parts>();
  for (const part of parts) {
    const matches = partsOfRef.get(part.params.ref) ?? [];
    matches.push(part);
    partsOfRef.set(part.params.ref, matches);
  }
  const placementOfPart = new Map<string, string>();
  for (const id of Object.keys(doc.features).sort()) {
    const feature = doc.features[id];
    if (feature?.type !== "externalPart" || !feature.footprint?.part) continue;
    // A part realised by TWO placements is `partCorrespondence`'s refusal to make, not this one's:
    // it is the same ambiguity and it must be reported once, in the place that reports it with both
    // placement ids. First wins here only in the sense that the ratsnest refuses the document anyway.
    if (!placementOfPart.has(feature.footprint.part))
      placementOfPart.set(feature.footprint.part, id);
  }

  for (const conductor of readConductors(graph)) {
    const source = conductor.params;
    if (source.kind === "via") continue;
    const terminals = source.terminals ?? [];
    if (terminals.length === 0) continue;
    const featureId = `cu_${conductor.node.id}`;
    const trace = doc.features[featureId];
    if (!trace || (trace.type !== "pcbTrace" && trace.type !== "copperPour")) {
      // The conductor produced no body — an arc, a layer the stack does not declare. Its own refusal
      // is already carried by `ConductorProjection.refusals`; repeating it here would be a second row.
      continue;
    }
    const layer = trace.layer.name;
    const points = trace.path.points;
    for (const terminal of terminals) {
      const sourceIndex =
        terminal.pointId && (source.kind === "run" || source.kind === "arc")
          ? source.points.findIndex((p) => p.id === terminal.pointId)
          : terminal.point;
      const pointId = points[sourceIndex];
      if (pointId === undefined) {
        out.refusals.push({
          conductor: conductor.node.id,
          reason:
            `it binds point ${terminal.point}, and it has ${points.length} point(s). A binding names ` +
            `the point it holds, so an index past the end of the run names nothing.`,
        });
        continue;
      }
      let pad: string;
      if ("run" in terminal) {
        const target = doc.features[`cu_${terminal.run}`];
        const targetSource = readConductors(graph).find((c) => c.node.id === terminal.run)?.params;
        const matches =
          targetSource?.kind === "run" || targetSource?.kind === "arc"
            ? targetSource.points
                .map((p, i) => (p.id === terminal.runPoint ? i : -1))
                .filter((i) => i >= 0)
            : [];
        const targetPoint =
          target?.type === "pcbTrace" && matches.length === 1
            ? target.path.points[matches[0]!]
            : undefined;
        if (!targetPoint || target?.type !== "pcbTrace" || target.layer.name !== layer) {
          out.refusals.push({
            conductor: conductor.node.id,
            reason: `Run junction "${terminal.run}" names no point on this copper layer.`,
          });
          continue;
        }
        pad = padId(target.id, layer, targetPoint);
      } else if ("via" in terminal) {
        // A barrel's pad id is derived from ITS OWN lowering: one sketch, one point, one pad per
        // layer it touches. Derived rather than looked up, exactly as `padId` is everywhere else.
        pad = padId(`cu_${terminal.via}`, layer, `s_cu_${terminal.via}_p0`);
      } else {
        const matches = partsOfRef.get(terminal.ref) ?? [];
        if (matches.length > 1) {
          out.refusals.push({
            conductor: conductor.node.id,
            reason: `it binds a pin of "${terminal.ref}", whose package reference is ambiguous in this circuit.`,
          });
          continue;
        }
        const part = matches[0];
        if (!part) {
          out.refusals.push({
            conductor: conductor.node.id,
            reason: `it binds a pin of "${terminal.ref}", which is not a part of this circuit.`,
          });
          continue;
        }
        const pins = part.params.pins.filter((p) => p.id === terminal.pin);
        if (pins.length > 1) {
          out.refusals.push({
            conductor: conductor.node.id,
            reason: `it binds socket "${terminal.pin}" of "${terminal.ref}", whose native pin identity is ambiguous.`,
          });
          continue;
        }
        const pin = pins[0];
        if (!pin) {
          out.refusals.push({
            conductor: conductor.node.id,
            reason: `it binds socket "${terminal.pin}" of "${terminal.ref}", which that part does not have.`,
          });
          continue;
        }
        const placement = placementOfPart.get(part.node.id);
        if (!placement) {
          out.refusals.push({
            conductor: conductor.node.id,
            reason:
              `it binds pin ${pin.number} of "${terminal.ref}", which this board projects no ` +
              `placement for — the footprint produced no pads, so there is no terminal to bind to.`,
          });
          continue;
        }
        pad = padId(placement, layer, pin.number);
      }
      const outcome = bindTraceEndpoint(doc, {
        trace: featureId,
        point: pointId,
        hit: { kind: "pad", pad },
      });
      if (outcome.kind === "refused") {
        out.refusals.push({
          conductor: conductor.node.id,
          reason: `${outcome.code}: ${outcome.detail}`,
        });
        continue;
      }
      // `bindTraceEndpoint` is pure, so the bound document is the one every later bind must read.
      Object.assign(doc, outcome.doc);
      out.bound++;
    }
  }
  return out;
}
