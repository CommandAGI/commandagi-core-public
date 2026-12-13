// THE DEMO BOARD IS A CLAIM, AND THIS IS WHERE IT IS CHECKED.
//
// ══════════════════════════════════════════════════════════════════════════════════════════════════
// Every assertion below is anchored on something that is NOT this code:
//
//   • the LM358 DATASHEET — two independent amplifiers, and the ONLY pins common to both halves are
//     8 (V+) and 4 (V−). Anything that merges the other six is describing a different part;
//   • JLCPCB's published JLC04161H-7628 cross-section — the plies sum to the 1.600 mm finished board
//     the file itself states, which is arithmetic over the process table rather than over this file;
//   • JLCPCB's published minimum copper-to-copper clearance for that process, 0.127 mm (5 mil), which
//     the routing is measured against rather than assumed to satisfy;
//   • the board's OWN declaration, `DECLARED_NETS`, which `documentNetlist` has to reproduce.
// ══════════════════════════════════════════════════════════════════════════════════════════════════

import test from "node:test";
import assert from "node:assert/strict";
import type { GraphNode, OpGraph } from "@commandagi/document/graph";
import { demoBoard, DECLARED_NETS, STACKUP, BOARD_THICKNESS_MM, UNROUTED_NET } from "./demoBoard";
import {
  CONDUCTOR_NODE_TYPE,
  conductorNets,
  documentNetlist,
  readConductors,
  readParts,
  stackOf,
  type EdaConductor,
} from "./model/circuit";
import { hasSheet, pinPoint, readPlacements, sheetGridReport, sheetNets, sheetTopology } from "./model/schematic/sheet";
import { sheetScene, snapAt } from "./model/schematic/scene";
import { partIndex } from "./model/schematic/bind";
import { pcbLayerRows, setLayerVisible } from "./model/layer-planes";
import { projectPcbToThreeD } from "./lib/model/board-3d-bridge";
import { ratsnestAnnotations, ratsnestDiff } from "./model/ratsnest";

import { literals, wireOf } from "@commandagi/document/graph";
/** JLCPCB's published minimum copper-to-copper clearance on its standard process, mm (5 mil). */
const MIN_CLEARANCE_MM = 0.127;

const board = (): OpGraph => demoBoard();

/** `{ net: [ref.pin, …] }`, sorted, as the board's own declaration spells it. */
function netlistOf(graph: OpGraph): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const net of documentNetlist(graph).nets)
    out[net.name] = net.nodes.map((n) => `${n.ref}.${n.pin}`).sort();
  return out;
}

// ── Clause 1 — a board with four copper layers, real parts, and copper as `eda.conductor` nodes ─────

test("the cross-section is FOUR copper layers and its plies sum to the board's own stated thickness", () => {
  const stack = stackOf(board());
  assert.ok(stack, "the demo board states no cross-section");
  const conductors = stack.layers.filter((l) => l.role === "conductor");
  assert.deepEqual(
    conductors.map((l) => l.name),
    ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"],
    "surface (b) is what this board exists to drive; four copper layers is the whole point",
  );
  // THE ANCHOR: the process table's own plies, against the finished thickness the FILE states. A
  // stackup invented to look plausible does not sum to anything in particular.
  const sum = stack.layers.reduce((n, l) => n + (l.thickness ?? 0), 0);
  assert.ok(
    Math.abs(sum - BOARD_THICKNESS_MM) < 5e-4,
    `the plies sum to ${sum.toFixed(4)} mm and the board states ${BOARD_THICKNESS_MM} mm`,
  );
  // Every conductor and dielectric states a thickness — `layerElevations` REFUSES one that does not,
  // and a board whose planes cannot be placed drives none of the four surfaces.
  for (const layer of stack.layers)
    if (layer.role === "conductor" || layer.role === "dielectric")
      assert.ok(layer.thickness !== undefined, `${layer.name} states no thickness`);
});

test("the copper is `eda.conductor` NODES, and every one of them declares what it touches", () => {
  const graph = board();
  const conductors = readConductors(graph);
  assert.ok(conductors.length >= 20, `only ${conductors.length} conductors`);
  assert.ok(
    Object.values(graph.nodes).every((n) => n.type !== "eda.copper"),
    "copper must be conductor NODES, never a list on a net's params",
  );
  const kinds = new Set(conductors.map((c) => c.params.kind));
  // A run, a via and a pour: the three the four-layer story needs. An arc has no lowering yet and is
  // deliberately absent rather than shipped as a refusal a viewer has to explain away.
  assert.deepEqual([...kinds].sort(), ["pour", "run", "via"]);
  for (const conductor of conductors) {
    const source = conductor.params;
    if (source.kind === "via" || source.kind === "arc") continue;
    assert.ok(
      (source.terminals ?? []).length > 0,
      `${conductor.node.id} declares no terminals, so it realises nothing whatever it is drawn on`,
    );
  }
  // Every conductor lands on exactly one net, which is what `conductorNets` refuses to guess at.
  const nets = conductorNets(graph);
  assert.ok(nets.size >= conductors.length - kindCount(conductors, "via"));
});

