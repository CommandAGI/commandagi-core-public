// The router on small bounded boards: what it cannot route it names, a connection one layer cannot make is made on
// two layers through vias, copper it was not asked to rip up stays (it routes what is open from it), and a sensitive
// net keeps away from the field of a noisy one. DRC and the ratsnest are the judges of the copper it lays.
import assert from "node:assert/strict";
import test from "node:test";
import type { OpGraph } from "@commandagi/document/graph";
import { buildCircuit, readConductors, type EdaPartParams } from "../../model/circuit";
import { projectBoard, type DocumentBoard } from "../model/board-view";
import type { Pt } from "../core/geometry";
import { computeRatsnest } from "../engine/ratsnest";
import { runDrc } from "../engine/drc";
import { constraintModel, ipc2221Width, ruleOf, setConstraint, VIA_GROUP_MM } from "./constraints";
import { layoutChecks, layoutScore, measureLayout, modelDesignRules } from "./checks";
import { netClassProject } from "./kicad";
import { planeLayers, routeGridSize, routeLayout, routePath, type LayoutRouteOptions } from "./route";

const route = (doc: DocumentBoard, opts: LayoutRouteOptions = {}) => routeLayout(doc, constraintModel(doc.graph), opts);

/**
 * A 12 × 12 mm board with a pad in each corner, joined across: A1 to A2 on one diagonal, B1 to B2 on the other. Each
 * pad is too near the outline for a track to pass behind it, so on one layer the second diagonal cannot be made.
 */
function crossed(padLayers = ["F.Cu"], type = "smd") {
  const at: Record<string, [number, number]> = { A1: [1, 1], A2: [11, 11], B1: [11, 1], B2: [1, 11] };
  return projectBoard(
    buildCircuit({
      id: "crossed",
      parts: Object.entries(at).map(
        ([ref, [x, y]]): EdaPartParams => ({
          ref,
          footprint: "Test:Pad",
          placement: { x, y, rot: 0, side: "top" },
          pins: [{ id: "pad", number: "1", pad: { type, shape: "circle", at: { x: 0, y: 0 }, size: { w: 1, h: 1 }, layers: padLayers, ...(type === "smd" ? {} : { drill: { w: 0.5, h: 0.5, oval: false } }) } }],
        }),
      ),
      nets: ["A", "B"].map((name) => ({ name, contacts: [1, 2].map((n) => ({ ref: `${name}${n}`, pin: "pad" })), copper: [] })),
      conductors: [],
      board: {
        thicknessMm: 1.6,
        layers: ["F.Cu", "B.Cu"].map((name, i) => ({ ordinal: i * 31, name, type: "signal" })),
        boardArtwork: {
          graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 12, y: 12 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }],
          texts: [],
        },
      },
    }),
  );
}

/**
 * A DENSE FIELD OF 0201s, the shape of exocortex's R1E tile (docs/research/eda-routing.md): two-pad parts of 0.3 ×
 * 0.32 mm pads on both faces, turned by 45° steps, seven nets and ground, ground's plane on In1.Cu, two mounting holes
 * (NPTH), and the tile's rules: 0.09 mm track and clearance, 0.3/0.2 mm vias, 0.14 mm from copper to a hole. The
 * parts are placed by a seeded generator, so the board is the same each run.
 */
function denseField(seed = 7, fab: Record<string, unknown> = {}): OpGraph {
  let s = seed;
  const rand = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const nets = ["S1", "S2", "S3", "S4", "S5", "S6", "S7"];
  const contacts = new Map<string, { ref: string; pin: string }[]>([["GND", []], ...nets.map((n) => [n, []] as [string, { ref: string; pin: string }[]])]);
  const parts: EdaPartParams[] = [];
  for (let i = 0; i < 7; i++)
    for (let j = 0; j < 7; j++) {
      // Two places of the lattice hold the mounting holes.
      if ((i === 2 && j === 2) || (i === 4 && j === 4)) continue;
      const ref = `R${i}${j}`, layer = rand() < 0.5 ? "F.Cu" : "B.Cu";
      parts.push({
        ref,
        footprint: "Test:0201",
        placement: { x: 1.6 + i * 1.15 + (rand() - 0.5) * 0.2, y: 1.6 + j * 1.15 + (rand() - 0.5) * 0.2, rot: 45 * Math.floor(rand() * 8), side: "top" },
        pins: ["1", "2"].map((n, k) => ({ id: n, number: n, pad: { type: "smd", shape: "rect", at: { x: k ? 0.26 : -0.26, y: 0 }, size: { w: 0.3, h: 0.32 }, layers: [layer] } })),
      });
      contacts.get(rand() < 0.35 ? "GND" : nets[Math.floor(rand() * nets.length)]!)!.push({ ref, pin: "1" });
      contacts.get(rand() < 0.35 ? "GND" : nets[Math.floor(rand() * nets.length)]!)!.push({ ref, pin: "2" });
    }
  for (const [ref, x, y] of [["H1", 3.9, 3.9], ["H2", 6.2, 6.2]] as const)
    parts.push({ ref, footprint: "Test:Hole", placement: { x, y, rot: 0, side: "top" }, pins: [{ id: "1", number: "", pad: { type: "np_thru_hole", shape: "circle", at: { x: 0, y: 0 }, size: { w: 0.6, h: 0.6 }, drill: { w: 0.6, h: 0.6, oval: false }, layers: ["*.Cu", "*.Mask"] } }] });
  let graph = buildCircuit({
    id: "dense",
    parts,
    nets: [...contacts].filter(([, c]) => c.length).map(([name, c], i) => ({ name, contacts: c, copper: name === "GND" ? [0] : [] })),
    conductors: [{ kind: "pour", points: [{ x: 0, y: 0 }, { x: 10.5, y: 0 }, { x: 10.5, y: 10.5 }, { x: 0, y: 10.5 }], layers: ["In1.Cu"], net: "GND" }],
    board: {
      thicknessMm: 1.6,
      layers: ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"].map((name, i) => ({ ordinal: i === 3 ? 31 : i, name, type: "signal" })),
      boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 10.5, y: 10.5 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
    },
  });
  graph = setConstraint(graph, { constraint: "netclass", name: "Default", nets: ["*"], width: 0.09, clearance: 0.09, viaDiameter: 0.3, viaDrill: 0.2 });
  graph = setConstraint(graph, { constraint: "fab", minTrack: 0.09, minSpace: 0.09, minDrill: 0.2, minAnnularRing: 0.05, minViaDiameter: 0.3, minHoleClearance: 0.14, minHoleToHole: 0.2, minEdgeClearance: 0.3, ...fab });
  return graph;
}

/** The DRC's findings on copper the router laid: a track's or a via's (the parts' own pads are placed apart). */
const routedFaults = (graph: OpGraph) =>
  runDrc(projectBoard(graph), {}, modelDesignRules(constraintModel(graph)))
    .filter((v) => v.rule !== "unconnected" && (v.items ?? []).some((i) => /^(track|via|arc) /.test(i)))
    .map((v) => `${v.rule}: ${v.message} ${JSON.stringify(v.at)}`);

test("on a dense field of 0201s the router lays no copper its own DRC refuses: fan-out stubs, vias and holes keep the board's rules", () => {
  // Before 2026-11-05 a plane fan-out's diagonal stub passed a pad's corner between two free cells (R1E: 0.059 mm from
  // a pad, rule 0.09), a later fan-out of a net of the same class kept its stub 0.045 mm short of another fan-out's via
  // (0.088 mm), and a track passed an NPTH hole at the clearance of copper, not the board's 0.14 mm to a hole. At
  // 0.25 mm a leg between two cells passed a 45° pad's edge nearer than both cells (seeds 21, 34: 0.082, 0.077 mm), and
  // a diagonal leg passed another net's track at the cells it runs between (seed 15, the hub: 0.087 mm).
  for (const [seed, grid] of [[7, 0.25], [7, 0.1], [15, 0.25], [21, 0.25], [34, 0.25]] as const) {
    const doc = projectBoard(denseField(seed));
    const result = routeLayout(doc, constraintModel(doc.graph), { grid });
    assert.ok((result.planeVias ?? 0) > 10, `ground's pads fan out into the plane (${result.planeVias})`);
    assert.deepEqual(routedFaults(doc.graph), [], `seed ${seed} at a ${grid} mm grid`);
  }
});

test("a ground pad at the edge of a keep-out: its plane fan-out and its tracks stay out of the keep-out", () => {
  // The hub, 2026-11-13: two GND fan-out stubs ran from a pad's centre inside the antenna's rule area to a free cell
  // outside it (KiCad: items_not_allowed). The cells kept out of it; the leg from the centre was not measured.
  const pad = (ref: string, x: number, y = 5): EdaPartParams => ({ ref, footprint: "Test:Pad", placement: { x, y, rot: 0, side: "top" }, pins: [{ id: "1", number: "1", pad: { type: "smd", shape: "rect", at: { x: 0, y: 0 }, size: { w: 0.6, h: 0.6 }, layers: ["F.Cu"] } }] });
  const keepout: [number, number][] = [[0, 3], [5.1, 3], [5.1, 7], [0, 7]];
  let graph = buildCircuit({
    id: "antenna",
    parts: [pad("G1", 5), pad("G2", 8), pad("A1", 7, 8), pad("A2", 9.2, 8)],
    nets: [
      { name: "GND", contacts: [{ ref: "G1", pin: "1" }, { ref: "G2", pin: "1" }], copper: [0] },
      { name: "A", contacts: [{ ref: "A1", pin: "1" }, { ref: "A2", pin: "1" }], copper: [] },
    ],
    conductors: [{ kind: "pour", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], layers: ["In1.Cu"], net: "GND" }],
    board: {
      thicknessMm: 1.6,
      layers: ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"].map((name, i) => ({ ordinal: i === 3 ? 31 : i, name, type: "signal" })),
      boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 10, y: 10 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
    },
  });
  graph = setConstraint(graph, { constraint: "netclass", name: "Default", nets: ["*"], width: 0.15, clearance: 0.15, viaDiameter: 0.4, viaDrill: 0.2 });
  graph = setConstraint(graph, { constraint: "keepout", name: "ANT0", points: keepout, no: ["track", "via", "pour"] });
  for (const grid of [0.1, 0.25]) {
    const doc = projectBoard(graph);
    const result = routeLayout(doc, constraintModel(doc.graph), { grid });
    assert.ok((result.planeVias ?? 0) >= 1, `G2 fans out into the plane (${grid} mm)`);
    const board = projectBoard(doc.graph);
    const inside = (p: Pt, hw: number) => p.x < 5.1 + hw - 1e-6 && p.y > 3 - hw && p.y < 7 + hw;
    for (const t of board.tracks())
      for (let i = 0; i <= 20; i++) {
        const p = { x: t.points[0].x + ((t.points[1].x - t.points[0].x) * i) / 20, y: t.points[0].y + ((t.points[1].y - t.points[0].y) * i) / 20 };
        assert.ok(!inside(p, t.widthMm / 2), `a ${board.netName(t.net)} track enters the keep-out at ${JSON.stringify(p)} (${grid} mm)`);
      }
    for (const v of board.vias()) assert.ok(!inside(v.at, v.size / 2), `a via in the keep-out at ${JSON.stringify(v.at)} (${grid} mm)`);
  }
});

