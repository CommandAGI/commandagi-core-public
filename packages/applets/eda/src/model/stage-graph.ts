// EDA ⇄ THE STAGE GRAPH — an electronic design as bundles, representations and stages.
//
// The stage graph (`@commandagi/document/stage`) is not a 3D structure. It is a substrate for
// saying: here are the THINGS, here is every DESCRIPTION of each of them, here is which description is
// live, and here is what runs on it in what order. An electronic design is that shape exactly, and saying
// so is what makes a PCB and an IC the SAME graph at different rungs instead of two apps sharing utilities.
//
// ── THE MAPPING, VERIFIED AGAINST THE ENGINES RATHER THAN ASSUMED ───────────────────────────────────
//
//   component → BUNDLE MEMBER.        A placed part is one thing with several descriptions of itself.
//   net       → BUNDLE MEMBER.        A net is a thing too, at a COARSER rung: one equipotential domain,
//                                     with a connectivity description (its pins) and, once routed, a
//                                     planar one (its copper). It is the subject a routing or
//                                     signal-integrity stage governs.
//   schematic → a `graph` REPRESENTATION. `computeNetlist` produces exactly this — which pins sit on which
//                                     net, and nothing about where anything is.
//   layout    → a `planar` REPRESENTATION of the SAME members. Footprint pads on copper layers (PCB) or
//                                     mask polygons on mask layers (IC).
//   3D form   → a `brep` REPRESENTATION, and this splits in two (see below): the SUBSTRATE's solid is
//                                     DERIVED from planar + stack, the COMPONENT PACKAGES are ACQUIRED.
//   device    → a `state` REPRESENTATION at the `device` rung — present ONLY when the schematic actually
//                                     carries a simulation model for that symbol.
//   SPICE     → a `solver` STAGE over the connectivity representation, carrying the deck in its params.
//   sheets    → `container` NODES. A hierarchical schematic sheet is a subgraph with an explicit boundary,
//                                     which is what a container already is. There is no second nesting.
//   Gerber/drill/pick-and-place/GDSII-out → an `output` TAP with role `"export"`. A fabrication artifact
//                                     is what LEAVES the document, not a description of anything in it.
//   ERC / DRC → NEITHER. They are CHECKS: predicates over a representation that yield violations. They are
//                                     not members (a clearance error is not a thing in the world) and not
//                                     representations (they describe no object). Modelling them as objects
//                                     would put every rule violation on the wire as a member with no
//                                     geometry, and every stage downstream would have to filter them out.
//
// ONE MAPPING FROM THE BRIEF DOES NOT SURVIVE CONTACT WITH THE CODE, and is recorded here rather than
// quietly re-interpreted: **a netlist is not a set of `couple` edges.** A `couple` node is an exchange of a
// NAMED QUANTITY between two STAGES at different rungs, over the members both of them govern; `stagePlan`
// compiles it into a `CouplingLink` whose endpoints the runtime resolves by ranking stages by scale. A net
// is an ADJACENCY between members at ONE rung, and there is no node type for that — deliberately, because
// per-member adjacency is a solver's own structure. So connectivity travels the way every other solver's
// structure travels: in the stage's `params` (exactly as `bio`'s vessel stage carries its network and its
// muscle stage carries its muscle-tendon units), and as `graph` representations on the members. Where a
// `couple` IS honest here is between RUNGS — a net-rung field solve and a device-rung compact model
// exchanging terminal voltages — and that is the only place this module ever emits one.
//
// ── DERIVED VERSUS ACQUIRED, WHICH IS THE WHOLE POINT OF THE STACK ──────────────────────────────────
//
// A board's solid is not a file somebody exported. It is the planar copper, mask and silkscreen geometry
// the design already contains, extruded between the elevations a CROSS-SECTION fixes. So the substrate's
// `brep` is DERIVED, and it is derived by a `produce` node — the substrate's own word for "objects that did
// not exist before this node", authored as a visible program rather than computed in TypeScript and handed
// over as a fact. Change a copper weight and the solid changes, in the document, where you can see why.
//
// A component's package body is the opposite: an ACQUIRED artifact, a STEP or WRL file the footprint names
// with `(model …)`. That representation is DECLARED with an `asset` key and left unresolved until something
// routes to it — the atlas pattern. `footprintModelReferences` is where the reference comes from; this
// module never fabricates one, and a footprint with no model gets NO brep representation rather than a
// procedural box. (`lib/model/package-body.ts` synthesises such a box for the viewer; that is a RENDERING
// fallback, not a description the document carries, and promoting it here would be inventing geometry.)
//
// ── WHAT THE DOCUMENTS ACTUALLY CARRY ───────────────────────────────────────────────────────────────
//
// Real, read straight out of the files:   the netlist (`computeNetlist`), every symbol's pins/value/libId,
// every footprint's pads with their layers/nets/positions, every track/via/zone with its net and layer, the
// copper layer NAMES, the overall board thickness, the net-class design rules, the `(model …)` references,
// and a GDSII stream's per-layer polygons with its DB unit.
// Declared but not staged:                component package bodies (an `asset` key, resolved on demand).
// NOT THERE AT ALL, and therefore authored by the user:  the layer stack — per-layer thickness, copper
// weight, Dk/Df, core/prepreg, via spans, process name and node. See `./layer-stack.ts`, which defines the
// SHAPE and deliberately no values. Without it a design has planar geometry and no solid, and this module
// says so ({@link EdaStageReport.notDerivable}) rather than extruding an invented thickness.
//
// PURE: parses nothing, renders nothing, runs nothing. Documents in, `OpGraph` out.