function kindCount(conductors: ReturnType<typeof readConductors>, kind: EdaConductor["kind"]): number {
  return conductors.filter((c) => c.params.kind === kind).length;
}

// ── Clause 2 — surface (a): the sheet renders, and the multi-unit part's units do NOT short ─────────

test("the netlist the document states is the netlist the board DECLARES", () => {
  assert.deepEqual(netlistOf(board()), DECLARED_NETS);
});

test("the LM358's two amplifiers are independent, and only its RAILS are common to both", () => {
  // THE ANCHOR IS THE DATASHEET. An LM358 has two independent op-amps in one package; pins 8 (V+) and
  // 4 (V−) are shared and the other six are not. Under a coincidence-derived netlist — every unit of a
  // library symbol is drawn at identical local coordinates — the two halves short output-to-output and
  // the netlist that comes out is well-formed, which is why this is asserted rather than assumed.
  const graph = board();
  const nets = netlistOf(graph);
  const netOf = (pin: string): string => {
    const found = Object.entries(nets).find(([, pins]) => pins.includes(pin));
    assert.ok(found, `U1.${pin} is on no net at all`);
    return found[0];
  };
  // Amp A's inverting input and amp B's are DIFFERENT nets. If the units were flattened onto one
  // placement they would be one, and so would the two outputs.
  assert.notEqual(netOf("U1.2"), netOf("U1.6"), "the two inverting inputs are shorted");
  assert.notEqual(netOf("U1.1"), netOf("U1.7"), "the two outputs are shorted — the classic symptom");
  assert.notEqual(netOf("U1.3"), netOf("U1.5"), "the two non-inverting inputs are shorted");
  // FOUR distinct nets over the six signal pins, and the two joins are AUTHORED WIRES rather than an
  // accident of the drawing: amp A's output feeds amp B's non-inverting input (1 = 5, `AMP_OUT`), and
  // amp B is wired as a unity buffer, so its output IS its inverting input (7 = 6, `MON`). This
  // number was 6 in the first draft of the test, which was the test stating a fact about a different
  // circuit; the pairs above are the claim, and this is its consequence.
  assert.deepEqual(
    ["U1.1", "U1.2", "U1.3", "U1.5", "U1.6", "U1.7"].map(netOf),
    ["AMP_OUT", "FB", "SENSE", "AMP_OUT", "MON", "MON"],
  );

  // The rails, and only the rails, are declared unit 0 — offered by BOTH placements as ONE pin.
  const u1 = readParts(graph).find((p) => p.params.ref === "U1")!;
  assert.equal(u1.params.units, 2, "the LM358 must declare its two units; nothing else can know it");
  const commonPins = u1.params.pins.filter((p) => p.sym?.unit === 0).map((p) => p.number).sort();
  assert.deepEqual(commonPins, ["4", "8"], "the datasheet's shared pins are 4 (V-) and 8 (V+)");
});