/**
 * A pad of net A on F.Cu in a closed ring of copper on no net (F.Cu only), `gap` mm from the pad's edge; A's other pad
 * is on B.Cu outside the ring, so the connection needs a via inside it. The tile's rules: 0.09 mm clearance, 0.3/0.2
 * mm vias.
 */
function ringed(gap: number, fab: Record<string, unknown> = {}, ringLayers = ["F.Cu"]): OpGraph {
  const inner = 0.2 + gap, w = 0.2;
  const strip = (ref: string, x: number, y: number, sw: number, sh: number): EdaPartParams => ({ ref, footprint: "Test:Strip", placement: { x, y, rot: 0, side: "top" }, pins: [{ id: "1", number: "1", pad: { type: "smd", shape: "rect", at: { x: 0, y: 0 }, size: { w: sw, h: sh }, layers: ringLayers } }] });
  const side = 2 * (inner + w);
  const pad = (ref: string, x: number, layer: string): EdaPartParams => ({ ref, footprint: "Test:Pad", placement: { x, y: 5, rot: 0, side: "top" }, pins: [{ id: "1", number: "1", pad: { type: "smd", shape: "rect", at: { x: 0, y: 0 }, size: { w: 0.4, h: 0.4 }, layers: [layer] } }] });
  let graph = buildCircuit({
    id: "ringed",
    parts: [
      pad("A1", 5, "F.Cu"),
      pad("A2", 8, "B.Cu"),
      strip("W1", 5 + inner + w / 2, 5, w, side),
      strip("W2", 5 - inner - w / 2, 5, w, side),
      strip("W3", 5, 5 + inner + w / 2, side, w),
      strip("W4", 5, 5 - inner - w / 2, side, w),
    ],
    nets: [{ name: "A", contacts: [{ ref: "A1", pin: "1" }, { ref: "A2", pin: "1" }], copper: [] }],
    conductors: [],
    board: {
      thicknessMm: 1.6,
      layers: ["F.Cu", "B.Cu"].map((name, i) => ({ ordinal: i * 31, name, type: "signal" })),
      boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 10, y: 10 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
    },
  });
  graph = setConstraint(graph, { constraint: "netclass", name: "Default", nets: ["*"], width: 0.09, clearance: 0.09, viaDiameter: 0.3, viaDrill: 0.2 });
  return setConstraint(graph, { constraint: "fab", minAnnularRing: 0.05, ...fab });
}

test("a via keeps its rule from other nets' copper and its ring off its own pad, no more: a ring 0.41 mm from the pad leaves it a site", () => {
  // The site is 0.15 to 0.17 mm from the pad's edge (its radius off its own pad; the 0.09 mm clearance and its radius
  // from the ring). Before 2026-11-05 every via kept 0.275 mm from every pad, its own too, and this ring had no site.
  const doc = projectBoard(ringed(0.41));
  const result = routeLayout(doc, constraintModel(doc.graph), { grid: 0.05 });
  assert.deepEqual(result.unrouted, []);
  const again = projectBoard(doc.graph);
  const [via, ...more] = again.vias();
  assert.equal(more.length, 0);
  const a1 = again.footprints().find((f) => f.ref === "A1")!.pads[0]!;
  const edge = Math.max(Math.abs(via!.at.x - a1.at.x), Math.abs(via!.at.y - a1.at.y)) - 0.2;
  assert.ok(edge >= 0.15 - 1e-6 && edge <= 0.17 + 1e-6, `the via's centre is ${edge.toFixed(3)} mm from its pad's edge`);
  assert.equal(computeRatsnest(again).length, 0);
  assert.deepEqual(routedFaults(doc.graph), []);
});

test("a via in its own pad where the board's <fab viaInPad> says the house caps one, and none where it does not", () => {
  // 0.24 mm leaves no site off the pad: the via's centre keeps 0.24 mm from the ring, so it is in the pad or on its edge.
  const closed = projectBoard(ringed(0.24));
  const refused = routeLayout(closed, constraintModel(closed.graph), { grid: 0.05 });
  assert.equal(refused.unrouted.length, 1);
  assert.match(refused.unrouted[0]!.reason, /^no via site: .*does not allow a via in a pad/);
  assert.equal(closed.vias().length, 0);
  const doc = projectBoard(ringed(0.24, { viaInPad: true }));
  const result = routeLayout(doc, constraintModel(doc.graph), { grid: 0.05 });
  assert.deepEqual(result.unrouted, []);
  const again = projectBoard(doc.graph);
  const a1 = again.footprints().find((f) => f.ref === "A1")!.pads[0]!;
  const [via] = again.vias();
  assert.ok(Math.abs(via!.at.x - a1.at.x) <= 0.2 && Math.abs(via!.at.y - a1.at.y) <= 0.2, `the via stands in A1: ${JSON.stringify(via!.at)}`);
  assert.deepEqual(again.tracks().filter((t) => t.layer === "F.Cu").map((t) => t.points), [], "a via in the pad needs no track on the pad's layer");
  assert.equal(computeRatsnest(again).length, 0, "the via's barrel in the pad joins it");
  assert.deepEqual(routedFaults(doc.graph), []);
});

test("a pad walled in on both layers: its connection is open for clearance, not for congestion or a via site", () => {
  const doc = projectBoard(ringed(0.24, {}, ["F.Cu", "B.Cu"]));
  const [left, ...more] = routeLayout(doc, constraintModel(doc.graph), { grid: 0.05 }).unrouted;
  assert.equal(more.length, 0);
  assert.match(left!.reason, /^clearance: pads, holes, keep-outs or the board edge close every way/);
});

test("a connection that was not routed is named, and the board is not reported as complete", () => {
  const doc = crossed();
  const result = route(doc, { layers: ["F.Cu"] });
  assert.deepEqual([result.connections, result.unrouted.length, result.complete], [1, 1, false]);
  const [left] = result.unrouted;
  assert.match(left!.net, /^[AB]$/);
  assert.deepEqual([left!.from, left!.to].sort(), [`${left!.net}1.1`, `${left!.net}2.1`]);
  assert.match(left!.reason, /F\.Cu/);
  // What closed it is the other net's copper: with it gone, the connection has a way.
  assert.match(left!.reason, new RegExp(`^congestion: .*on its way: ${left!.net === "A" ? "B" : "A"}\\)`));
  assert.equal(computeRatsnest(projectBoard(doc.graph)).length, 1, "the ratsnest still has the connection");
});


/**
 * A CUT-OUT IS NOT ROUTABLE SPACE. The board edge used to be the bounding box of Edge.Cuts, so the slot in this board
 * was open floor to the router and copper crossed it — which DRC then reported, after the layout was made, as copper
 * on the board's edge. The edge is the outline itself now (`boardProfile`, the reader the STEP assembly and the 3D
 * view draw from), so a router that crosses a cut-out is a router whose own output fails DRC.
 */
function slotted() {
  return projectBoard(
    buildCircuit({
      id: "slotted",
      parts: [
        ["A1", 2],
        ["A2", 22],
      ].map(
        ([ref, x]): EdaPartParams => ({
          ref: String(ref),
          footprint: "Test:Pad",
          placement: { x: Number(x), y: 6, rot: 0, side: "top" },
          pins: [{ id: "pad", number: "1", pad: { type: "smd", shape: "circle", at: { x: 0, y: 0 }, size: { w: 1, h: 1 }, layers: ["F.Cu"] } }],
        }),
      ),
      nets: [{ name: "A", contacts: [{ ref: "A1", pin: "pad" }, { ref: "A2", pin: "pad" }], copper: [] }],
      conductors: [],
      board: {
        thicknessMm: 1.6,
        layers: [{ ordinal: 0, name: "F.Cu", type: "signal" }],
        boardArtwork: {
          graphics: [
            { id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 24, y: 12 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false },
            // The slot: wholly inside the outline, so it is a cut-out and not part of the edge.
            { id: "slot", kind: "rect", points: [{ x: 11, y: 4 }, { x: 13, y: 8 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false },
          ],
          texts: [],
        },
      },
    }),
  );
}

test("the router goes round a cut-out in the outline, and its copper keeps the edge clearance from it", () => {
  const doc = slotted();
  const result = route(doc, { layers: ["F.Cu"] });
  assert.equal(result.complete, true, "there is room above and below the slot");
  const again = projectBoard(doc.graph);
  const inSlot = again.tracks().flatMap((t) => t.points).filter((p) => p.x > 11 && p.x < 13 && p.y > 4 && p.y < 8);
  assert.deepEqual(inSlot, [], "no copper inside the slot");
  assert.deepEqual(runDrc(again).filter((v) => v.rule !== "unconnected").map((v) => `${v.rule}: ${v.message}`), []);
});

test("a layer that is not copper of the board is refused by name", () => {
  assert.throws(() => route(crossed(), { layers: ["In1.Cu"] }), /"In1\.Cu" is not a copper layer of this board \(F\.Cu, B\.Cu\)/);
});

/**
 * A 20 × 10 mm board of four copper layers with a 3 A rail across it, its pads through-hole so a run can be laid on
 * an inner layer alone. Its copper is the same 35 µm on every layer, so the only difference between the two widths is
 * IPC-2221's curve: the inner constant is half the outer one, and its exponent asks for about 2.6 times the track.
 */
function railed(outerMm = 0.035, innerMm = outerMm) {
  const at: Record<string, [number, number]> = { R1: [4, 5], R2: [16, 5] };
  let graph = buildCircuit({
    id: "railed",
    parts: Object.entries(at).map(
      ([ref, [x, y]]): EdaPartParams => ({
        ref,
        footprint: "Test:Pad",
        placement: { x, y, rot: 0, side: "top" },
        pins: [{ id: "pad", number: "1", pad: { type: "thru_hole", shape: "circle", at: { x: 0, y: 0 }, size: { w: 1.2, h: 1.2 }, layers: ["*.Cu"], drill: { w: 0.6, h: 0.6, oval: false } } }],
      }),
    ),
    nets: [{ name: "RAIL", contacts: [1, 2].map((n) => ({ ref: `R${n}`, pin: "pad" })), copper: [] }],
    conductors: [],
    // The widths are read from the cross-section (`constraintModel`), so the board declares one.
    stack: {
      id: "stack",
      domain: "pcb",
      units: "mm",
      layers: ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"].map((name) => ({ name, role: "conductor" as const, thickness: name === "F.Cu" || name === "B.Cu" ? outerMm : innerMm })),
    },
    board: {
      thicknessMm: 1.6,
      layers: ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"].map((name, i) => ({ ordinal: i === 3 ? 31 : i, name, type: "signal", ...(name === "F.Cu" || name === "B.Cu" ? { thickness: outerMm } : { thickness: innerMm }) })),
      boardArtwork: {
        graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 20, y: 10 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }],
        texts: [],
      },
    },
  });
  graph = setConstraint(graph, { constraint: "netclass", name: "rail", nets: ["RAIL"], kind: "power", current: 3 });
  return graph;
}