import {
  stage,
  stageGraph,
  type BundleMember,
  type Representation,
  type ScaleLevel,
} from "@commandagi/document/stage";
import type { GraphNode, OpGraph } from "@commandagi/document/graph";
import type { GdsPolygon } from "@commandagi/app-3d-design/io/gdsii";
import { computeNetlist } from "../lib/engine/connectivity";
import { exportSpice, spiceAnalysisCard, type SpiceAnalysis } from "../lib/export/spice-netlist";
import { footprintModelReferences } from "../lib/model/board-3d-bridge";
import type { BoardView } from "../lib/model/board-view";
import type { SchDocument } from "../lib/model/sch-doc";
import type { DesignRules } from "../lib/model/design-rules";
import type { Netlist } from "../lib/model/types";
import {
  conductorLayers,
  layerElevations,
  unextrudableReason,
  type LayerStack,
} from "./layer-stack";

import { literals } from "@commandagi/document/graph";
// ── The input ────────────────────────────────────────────────────────────────────────────────────────

/**
 * A flattened GDSII mask layout, exactly as `@commandagi/app-3d-design/io/gdsii`'s `parseGdsPolygons` returns it.
 *
 * Typed against that function rather than re-modelled, because it is the real IC-layout path in this repo
 * and re-declaring the shape would be the first step towards two of them. NOTE what a flattened stream
 * genuinely does NOT say: which polygon belongs to which cell. That is why an IC's planar description
 * attaches to the DIE and not to its components — attributing it per-cell would be a guess.
 */
export interface MaskLayout {
  polygons: GdsPolygon[];
  libName?: string;
  /** Microns per database unit, straight from the stream's UNITS record. */
  unitUmPerDb: number;
}

/** The simulation-model properties a KiCad symbol may carry. Checked in order; the first present wins. */
const DEVICE_MODEL_FIELDS = ["Sim.Device", "Spice_Model", "Spice_Primitive", "Model"] as const;

/**
 * ONE electronic design, at ONE rung.
 *
 * `rung` is the entire difference between a board and a chip at this level, and everything else in this
 * interface is the same field doing the same job for either. That is the claim the whole module exists to
 * make checkable — see the PCB-vs-IC test.
 */
export interface EdaDesign {
  /** Stable id — the namespace member ids sit in. */
  id: string;
  name?: string;
  /**
   * WHICH RUNG the design's own object sits at. `board` for a PCB or a panel, `die` for an IC. Both are
   * rungs of ONE electronic ladder, which is why the same code builds both; the difference propagates into
   * every representation's `level` and into the resolution/solver stages, and nowhere else.
   */
  rung: Extract<ScaleLevel, "board" | "die">;
  /** The connectivity source. Absent = a layout with no schematic (a board imported on its own). */
  sch?: SchDocument;
  /** The PCB layout source. */
  pcb?: BoardView;
  /** The IC mask layout source. */
  masks?: MaskLayout;
  /** The cross-section. Authored — no document in this repo carries one. See `./layer-stack.ts`. */
  stack?: LayerStack;
  /** Net-class design rules, when the project states them. The PROCESS expressed as constraints. */
  rules?: DesignRules;
  /** Hierarchical sub-sheets. Each becomes a `container` — the substrate's own boundary, not a second one. */
  sheets?: EdaDesign[];
  /** The SPICE analysis card the circuit stage declares. Defaults to `.op`, which is what `exportSpice` does. */
  analysis?: string;
  /** Fabrication artifacts this design exports, by name (`gerber`, `drill`, `pick-and-place`, `gdsii`). */
  fabrication?: string[];
}

// ── Ids ──────────────────────────────────────────────────────────────────────────────────────────────

/** Member ids must be writable by every other node, so the same character rule the producers use applies. */
const ID_SAFE = /[^A-Za-z0-9_.:/-]+/g;

function slug(raw: string, fallback: string): string {
  const s = raw.replace(ID_SAFE, "_").replace(/^[^A-Za-z0-9]+/, "");
  return s || fallback;
}

/** Sanitize, then de-duplicate — two nets whose names differ only in punctuation must not become one. */
function uniqueSlug(raw: string, fallback: string, taken: Set<string>): string {
  const base = slug(raw, fallback);
  let out = base;
  for (let n = 2; taken.has(out); n++) out = `${base}_${n}`;
  taken.add(out);
  return out;
}

// ── Reading the documents ────────────────────────────────────────────────────────────────────────────

/** Everything the layout says about one placed part, keyed by reference designator. */
interface Placement {
  footprint: string;
  side: "top" | "bottom";
  at: { x: number; y: number };
  rot: number;
  layers: string[];
  pads: {
    number: string;
    net: string;
    layers: string[];
    at: { x: number; y: number };
    size: { w: number; h: number };
    padType: string;
  }[];
  /** `(model …)` references — ACQUIRED package bodies, declared and left unresolved. */
  models: { source: string; importer: string | null; side: "top" | "bottom" }[];
}

function readPlacements(pcb: BoardView): Map<string, Placement> {
  const out = new Map<string, Placement>();
  for (const fp of pcb.footprints()) {
    if (!fp.ref) continue;
    const side: "top" | "bottom" = fp.layer === "B.Cu" ? "bottom" : "top";
    out.set(fp.ref, {
      footprint: fp.libId,
      side,
      at: { x: fp.at.x, y: fp.at.y },
      rot: fp.rot,
      layers: [...new Set(fp.pads.flatMap((p) => p.layers))].sort(),
      pads: fp.pads.map((p) => ({
        number: p.number,
        net: p.netName,
        layers: p.layers,
        at: { x: p.at.x, y: p.at.y },
        size: { w: p.size.w, h: p.size.h },
        padType: p.padType,
      })),
      models: footprintModelReferences(fp).map((m) => ({
        source: m.source,
        importer: m.importer,
        side: m.side,
      })),
    });
  }
  return out;
}

/** The copper a net actually occupies on the board, or null when nothing was routed for it. */
interface NetCopper {
  layers: string[];
  tracks: number;
  vias: number;
  zones: number;
  /** Straight-line copper length in mm — the number a length-matching rule is written against. */
  lengthMm: number;
}