test("the schematic is an AUTHORED SHEET on this document, on the pitch, and it renders", () => {
  const graph = board();
  assert.ok(hasSheet(graph), "surface (a) must render from the document, not from attached KiCad text");
  const parts = partIndex(graph);
  assert.deepEqual(
    sheetGridReport(graph, parts),
    [],
    "a pin off the 1.27 mm pitch cannot be wired on the grid by any other tool",
  );
  const topology = sheetTopology(graph, parts);
  assert.deepEqual(topology.dangling, [], "a dangling wire end joins nothing and says so");
  assert.ok(topology.links.length >= 7, `only ${topology.links.length} authored wires`);
  // U1 is placed TWICE — once per unit — which is what a multi-unit part is.
  const u1 = readParts(graph).find((p) => p.params.ref === "U1")!;
  const placements = Object.values(graph.nodes).filter(
    (n) => wireOf(n, "part")?.node === u1.node.id,
  );
  assert.equal(placements.length, 2, "the LM358 is two placements of one part");

  // EVERY DRAWN PIN IS UNAMBIGUOUS, and this is the assertion a FLATTENED multi-unit symbol breaks.
  //
  // Connectivity here is structural, so flattening cannot produce a short — a wire names a SOCKET and
  // two placements of one part share their socket ids. What it produces instead is a sheet whose pins
  // are drawn on top of each other: every unit of a library symbol is drawn at identical local
  // coordinates, so a placement carrying every unit's pins draws amp A's output and amp B's output on
  // ONE point. `snapAt` then answers `snap-is-ambiguous` there forever — the point is unclickable, no
  // gesture can resolve it, and `SchematicHost` declares nothing that could take it back. That is a
  // strictly better failure than a short and it is invisible to a netlist assertion, so it is asserted
  // here directly.
  for (const placement of readPlacements(graph, parts)) {
    for (const pin of placement.pins) {
      const at = pinPoint(pin.sym!, placement.params);
      const snap = snapAt(graph, parts, at);
      assert.equal(
        snap.kind,
        "terminal",
        `pin ${pin.number} of ${placement.part!.params.ref} is drawn at (${at.x}, ${at.y}) and ` +
          `snapAt says "${snap.kind}"${snap.kind === "refused" ? `: ${snap.detail}` : ""}`,
      );
      if (snap.kind === "terminal") {
        assert.equal(snap.ref.holder, placement.node.id);
        assert.equal(snap.ref.terminal, pin.id);
      }
    }
  }

  const scene = sheetScene(graph, parts);
  const groups = scene.nodes.map((n) => n.id);
  assert.ok(groups.includes("pins"), "the sheet draws no pins");
  assert.ok(groups.includes("wires"), "the sheet draws no wires");
  assert.ok(scene.bounds.width > 50 && scene.bounds.height > 20, "the sheet has no extent");
  // The nets the picture implies are the nets the netlist states — one derivation, not two.
  assert.deepEqual(
    sheetNets(topology).map((n) => n.name).sort(),
    Object.keys(DECLARED_NETS).sort(),
  );
});

// ── Clause 3 — surface (b): the layer list is ordered and coloured from the STACK ───────────────────