// A current needs more copper inside the board than outside it (IPC-2221's inner curve): a rail laid on an inner layer
// is laid wider there, and the width check holds the copper of each layer to its own width.
test("a rail on an inner layer is laid at the inner width, and the width check holds each layer to its own", () => {
  const graph = railed();
  const rule = ruleOf(constraintModel(graph), "RAIL");
  const innerWidth = rule.currentWidthInner!;
  assert.ok(Math.abs(innerWidth - ipc2221Width(3, 0.035, 10, "inner")) < 0.06, `${rule.width} mm outside, ${innerWidth} mm inside`);
  assert.ok(innerWidth > 2 * rule.width, `the inner curve asks more than twice the outer track: ${innerWidth} mm against ${rule.width} mm`);
  const code = (doc: DocumentBoard) => [...doc.nets()].find(([, n]) => n === "RAIL")![0];
  // The same rail on the front is the outer width.
  const doc = projectBoard(graph);
  const rail = code(doc);
  assert.ok(route(doc, { layers: ["F.Cu"], nets: ["RAIL"] }).complete);
  const outward = doc.tracks().filter((t) => t.net === rail);
  assert.ok(outward.length > 0 && outward.every((t) => Math.abs(t.widthMm - rule.width) < 1e-6), JSON.stringify(outward.map((t) => [t.layer, t.widthMm])));
  // On In1.Cu alone it is the inner width.
  const inner = route(doc, { layers: ["In1.Cu"], nets: ["RAIL"], ripUp: true });
  assert.equal(inner.complete, true, JSON.stringify(inner.unrouted));
  const copper = doc.tracks().filter((t) => t.net === rail);
  assert.ok(copper.length > 0, "the rail is copper");
  assert.deepEqual([...new Set(copper.map((t) => t.layer))], ["In1.Cu"]);
  assert.ok(copper.every((t) => Math.abs(t.widthMm - innerWidth) < 1e-6), JSON.stringify(copper.map((t) => t.widthMm)));
  assert.deepEqual(runDrc(projectBoard(doc.graph)).map((v) => v.message), []);
  // The check reads the same rule: the inner copper passes at the inner width, and the outer width there is a finding.
  const width = (g: OpGraph) => layoutChecks(measureLayout(g, projectBoard(g), constraintModel(g))).find((c) => c.check === "width")!;
  assert.equal(width(doc.graph).pass, true, JSON.stringify(width(doc.graph).findings));
  const thin = railed();
  const thinDoc = projectBoard(thin);
  thinDoc.addRun([{ x: 4, y: 5 }, { x: 16, y: 5 }], rule.width, "In1.Cu", code(thinDoc));
  const found = layoutChecks(measureLayout(thinDoc.graph, thinDoc, constraintModel(thinDoc.graph))).find((c) => c.check === "width")!;
  assert.equal(found.pass, false);
  assert.equal(found.findings.length, 1, JSON.stringify(found.findings));
  assert.match(found.findings[0]!.message, new RegExp(`^a track of RAIL on In1\\.Cu is ${rule.width} mm wide; its rule asks for ${innerWidth} mm \\(3 A on an inner layer\\)$`));
  // Twice the inner copper halves the inner width: the same rail inside 70 µm of copper needs half the track.
  const heavy = ruleOf(constraintModel(railed(0.035, 0.07)), "RAIL").currentWidthInner!;
  assert.ok(Math.abs(heavy - innerWidth / 2) < 0.06, `${heavy} mm against ${innerWidth} mm`);
});

test("two layers: the crossing is made through vias, each run lands on what it names, and DRC finds nothing", () => {
  const doc = crossed();
  const result = route(doc);
  assert.deepEqual([result.connections, result.complete, result.unrouted], [2, true, []]);
  assert.deepEqual(result.layers, ["F.Cu", "B.Cu"]);
  assert.ok(result.vias >= 2 && result.vias % 2 === 0, `down and up again: both pads are on the front (${result.vias} vias)`);
  const again = projectBoard(doc.graph);
  assert.equal(again.vias().length, result.vias);
  assert.ok(again.tracks().some((t) => t.layer === "B.Cu"));
  for (const via of again.vias()) assert.deepEqual([via.layers, via.net > 0], [["F.Cu", "B.Cu"], true]);
  assert.equal(computeRatsnest(again).length, 0, "the document's own bindings say it is connected");
  assert.deepEqual(runDrc(again).map((v) => `${v.rule}: ${v.message}`), []);
  for (const t of again.tracks()) for (const p of t.points) assert.ok(p.x > 0 && p.x < 12 && p.y > 0 && p.y < 12, `inside the outline: ${JSON.stringify(p)}`);
  assert.deepEqual(route(again).connections, 0, "nothing is left to route");
});

test("plated through-hole pads are on both faces and need no via", () => {
  const doc = crossed(["*.Cu"], "thru_hole");
  const result = route(doc);
  assert.deepEqual([result.connections, result.unrouted.length, result.vias], [2, 0, 0]);
  assert.deepEqual([...new Set(doc.tracks().map((t) => t.layer))].sort(), ["B.Cu", "F.Cu"]);
});

test("copper the router was not asked to rip up stays: it routes what is open from it, and ripUp replaces it", () => {
  const doc = crossed();
  const a1 = doc.footprints().find((f) => f.ref === "A1")!.pads[0]!;
  // Half of A by hand: from A1 to the board's middle, landing on the pad.
  doc.addRun([{ x: 1, y: 1 }, { x: 6, y: 6 }], 0.25, "F.Cu", a1.net, [{ point: 0, contact: { kind: "pad", id: a1.id } }]);
  const kept = readConductors(doc.graph).find((c) => c.params.kind === "run")!.node.id;
  const first = route(doc, { nets: ["A"] });
  assert.equal(first.complete, true, JSON.stringify(first.unrouted));
  assert.ok(readConductors(doc.graph).some((c) => c.node.id === kept), "the hand-laid run is still there");
  const fromIt = readConductors(doc.graph).filter((c) => c.params.kind === "run" && c.node.id !== kept);
  assert.ok(
    fromIt.some((c) => c.params.kind === "run" && c.params.terminals?.some((t) => "run" in t && t.run === kept)),
    "the new copper starts on the hand-laid run's open end",
  );
  // B is routed around A's copper, which stays as it is.
  const before = readConductors(doc.graph).map((c) => c.node.id).sort();
  assert.equal(route(doc, { nets: ["B"] }).complete, true);
  const after = readConductors(doc.graph).map((c) => c.node.id);
  for (const id of before) assert.ok(after.includes(id), `A's ${id} stays when only B is routed`);
  assert.deepEqual(runDrc(projectBoard(doc.graph)).map((v) => v.message), []);
  // Asked to, the router rips A up and routes it whole.
  assert.equal(route(doc, { nets: ["A"], ripUp: true }).complete, true);
  assert.ok(!readConductors(doc.graph).some((c) => c.node.id === kept), "ripUp removed the hand-laid run");
  assert.equal(computeRatsnest(projectBoard(doc.graph)).length, 0);
});

/**
 * A 30 × 20 mm board: the sensitive net S across the middle (5, 10) → (25, 10), and the noisy net N from a pad 1.5 mm
 * above S's straight line at (15, 11.5) up to (15, 18).
 */
function nearNoise() {
  const at: Record<string, [number, number]> = { S1: [5, 10], S2: [25, 10], N1: [15, 11.5], N2: [15, 18] };
  let graph = buildCircuit({
    id: "near-noise",
    parts: Object.entries(at).map(
      ([ref, [x, y]]): EdaPartParams => ({
        ref,
        footprint: "Test:Pad",
        placement: { x, y, rot: 0, side: "top" },
        pins: [{ id: "pad", number: "1", pad: { type: "smd", shape: "circle", at: { x: 0, y: 0 }, size: { w: 1, h: 1 }, layers: ["F.Cu"] } }],
      }),
    ),
    nets: ["S", "N"].map((name) => ({ name, contacts: [1, 2].map((n) => ({ ref: `${name}${n}`, pin: "pad" })), copper: [] })),
    conductors: [],
    board: {
      thicknessMm: 1.6,
      layers: ["F.Cu", "B.Cu"].map((name, i) => ({ ordinal: i * 31, name, type: "signal" })),
      boardArtwork: {
        graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 30, y: 20 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }],
        texts: [],
      },
    },
  });
  graph = setConstraint(graph, { constraint: "netclass", name: "switching", nets: ["N"], kind: "noisy", current: 2 });
  graph = setConstraint(graph, { constraint: "netclass", name: "sense", nets: ["S"], kind: "sensitive" });
  return projectBoard(graph);
}

test("a sensitive net bends away from the field of a noisy one, and says how much field its copper is in", () => {
  const blind = nearNoise();
  const ignored = route(blind, { nets: ["S"], fieldWeight: 0 });
  const doc = nearNoise();
  const kept = route(doc, { nets: ["S"] });
  assert.equal(ignored.complete && kept.complete, true);
  assert.ok(kept.fieldExposure! < ignored.fieldExposure! / 2, `field along S: ${ignored.fieldExposure} → ${kept.fieldExposure}`);
  // Measured on the copper, not on the router's number: S's nearest approach to the noisy pad grows.
  const nearest = (d: DocumentBoard) => Math.min(...d.tracks().map((t) => segmentDistance({ x: 15, y: 11.5 }, t.points[0], t.points[1])));
  assert.ok(nearest(doc) > nearest(blind) + 1, `${nearest(blind)} mm → ${nearest(doc)} mm`);
  // N was not asked for: only its open connection is reported, no copper breaks a rule.
  assert.deepEqual(runDrc(projectBoard(doc.graph)).filter((v) => v.rule !== "unconnected").map((v) => v.message), []);
});

/**
 * A 30 × 20 mm board where the noisy net N runs under the sensitive net S: S from (5, 10) to (25, 10), N from (2, 6)
 * to (28, 6). N's pads are 4 mm from S's line and its climb is not; the copper the call lays is what sits beside S.
 */
function underNoise() {
  const at: Record<string, [number, number]> = { S1: [5, 10], S2: [25, 10], N1: [2, 6], N2: [28, 6] };
  let graph = buildCircuit({
    id: "under-noise",
    parts: Object.entries(at).map(
      ([ref, [x, y]]): EdaPartParams => ({
        ref,
        footprint: "Test:Pad",
        placement: { x, y, rot: 0, side: "top" },
        pins: [{ id: "pad", number: "1", pad: { type: "smd", shape: "circle", at: { x: 0, y: 0 }, size: { w: 1, h: 1 }, layers: ["F.Cu"] } }],
      }),
    ),
    nets: ["S", "N"].map((name) => ({ name, contacts: [1, 2].map((n) => ({ ref: `${name}${n}`, pin: "pad" })), copper: [] })),
    conductors: [],
    board: {
      thicknessMm: 1.6,
      layers: ["F.Cu", "B.Cu"].map((name, i) => ({ ordinal: i * 31, name, type: "signal" })),
      boardArtwork: {
        graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 30, y: 20 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }],
        texts: [],
      },
    },
  });
  // N is routed first in the one call: its criticality is the higher.
  graph = setConstraint(graph, { constraint: "netclass", name: "switching", nets: ["N"], kind: "noisy", current: 6, criticality: 3 });
  graph = setConstraint(graph, { constraint: "netclass", name: "sense", nets: ["S"], kind: "sensitive" });
  return projectBoard(graph);
}

/**
 * How much of S's copper runs within `reach` mm of N's, both nets as the call laid them: the length the field of the
 * copper the call laid reaches. A net that keeps away from it has little of this.
 */