function readNetCopper(pcb: BoardView): Map<string, NetCopper> {
  const byCode = pcb.nets();
  const out = new Map<string, NetCopper>();
  const bucket = (code: number): NetCopper | null => {
    const name = byCode.get(code);
    if (!name) return null;
    let c = out.get(name);
    if (!c) out.set(name, (c = { layers: [], tracks: 0, vias: 0, zones: 0, lengthMm: 0 }));
    return c;
  };
  const addLayer = (c: NetCopper, layer: string): void => {
    if (!c.layers.includes(layer)) c.layers.push(layer);
  };
  for (const t of pcb.tracks()) {
    const c = bucket(t.net);
    if (!c) continue;
    c.tracks += 1;
    addLayer(c, t.layer);
    c.lengthMm += Math.hypot(t.points[1].x - t.points[0].x, t.points[1].y - t.points[0].y);
  }
  for (const a of pcb.arcs()) {
    const c = bucket(a.net);
    if (!c) continue;
    c.tracks += 1;
    addLayer(c, a.layer);
    // Chord length, not arc length: the arc's own mid point is carried in the document and this module
    // does not own the geometry engine. Recorded as a chord and named as one rather than approximated.
    c.lengthMm += Math.hypot(a.points[2].x - a.points[0].x, a.points[2].y - a.points[0].y);
  }
  for (const v of pcb.vias()) {
    const c = bucket(v.net);
    if (!c) continue;
    c.vias += 1;
    for (const l of v.layers) addLayer(c, l);
  }
  for (const z of pcb.zones()) {
    const c = bucket(z.net);
    if (!c) continue;
    c.zones += 1;
    for (const l of z.layers) addLayer(c, l);
  }
  for (const c of out.values()) c.layers.sort();
  return out;
}

/** The device model a symbol states, or null. NEVER synthesized — a missing model is a missing model. */
function deviceModelOf(
  fields: { name: string; value: string }[],
): { field: string; model: string } | null {
  for (const want of DEVICE_MODEL_FIELDS) {
    const hit = fields.find((f) => f.name === want && f.value.trim() !== "");
    if (hit) return { field: hit.name, model: hit.value.trim() };
  }
  return null;
}

// ── The bundle ───────────────────────────────────────────────────────────────────────────────────────

/** The layers (visibility groups) this module puts members in. What a layers panel toggles. */
export const EDA_LAYERS = {
  design: "eda:design",
  net: "eda:net",
  component: "eda:component",
  stack: "eda:stack",
} as const;

/** The members a design puts on the wire, plus what the bridge could and could not describe. */
export interface EdaBundle {
  members: BundleMember[];
  netlist: Netlist | null;
  /** Component member ids that carry a `graph` representation — the circuit stage's subject. */
  symbolic: string[];
  /** Member ids carrying a `planar` representation. */
  planar: string[];
  /** Member ids carrying a `brep` representation. All of these are ACQUIRED (declared `asset`) packages. */
  acquired: string[];
  /** Component member ids carrying a `device`-rung `state` representation — a real simulation model. */
  devices: string[];
}

/**
 * Every member of a design, with every description the documents actually support.
 *
 * A component gets up to FOUR representations of ONE thing: its schematic symbol (`graph`), its footprint
 * (`planar`), its package body (`brep`, acquired) and its device model (`state`, at the `device` rung).
 * Each is present exactly when the documents carry it, and absent otherwise.
 */