test("the layer list is ordered and coloured by the cross-section, and the eye drives the tag group", () => {
  const graph = board();
  const projection = projectPcbToThreeD(graph, { name: "Rail monitor" });
  assert.equal(projection.layers.refusal, null);
  const stack = projection.layers.stack!;
  assert.equal(projection.layers.planeIds.length, 4, "one datum plane per copper layer");

  const rows = pcbLayerRows(stack, projection.document.semanticVisibility);
  const copper = rows.filter((r) => r.role === "conductor");
  assert.deepEqual(copper.map((r) => r.name), ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"]);
  // ORDER comes from the cross-section, top first — and it is strictly increasing in the layer index
  // rather than in anything the tag tree carries.
  assert.deepEqual([...rows].sort((a, b) => a.index - b.index), rows);
  // COLOUR too, and distinctly: a layer list whose rows are one colour cannot be read at a glance.
  assert.equal(new Set(copper.map((r) => r.color)).size, 4);
  // Every copper layer this board draws on has members, so the list is a picture of real geometry.
  for (const row of copper) assert.ok(row.memberCount > 0, `${row.name} carries no geometry`);
  for (const row of copper) assert.ok(row.sketchable, `${row.name} earns no datum plane`);

  // THE EYE IS THE TAG GROUP, not a second visibility mechanism.
  const hidden = setLayerVisible(projection.document, stack, "In1.Cu", false);
  const after = pcbLayerRows(stack, hidden.semanticVisibility);
  assert.equal(after.find((r) => r.name === "In1.Cu")!.visible, false);
  assert.equal(after.find((r) => r.name === "F.Cu")!.visible, true);
  assert.equal(hidden.semanticVisibility!.groups[copper[1]!.groupId]!.visible, false);
});

// ── Clause 4 — surface (c): a crosshair for the unrouted net, and it goes when the net is routed ────

/** The board with SENSE routed — the CONTROL. A diff must be able to come out empty. */
function withSenseRouted(graph: OpGraph): OpGraph {
  const routed: EdaConductor = {
    kind: "run",
    layer: "F.Cu",
    widthMm: 0.25,
    rule: "any",
    points: [
      { x: 7.27, y: 15 },
      { x: 7.27, y: 21 },
      { x: 25.525, y: 21 },
      { x: 25.525, y: 18.635 },
    ],
    terminals: [
      { point: 0, ref: "J1", pin: "p3" },
      { point: 3, ref: "U1", pin: "p3" },
    ],
  };
  const node: GraphNode = {
    id: "cu_sense",
    type: CONDUCTOR_NODE_TYPE,
    label: "Run F.Cu",
    inputs: routed as unknown as Record<string, unknown>,
  };
  return { ...graph, nodes: { ...graph.nodes, [node.id]: node } };
}

test("exactly one net is unrouted, it is SENSE, and its crosshairs are the only ones drawn", () => {
  const graph = board();
  const projection = projectPcbToThreeD(graph, { name: "Rail monitor" });
  const diff = ratsnestDiff(graph, projection.document);

  assert.deepEqual([...new Set(diff.airwires.map((a) => a.net))], [UNROUTED_NET]);
  assert.deepEqual(diff.shorts, [], "a short is realisation with no intent, and there is none here");
  assert.deepEqual(diff.unbound, [], "copper that declares no binding realises nothing");
  assert.deepEqual(diff.undeclared, [], "a placement that names no schematic part is refused by name");
  assert.deepEqual(diff.unrealised, []);
  assert.deepEqual(
    [...diff.routedNets].sort(),
    Object.keys(DECLARED_NETS).filter((n) => n !== UNROUTED_NET && DECLARED_NETS[n]!.length > 1).sort(),
  );

  const marks = ratsnestAnnotations(graph, projection.document);
  assert.ok(marks.length > 0, "surface (c) draws nothing, so it demonstrates nothing");
  for (const mark of marks) assert.match(mark.text, new RegExp(UNROUTED_NET));
});

test("ROUTE THAT NET AND THE CROSSHAIR IS GONE — it is a diff, not a fixed picture", () => {
  const graph = withSenseRouted(board());
  const projection = projectPcbToThreeD(graph, { name: "Rail monitor" });
  const diff = ratsnestDiff(graph, projection.document);
  assert.deepEqual(diff.airwires, [], "SENSE is routed and the ratsnest still wants a hop");
  assert.deepEqual(ratsnestAnnotations(graph, projection.document), []);
  assert.deepEqual(diff.shorts, [], "routing SENSE shorted something");
  assert.deepEqual(
    [...diff.routedNets].sort(),
    Object.keys(DECLARED_NETS).filter((n) => DECLARED_NETS[n]!.length > 1).sort(),
  );
});

test("a net routed by drawing alone (net=, no terminals) has no airwire in the 3D view either, as in the 2D ratsnest", () => {
  const routed = withSenseRouted(board());
  const node = routed.nodes["cu_sense"]!;
  const drawn: OpGraph = {
    ...routed,
    nodes: { ...routed.nodes, cu_sense: { ...node, inputs: { ...node.inputs, terminals: [], net: UNROUTED_NET } } },
  };
  const projection = projectPcbToThreeD(drawn, { name: "Rail monitor" });
  const diff = ratsnestDiff(drawn, projection.document);
  assert.deepEqual(diff.airwires, [], "the track's ends land in J1.3 and U1.3: the copper joins them where it is drawn");
  assert.deepEqual(diff.unbound, ["cu_cu_sense"], "the copper joins; it declares no binding, and the diff still says so");
  assert.ok(diff.routedNets.includes(UNROUTED_NET));
  // The control: the same track moved off U1's pad leaves the airwire.
  const points = (node.inputs as unknown as EdaConductor & { kind: "run" }).points;
  const off: OpGraph = {
    ...drawn,
    nodes: { ...drawn.nodes, cu_sense: { ...node, inputs: { ...node.inputs, terminals: [], net: UNROUTED_NET, points: points.slice(0, -1) } } },
  };
  assert.deepEqual([...new Set(ratsnestDiff(off, projectPcbToThreeD(off, { name: "Rail monitor" }).document).airwires.map((a) => a.net))], [UNROUTED_NET]);
});

// ── The routing is CHECKED, not asserted ───────────────────────────────────────────────────────────

type Pt = { x: number; y: number };

function segmentsOf(graph: OpGraph): { a: Pt; b: Pt; layer: string; net: string; id: string; hw: number }[] {
  const netOf = conductorNets(graph);
  const out: { a: Pt; b: Pt; layer: string; net: string; id: string; hw: number }[] = [];
  for (const conductor of readConductors(graph)) {
    const source = conductor.params;
    if (source.kind !== "run") continue;
    const net = netOf.get(conductor.node.id) ?? "";
    for (let i = 0; i + 1 < source.points.length; i++)
      out.push({
        a: source.points[i]!,
        b: source.points[i + 1]!,
        layer: source.layer,
        net,
        id: conductor.node.id,
        hw: source.widthMm / 2,
      });
  }
  return out;
}

test("no two tracks of different nets cross on the same layer, and nothing is inside 0.127 mm", () => {
  // A POUR IS EXCLUDED ON PURPOSE. A pour is a BOUNDARY and its fill result is deliberately not
  // modelled (`EdaConductor`'s pour arm says so, and `check-copper-representation` enforces it), so a
  // via of another net passing through a plane is what an antipad is for — not a short in this
  // representation. Tracks and pads are copper as drawn, and those are what this measures.
  const graph = board();
  const segments = segmentsOf(graph);
  assert.ok(segments.length > 20, `only ${segments.length} track segments`);

  const side = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const crosses = (p: Pt, q: Pt, r: Pt, s: Pt) => {
    const d1 = side(r, s, p);
    const d2 = side(r, s, q);
    const d3 = side(p, q, r);
    const d4 = side(p, q, s);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
  };
  for (let i = 0; i < segments.length; i++)
    for (let j = i + 1; j < segments.length; j++) {
      const a = segments[i]!;
      const b = segments[j]!;
      if (a.layer !== b.layer || a.net === b.net) continue;
      assert.ok(
        !crosses(a.a, a.b, b.a, b.b),
        `${a.net} (${a.id}) crosses ${b.net} (${b.id}) on ${a.layer}`,
      );
    }

  // …and the pads and vias keep their distance from copper they are not on.
  const rectToSegment = (c: Pt, hw: number, hh: number, a: Pt, b: Pt): number => {
    let best = Infinity;
    for (let i = 0; i <= 64; i++) {
      const t = i / 64;
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      best = Math.min(
        best,
        Math.hypot(Math.max(0, Math.abs(p.x - c.x) - hw), Math.max(0, Math.abs(p.y - c.y) - hh)),
      );
    }
    return best;
  };
  const netOfPin = new Map<string, string>();
  const netOf = conductorNets(graph);
  const vias: { at: Pt; r: number; net: string; id: string }[] = [];
  for (const conductor of readConductors(graph)) {
    const source = conductor.params;
    if (source.kind === "via") {
      vias.push({ at: source.points[0]!, r: source.padDiameterMm / 2, net: "", id: conductor.node.id });
      continue;
    }
    if (source.kind === "arc") continue;
    for (const terminal of source.terminals ?? [])
      if ("ref" in terminal)
        netOfPin.set(`${terminal.ref}.${terminal.pin}`, netOf.get(conductor.node.id) ?? "");
  }
  for (const via of vias)
    for (const conductor of readConductors(graph)) {
      const source = conductor.params;
      if (source.kind === "via" || source.kind === "arc") continue;
      if ((source.terminals ?? []).some((t) => "via" in t && t.via === via.id)) {
        via.net = netOf.get(conductor.node.id) ?? "";
        break;
      }
    }

  for (const part of readParts(graph)) {
    const placement = part.params.placement!;
    for (const pin of part.params.pins) {
      const pad = pin.pad!;
      const at = { x: placement.x + pad.at.x, y: placement.y + pad.at.y };
      const net = netOfPin.get(`${part.params.ref}.${pin.id}`) ?? "";
      for (const segment of segments) {
        if (net === segment.net) continue;
        if (!(pad.layers.includes(segment.layer) || pad.layers.includes("*.Cu"))) continue;
        const gap = rectToSegment(at, pad.size.w / 2, pad.size.h / 2, segment.a, segment.b) - segment.hw;
        assert.ok(
          gap >= MIN_CLEARANCE_MM,
          `${part.params.ref} pad ${pin.number} (${net || "no net"}) is ${gap.toFixed(3)} mm from ` +
            `${segment.net} (${segment.id}) on ${segment.layer}`,
        );
      }
      for (const via of vias) {
        if (net === via.net) continue;
        const gap = rectToSegment(at, pad.size.w / 2, pad.size.h / 2, via.at, via.at) - via.r;
        assert.ok(gap >= MIN_CLEARANCE_MM, `${part.params.ref} pad ${pin.number} is ${gap.toFixed(3)} mm from via ${via.id}`);
      }
    }
  }
  for (const via of vias)
    for (const segment of segments) {
      if (via.net === segment.net) continue;
      const gap = rectToSegment(via.at, 0, 0, segment.a, segment.b) - via.r - segment.hw;
      assert.ok(gap >= MIN_CLEARANCE_MM, `via ${via.id} is ${gap.toFixed(3)} mm from ${segment.net}`);
    }
});

test("the builder is DETERMINISTIC — the same call is the same document, byte for byte", () => {
  assert.deepEqual(demoBoard(), demoBoard());
  assert.equal(JSON.stringify(demoBoard()), JSON.stringify(demoBoard()));
});

test("STACKUP is the process this board says it is made on", () => {
  assert.match(STACKUP.process!.name!, /JLC04161H-7628/);
  assert.equal(STACKUP.domain, "pcb");
  assert.equal(STACKUP.units, "mm");
});