function lengthNearNoise(doc: DocumentBoard, reach = 6): number {
  const ofNet = (name: string) => {
    const code = [...doc.nets()].find(([, n]) => n === name)?.[0];
    return doc.tracks().filter((t) => t.net === code);
  };
  const n = ofNet("N");
  let length = 0;
  for (const a of ofNet("S")) {
    const [p, q] = a.points;
    const steps = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 0.1));
    for (let i = 0; i < steps; i++) {
      const mid = { x: p.x + ((q.x - p.x) * (i + 0.5)) / steps, y: p.y + ((q.y - p.y) * (i + 0.5)) / steps };
      if (n.some((b) => segmentDistance(mid, b.points[0], b.points[1]) < reach)) length += Math.hypot(q.x - p.x, q.y - p.y) / steps;
    }
  }
  return length;
}

test("a sensitive net keeps away from the noisy copper the same call lays, not only from its pads", () => {
  // Both nets in one call, so N's track exists only as the call draws it. With the field ignored, S runs straight
  // past it; with the field, S moves away from what the call laid under it.
  const ignoredBoard = underNoise();
  const ignored = route(ignoredBoard, { nets: ["N", "S"], fieldWeight: 0 });
  assert.equal(ignored.complete, true);
  const doc = underNoise();
  const kept = route(doc, { nets: ["N", "S"] });
  assert.equal(kept.complete, true, "both nets are routed");
  // Measured on the copper, not on the router's number: with the field, S leaves the reach of the copper N's call
  // laid; without it, S runs 19 mm inside it.
  assert.ok(lengthNearNoise(doc) < lengthNearNoise(ignoredBoard) / 3, `${lengthNearNoise(ignoredBoard).toFixed(1)} mm → ${lengthNearNoise(doc).toFixed(1)} mm of S within 6 mm of N's copper`);
  // The exposure it reports is measured on the copper as it stands after the call, so it too falls.
  assert.ok(kept.fieldExposure! < ignored.fieldExposure!, `field along S: ${ignored.fieldExposure} → ${kept.fieldExposure}`);
  assert.deepEqual(runDrc(projectBoard(doc.graph)).filter((v) => v.rule !== "unconnected").map((v) => v.message), []);
});

test("one connection's path keeps its clearance from other copper, and a ring it is given", () => {
  const doc = crossed();
  const keepOut = [[{ x: 4, y: 0.2 }, { x: 8, y: 0.2 }, { x: 8, y: 5 }, { x: 4, y: 5 }]];
  const r = routePath(doc, { x: 2, y: 2 }, { x: 10, y: 2 }, { layer: "F.Cu", width: 0.2, clearance: 0.2, grid: 0.1, keepOut });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual([r.path[0], r.path[r.path.length - 1]], [{ x: 2, y: 2 }, { x: 10, y: 2 }]);
  for (let i = 1; i < r.path.length; i++)
    for (let k = 0; k <= 50; k++) {
      const a = r.path[i - 1]!, b = r.path[i]!;
      const p = { x: a.x + ((b.x - a.x) * k) / 50, y: a.y + ((b.y - a.y) * k) / 50 };
      assert.ok(!(p.x > 4 && p.x < 8 && p.y > 0.2 && p.y < 5), `the path enters the ring at ${JSON.stringify(p)}`);
    }
});

/**
 * A 0.4 mm pitch row of five pads (an MPR121's QFN side: 0.25 × 0.6 mm pads, 0.15 mm apart), each joined to its own
 * pad 6 mm away, on a board whose class named Default allows 0.15 mm.
 */
function finePitch() {
  const row = (ref: string, y: number, pitch: number): EdaPartParams => ({
    ref,
    footprint: "Test:Row",
    placement: { x: 10, y, rot: 0, side: "top" },
    pins: [0, 1, 2, 3, 4].map((i) => ({ id: `p${i + 1}`, number: String(i + 1), pad: { type: "smd", shape: "rect", at: { x: (i - 2) * pitch, y: 0 }, size: { w: 0.25, h: 0.6 }, layers: ["F.Cu"] } })),
  });
  let graph = buildCircuit({
    id: "fine-pitch",
    parts: [row("U1", 4, 0.4), row("J1", 10, 2)],
    nets: [1, 2, 3, 4, 5].map((n) => ({ name: `S${n}`, contacts: [{ ref: "U1", pin: `p${n}` }, { ref: "J1", pin: `p${n}` }], copper: [] })),
    conductors: [],
    board: {
      thicknessMm: 1.6,
      layers: ["F.Cu", "B.Cu"].map((name, i) => ({ ordinal: i * 31, name, type: "signal" })),
      boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 20, y: 14 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
    },
  });
  graph = setConstraint(graph, { constraint: "netclass", name: "Default", nets: ["*"], width: 0.15, clearance: 0.15 });
  return projectBoard(graph);
}

test("pads 0.15 mm apart: the class named Default holds every net and no-net copper, and each pad is reached", () => {
  const doc = finePitch();
  const model = constraintModel(doc.graph);
  assert.deepEqual([ruleOf(model, null).clearance, ruleOf(model, "S1").width], [0.15, 0.15]);
  const project = netClassProject(model) as { net_settings: { classes: { name: string; clearance: number }[] }; board: { design_settings: { rules: { min_track_width: number } } } };
  assert.deepEqual(project.net_settings.classes.map((c) => [c.name, c.clearance]), [["Default", 0.15]]);
  assert.equal(project.board.design_settings.rules.min_track_width, 0.15);
  // At a 0.25 mm grid no cell centre falls in the 0.23 mm band a 0.15 mm track may use beside each pad: the access is
  // a cell beyond the pad's end, joined by a stub that keeps the clearance.
  const result = routeLayout(doc, model, { grid: 0.25 });
  assert.deepEqual(result.unrouted, []);
  const again = projectBoard(doc.graph);
  assert.equal(computeRatsnest(again).length, 0);
  assert.deepEqual(runDrc(again, {}, modelDesignRules(model)).map((v) => v.message), []);
});