export function edaBundle(design: EdaDesign): EdaBundle {
  const netlist = design.sch ? computeNetlist(design.sch) : null;
  const placements = design.pcb ? readPlacements(design.pcb) : new Map<string, Placement>();
  const copper = design.pcb ? readNetCopper(design.pcb) : new Map<string, NetCopper>();
  const members: BundleMember[] = [];
  const symbolic: string[] = [];
  const planar: string[] = [];
  const acquired: string[] = [];
  const devices: string[] = [];
  const taken = new Set<string>();

  // ── The design itself: one member at its own rung ────────────────────────────────────────────────
  const designId = `${design.rung}:${slug(design.id, "design")}`;
  const designReps: Representation[] = [];
  if (netlist) {
    designReps.push({
      level: design.rung,
      kind: "graph",
      source: "sch",
      cost: netlist.nets.length,
      params: { nets: netlist.nets.length, components: netlist.components.length },
    });
  }
  if (design.pcb) {
    const layers = design.pcb.copperLayers();
    designReps.push({
      level: design.rung,
      kind: "planar",
      source: "pcb",
      cost: design.pcb.tracks().length + design.pcb.vias().length,
      params: {
        layers,
        conductorLayers: layers.length,
        // The one physical fact a board file states about its cross-section, kept as what it is.
        overallThicknessMm: design.pcb.thickness,
      },
    });
  }
  if (design.masks) {
    const byLayer = new Map<number, number>();
    for (const p of design.masks.polygons) byLayer.set(p.layer, (byLayer.get(p.layer) ?? 0) + 1);
    designReps.push({
      level: design.rung,
      kind: "planar",
      source: "gdsii",
      cost: design.masks.polygons.length,
      params: {
        layers: [...byLayer.keys()].sort((a, b) => a - b).map(String),
        polygons: design.masks.polygons.length,
        unitUmPerDb: design.masks.unitUmPerDb,
        ...(design.masks.libName ? { library: design.masks.libName } : {}),
      },
    });
  }
  if (designReps.length) {
    taken.add(designId);
    members.push({
      id: designId,
      ...(design.name ? { name: design.name } : {}),
      layer: EDA_LAYERS.design,
      representations: designReps,
    });
    if (designReps.some((r) => r.kind === "planar")) planar.push(designId);
  }

  // ── Nets ─────────────────────────────────────────────────────────────────────────────────────────
  for (const net of netlist?.nets ?? []) {
    const id = `net:${uniqueSlug(net.name, `n${net.code}`, taken)}`;
    const reps: Representation[] = [
      {
        level: "net",
        kind: "graph",
        source: "sch",
        cost: net.nodes.length,
        params: {
          code: net.code,
          netName: net.name,
          nodes: net.nodes.map((n) => `${n.ref}.${n.pin}`),
        },
      },
    ];
    const cu = copper.get(net.name);
    if (cu) {
      reps.push({
        level: "net",
        kind: "planar",
        source: "pcb",
        cost: cu.tracks + cu.vias,
        params: { ...cu, netName: net.name },
      });
      planar.push(id);
    }
    members.push({ id, name: net.name, layer: EDA_LAYERS.net, representations: reps });
  }

  // ── Components ───────────────────────────────────────────────────────────────────────────────────
  const netsOf = new Map<string, { pin: string; net: string }[]>();
  for (const net of netlist?.nets ?? []) {
    for (const n of net.nodes) {
      const list = netsOf.get(n.ref);
      if (list) list.push({ pin: n.pin, net: net.name });
      else netsOf.set(n.ref, [{ pin: n.pin, net: net.name }]);
    }
  }
  for (const inst of design.sch?.symbols() ?? []) {
    // The same test `computeNetlist` uses for its component list: a symbol that is in neither the BOM nor
    // on the board is a power flag or a sheet marker, not a part. Its pins still form nets (they are in
    // the netlist above); it is simply not a thing anyone places, buys or simulates.
    if (!inst.ref || (!inst.inBom && !inst.onBoard)) continue;
    const id = `component:${uniqueSlug(inst.ref, "part", taken)}`;
    const attached = netsOf.get(inst.ref) ?? [];
    const reps: Representation[] = [
      {
        level: "component",
        kind: "graph",
        source: "sch",
        cost: attached.length,
        params: {
          ref: inst.ref,
          value: inst.value,
          libId: inst.libId,
          pins: attached.map((a) => a.pin),
          nets: attached.map((a) => a.net),
        },
      },
    ];
    symbolic.push(id);

    const place = placements.get(inst.ref);
    if (place) {
      reps.push({
        level: "component",
        kind: "planar",
        source: "pcb",
        cost: place.pads.length,
        params: {
          footprint: place.footprint,
          side: place.side,
          at: place.at,
          rot: place.rot,
          layers: place.layers,
          pads: place.pads,
        },
      });
      planar.push(id);
      // ACQUIRED, not derived: the footprint NAMES a STEP/WRL file. Declared with an `asset` key and left
      // unresolved until something routes to it — fetching it here would materialize a mechanical library
      // because a document happened to mention one.
      for (const model of place.models) {
        reps.push({
          level: "component",
          kind: "brep",
          asset: model.source,
          source: "kicad:model",
          params: { importer: model.importer, side: model.side, acquired: true },
        });
      }
      if (place.models.length) acquired.push(id);
    }

    const model = deviceModelOf(inst.fields);
    if (model) {
      reps.push({
        level: "device",
        kind: "state",
        source: `sch:${model.field}`,
        params: { model: model.model, ref: inst.ref },
      });
      devices.push(id);
    }

    members.push({
      id,
      name: inst.ref,
      layer: EDA_LAYERS.component,
      representations: reps,
    });
  }

  return { members, netlist, symbolic, planar, acquired, devices };
}

// ── planar + stack = solid: the producer program ─────────────────────────────────────────────────────

/** Render a value into an expression program. Only the shapes a stack actually contains. */
function lit(v: string | number | boolean): string {
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  if (!Number.isFinite(v)) throw new Error(`a stack thickness must be a finite number, got ${v}`);
  return String(v);
}

/**
 * The program a `produce` node runs to turn a CROSS-SECTION into solid slabs.
 *
 * The stack rides in the program as a literal list and the ELEVATIONS are computed by the program itself,
 * not baked in by this function. That distinction is the whole reason this is a producer rather than a
 * TypeScript loop that emits finished members: the derivation is visible in the document, it re-runs when
 * a copper weight changes, and a reader can see that a board's solid is its layers rather than a file.
 *
 * Layers are declared top-first, so a slab's Z is measured from the BOTTOM: `z0` sums everything below it.
 */
export function stackProgram(stack: LayerStack, level: ScaleLevel): string {
  const why = unextrudableReason(stack);
  if (why) throw new Error(why);
  const rows = stack.layers.map(
    (l, i) =>
      `  { key: ${lit(slug(l.name, `layer_${i}`))}, name: ${lit(l.name)}, role: ${lit(l.role)}, ` +
      `t: ${lit(l.thickness!)}, i: ${lit(i)} }`,
  );
  return [
    "# planar + cross-section = solid. Each layer of the stack becomes one slab, placed in Z by the",
    "# thicknesses of everything beneath it. Nothing here is fetched: the substrate's shape IS its stack.",
    `let units = ${lit(stack.units)};`,
    "let stack = [",
    rows.join(",\n"),
    "];",
    "map(stack, s -> {",
    "  key: s.key,",
    "  name: s.name,",
    `  layer: ${lit(EDA_LAYERS.stack)},`,
    "  representations: [ {",
    `    level: ${lit(level)},`,
    '    kind: "brep",',
    "    cost: 1,",
    "    params: {",
    "      layer: s.name,",
    "      role: s.role,",
    "      units: units,",
    "      thickness: s.t,",
    "      z0: sum(map(filter(stack, u -> u.i > s.i), u -> u.t)),",
    "      z1: sum(map(filter(stack, u -> u.i >= s.i), u -> u.t))",
    "    }",
    "  } ]",
    "})",
  ].join("\n");
}

// ── The graph ────────────────────────────────────────────────────────────────────────────────────────

/** Stable node ids. Fixed rather than generated, so a saved reference to a stage survives a rebuild. */
export const EDA_NODES = {
  members: "eda_members",
  substrate: "eda_substrate",
  sheet: "eda_sheet",
  all: "eda_all",
  symbolic: "eda_symbolic",
  physical: "eda_physical",
  mechanical: "eda_mechanical",
  device: "eda_device",
  circuit: "eda_circuit",
  bridge: "eda_bridge",
  viewport: "eda_viewport",
  fabrication: "eda_fabrication",
} as const;

/** What the bridge could describe, what it declared, and what it refused to invent. */
export interface EdaStageReport {
  rung: EdaDesign["rung"];
  /** Members on the wire, by the layer they were put in. */
  counts: Record<string, number>;
  /** Representation kinds actually present, `level·kind` → count. The honest inventory of the design. */
  representations: Record<string, number>;
  /** Member ids whose `brep` is ACQUIRED — a declared `asset` key, unresolved until routed to. */
  acquired: string[];
  /** True when the substrate's solid was DERIVED from the stack by the producer node. */
  derivedSolid: boolean;
  /**
   * Why the solid could not be derived, when it could not. Absent when it was. This is the honest state of
   * every design in this repo today: the files carry no cross-section, so nothing can be placed in Z.
   */
  notDerivable?: string;
  /** True when at least one symbol states a simulation model. False = no device physics in the document. */
  hasDeviceModels: boolean;
  /** The solver family the circuit stage names. Reported so "declared, not executing" is legible. */
  circuitSolver: string;
}

/** The dynamics family a circuit stage names. No factory is registered for it — see the module tail. */
export const CIRCUIT_SOLVER = "circuit";

/**
 * THE RUNG A CIRCUIT SOLVES AT, exported so it is written once.
 *
 * A circuit solves over CONNECTIVITY, and the connectivity view is minted at `component` — so the
 * solver stage that sits immediately on it runs there too, which `stage-graph.test.ts` asserts
 * ("a circuit solves over the components it governs"). It is a constant rather than two literals
 * because `./lowering.ts` has to declare the rungs its schema covers, and it got that wrong while it
 * lived in another repository and could only guess: it declared
 * `["lumped", "machine", "assembly", "part", "feature"]`, none of which is `component`, so a circuit
 * stage from a real design matched no schema at all and lowered to a `no-state-schema` note.
 */
export const CIRCUIT_RUNG = "component" as const satisfies ScaleLevel;

/**
 * WHICH VERB AN AUTHORED ANALYSIS ACTUALLY IS.
 *
 * ── Why the table lives HERE ────────────────────────────────────────────────────────────────────────
 *
 * It was in `./lowering.ts`, which is the wrong side of the seam: the lowering READS a plan, and this
 * module WRITES one. A table that decides what a stage asks for has to be reachable by the code that
 * mints the stage, and `lowering.ts` already imports `CIRCUIT_RUNG` and `CIRCUIT_SOLVER` from here — so
 * the other direction is a cycle. It is re-exported from `./lowering.ts`, which is where readers of the
 * lowering will look for it.
 *
 * Total over `SpiceAnalysis`, so adding a fifth analysis to that union is a compile error here rather
 * than a silent `null`.
 *
 *   `.op`   a SOLVE. No time exists; the answer is a function of the configuration.
 *   `.tran` an ADVANCE, with an error-controlled step neither the world nor the clock chooses.
 *   `.ac`   a SWEEP over a SOLVE — one complex LU factorization per frequency, no time anywhere.
 *   `.dc`   a SWEEP over a SOLVE — one operating point per source value, and no time there either.
 */
export const ANALYSIS_PROTOCOL: Readonly<Record<SpiceAnalysis, "solve" | "advance" | "sweep">> =
  Object.freeze({
    op: "solve",
    tran: "advance",
    // BOTH SWEEPS OVER A SOLVE, and for the same reason: one factorization per point, no time
    // anywhere. `.ac` sweeps frequency and `.dc` sweeps a source value, and `SweepPoint` already says
    // a sweep is one-dimensional and named.
    ac: "sweep",
    dc: "sweep",
  });

/**
 * SPEED OF LIGHT IN VACUUM, m/s — the 1983 SI DEFINITION, exact by fiat rather than measured.
 *
 * Written out because the wavelength the lumped criterion is measured against is derived from it and a
 * rounded 3e8 would be 0.07% wrong in a number that decides a refusal.
 */
const C0_M_PER_S = 299792458;

/**
 * THE HIGHEST FREQUENCY AN AUTHORED ANALYSIS ASKS ABOUT, in hertz — 0 when it asks about none.
 *
 * `.op` and `.dc` genuinely have no frequency in them: a DC operating point and a source sweep are both
 * questions about a steady state, and 0 is the answer rather than a stand-in for one. `.ac` states its
 * own stop frequency on the card. `.tran` states a STEP, and the highest frequency a step of `h` can
 * represent is its Nyquist limit `1/(2h)` — a derivation from the card the document wrote, not a
 * guess: an integrator asked to resolve faster than that is being asked for something it cannot carry,
 * whatever the circuit does.
 *
 * An unrecognised or malformed card yields `null`, which the caller must treat as ABSENT rather than
 * as zero — a fact nobody stated is not a fact that is zero.
 */
export function analysisFrequencyHz(analysis: string | undefined): number | null {
  const raw = (analysis ?? "").trim();
  const kind = analysisOf(raw);
  if (kind === null) return null;
  if (kind === "op" || kind === "dc") return 0;
  const parts = raw.split(/\s+/);
  if (kind === "ac") {
    // `.ac <dec|oct|lin> <points> <fstart> <fstop>` — the stop frequency is the last field.
    const stop = Number(parts[parts.length - 1]);
    return Number.isFinite(stop) && stop >= 0 ? stop : null;
  }
  // `.tran <step> <stop> [tstart [tmax]]` — the step is the first field after the verb.
  const step = engineeringSeconds(parts[1]);
  return step !== null && step > 0 ? 1 / (2 * step) : null;
}

/** A SPICE time value — `1u`, `10n`, `2.5m`, `1e-6`. Returns null for anything else. */
function engineeringSeconds(token: string | undefined): number | null {
  if (!token) return null;
  const m = /^([0-9.eE+-]+)\s*(f|p|n|u|m|k|meg|g|t|s)?/.exec(token.trim().toLowerCase());
  if (!m) return null;
  const value = Number(m[1]);
  if (!Number.isFinite(value)) return null;
  const scale: Record<string, number> = {
    f: 1e-15,
    p: 1e-12,
    n: 1e-9,
    u: 1e-6,
    m: 1e-3,
    k: 1e3,
    meg: 1e6,
    g: 1e9,
    t: 1e12,
    s: 1,
  };
  const suffix = m[2];
  return suffix ? value * (scale[suffix] ?? 1) : value;
}