test("an unused pin's pad keeps the Default class's clearance: a 0.25 mm track still leaves the pad between two of them", () => {
  // A 0.5 mm pitch row (0.6 × 0.3 mm pads, an eFuse's QFN side): pin 4 is ground, pin 3 is on no net. The router once
  // gave no-net copper 0.2 mm, so pin 4 had no way out at 0.25 mm wide.
  const u: EdaPartParams = {
    ref: "U1",
    footprint: "Test:Row",
    placement: { x: 13.35, y: 35.85, rot: 0, side: "top" },
    pins: [0, 1, 2, 3, 4].map((i) => ({ id: `p${i + 1}`, number: String(i + 1), pad: { type: "smd", shape: "roundrect", roundrectRatio: 0.25, at: { x: -0.95, y: -1 + i * 0.5 }, size: { w: 0.6, h: 0.3 }, layers: ["F.Cu"] } })),
  };
  const j: EdaPartParams = { ref: "J1", footprint: "Test:Pad", placement: { x: 5, y: 37, rot: 0, side: "top" }, pins: [{ id: "a", number: "1", pad: { type: "smd", shape: "rect", at: { x: 0, y: 0 }, size: { w: 1, h: 1 }, layers: ["F.Cu"] } }] };
  let graph = buildCircuit({
    id: "no-net",
    parts: [u, j],
    nets: [{ name: "GND", contacts: [{ ref: "U1", pin: "p4" }, { ref: "J1", pin: "a" }], copper: [] }, { name: "V", contacts: [{ ref: "U1", pin: "p5" }], copper: [] }],
    conductors: [],
    board: { thicknessMm: 1.6, layers: ["F.Cu", "B.Cu"].map((name, i) => ({ ordinal: i * 31, name, type: "signal" })), boardArtwork: { graphics: [{ id: "o", kind: "rect", points: [{ x: 0, y: 0 }, { x: 20, y: 50 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] } },
  });
  graph = setConstraint(graph, { constraint: "netclass", name: "Default", nets: ["*"], width: 0.15, clearance: 0.15 });
  graph = setConstraint(graph, { constraint: "netclass", name: "ground", nets: ["GND"], width: 0.25 });
  const doc = projectBoard(graph);
  const model = constraintModel(doc.graph);
  assert.deepEqual(routeLayout(doc, model, { grid: 0.25 }).unrouted, []);
  assert.deepEqual(runDrc(projectBoard(doc.graph), {}, modelDesignRules(model)).filter((v) => v.rule !== "unconnected").map((v) => v.message), []);
});

test("a wide net necks down to the pad's width at a fine-pitch pin, and keeps its width away from it", () => {
  // microfab EDA-20: a 0.5 mm ground track run into a 0.5 mm-pitch QFN pin (0.25 mm pads) left 0.125 mm to the next
  // pin, and a 0.8 mm motor net found no cell at all ("no cell inside its copper is free for a 0.8 mm track").
  const u: EdaPartParams = {
    ref: "U1",
    footprint: "Test:Row",
    placement: { x: 10, y: 20, rot: 0, side: "top" },
    pins: [0, 1, 2, 3, 4].map((i) => ({ id: `p${i + 1}`, number: String(i + 1), pad: { type: "smd", shape: "roundrect", roundrectRatio: 0.25, at: { x: 0, y: -1 + i * 0.5 }, size: { w: 0.8, h: 0.25 }, layers: ["F.Cu"] } })),
  };
  const j = (ref: string, y: number): EdaPartParams => ({ ref, footprint: "Test:Pad", placement: { x: 2, y, rot: 0, side: "top" }, pins: [{ id: "a", number: "1", pad: { type: "smd", shape: "rect", at: { x: 0, y: 0 }, size: { w: 1.5, h: 1.5 }, layers: ["F.Cu"] } }] });
  let graph = buildCircuit({
    id: "neck",
    parts: [u, j("J1", 14), j("J2", 26)],
    nets: [
      { name: "GND", contacts: [{ ref: "U1", pin: "p3" }, { ref: "J1", pin: "a" }], copper: [] },
      { name: "OUT", contacts: [{ ref: "U1", pin: "p2" }, { ref: "J2", pin: "a" }], copper: [] },
      { name: "S1", contacts: [{ ref: "U1", pin: "p1" }], copper: [] },
      { name: "S4", contacts: [{ ref: "U1", pin: "p4" }], copper: [] },
    ],
    conductors: [],
    board: { thicknessMm: 1.6, layers: ["F.Cu", "B.Cu"].map((name, i) => ({ ordinal: i * 31, name, type: "signal" })), boardArtwork: { graphics: [{ id: "o", kind: "rect", points: [{ x: 0, y: 0 }, { x: 20, y: 40 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] } },
  });
  graph = setConstraint(graph, { constraint: "netclass", name: "Default", nets: ["*"], width: 0.2, clearance: 0.15 });
  graph = setConstraint(graph, { constraint: "netclass", name: "ground", nets: ["GND"], width: 0.5, clearance: 0.15 });
  graph = setConstraint(graph, { constraint: "netclass", name: "motor", nets: ["OUT"], width: 0.8, clearance: 0.15 });
  const doc = projectBoard(graph);
  const model = constraintModel(doc.graph);
  const result = routeLayout(doc, model, { grid: 0.25, layers: ["F.Cu"] });
  assert.deepEqual(result.unrouted, []);
  const again = projectBoard(doc.graph);
  assert.deepEqual(runDrc(again, {}, modelDesignRules(model)).filter((v) => v.rule !== "unconnected").map((v) => v.message), []);
  for (const [net, pin, width] of [["GND", { x: 10, y: 20 }, 0.5], ["OUT", { x: 10, y: 19.5 }, 0.8]] as const) {
    const runs = again.tracks().filter((t) => again.netName(t.net) === net);
    const atPin = runs.filter((t) => t.points.some((p) => Math.hypot(p.x - pin.x, p.y - pin.y) < 1e-6));
    assert.ok(atPin.length && atPin.every((t) => t.widthMm <= 0.25 + 1e-9), `${net} meets its pin at the pad's width: ${atPin.map((t) => t.widthMm)}`);
    assert.ok(runs.some((t) => t.widthMm === width), `${net} keeps its ${width} mm away from the pin`);
  }
});

test("a connection the net's width cannot make necks to its class's least width where it must, and the DRC passes it", () => {
  // microfab EDA-20: the 0.8 mm motor phases of the axis node stayed open at the QFN ("width 0.8") though their class
  // allows 0.25 mm. Here a 0.8 mm gap between two pads of another net is the only way from J1 to J2.
  const pad = (ref: string, x: number, y: number, w: number, h: number): EdaPartParams => ({ ref, footprint: "Test:Pad", placement: { x, y, rot: 0, side: "top" }, pins: [{ id: "a", number: "1", pad: { type: "smd", shape: "rect", at: { x: 0, y: 0 }, size: { w, h }, layers: ["F.Cu"] } }] });
  const board = (minWidth?: number) => {
    let graph = buildCircuit({
      id: "gap",
      parts: [pad("J1", 2, 5, 1.5, 1.5), pad("J2", 18, 5, 1.5, 1.5), pad("B1", 10, 2.3, 1, 4.6), pad("B2", 10, 7.7, 1, 4.6)],
      nets: [
        { name: "OUT", contacts: [{ ref: "J1", pin: "a" }, { ref: "J2", pin: "a" }], copper: [] },
        { name: "WALL", contacts: [{ ref: "B1", pin: "a" }, { ref: "B2", pin: "a" }], copper: [] },
      ],
      conductors: [],
      board: { thicknessMm: 1.6, layers: ["F.Cu", "B.Cu"].map((name, i) => ({ ordinal: i * 31, name, type: "signal" })), boardArtwork: { graphics: [{ id: "o", kind: "rect", points: [{ x: 0, y: 0 }, { x: 20, y: 10 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] } },
    });
    graph = setConstraint(graph, { constraint: "netclass", name: "motor", nets: ["OUT"], width: 0.8, ...(minWidth ? { minWidth } : {}), clearance: 0.15 });
    return projectBoard(graph);
  };
  const wide = board();
  const refused = routeLayout(wide, constraintModel(wide.graph), { grid: 0.25, layers: ["F.Cu"], nets: ["OUT"] });
  assert.equal(refused.complete, false);
  const doc = board(0.25);
  const model = constraintModel(doc.graph);
  const result = routeLayout(doc, model, { grid: 0.25, layers: ["F.Cu"], nets: ["OUT"] });
  assert.deepEqual(result.unrouted, []);
  const again = projectBoard(doc.graph);
  // The wall reaches the board edge on purpose; the track keeps every rule.
  assert.deepEqual(runDrc(again, {}, modelDesignRules(model)).filter((v) => v.rule !== "edge-clearance" && (v.rule !== "unconnected" || /OUT/.test(v.message))).map((v) => v.message), []);
  // Necked only through the gap and at its ends: the rest of the connection keeps the class's 0.8 mm.
  assert.deepEqual([...new Set(again.tracks().map((t) => t.widthMm))].sort(), [0.25, 0.8]);
});

test("a net whose start pad is boxed in still routes its other pads, and names only the boxed one", () => {
  // G has three pads; the one at the centre (where the router starts a net) is closed in by a frame of X's pads.
  const pad = (ref: string, x: number, y: number, w: number, h: number): EdaPartParams => ({
    ref,
    footprint: "Test:Pad",
    placement: { x, y, rot: 0, side: "top" },
    pins: [{ id: "pad", number: "1", pad: { type: "smd", shape: "rect", at: { x: 0, y: 0 }, size: { w, h }, layers: ["F.Cu"] } }],
  });
  const frame = [pad("X1", 10, 8.8, 3, 0.6), pad("X2", 10, 11.2, 3, 0.6), pad("X3", 8.8, 10, 0.6, 3), pad("X4", 11.2, 10, 0.6, 3)];
  const doc = projectBoard(
    buildCircuit({
      id: "boxed",
      parts: [pad("G1", 10, 10, 0.6, 0.6), pad("G2", 3, 10, 1, 1), pad("G3", 17, 10, 1, 1), ...frame],
      nets: [
        { name: "G", contacts: ["G1", "G2", "G3"].map((ref) => ({ ref, pin: "pad" })), copper: [] },
        { name: "X", contacts: frame.map((p) => ({ ref: p.ref, pin: "pad" })), copper: [] },
      ],
      conductors: [],
      board: {
        thicknessMm: 1.6,
        layers: ["F.Cu", "B.Cu"].map((name, i) => ({ ordinal: i * 31, name, type: "signal" })),
        boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 20, y: 20 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
      },
    }),
  );
  const result = route(doc, { nets: ["G"], layers: ["F.Cu"] });
  assert.equal(result.connections, 1, "G2 to G3 is made");
  assert.equal(result.unrouted.length, 1);
  assert.ok(result.unrouted.every((u) => u.from === "G1.1" || u.to === "G1.1"), JSON.stringify(result.unrouted));
});

/**
 * A differential pair across a 30 × 14 mm board on one layer: P from (2, 6) to (28, 6), N 1 mm below it, and a 2 mm
 * pad of a third net in the way at (15, 6.5), across both straight lines. Alone, each net takes its own side of it.
 */
function pairAroundAPad(pair: boolean) {
  const pad = (ref: string, x: number, y: number, size: number): EdaPartParams => ({
    ref,
    footprint: "Test:Pad",
    placement: { x, y, rot: 0, side: "top" },
    pins: [{ id: "pad", number: "1", pad: { type: "smd", shape: "rect", at: { x: 0, y: 0 }, size: { w: size, h: size }, layers: ["F.Cu"] } }],
  });
  let graph = buildCircuit({
    id: "pair",
    parts: [pad("P1", 2, 6, 0.6), pad("P2", 28, 6, 0.6), pad("N1", 2, 7, 0.6), pad("N2", 28, 7, 0.6), pad("X1", 15, 6.5, 2), pad("X2", 15, 12, 0.6)],
    nets: ["P", "N", "X"].map((name) => ({ name, contacts: [1, 2].map((n) => ({ ref: `${name}${n}`, pin: "pad" })), copper: [] })),
    conductors: [],
    board: {
      thicknessMm: 1.6,
      layers: ["F.Cu", "B.Cu"].map((name, i) => ({ ordinal: i * 31, name, type: "signal" })),
      boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 30, y: 14 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
    },
  });
  if (pair) graph = setConstraint(graph, { constraint: "diffpair", name: "USB", positive: "P", negative: "N", gap: 0.75, maxSkew: 0.5 });
  return projectBoard(graph);
}

test("a differential pair is routed as a pair: the second net runs beside the first at the pair's spacing, and the skew is small", () => {
  const coupled = (doc: DocumentBoard) => {
    const tracks = doc.tracks(), code = (n: string) => [...doc.nets()].find(([, m]) => m === n)![0];
    const p = tracks.filter((t) => t.net === code("P")), n = tracks.filter((t) => t.net === code("N"));
    // N's length that is within a quarter of a millimetre of 1 mm (the spacing: two 0.125 mm halves and the 0.75 mm gap) from P.
    let near = 0, total = 0;
    for (const t of n) {
      const [a, b] = t.points, len = Math.hypot(b.x - a.x, b.y - a.y), steps = Math.max(1, Math.ceil(len / 0.1));
      for (let i = 0; i < steps; i++) {
        const q = { x: a.x + ((b.x - a.x) * (i + 0.5)) / steps, y: a.y + ((b.y - a.y) * (i + 0.5)) / steps };
        const d = Math.min(...p.map((u) => segmentDistance(q, u.points[0], u.points[1])));
        total += len / steps;
        if (Math.abs(d - 1) < 0.25) near += len / steps;
      }
    }
    const length = (ts: typeof tracks) => ts.reduce((a, t) => a + Math.hypot(t.points[1].x - t.points[0].x, t.points[1].y - t.points[0].y), 0);
    return { share: near / total, skew: Math.abs(length(p) - length(n)) };
  };
  const alone = pairAroundAPad(false);
  assert.equal(route(alone, { nets: ["P", "N"], layers: ["F.Cu"] }).complete, true);
  const doc = pairAroundAPad(true);
  const model = constraintModel(doc.graph);
  const result = routeLayout(doc, model, { nets: ["P", "N"], layers: ["F.Cu"] });
  assert.deepEqual([result.complete, result.unrouted], [true, []]);
  const before = coupled(alone), after = coupled(doc);
  assert.ok(before.share < 0.5, `alone, N runs beside P for ${(before.share * 100).toFixed(0)}% of its length`);
  assert.ok(after.share > 0.8, `as a pair, N runs beside P for ${(after.share * 100).toFixed(0)}% of its length`);
  assert.ok(after.skew <= 0.5, `the pair's skew is ${after.skew.toFixed(2)} mm`);
  assert.deepEqual(runDrc(projectBoard(doc.graph), {}, modelDesignRules(model)).filter((v) => v.rule !== "unconnected").map((v) => v.message), []);
});

/**
 * A two-net `<bus>` at a 0.75 mm pitch: A's pads are straight; B's start one pitch below A and end another 0.75 mm
 * lower, so with no bus the router draws B as a straight run away from A.
 */
function busAcrossAPad(withBus: boolean) {
  const pad = (ref: string, x: number, y: number): EdaPartParams => ({
    ref,
    footprint: "Test:Pad",
    placement: { x, y, rot: 0, side: "top" },
    pins: [{ id: "pad", number: "1", pad: { type: "smd", shape: "rect", at: { x: 0, y: 0 }, size: { w: 0.6, h: 0.5 }, layers: ["F.Cu"] } }],
  });
  let graph = buildCircuit({
    id: "bus",
    parts: [pad("A1", 4, 6), pad("A2", 36, 6), pad("B1", 4, 6.5), pad("B2", 36, 7.25)],
    nets: ["A", "B"].map((name) => ({ name, contacts: [1, 2].map((n) => ({ ref: `${name}${n}`, pin: "pad" })), copper: [] })),
    conductors: [],
    board: {
      thicknessMm: 1.6,
      layers: [{ ordinal: 0, name: "F.Cu", type: "signal" }, { ordinal: 31, name: "B.Cu", type: "signal" }],
      boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 40, y: 14 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
    },
  });
  if (withBus) graph = setConstraint(graph, { constraint: "bus", name: "D", nets: ["A", "B"], pitch: 0.75 });
  return projectBoard(graph);
}

test("the nets of a <bus> with a pitch are routed beside each other at it", () => {
  // Each net's longest level run and the distance between the two, as the copper was laid.
  const lanes = (doc: DocumentBoard) => {
    const code = (n: string) => [...doc.nets()].find(([, m]) => m === n)![0];
    const level = (n: string) =>
      [...doc.tracks()]
        .filter((t) => t.net === code(n) && t.points[0]!.y === t.points[1]!.y)
        .sort((a, b) => Math.abs(b.points[1]!.x - b.points[0]!.x) - Math.abs(a.points[1]!.x - a.points[0]!.x))[0]!;
    const a = level("A"), b = level("B");
    return { gap: Math.abs(b.points[0]!.y - a.points[0]!.y), held: Math.abs(b.points[1]!.x - b.points[0]!.x) };
  };
  const routed = (withBus: boolean) => {
    const doc = busAcrossAPad(withBus);
    const result = route(doc, { layers: ["F.Cu"] });
    assert.deepEqual([result.complete, result.unrouted.length], [true, 0]);
    return lanes(doc);
  };
  const alone = routed(false), together = routed(true);
  assert.ok(alone.gap > 0.95, `with no bus, B runs ${alone.gap.toFixed(2)} mm from A`);
  assert.ok(Math.abs(together.gap - 0.75) <= 0.02, `at the bus's pitch, B runs ${together.gap.toFixed(3)} mm from A`);
  assert.ok(together.held > 20, `B holds its lane for ${together.held.toFixed(1)} mm`);
});

function segmentDistance(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

// Readability: the score counts where a net's track turns (two legs of one net on one layer meeting at an angle). A
// straight run has none; a run between pads offset on both axes turns at least once, and each bend costs its weight.
test("the layout score counts each bend of a net's track", () => {
  const board = (b: [number, number]) =>
    projectBoard(
      buildCircuit({
        id: "bends",
        parts: Object.entries({ A1: [2, 2], A2: b } as Record<string, [number, number]>).map(
          ([ref, [x, y]]): EdaPartParams => ({ ref, footprint: "Test:Pad", placement: { x, y, rot: 0, side: "top" }, pins: [{ id: "pad", number: "1", pad: { type: "smd", shape: "circle", at: { x: 0, y: 0 }, size: { w: 1, h: 1 }, layers: ["F.Cu"] } }] }),
        ),
        nets: [{ name: "A", contacts: ["A1", "A2"].map((ref) => ({ ref, pin: "pad" })), copper: [] }],
        conductors: [],
        board: {
          thicknessMm: 1.6,
          layers: [{ ordinal: 0, name: "F.Cu", type: "signal" }],
          boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 20, y: 14 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
        },
      }),
    );
  const bends = (b: [number, number]) => {
    const doc = board(b);
    assert.equal(route(doc, { layers: ["F.Cu"] }).complete, true);
    const model = constraintModel(doc.graph);
    const score = layoutScore(measureLayout(doc.graph, projectBoard(doc.graph), model), model).terms.find((t) => t.term === "bends")!;
    assert.equal(score.weighted, score.value * model.weights.bends);
    return score.value;
  };
  assert.equal(bends([16, 2]), 0, "a straight run");
  assert.ok(bends([16, 10]) >= 1, "a run to a pad offset on both axes turns");
});

// A track ends inside its pad, not on its centre. The pads sit off the grid (6.1 mm at a 0.25 mm grid), and until
// 2026-10-24 a route's contact had to land on the pad's centre, so the router stubbed each end from the grid cell to
// the centre — a bend at each pad, most of the bends a layout had left. A contact lands anywhere in the pad's copper
// now (conductor-bindings, as KiCad joins drawn copper: drawn-contacts), so the run ends at the grid cell inside it.
test("a track ends at the grid cell inside an off-grid pad: no stub to the centre, no bend, and it connects", () => {
  const doc = projectBoard(
    buildCircuit({
      id: "inside-pad",
      parts: Object.entries({ A1: [4, 6.1], A2: [20, 6.1] } as Record<string, [number, number]>).map(
        ([ref, [x, y]]): EdaPartParams => ({
          ref,
          footprint: "Test:Pad",
          placement: { x, y, rot: 0, side: "top" },
          pins: [{ id: "pad", number: "1", pad: { type: "smd", shape: "rect", at: { x: 0, y: 0 }, size: { w: 1, h: 1 }, layers: ["F.Cu"] } }],
        }),
      ),
      nets: [{ name: "A", contacts: ["A1", "A2"].map((ref) => ({ ref, pin: "pad" })), copper: [] }],
      conductors: [],
      board: {
        thicknessMm: 1.6,
        layers: [{ ordinal: 0, name: "F.Cu", type: "signal" }],
        boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 24, y: 12 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
      },
    }),
  );
  const model = constraintModel(doc.graph);
  const result = routeLayout(doc, model, { layers: ["F.Cu"] });
  assert.deepEqual([result.complete, result.unrouted], [true, []]);
  const board = projectBoard(doc.graph);
  assert.equal(computeRatsnest(board).length, 0, "the document's own bindings say it is connected");
  assert.deepEqual(runDrc(board, {}, modelDesignRules(model)).map((v) => v.message), []);
  for (const fp of board.footprints()) {
    const pad = fp.pads[0]!;
    const inside = (p: { x: number; y: number }) =>
      Math.abs(p.x - pad.at.x) <= pad.size.w / 2 + 0.01 && Math.abs(p.y - pad.at.y) <= pad.size.h / 2 + 0.01;
    const ends = board.tracks().flatMap((t) => t.points).filter(inside);
    assert.ok(ends.length >= 1, `${fp.ref}: a run ends inside its pad`);
    for (const p of ends)
      assert.ok(
        Math.abs(p.x - pad.at.x) + Math.abs(p.y - pad.at.y) > 0.02,
        `${fp.ref}: the end is the grid cell inside the pad, not a stub to the centre (${p.x}, ${p.y})`,
      );
  }
  const score = layoutScore(measureLayout(doc.graph, board, model), model).terms.find((t) => t.term === "bends")!;
  assert.equal(score.value, 0, "the straight net turns nowhere, not even at its pads");
});

/**
 * A 20 × 14 mm board with a wall down the middle: net A joins two pads 2 mm apart on the front, and net W's own run
 * stands between them on F.Cu from (5, 3) to (5, 11). A can go under the wall on B.Cu through two vias (2 mm of track,
 * two vias) or round the top of the wall (about 12 mm of track, no via).
 */
function walled() {
  const at: Record<string, [number, number]> = { A1: [4, 7], A2: [6, 7], W1: [5, 3], W2: [5, 11] };
  const doc = projectBoard(
    buildCircuit({
      id: "walled",
      parts: Object.entries(at).map(
        ([ref, [x, y]]): EdaPartParams => ({
          ref,
          footprint: "Test:Pad",
          placement: { x, y, rot: 0, side: "top" },
          pins: [{ id: "pad", number: "1", pad: { type: "smd", shape: "circle", at: { x: 0, y: 0 }, size: { w: 1, h: 1 }, layers: ["F.Cu"] } }],
        }),
      ),
      nets: ["A", "W"].map((name) => ({ name, contacts: ["1", "2"].map((n) => ({ ref: `${name}${n}`, pin: "pad" })), copper: [] })),
      conductors: [],
      board: {
        thicknessMm: 1.6,
        layers: ["F.Cu", "B.Cu"].map((name, i) => ({ ordinal: i * 31, name, type: "signal" })),
        boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 20, y: 14 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
      },
    }),
  );
  // W's wall, laid by hand: the router is asked for A only, and another net's copper is an obstacle.
  const w1 = doc.footprints().find((f) => f.ref === "W1")!.pads[0]!;
  doc.addRun([{ x: 5, y: 3 }, { x: 5, y: 11 }], 0.3, "F.Cu", w1.net, [{ point: 0, contact: { kind: "pad", id: w1.id } }]);
  return doc;
}

test("the router pays the score's worth of a via: a heavier <objective> vias weight takes the long way instead", () => {
  const routed = (weights?: { vias: number }, opts: LayoutRouteOptions = {}) => {
    const doc = walled();
    const graph = weights ? setConstraint(doc.graph, { constraint: "objective", weights }) : doc.graph;
    const board = projectBoard(graph);
    const model = constraintModel(graph);
    const result = routeLayout(board, model, { nets: ["A"], layers: ["F.Cu", "B.Cu"], ...opts });
    assert.deepEqual([result.complete, result.unrouted], [true, []], "A is routed either way");
    assert.deepEqual(runDrc(board, {}, modelDesignRules(model)).map((v) => v.message), []);
    const m = measureLayout(graph, board, model);
    return { vias: m.viaCount, length: m.netLength.get("A") ?? 0, score: layoutScore(m, model) };
  };
  // The default weights (vias 2, wirelength 1) say a via is worth 2 mm: under the wall is 2 mm of track, two vias.
  const near = routed();
  assert.equal(near.vias, 2, "under the wall on the back copper");
  assert.ok(near.length < 6, `2 mm of copper and the vias' leads: ${near.length} mm`);
  // A via the board says is worth 20 mm is not worth taking for a 10 mm saving: the long way round, and no via.
  const dear = routed({ vias: 20 });
  assert.equal(dear.vias, 0, "round the top of the wall on one layer");
  assert.ok(dear.length > near.length + 5, `the long way is longer: ${dear.length} mm against ${near.length} mm`);
  // Both ways are offered under the default weights by pricing a via out of reach: the router takes the one that
  // scores better, which is the near way.
  const far = routed(undefined, { viaCost: 100 });
  assert.equal(far.vias, 0);
  assert.ok(near.score.total < far.score.total, `under one set of weights, the better score wins: ${near.score.total} against ${far.score.total}`);
});

/**
 * The walled board again, with A a rail whose class states a current: one via's barrel carries about 0.9 A, so each of
 * its two changes of layer is joined by the barrels the current needs in parallel (`viasForCurrent`), and the
 * `via-current` check holds them to it.
 */
test("a layer change of a net that carries a current keeps the barrels one barrel cannot carry, and the check names a change that is short", () => {
  const rail = (amps: number) => {
    const base = walled();
    return projectBoard(setConstraint(base.graph, { constraint: "netclass", name: "a", nets: ["A"], kind: "power", current: amps }));
  };
  const board = rail(2);
  const model = constraintModel(board.graph);
  const rule = ruleOf(model, "A");
  assert.equal(rule.viasForCurrent, 3, "2 A over the 0.9 A one 0.3 mm barrel carries");
  const result = routeLayout(board, model, { nets: ["A"], layers: ["F.Cu", "B.Cu"] });
  assert.deepEqual([result.complete, result.unrouted], [true, []], JSON.stringify(result.unrouted));
  const a = [...board.nets()].find(([, n]) => n === "A")![0];
  const mine = board.vias().filter((v) => v.net === a);
  assert.ok(result.vias >= 6, `two changes of layer, three barrels each: ${result.vias} vias`);
  assert.equal(mine.length, result.vias);
  // Each change of layer is one rosette: its barrels stand within `VIA_GROUP_MM` of it.
  const groups = mine.reduce<{ at: Pt; n: number }[]>((all, v) => {
    const g = all.find((o) => Math.hypot(o.at.x - v.at.x, o.at.y - v.at.y) <= VIA_GROUP_MM);
    if (g) g.n++;
    else all.push({ at: v.at, n: 1 });
    return all;
  }, []);
  assert.equal(groups.length, 2, JSON.stringify(groups));
  assert.deepEqual(groups.map((g) => g.n), [3, 3], JSON.stringify(groups));
  // A parallel barrel must join copper on both sides of the layer change; a one-sided stub carries no current.
  for (const via of mine) {
    const joined = ["F.Cu", "B.Cu"].filter((layer) => board.tracks().some((track) =>
      track.net === a && track.layer === layer &&
      segmentDistance(via.at, track.points[0]!, track.points[1]!) <= (via.size + track.widthMm) / 2,
    ));
    assert.deepEqual(joined, ["F.Cu", "B.Cu"], `parallel via at ${JSON.stringify(via.at)} must join both layers`);
  }
  assert.deepEqual(runDrc(projectBoard(board.graph), {}, modelDesignRules(model)).map((v) => v.message), []);
  const verdict = layoutChecks(measureLayout(board.graph, board, model)).find((c) => c.check === "via-current")!;
  assert.deepEqual([verdict.pass, verdict.findings], [true, []], JSON.stringify(verdict.findings));

  // One barrel where the current needs three: each change of layer is named, with the barrels it is short of.
  const thin = rail(2);
  const net = [...thin.nets()].find(([, n]) => n === "A")![0];
  const a1 = thin.footprints().find((f) => f.ref === "A1")!.pads[0]!;
  const a2 = thin.footprints().find((f) => f.ref === "A2")!.pads[0]!;
  thin.addRun([{ x: 4, y: 7 }, { x: 4, y: 6 }], 0.5, "F.Cu", net, [{ point: 0, contact: { kind: "pad", id: a1.id } }]);
  const down = thin.addVia({ x: 4, y: 6 }, 0.6, 0.3, ["F.Cu", "B.Cu"], net);
  thin.addRun([{ x: 4, y: 6 }, { x: 6, y: 6 }], 0.5, "B.Cu", net, [{ point: 0, contact: { kind: "via", id: down } }]);
  const up = thin.addVia({ x: 6, y: 6 }, 0.6, 0.3, ["F.Cu", "B.Cu"], net);
  thin.addRun([{ x: 6, y: 6 }, { x: 6, y: 7 }], 0.5, "F.Cu", net, [{ point: 0, contact: { kind: "via", id: up } }, { point: 1, contact: { kind: "pad", id: a2.id } }]);
  const found = layoutChecks(measureLayout(thin.graph, thin, constraintModel(thin.graph))).find((c) => c.check === "via-current")!;
  assert.equal(found.pass, false);
  assert.deepEqual(
    found.findings.map((f) => f.message),
    ["A changes layer at 4, 6 through 1 via; its 2 A current needs 3 in parallel", "A changes layer at 6, 6 through 1 via; its 2 A current needs 3 in parallel"],
    JSON.stringify(found.findings),
  );
});


test("two pads of one net in one place (a USB-C receptacle's A4 and B9) are joined: no connection is asked between them", () => {
  // KiCad's USB-C footprints stack two numbered pads in one land (Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12:
  // A4 and B9 at (-2.45, -4.045)). The router answered "no path" for A4 to B9 on the Pengu and Balancer boards, whose
  // KiCad DRC had them joined (docs/eda-engineer.md).
  const pad = (number: string, x: number) => ({ id: number, number, pad: { type: "smd", shape: "roundrect", at: { x, y: 0 }, size: { w: 0.6, h: 1.45 }, layers: ["F.Cu"], roundrectRatio: 0.25 } });
  const doc = projectBoard(
    buildCircuit({
      id: "stacked",
      parts: [
        { ref: "J1", footprint: "Test:USB", placement: { x: 5, y: 5, rot: 0, side: "top" }, pins: [pad("A4", -2.45), pad("B9", -2.45), pad("A9", 2.45), pad("B4", 2.45)] },
        { ref: "C1", footprint: "Test:C", placement: { x: 5, y: 9, rot: 0, side: "top" }, pins: ["1", "2"].map((n, k) => ({ id: n, number: n, pad: { type: "smd", shape: "rect", at: { x: k ? 0.5 : -0.5, y: 0 }, size: { w: 0.6, h: 0.6 }, layers: ["F.Cu"] } })) },
      ],
      nets: [{ name: "VBUS", contacts: [{ ref: "J1", pin: "A4" }, { ref: "J1", pin: "B9" }, { ref: "J1", pin: "A9" }, { ref: "J1", pin: "B4" }, { ref: "C1", pin: "1" }], copper: [] }, { name: "GND", contacts: [{ ref: "C1", pin: "2" }], copper: [] }],
      conductors: [],
      board: {
        thicknessMm: 1.6,
        layers: ["F.Cu", "B.Cu"].map((name, i) => ({ ordinal: i * 31, name, type: "signal" })),
        boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 10, y: 12 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
      },
    }),
  );
  // Before the route: three islands (A4+B9, A9+B4, C1.1), so two airwires, none between stacked pads.
  const wires = computeRatsnest(doc).filter((w) => w.netName === "VBUS");
  assert.equal(wires.length, 2);
  assert.ok(wires.every((w) => Math.hypot(w.a.x - w.b.x, w.a.y - w.b.y) > 0.1));
  const result = route(doc);
  assert.deepEqual(result.unrouted, []);
  assert.equal(computeRatsnest(doc).length, 0);
});

test("a net with a minWidth meets a finer pad at its minWidth, never under it, and the DRC holds it to it as KiCad does", () => {
  // Pengu (docs/eda-engineer.md): VBAT (0.8 mm, minWidth 0.3) met a 0.25 mm pad with a 0.25 mm stub; our DRC passed the
  // neck-down and KiCad's track_width rule of the class (min 0.3, ./kicad.ts netClassRules) refused it.
  const u: EdaPartParams = {
    ref: "U1", footprint: "Test:Row", placement: { x: 10, y: 20, rot: 0, side: "top" },
    pins: [0, 1, 2].map((i) => ({ id: `p${i + 1}`, number: String(i + 1), pad: { type: "smd", shape: "roundrect", roundrectRatio: 0.25, at: { x: 0, y: -0.65 + i * 0.65 }, size: { w: 0.8, h: 0.25 }, layers: ["F.Cu"] } })),
  };
  const j: EdaPartParams = { ref: "J1", footprint: "Test:Pad", placement: { x: 2, y: 20, rot: 0, side: "top" }, pins: [{ id: "a", number: "1", pad: { type: "smd", shape: "rect", at: { x: 0, y: 0 }, size: { w: 1.5, h: 1.5 }, layers: ["F.Cu"] } }] };
  let graph = buildCircuit({
    id: "floor",
    parts: [u, j],
    nets: [{ name: "VBAT", contacts: [{ ref: "U1", pin: "p2" }, { ref: "J1", pin: "a" }], copper: [] }, { name: "A", contacts: [{ ref: "U1", pin: "p1" }], copper: [] }, { name: "B", contacts: [{ ref: "U1", pin: "p3" }], copper: [] }],
    conductors: [],
    board: { thicknessMm: 1.6, layers: ["F.Cu", "B.Cu"].map((name, i) => ({ ordinal: i * 31, name, type: "signal" })), boardArtwork: { graphics: [{ id: "o", kind: "rect", points: [{ x: 0, y: 0 }, { x: 20, y: 40 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] } },
  });
  graph = setConstraint(graph, { constraint: "netclass", name: "Default", nets: ["*"], width: 0.2, clearance: 0.12 });
  graph = setConstraint(graph, { constraint: "netclass", name: "battery", nets: ["VBAT"], width: 0.8, minWidth: 0.3, clearance: 0.12 });
  const doc = projectBoard(graph);
  const model = constraintModel(doc.graph);
  const result = routeLayout(doc, model, { grid: 0.125, layers: ["F.Cu"] });
  assert.deepEqual(result.unrouted, []);
  const again = projectBoard(doc.graph);
  const widths = again.tracks().filter((t) => again.netName(t.net) === "VBAT").map((t) => t.widthMm);
  assert.ok(widths.length && widths.every((w) => w >= 0.3 - 1e-9), `VBAT never under its 0.3 mm: ${widths}`);
  assert.deepEqual(runDrc(again, {}, modelDesignRules(model)).filter((v) => v.rule === "track-width").map((v) => v.message), []);
  // A 0.25 mm stub laid by hand into the pad is under the class's least width: an error, as KiCad's.
  again.addRun([{ x: 10, y: 20 }, { x: 9.2, y: 20 }], 0.25, "F.Cu", [...again.nets()].find(([, n]) => n === "VBAT")![0]);
  const stub = projectBoard(again.graph);
  assert.deepEqual(runDrc(stub, {}, modelDesignRules(model)).filter((v) => v.rule === "track-width").map((v) => v.message), ["Track width 0.25mm < 0.3mm"]);
});

/**
 * The walled board on four copper layers: In1.Cu is ground's plane (one pour over the whole outline), and W's wall
 * stands on F.Cu and B.Cu. A's two pads are on the front, 2 mm apart, on either side of the wall: the short way is
 * under it on the one layer left, In2.Cu.
 */
function walledOnFour() {
  const at: Record<string, [number, number]> = { A1: [4, 7], A2: [6, 7], W1: [5, 3], W2: [5, 11] };
  const pads = Object.entries(at).map(
    ([ref, [x, y]]): EdaPartParams => ({
      ref,
      footprint: "Test:Pad",
      placement: { x, y, rot: 0, side: "top" },
      pins: [{ id: "pad", number: "1", pad: { type: "smd", shape: "circle", at: { x: 0, y: 0 }, size: { w: 1, h: 1 }, layers: ["F.Cu"] } }],
    }),
  );
  // Ground reaches its plane through the board: a through-hole pad needs no fan-out.
  const ground: EdaPartParams = { ref: "G1", footprint: "Test:Hole", placement: { x: 17, y: 11, rot: 0, side: "top" }, pins: [{ id: "pad", number: "1", pad: { type: "thru_hole", shape: "circle", at: { x: 0, y: 0 }, size: { w: 1.2, h: 1.2 }, drill: { w: 0.6, h: 0.6, oval: false }, layers: ["*.Cu"] } }] };
  const doc = projectBoard(
    buildCircuit({
      id: "walled-four",
      parts: [...pads, ground],
      nets: [
        ...["A", "W"].map((name) => ({ name, contacts: ["1", "2"].map((n) => ({ ref: `${name}${n}`, pin: "pad" })), copper: [] as number[] })),
        { name: "GND", contacts: [{ ref: "G1", pin: "pad" }], copper: [0] },
      ],
      conductors: [{ kind: "pour", points: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 14 }, { x: 0, y: 14 }], layers: ["In1.Cu"], net: "GND" }],
      board: {
        thicknessMm: 1.6,
        layers: ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"].map((name, i) => ({ ordinal: i === 3 ? 31 : i, name, type: "signal" })),
        boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 20, y: 14 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
      },
    }),
  );
  const w1 = doc.footprints().find((f) => f.ref === "W1")!.pads[0]!;
  for (const layer of ["F.Cu", "B.Cu"]) doc.addRun([{ x: 5, y: 3 }, { x: 5, y: 11 }], 0.3, layer, w1.net, layer === "F.Cu" ? [{ point: 0, contact: { kind: "pad", id: w1.id } }] : []);
  return doc;
}

test("by default the router uses every copper layer but a plane: a connection goes under a wall on In2.Cu, never on the ground plane's In1.Cu", () => {
  // Until 2026-11-08 the default was the two outer layers; on R1E four layers took the open connections from 157 to 54.
  const doc = walledOnFour();
  const model = constraintModel(doc.graph);
  assert.deepEqual(planeLayers(doc), ["In1.Cu"]);
  assert.equal(routeGridSize(doc, model, { grid: 0.25 }).layers, 3);
  const result = routeLayout(doc, model, { nets: ["A"] });
  assert.deepEqual([result.complete, result.unrouted], [true, []]);
  assert.deepEqual([result.layers, result.planes], [["F.Cu", "In2.Cu", "B.Cu"], ["In1.Cu"]]);
  const board = projectBoard(doc.graph);
  const a = [...board.nets()].find(([, n]) => n === "A")![0];
  const layersOfA = new Set(board.tracks().filter((t) => t.net === a).map((t) => t.layer));
  assert.ok(layersOfA.has("In2.Cu"), `A goes under the wall on the inner signal layer: ${[...layersOfA]}`);
  assert.ok(!board.tracks().some((t) => t.layer === "In1.Cu"), "no track on the plane layer");
  assert.equal(result.vias, 2, "down through the plane and up again");
  assert.deepEqual(runDrc(board, {}, modelDesignRules(model)).filter((v) => v.rule !== "unconnected").map((v) => v.message), []);
});

/**
 * A QFN-like part of 0.4 mm pitch, five pins on each of its left and right sides (0.7 × 0.2 mm pads, long across the
 * side), each pin's net to a pad 6 mm out on its own side. The classes are R1E's tile's: 0.1 mm track and clearance.
 */
function qfn(fab: Record<string, unknown> = {}) {
  const pins: EdaPartParams["pins"] = [];
  const parts: EdaPartParams[] = [];
  const nets: { name: string; contacts: { ref: string; pin: string }[]; copper: number[] }[] = [];
  for (const side of [-1, 1])
    for (let i = 0; i < 5; i++) {
      const n = pins.length + 1, y = (i - 2) * 0.4;
      pins.push({ id: `p${n}`, number: String(n), pad: { type: "smd", shape: "rect", at: { x: side * 1.6, y }, size: { w: 0.7, h: 0.2 }, layers: ["F.Cu"] } });
      parts.push({ ref: `J${n}`, footprint: "Test:Pad", placement: { x: 10 + side * 6, y: 10 + (i - 2) * 1.5, rot: 0, side: "top" }, pins: [{ id: "a", number: "1", pad: { type: "smd", shape: "rect", at: { x: 0, y: 0 }, size: { w: 0.8, h: 0.8 }, layers: ["F.Cu"] } }] });
      nets.push({ name: `S${n}`, contacts: [{ ref: "U1", pin: `p${n}` }, { ref: `J${n}`, pin: "a" }], copper: [] });
    }
  let graph = buildCircuit({
    id: "qfn",
    parts: [{ ref: "U1", footprint: "Test:QFN", placement: { x: 10, y: 10, rot: 0, side: "top" }, pins }, ...parts],
    nets,
    conductors: [],
    board: { thicknessMm: 1.6, layers: ["F.Cu", "B.Cu"].map((name, i) => ({ ordinal: i * 31, name, type: "signal" })), boardArtwork: { graphics: [{ id: "o", kind: "rect", points: [{ x: 0, y: 0 }, { x: 20, y: 20 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] } },
  });
  graph = setConstraint(graph, { constraint: "netclass", name: "Default", nets: ["*"], width: 0.1, clearance: 0.1, viaDiameter: 0.3, viaDrill: 0.2 });
  if (Object.keys(fab).length) graph = setConstraint(graph, { constraint: "fab", ...fab });
  return projectBoard(graph);
}

test("a 0.4 mm-pitch QFN pin is met on its axis at its centre: no off-centre or acute stub, and DRC finds nothing", () => {
  // Before 2026-11-08 a track ended at whichever grid cell fell inside the pad, off its centreline, and came in at any
  // angle; at a grid as coarse as the pitch no cell falls inside some pins at all.
  for (const grid of [0.25, 0.1]) {
    const doc = qfn();
    const model = constraintModel(doc.graph);
    const result = routeLayout(doc, model, { grid });
    assert.deepEqual(result.unrouted, [], `at ${grid} mm`);
    const board = projectBoard(doc.graph);
    assert.deepEqual(runDrc(board, {}, modelDesignRules(model)).map((v) => `${v.rule}: ${v.message}`), [], `at ${grid} mm`);
    for (const pad of board.footprints().find((f) => f.ref === "U1")!.pads) {
      const at = (p: Pt) => Math.hypot(p.x - pad.at.x, p.y - pad.at.y) < 1e-6;
      const runs = board.tracks().filter((t) => t.net === pad.net && t.points.some(at));
      assert.ok(runs.length, `${pad.id}: a track ends at its centre (${grid} mm)`);
      for (const t of runs) {
        const i = t.points.findIndex(at), next = t.points[i === 0 ? 1 : i - 1]!;
        // The pads are long along x: the leg into the centre runs along y = the pad's y.
        assert.ok(Math.abs(next.y - pad.at.y) < 1e-6, `${pad.id}: the leg into the pad is on its axis (${JSON.stringify(next)}, ${grid} mm)`);
      }
      // No acute corner within 1 mm of the pin: the stub's bend is square or straight.
      for (const t of board.tracks().filter((x) => x.net === pad.net))
        for (let i = 1; i + 1 < t.points.length; i++) {
          const [p, q, r] = [t.points[i - 1]!, t.points[i]!, t.points[i + 1]!];
          if (Math.hypot(q.x - pad.at.x, q.y - pad.at.y) > 1) continue;
          assert.ok((p.x - q.x) * (r.x - q.x) + (p.y - q.y) * (r.y - q.y) <= 1e-9, `${pad.id}: an acute corner at ${JSON.stringify(q)} (${grid} mm)`);
        }
    }
  }
});

test("a via in a QFN pin only where the board's <fab viaInPad> allows it, and never a track to a cell inside the pin", () => {
  for (const viaInPad of [false, true]) {
    const doc = qfn({ viaInPad });
    const model = constraintModel(doc.graph);
    assert.deepEqual(routeLayout(doc, model, { grid: 0.1 }).unrouted, []);
    const board = projectBoard(doc.graph);
    const pins = board.footprints().find((f) => f.ref === "U1")!.pads;
    const inPin = (p: Pt) => pins.find((pad) => Math.abs(p.x - pad.at.x) <= pad.size.w / 2 && Math.abs(p.y - pad.at.y) <= pad.size.h / 2);
    if (!viaInPad) assert.ok(!board.vias().some((v) => inPin(v.at)), "no via in a pin");
    for (const t of board.tracks())
      for (const p of t.points) {
        const pad = inPin(p);
        assert.ok(!pad || Math.abs(p.y - pad.at.y) < 1e-6, `a track point in ${pad?.id} off its axis: ${JSON.stringify(p)} (viaInPad ${viaInPad})`);
      }
    assert.deepEqual(runDrc(board, {}, modelDesignRules(model)).map((v) => `${v.rule}: ${v.message}`), [], `viaInPad ${viaInPad}`);
  }
});

/** The gap from each track of `net` to the nearest copper (track or pad) of another net, edge to edge (mm). */
function gapOf(board: DocumentBoard, net: string): number {
  const code = [...board.nets()].find(([, n]) => n === net)![0];
  let gap = Infinity;
  const mine = board.tracks().filter((t) => t.net === code);
  for (const t of mine) {
    const [a, b] = [t.points[0]!, t.points[t.points.length - 1]!];
    for (const o of board.tracks())
      if (o.net !== code && o.layer === t.layer)
        for (let i = 1; i < o.points.length; i++) {
          const [c, d] = [o.points[i - 1]!, o.points[i]!];
          const centre = Math.min(segmentDistance(a, c, d), segmentDistance(b, c, d), segmentDistance(c, a, b), segmentDistance(d, a, b));
          gap = Math.min(gap, centre - t.widthMm / 2 - o.widthMm / 2);
        }
  }
  return gap;
}

test("net classes hold: a power net is routed at its class width, and the USB pair keeps its class clearance from every other net", () => {
  // exocortex's boards broke their own classes (+3V3 at 0.09 mm against its power width; USB_DP/DM 0.105-0.149 mm from
  // other nets against 0.15): the files the router read had only the Default class. With the classes in the board, the
  // router lays each net at its class's width and keeps its class's clearance, and the checks of those rules pass.
  const pad = (ref: string, x: number, y: number): EdaPartParams => ({ ref, footprint: "Test:Pad", placement: { x, y, rot: 0, side: "top" }, pins: [{ id: "a", number: "1", pad: { type: "smd", shape: "rect", at: { x: 0, y: 0 }, size: { w: 1.2, h: 1.2 }, layers: ["F.Cu"] } }] });
  const ends: Record<string, [number, number, number, number]> = { "+3V3": [2, 4, 18, 12], USB_DP: [2, 7, 18, 7], USB_DM: [2, 8.5, 18, 8.5], S1: [2, 12, 18, 4] };
  const parts = Object.entries(ends).flatMap(([n, [x1, y1, x2, y2]]) => [pad(`${n}_a`, x1, y1), pad(`${n}_b`, x2, y2)]);
  let graph = buildCircuit({
    id: "classes",
    parts,
    nets: Object.keys(ends).map((name) => ({ name, contacts: [{ ref: `${name}_a`, pin: "a" }, { ref: `${name}_b`, pin: "a" }], copper: [] })),
    conductors: [],
    board: { thicknessMm: 1.6, layers: ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"].map((name, i) => ({ ordinal: i === 3 ? 31 : i, name, type: "signal" })), boardArtwork: { graphics: [{ id: "o", kind: "rect", points: [{ x: 0, y: 0 }, { x: 20, y: 16 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] } },
  });
  graph = setConstraint(graph, { constraint: "netclass", name: "Default", nets: ["*"], width: 0.09, clearance: 0.09 });
  graph = setConstraint(graph, { constraint: "netclass", name: "power", nets: ["+3V3"], kind: "power", width: 0.4, clearance: 0.2 });
  graph = setConstraint(graph, { constraint: "netclass", name: "usb", nets: ["USB_DP", "USB_DM"], width: 0.2, clearance: 0.15 });
  const doc = projectBoard(graph);
  const model = constraintModel(doc.graph);
  assert.deepEqual([ruleOf(model, "+3V3").width, ruleOf(model, "USB_DP").clearance], [0.4, 0.15]);
  const result = routeLayout(doc, model, { grid: 0.1 });
  assert.deepEqual(result.unrouted, []);
  const board = projectBoard(doc.graph);
  const widths = (net: string) => [...new Set(board.tracks().filter((t) => board.netName(t.net) === net).map((t) => t.widthMm))];
  assert.deepEqual(widths("+3V3"), [0.4], "the power net at its class width on every layer");
  assert.deepEqual([widths("USB_DP"), widths("USB_DM"), widths("S1")], [[0.2], [0.2], [0.09]]);
  for (const [net, clearance] of [["+3V3", 0.2], ["USB_DP", 0.15], ["USB_DM", 0.15]] as const) {
    const gap = gapOf(board, net);
    assert.ok(gap >= clearance - 1e-6, `${net} keeps ${clearance} mm from other nets' tracks: ${gap.toFixed(3)} mm`);
  }
  // The checks of the same classes: the DRC (each class's clearance and least width) and the width check (each class's width).
  assert.deepEqual(runDrc(board, {}, modelDesignRules(model)).map((v) => `${v.rule}: ${v.message}`), []);
  const width = layoutChecks(measureLayout(doc.graph, board, model)).find((c) => c.check === "width")!;
  assert.equal(width.pass, true, JSON.stringify(width.findings));
});