/**
 * THE ONE FACT THE CIRCUIT KERNEL'S PRECONDITION READS: how many wavelengths long this design is at
 * the frequency its own analysis names.
 *
 * A lumped MNA network is a SPECIALISED method — the 3D boundary-value solve is the baseline and
 * declares no precondition at all — and what it requires of the problem is that the design be
 * ELECTRICALLY SHORT. `lib/engine/parasitics.ts`'s `ELECTRICALLY_SHORT` is the clause; this is where
 * the fact it reads comes from, because only the document holds the geometry.
 *
 * THE DIELECTRIC MOVES IT THE UNSAFE WAY, so it is taken at the stack's LARGEST Dk rather than at
 * vacuum: a wave in a dielectric is slower, its wavelength is shorter, and the same board is therefore
 * electrically LONGER. Using c0 would admit designs the criterion excludes. With no stack authored
 * there is no dielectric to read and the vacuum figure is what remains — and a design with no board
 * has no length either, so the product is zero and the clause holds for the reason it should.
 */
export function designElectricalLength(design: EdaDesign): number {
  const f = analysisFrequencyHz(design.analysis);
  if (f === null || f <= 0) return 0;
  const b = design.pcb?.bbox();
  const spanMm = b ? Math.hypot(b.maxX - b.minX, b.maxY - b.minY) : 0;
  return electricalLengthOf(spanMm, f, largestDielectricConstant(design.stack));
}

/**
 * THE ARITHMETIC, separated from the document read so it can be asserted against the wavelength of
 * light rather than against a fixture.
 *
 * `l / lambda` with `lambda = c0 / (sqrt(epsR) f)`. Exported because that is the only way a test can
 * anchor on the physics: a check that went through a `BoardView` would be asserting a bbox and a
 * parser at the same time, and the mutation that DROPS the dielectric — the one that matters, because
 * it moves the answer in the permissive direction — was invisible to every such test.
 */
export function electricalLengthOf(spanMm: number, frequencyHz: number, epsR: number): number {
  if (!(spanMm > 0) || !(frequencyHz > 0)) return 0;
  const wavelengthM = C0_M_PER_S / Math.sqrt(Math.max(1, epsR)) / frequencyHz;
  return (spanMm * 1e-3) / wavelengthM;
}

/**
 * The LARGEST Dk any layer of the cross-section states, or 1 when none does.
 *
 * The largest and not the mean, because it is the one that moves the answer in the SAFE direction: a
 * wave in a dielectric is slower, so its wavelength is shorter and the same board is electrically
 * LONGER. Averaging, or taking vacuum, admits designs the criterion excludes.
 */
export function largestDielectricConstant(stack: LayerStack | undefined): number {
  let epsR = 1;
  for (const l of stack?.layers ?? []) {
    const dk = l.material?.dk;
    if (typeof dk === "number" && dk > epsR) epsR = dk;
  }
  return epsR;
}

/**
 * Which analysis a design authored, from the card it wrote. Anything unrecognised is `null`, never
 * guessed — a DC operating point, a transient and an AC sweep are three different protocols over one
 * netlist, and picking one would run a different analysis from the one the document asked for.
 */
export function analysisOf(analysis: string | undefined): SpiceAnalysis | null {
  const raw = (analysis ?? "").trim().toLowerCase();
  if (raw.startsWith(".op")) return "op";
  if (raw.startsWith(".tran")) return "tran";
  if (raw.startsWith(".ac")) return "ac";
  if (raw.startsWith(".dc")) return "dc";
  return null;
}

interface Built {
  nodes: GraphNode[];
  bundle: EdaBundle;
  report: EdaStageReport;
}

function buildDesign(design: EdaDesign, opts: { terminal: boolean }): Built {
  const bundle = edaBundle(design);
  const nodes: GraphNode[] = [];

  // Everything the DOCUMENTS describe, declared outright. This is the atlas path: a domain whose members
  // are not 3D features declares them with their representations and needs no document to look them up in.
  const membersNode = stage.group(
    { members: bundle.members },
    [],
    "Design members",
    EDA_NODES.members,
  );
  nodes.push(membersNode);

  const upstream: string[] = [membersNode.id];

  // Hierarchical sheets → containers. A sheet IS a subgraph with a boundary; the substrate already has
  // exactly one of those, and adding a second nesting concept is how two of them start to disagree.
  design.sheets?.forEach((sheet, i) => {
    const inner = buildDesign(sheet, { terminal: false });
    const id = `${EDA_NODES.sheet}_${i}`;
    const inside: GraphNode[] = [
      stage.inlet("Sheet boundary", `${id}_inlet`),
      ...inner.nodes,
      stage.outlet([inner.nodes[inner.nodes.length - 1]!.id], "Sheet out", `${id}_outlet`),
    ];
    nodes.push(stage.container(inside, [], {}, sheet.name ?? `Sheet ${i + 1}`, id));
    upstream.push(id);
  });

  // planar + stack = solid, as a program in the document rather than a fact from TypeScript.
  const notDerivable = design.stack
    ? unextrudableReason(design.stack)
    : "this design states no layer stack, so its planar geometry cannot be placed in Z";
  if (design.stack && !notDerivable) {
    nodes.push(
      stage.produce(
        {
          code: stackProgram(design.stack, design.rung),
          prefix: "layer",
          limit: design.stack.layers.length,
          constants: {
            stack: design.stack.id,
            domain: design.stack.domain,
            units: design.stack.units,
            ...(design.stack.process ? { process: design.stack.process.name } : {}),
          },
        },
        {},
        "Cross-section → solid",
        EDA_NODES.substrate,
      ),
    );
    upstream.push(EDA_NODES.substrate);
  }

  const all = stage.group({}, upstream, "All", EDA_NODES.all);
  nodes.push(all);

  if (!opts.terminal) {
    return { nodes, bundle, report: reportOf(design, bundle, !notDerivable, notDerivable) };
  }

  // ── Views: one resolution node per description, each naming the members that HAVE that description ──
  //
  // The member lists are explicit rather than "everything on the wire", because `resolution` is 1:1 and a
  // member with no representation at the requested rung is a NAMED ERROR. Naming the members that carry a
  // description is the difference between "the layout view shows the placed parts" and "the layout view is
  // broken because three parts are not on the board yet".
  nodes.push(
    stage.resolution(
      // `CIRCUIT_RUNG`, because the circuit stage below sits directly on this view and its schema
      // declares the same rung. Two literals here would be two chances to move one and not the other.
      { level: CIRCUIT_RUNG, policy: "exact", kind: "graph", members: bundle.symbolic },
      [all.id],
      "Schematic (connectivity)",
      EDA_NODES.symbolic,
    ),
  );
  // ── The circuit stage, DIRECTLY on the connectivity view ─────────────────────────────────────────
  //
  // Order matters here and it is the reason the chain reads the way it does. A `solver` stage records the
  // representation its members were ACTIVE in when it ran, so putting the circuit stage after the layout
  // and device views would have it solve over a bundle in which one resistor is a package body and another
  // is a compact model — reported by the plan as `level: "mixed"`, which is exactly what a bundle spanning
  // rungs is and exactly what nothing downstream can couple to. A circuit solves over CONNECTIVITY. So it
  // sits immediately after the connectivity view, and every finer description is a view downstream of it.
  //
  // The netlist rides in the stage's `params`, which is the channel every solver whose payload is a
  // STRUCTURE already uses (`bio`'s vessel network, its muscle-tendon units). So does the SPICE deck,
  // generated by `exportSpice` — real text, produced by the real exporter, so a runner that ever appears
  // receives exactly what the editor's own SPICE panel would hand it.
  // ONE normalisation of the analysis string, from the module that owns the deck's card. See
  // `spiceAnalysisCard`: writing `design.analysis ?? ".op"` here and `.trim() || ".op"` there made the
  // deck and the authored verb disagree for an empty or whitespace-only analysis.
  const analysisCard = spiceAnalysisCard(design.analysis);
  const spice = design.sch ? exportSpice(design.sch, { analysis: analysisCard }) : null;
  // THE STAGE SAYS WHAT IT IS FOR — the precedent is `app-3d-design`'s steady-state panel graph, which
  // authors `protocol: "solve"` under exactly that comment.
  //
  // One netlist runs four analyses and they are three different verbs. `Registration.protocols` is a
  // CAPABILITY set and cannot say which of them THIS stage wants; only the document can, and the
  // document already says it — `design.analysis` is the string `exportSpice` puts in the deck. Until
  // this line it went no further than the deck, so the lowering derived a verb from the registry's
  // ["advance"] default and every circuit stage reported `declared-protocol-disputed` against itself.
  //
  // AN UNRECOGNISED CARD AUTHORS NOTHING rather than defaulting to a verb: `.noise` is not `.op` with a
  // different spelling, and a stage that claimed `solve` for it would have the plan assert something
  // the document never said. The lowering reports that case, which is where it belongs.
  const askedProtocol = analysisOf(analysisCard);
  nodes.push(
    stage.solver(
      {
        solver: CIRCUIT_SOLVER,
        members: bundle.symbolic,
        ...(askedProtocol ? { protocol: ANALYSIS_PROTOCOL[askedProtocol] } : {}),
        params: {
          analysis: analysisCard,
          // THE PRECONDITION'S ONE FACT, authored where the stage is minted because only the document
          // holds the geometry. `invokeSolver` reads it off `literals(stage)` through `stageFacts`, and a
          // fact the document never stated is a REFUSAL naming the fact rather than an assumed value —
          // which is why it is written unconditionally and is genuinely 0 for a design with no board.
          electricalLength: designElectricalLength(design),
          ...(bundle.netlist ? { netlist: bundle.netlist } : {}),
          ...(spice
            ? { deck: spice.netlist, nodeMap: spice.nodeMap, warnings: spice.warnings }
            : {}),
          ...(design.rules ? { rules: design.rules.classes } : {}),
        },
      },
      [EDA_NODES.symbolic],
      {},
      "Circuit (SPICE)",
      EDA_NODES.circuit,
    ),
  );

  // `component` — the FINEST electronic rung any of these members is described at — rather than the
  // design's own rung. `at-most` means "the finest description no finer than this", so asking at the
  // design's rung would exclude every description finer than the substrate: a footprint is described at
  // `component` and a board at `board`, and a route to `board` would refuse the very members it is for.
  // Asking at the finest rung present routes each member to its own best planar description in one node.
  if (bundle.planar.length) {
    nodes.push(
      stage.resolution(
        { level: "component", policy: "at-most", kind: "planar", members: bundle.planar },
        [EDA_NODES.circuit],
        "Layout (planar)",
        EDA_NODES.physical,
      ),
    );
  }
  const mechanicalUpstream = bundle.planar.length ? EDA_NODES.physical : EDA_NODES.circuit;
  const mechanical = [...bundle.acquired, ...(notDerivable ? [] : slabIds(design))];
  if (mechanical.length) {
    nodes.push(
      stage.resolution(
        { level: "component", policy: "at-most", kind: "brep", members: mechanical },
        [mechanicalUpstream],
        "Solid (derived substrate + acquired packages)",
        EDA_NODES.mechanical,
      ),
    );
  }
  const head = mechanical.length ? EDA_NODES.mechanical : mechanicalUpstream;

  // One rung finer than the circuit: the device models, for the members that actually state one. This is
  // where the LADDER JOIN becomes reachable from a real design — `device` is the electronic ladder's
  // finest own rung, and one rung below it is the lattice the physical ladder already calls `molecular`.
  if (bundle.devices.length) {
    nodes.push(
      stage.resolution(
        { level: "device", policy: "exact", kind: "state", members: bundle.devices },
        [head],
        "Device models",
        EDA_NODES.device,
      ),
    );
  }
  const terminal = bundle.devices.length ? EDA_NODES.device : head;

  nodes.push(stage.output({ role: "viewport" }, [terminal], "Viewport", EDA_NODES.viewport));
  // Fabrication is what LEAVES the document. Gerber, drill, pick-and-place, a GDSII stream: each is an
  // artifact written FROM a representation, never a representation of anything.
  nodes.push(
    stage.output(
      { role: "export" },
      [terminal],
      design.fabrication?.length ? `Fabrication · ${design.fabrication.join(", ")}` : "Fabrication",
      EDA_NODES.fabrication,
    ),
  );

  return { nodes, bundle, report: reportOf(design, bundle, !notDerivable, notDerivable) };
}

/** The member ids the substrate producer will mint, so a downstream node can name them before it runs. */
function slabIds(design: EdaDesign): string[] {
  return (design.stack?.layers ?? []).map((l, i) => `layer:${slug(l.name, `layer_${i}`)}`);
}

function reportOf(
  design: EdaDesign,
  bundle: EdaBundle,
  derivedSolid: boolean,
  notDerivable: string | null,
): EdaStageReport {
  const counts: Record<string, number> = {};
  const representations: Record<string, number> = {};
  for (const m of bundle.members) {
    const layer = m.layer ?? "(none)";
    counts[layer] = (counts[layer] ?? 0) + 1;
    for (const r of m.representations) {
      const key = `${r.level}·${r.kind}`;
      representations[key] = (representations[key] ?? 0) + 1;
    }
  }
  if (derivedSolid) {
    for (const _ of design.stack?.layers ?? []) {
      counts[EDA_LAYERS.stack] = (counts[EDA_LAYERS.stack] ?? 0) + 1;
      const key = `${design.rung}·brep`;
      representations[key] = (representations[key] ?? 0) + 1;
    }
  }
  return {
    rung: design.rung,
    counts,
    representations,
    acquired: [...bundle.acquired],
    derivedSolid,
    ...(notDerivable ? { notDerivable } : {}),
    hasDeviceModels: bundle.devices.length > 0,
    circuitSolver: CIRCUIT_SOLVER,
  };
}

/** The stage graph an electronic design IS. */
export function edaStageGraph(design: EdaDesign): OpGraph {
  const built = buildDesign(design, { terminal: true });
  return stageGraph(`stage:eda:${design.id}`, built.nodes, {
    eda: {
      rung: design.rung,
      ...(design.stack ? { stack: design.stack.id, domain: design.stack.domain } : {}),
    },
  });
}

/** The graph AND the account of what it could describe — the two things a caller usually wants together. */
export function edaStage(design: EdaDesign): {
  graph: OpGraph;
  report: EdaStageReport;
  bundle: EdaBundle;
} {
  const built = buildDesign(design, { terminal: true });
  return {
    graph: stageGraph(`stage:eda:${design.id}`, built.nodes, {
      eda: {
        rung: design.rung,
        ...(design.stack ? { stack: design.stack.id, domain: design.stack.domain } : {}),
      },
    }),
    report: built.report,
    bundle: built.bundle,
  };
}

/**
 * The conductor layer names a `planar` representation may legally sit on, given a stack.
 *
 * The join between the two halves of "planar + stack = solid", exposed so a check can catch the one
 * mistake this pairing makes possible: geometry on a layer the cross-section never mentions, which would
 * be extruded to nowhere.
 */
export function unstackedLayers(stack: LayerStack, used: readonly string[]): string[] {
  const known = new Set(stack.layers.map((l) => l.name));
  return [...new Set(used)].filter((l) => !known.has(l)).sort();
}

/** Conductor layer names in the stack, top first. Re-exported so a caller needs one import, not two. */
export { conductorLayers, layerElevations };

// ── The circuit solver on the seam: REGISTERED, on 2026-09-03, because a consumer asked ────────────
//
// This comment said "an honest absence" and was right for as long as the sentence under it was true.
// The rule it stated is the one that survives and is worth restating: **register the day something
// needs a circuit COUPLED to another kernel — not the day one could be registered, which was
// 2026-08-20.**
//
// WHAT ASKED. A 3D document now carries `PcbTraceFeature` / `CopperPourFeature` bodies whose
// `BodyMeta.electrical` is a `ConductorElectrical` — a conductivity, a finished thickness and a
// surrounding permittivity, on a solid, in a spatial frame. `sim-core`'s `electrothermal` family is
// the kernel that couples to it, and the thing it needs from a circuit is the one thing a field solve
// cannot compute for itself: which watts each DEVICE turns into heat. That is a consumer, and it is
// the motor-driver case this comment predicted would be the first one, arriving as a regulator.
//
// WHAT SURVIVES UNCHANGED. A RUNNER IS NOT A SOLVER: both ngspice paths (the editor's ~19 MB wasm and
// the eval Lambda's native binary) are run-to-completion batch, and neither an `await import()` nor a
// Lambda round-trip can be driven through a synchronous per-tick seam. `lib/engine/` was written for
// exactly this, and `./circuit-kernel.ts` is where its verbs meet the seam's — `solve` is the DC
// operating point, `sweep` is the AC analysis, and `advance` is DECLINED by name rather than faked,
// because `transient()` is a run-to-completion integrator with its own error-controlled step.
//
// AND THE REGISTRATION IS COMPOSED, NOT AMBIENT. The objection recorded here — "whether a document
// simulates would depend on which files happened to be imported" — is answered by `./kernels.ts`,
// this applet's one kernel set, in the same shape `app-3d-design/src/sim/kernels.ts` has. A surface
// that wants a circuit to run imports that module; this one still registers nothing by being read.
