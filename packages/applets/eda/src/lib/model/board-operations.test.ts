// THE BOARD OPERATIONS READ THE DOCUMENT — and the evidence is behavioural, not a spy.
//
// ── HOW "NO SERIALISATION TO KiCad TEXT" IS DEMONSTRATED ──────────────────────────────────────────
//
// Not by counting calls. `exportKicadPcb` REFUSES a document a `.kicad_pcb` cannot express, and it
// refuses BEFORE any text exists — an unplaced part, a part with no footprint, a pin with no pad,
// and (new here) a conductor mounted on an unwrapped curved surface. So a document in one of those
// states is a board that CANNOT be turned into text at all.
//
// Every test below runs DRC, the zone filler and the router on exactly such a document. If any of
// them still went through `exportKicadPcb` / `parse`, the call would throw with the exporter's own
// sentence. That is a falsifiable statement about the whole path rather than about one mocked function.

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { GraphNode, OpGraph } from "@commandagi/document/graph";
import { importKicad } from "../../model/kicad-import";
import { exportKicadPcb } from "../../model/kicad-export";
import { boardText } from "../../model/package";
import { rawKicadBoard } from "../../model/kicad-raw.test-util";
import {
  CONDUCTOR_NODE_TYPE,
  COPPER_PORT,
  conductorMountKind,
  readConductors,
  readParts,
  type EdaConductor,
  type EdaPartParams,
} from "../../model/circuit";
import { PCB_TEXT } from "../../model/fixtures.test-util";
import { NonPlanarBoardError, projectBoard } from "./board-view";
import { fillZones } from "../engine/zone-fill";
import { computeRatsnest } from "../engine/ratsnest";
import {
  addBoardTrack,
  checkBoardRules,
  fabricateBoard,
  fillBoardZones,
} from "./board-operations";

import { wiresInto, literals } from "@commandagi/document/graph";
import { constraintModel } from "../layout/constraints";
import { routeLayout, type LayoutRouteOptions } from "../layout/route";

/** The board's router over a circuit: the routed circuit and what the router says. */
function routeBoard(graph: OpGraph, options: LayoutRouteOptions = {}) {
  const board = projectBoard(graph);
  return { ...routeLayout(board, constraintModel(board.graph), options), graph: board.graph };
}
function circuitOf(pcbText: string): OpGraph {
  return importKicad({ pcbText }, { id: "test", name: "Test" }).graph;
}

/**
 * A BLOCKING PAD between C1's two GND pads, on another net, so the one airwire on this board cannot
 * be routed as a straight segment.
 *
 * A straight route is exactly the case that cannot tell "one run per connection" from "one run per
 * LEG" — with two points they are the same thing — so a router test on it certifies nothing about the
 * decomposition. This footprint is what makes the corner.
 */
const BLOCKER = `
  (footprint "TestPoint:TP" (layer "B.Cu") (uuid "fp-blk") (at 56 40)
    (property "Reference" "TP9" (at 0 -1 0))
    (pad "1" smd rect (at 0 0) (size 0.6 3) (layers "B.Cu") (net 1 "VCC") (uuid "pblk")))
`;

/** The demo board, plus a POUR on GND so there is something for the zone filler to do. */
const BOARD_WITH_POUR = PCB_TEXT.replace(
  "\n)\n",
  `
  (zone (net 3) (net_name "GND") (layer "F.Cu") (uuid "z1")
    (polygon (pts (xy 46 36) (xy 64 36) (xy 64 44) (xy 46 44))))
)
`,
);

/** The demo board with the blocker in it, so the router has to turn a corner. */
const BOARD_WITH_CORNER = PCB_TEXT.replace("\n)\n", `${BLOCKER})\n`);

/**
 * THE SAME BOARD, WITH ONE PART TAKEN OFF IT.
 *
 * A part with no `placement` is a real, holdable state of an `.edax` — a part that has not been put
 * down yet — and `exportKicadPcb` refuses it by name, because a KiCad footprint has coordinates or it
 * is not a footprint. So this document is exactly a board that cannot become text.
 */
function withOnePartLifted(graph: OpGraph, ref: string): { graph: OpGraph; ref: string } {
  const part = readParts(graph).find((p) => p.params.ref === ref)!;
  const params = part.params as EdaPartParams;
  const { placement: _placement, ...rest } = params;
  return {
    graph: {
      ...graph,
      nodes: {
        ...graph.nodes,
        [part.node.id]: {
          ...part.node,
          inputs: rest as unknown as Record<string, unknown>,
        },
      },
    },
    ref: params.ref,
  };
}

/** A minimal unwrapped-surface atlas: one flat chart, anchored, so `mount` is a real value. */
function unwrapDomain(): unknown {
  return {
    id: "barrel",
    charts: [
      {
        id: "c0",
        surface: {
          kind: "plane",
          origin: [0, 0, 0],
          xAxis: [1, 0, 0],
          yAxis: [0, 1, 0],
          normal: [0, 0, 1],
        },
        domain: { minU: 0, maxU: 10, minV: 0, maxV: 10 },
        placement: { u: 0, v: 0, rotation: 0 },
      },
    ],
    seams: [],
  };
}

/** Put a run on an UNWRAP mount, which is the state a `.kicad_pcb` has no way to express. */
function withUnwrappedRun(graph: OpGraph): { graph: OpGraph; id: string } {
  const id = "cu_moulded";
  const conductor = {
    kind: "run",
    points: [
      { x: 1, y: 1 },
      { x: 9, y: 1 },
    ],
    widthMm: 0.25,
    layer: "F.Cu",
    rule: "any",
    mount: { kind: "unwrap", domain: unwrapDomain() },
  } as unknown as EdaConductor;
  const node: GraphNode = {
    id,
    type: CONDUCTOR_NODE_TYPE,
    label: "Run F.Cu",
    inputs: conductor as unknown as Record<string, unknown>,
  };
  return { graph: { ...graph, nodes: { ...graph.nodes, [id]: node } }, id };
}

/**
 * Put a POUR on an UNWRAP mount — the same state as {@link withUnwrappedRun}, one conductor kind over.
 *
 * `pour` is the other of the only two conductor kinds that structurally carry `mount` (`circuit.ts`'s
 * `EdaConductor` union), and it reaches `refuseNonPlanar` through the exact same `view.zones()` arm
 * `nonPlanarElements` enumerates. A mutation that hardcoded the projection's pour case to `mount:
 * "plane"` (ignoring `conductorMountKind(conductor)`) SURVIVED the full 793-test suite before this
 * test existed, because nothing anywhere constructed a moulded pour. This is that construction.
 */
function withUnwrappedPour(graph: OpGraph): { graph: OpGraph; id: string } {
  const id = "cu_moulded_pour";
  const conductor = {
    kind: "pour",
    points: [
      { x: 20, y: 20 },
      { x: 28, y: 20 },
      { x: 28, y: 28 },
      { x: 20, y: 28 },
    ],
    layers: ["F.Cu"],
    mount: { kind: "unwrap", domain: unwrapDomain() },
  } as unknown as EdaConductor;
  const node: GraphNode = {
    id,
    type: CONDUCTOR_NODE_TYPE,
    label: "Pour F.Cu",
    inputs: conductor as unknown as Record<string, unknown>,
  };
  return { graph: { ...graph, nodes: { ...graph.nodes, [id]: node } }, id };
}

// ── CLAUSE 1 ─────────────────────────────────────────────────────────────────────────────────────

test("CLAUSE 1 — DRC, a zone fill and the router all run on a board that CANNOT become KiCad text", () => {
  // TP1 is an unconnected test point, so lifting it leaves the ratsnest with real work to do.
  const { graph, ref } = withOnePartLifted(circuitOf(BOARD_WITH_POUR), "TP1");

  // The premise, asserted rather than assumed: this document really is unexportable, and it says so
  // by name. If this ever stops throwing, the three assertions below stop being evidence of anything.
  assert.throws(
    () => exportKicadPcb(graph),
    (error: unknown) => {
      assert.match(String((error as Error).message), /has not been placed on the board/);
      assert.ok(String((error as Error).message).includes(ref));
      return true;
    },
  );
  assert.throws(() => boardText(graph), /has not been placed on the board/);

  // And every board operation still answers.
  const violations = checkBoardRules(graph);
  assert.ok(Array.isArray(violations));

  const fill = fillBoardZones(graph);
  assert.ok(fill.report.zonesFilled >= 1, "the GND pour filled");
  assert.ok(fill.fills.length >= 1, "and the realised copper came back as a value");

  const routed = routeBoard(graph);
  assert.ok(routed.connections + routed.unrouted.length >= 1, "the router had something to try");

  // Fabrication too — which is the deepest path, since it plots what the fill produced.
  const artifacts = fabricateBoard(projectBoard(graph), { gerber: true, drill: false, bom: false, pickplace: false });
  assert.ok(artifacts.length > 0 && !artifacts.some((f) => /\.(csv|drl)$/.test(f.name)), artifacts.map((f) => f.name).join());
});

test("CLAUSE 1 — a zone fill is a DERIVATION: it produces NO new document at all", () => {
  const graph = circuitOf(BOARD_WITH_POUR);
  const before = JSON.stringify(graph);
  const fill = fillBoardZones(graph);
  assert.equal(JSON.stringify(graph), before, "filling a zone must not edit the document");
  // ...and the realised copper is real, so this is not "it did nothing".
  assert.ok(fill.fills.some((f) => f.pts.length >= 3));

  // AND THE BOARD'S OWN GRAPH IS THE SAME OBJECT, which is the assertion that actually bites.
  // Comparing the caller's `graph` before and after cannot see a fill written into the board's copy —
  // a mutation that stored `filledPolygons` on the pour node SURVIVED that check, because the board
  // rebuilds its graph rather than mutating the caller's. Reference identity is the honest statement:
  // a fill is derived from the whole board, so a document that came back different would be carrying
  // a second account of the copper that a renamed net or a moved track makes wrong.
  const board = projectBoard(graph);
  fillZones(board, {});
  assert.equal(board.graph, graph, "a fill must not produce a new document at all");
  assert.ok(
    board.zones().some((z) => z.filledPolygons.length > 0),
    "and it really filled something",
  );
  assert.ok(
    readConductors(board.graph).every(
      (c) => c.params.kind !== "pour" || !("filledPolygons" in c.params),
    ),
  );
});

test("CLAUSE 1 — routing is a GRAPH EDIT: ONE run per connection, bound to the net's copper", () => {
  const graph = circuitOf(BOARD_WITH_CORNER);
  const before = readConductors(graph).length;
  // Both GND pads and their blocker are on B.Cu. A successful F.Cu path would not contact them.
  const routed = routeBoard(graph, { layers: ["B.Cu"] });
  assert.equal(
    computeRatsnest(projectBoard(routed.graph)).filter((wire) => wire.netName === "GND").length,
    0,
  );
  assert.ok(routed.connections > 0, "the board has an unrouted connection");
  const after = readConductors(routed.graph);
  const fresh = after.filter(
    (c) => !readConductors(graph).some((old) => old.node.id === c.node.id),
  );
  assert.ok(fresh.every((c) => c.params.kind === "run" && c.params.layer === "B.Cu"));
  assert.equal(after.length, before + routed.connections, "one run per routed connection, not one per leg");

  // A ROUTE THAT BENDS, and the run carries the WHOLE polyline. Without the corner this assertion is
  // vacuous — a two-point path is one run and one leg at the same time — so the blocker above is
  // load-bearing evidence, not scenery. A `.kicad_pcb` has no polyline and decomposes into `segment`
  // forms; the document does not, and a run that came back as n-1 two-point runs would have lost the
  // fact that the router drew one trace.
  assert.ok(
    fresh.some((c) => c.params.kind === "run" && c.params.points.length > 2),
    "the blocker forces at least one corner, and its run holds the whole path",
  );

  // Each new run reached its net through a BINDING — the only account of what copper realises.
  const bound = new Set<string>();
  for (const node of Object.values(routed.graph.nodes)) {
    if (node.type !== "eda.net") continue;
    for (const binding of wiresInto(node, COPPER_PORT)) bound.add(binding.node);
  }
  assert.equal(fresh.length, routed.connections);
  for (const c of fresh) assert.ok(bound.has(c.node.id), `${c.node.id} is bound to a net`);

  // The original document is untouched: the operation returns a new graph rather than mutating one.
  assert.equal(readConductors(graph).length, before);
});

// ── CLAUSE 2 ─────────────────────────────────────────────────────────────────────────────────────

test("CLAUSE 2 — an unwrap-mounted conductor is REFUSED by name, never silently seen as flat", () => {
  const { graph, id } = withUnwrappedRun(circuitOf(BOARD_WITH_POUR));

  // The mount survives the projection. This is the half a rename would have passed and a migration
  // must not: the working representation CARRIES it.
  const board = projectBoard(graph);
  const track = board.tracks().find((t) => t.node === id);
  assert.ok(track, "the unwrapped run reaches the board view");
  assert.equal(track!.mount, "unwrap");
  assert.ok(
    board.tracks().some((t) => t.mount === "plane"),
    "and the planar tracks beside it are still planar — the mount is per element",
  );

  for (const [name, run] of [
    ["the design rule check", () => checkBoardRules(graph)],
    ["the zone filler", () => fillBoardZones(graph)],
    ["the router", () => routeBoard(graph)],
  ] as const) {
    assert.throws(
      run,
      (error: unknown) => {
        assert.ok(error instanceof NonPlanarBoardError, `${name} refused with a typed error`);
        const message = String((error as Error).message);
        assert.ok(message.includes(id), `${name} named the conductor; said: ${message}`);
        assert.match(message, /unwrap/);
        return true;
      },
      `${name} must refuse a mount it cannot answer for`,
    );
  }
});

test("CLAUSE 2 — the mount is read from the conductor, and every other kind is planar BY CONSTRUCTION", () => {
  // Anchored on the model rather than on the projection's output: a via joins layer PLANES and an arc
  // has no centreline rung at all, so neither can carry a mount to begin with.
  const flat: EdaConductor = { kind: "run", points: [], widthMm: 0.2, layer: "F.Cu", rule: "any" };
  assert.equal(conductorMountKind(flat), "plane");
  assert.equal(
    conductorMountKind({
      ...flat,
      mount: { kind: "unwrap", domain: unwrapDomain() },
    } as EdaConductor),
    "unwrap",
  );
  assert.equal(
    conductorMountKind({
      kind: "via",
      points: [{ x: 0, y: 0 }],
      drillMm: 0.3,
      padDiameterMm: 0.6,
      layers: ["F.Cu", "B.Cu"],
    }),
    "plane",
  );
});

test("CLAUSE 2 — a POUR on an unwrap mount is REFUSED by name too, not only a run", () => {
  // `pour` is the OTHER conductor kind that structurally carries `mount`, and it is projected through
  // a separate arm of the same switch (`board-view.ts`'s `push()`, case "pour"). A mutation that
  // hardcoded that arm's `mount` to `"plane"` SURVIVED the whole 793-test suite before this test
  // existed — nothing anywhere constructed a moulded pour to catch it.
  const { graph, id } = withUnwrappedPour(circuitOf(BOARD_WITH_POUR));

  const board = projectBoard(graph);
  const zone = board.zones().find((z) => z.node === id);
  assert.ok(zone, "the unwrapped pour reaches the board view");
  assert.equal(zone!.mount, "unwrap");
  assert.ok(
    board.zones().some((z) => z.mount === "plane"),
    "and the planar pour beside it (BOARD_WITH_POUR's GND zone) is still planar — the mount is per element",
  );

  for (const [name, run] of [
    ["the design rule check", () => checkBoardRules(graph)],
    ["the zone filler", () => fillBoardZones(graph)],
  ] as const) {
    assert.throws(
      run,
      (error: unknown) => {
        assert.ok(error instanceof NonPlanarBoardError, `${name} refused with a typed error`);
        const message = String((error as Error).message);
        assert.ok(message.includes(id), `${name} named the pour; said: ${message}`);
        assert.match(message, /unwrap/);
        return true;
      },
      `${name} must refuse a pour mount it cannot answer for`,
    );
  }
});

// ── CLAUSE 3 ─────────────────────────────────────────────────────────────────────────────────────

test("CLAUSE 3 — exporting a board with an unwrap-mounted conductor REFUSES, naming it", () => {
  const { graph, id } = withUnwrappedRun(circuitOf(PCB_TEXT));
  assert.throws(
    () => exportKicadPcb(graph),
    (error: unknown) => {
      const message = String((error as Error).message);
      assert.ok(message.includes(id), `the refusal must name the conductor; said: ${message}`);
      assert.match(message, /unwrapped curved surface|mount: unwrap/i);
      // It refuses BEFORE any text exists — the same rule the unplaced-part refusal follows.
      assert.match(message, /cannot express/);
      return true;
    },
  );
  // And the planar board it was added to exports perfectly well, so this is the mount and not the board.
  assert.match(exportKicadPcb(circuitOf(PCB_TEXT))!, /^\(kicad_pcb/);
});

// ── CLAUSE 4 ─────────────────────────────────────────────────────────────────────────────────────

/** How many top-level `(tag …)` forms the raw text carries. Shares no code with the importer. */
function countForms(text: string, tag: string): number {
  return text
    .split("\n")
    .filter((line) => line.trim().startsWith(`(${tag} `) || line.trim() === `(${tag}`).length;
}

/** Every net CODE the raw file declares, `(net N "name")`. Shares no code with the importer. */
function declaredNetCodes(text: string): Set<number> {
  const out = new Set<number>();
  for (const m of text.matchAll(/\(net (\d+) "/g)) out.add(Number(m[1]));
  return out;
}

const INTERF_U = readFileSync(
  fileURLToPath(new URL("../../model/__fixtures__/interf_u.kicad_pcb", import.meta.url)),
  "utf8",
);

test("CLAUSE 4 — the projection and the KiCad exporter agree, element for element, on a real board", () => {
  // A SECOND DERIVATION, not a snapshot: a raw reading of the text the exporter writes, sharing no
  // code with the importer, and the projection of the document must count the same copper. Neither is
  // asserted against a number transcribed from today's output — they are asserted against EACH OTHER,
  // and against the file's own segment/via/zone census.
  const graph = circuitOf(INTERF_U);
  const board = projectBoard(graph);
  const dom = rawKicadBoard(exportKicadPcb(graph)!);

  assert.equal(board.tracks().length, dom.count("segment"));
  assert.equal(board.vias().length, dom.count("via"));
  assert.equal(board.zones().length, dom.count("zone"));
  assert.equal(board.arcs().length, dom.count("arc"));
  assert.equal(board.footprints().length, dom.footprints.length);
  assert.equal(board.copperLayers().join(","), dom.copperLayers.join(","));
  assert.equal(board.thickness, dom.thickness);

  // AND AGAINST THE RAW FILE, counted by a function that shares no code with the importer — the same
  // discipline `kicad-roundtrip.test.ts` uses, so replacing the fixture moves every number with it
  // rather than locking in whatever this code happens to produce today.
  assert.equal(board.footprints().length, countForms(INTERF_U, "footprint"));
  assert.equal(board.tracks().length, countForms(INTERF_U, "segment"));
  assert.equal(board.vias().length, countForms(INTERF_U, "via"));
  assert.equal(board.zones().length, countForms(INTERF_U, "zone"));
  // `(net 0 "")` is KiCad's "no net" and is not a net, so the projection carries one fewer than the
  // file DECLARES. Counted straight out of the text by its own regex, not off the importer.
  assert.equal(board.nets().size, declaredNetCodes(INTERF_U).size - 1);
  // The README's own census, so a silently emptied fixture cannot pass the comparisons above.
  assert.equal(board.footprints().length, 25);
  assert.equal(board.tracks().length, 731);
  assert.equal(board.vias().length, 84);

  // Every pad's net agrees between the two readings, which is the join the whole board rests on.
  const domPads = new Map(
    dom.footprints.flatMap((f) => f.pads.map((p) => [`${f.ref}/${p.number}`, p.netName] as const)),
  );
  for (const f of board.footprints()) {
    for (const p of f.pads) {
      assert.equal(p.netName, domPads.get(`${f.ref}/${p.number}`), `${f.ref} pad ${p.number}`);
    }
  }
});

test("CLAUSE 4 — a real KiCad board round-trips through export and import", () => {
  const graph = circuitOf(INTERF_U);
  const text = boardText(graph)!;
  const back = circuitOf(text);
  assert.equal(readConductors(back).length, readConductors(graph).length);
  assert.equal(readParts(back).length, readParts(graph).length);
  const reprojected = projectBoard(back);
  assert.equal(reprojected.tracks().length, 731);
  assert.equal(reprojected.vias().length, 84);
});

// ── CLAUSE 5 ─────────────────────────────────────────────────────────────────────────────────────

test("CLAUSE 5 — the projection tests NO coincidence: two pads at ONE point stay two nets", () => {
  // The defect this forbids is the one that shorted every multi-unit symbol in this tree until
  // 2026-09-02: geometry deciding electricity, silently, with the engine's bug reported as the
  // user's design error. Two pads at the SAME coordinate are two nets here unless a binding says
  // otherwise, and a binding has no tolerance.
  const graph = circuitOf(PCB_TEXT);
  const moved = movePartOnto(graph, "TP1", "R1");
  const board = projectBoard(moved);
  const tp = board.footprints().find((f) => f.ref === "TP1")!;
  const r1 = board.footprints().find((f) => f.ref === "R1")!;
  const tpPad = tp.pads[0]!;
  const r1Pad = r1.pads.find((p) => p.number === "1")!;
  assert.equal(tpPad.at.x, r1Pad.at.x);
  assert.equal(tpPad.at.y, r1Pad.at.y, "the two pads really are at one point");
  assert.equal(r1Pad.netName, "VCC");
  assert.equal(
    tpPad.netName,
    "",
    "TP1 pin 1 is on no net, and touching VCC does not put it on one",
  );
  assert.equal(tpPad.net, 0);
});

test("CLAUSE 5 — a conductor lying exactly on a pad is still on NO net without a binding", () => {
  const graph = circuitOf(PCB_TEXT);
  const board = projectBoard(graph);
  const pad = board
    .footprints()
    .find((f) => f.ref === "R1")!
    .pads.find((p) => p.number === "1")!;
  const added = addBoardTrack(graph, {
    points: [
      { x: pad.at.x, y: pad.at.y },
      { x: pad.at.x + 2, y: pad.at.y },
    ],
    widthMm: 0.25,
    layer: "F.Cu",
  });
  assert.equal(added.net, 0);
  const after = projectBoard(added.graph);
  const fresh = after
    .tracks()
    .find((t) => t.points[0].x === pad.at.x && t.points[0].y === pad.at.y)!;
  assert.equal(fresh.net, 0, "sitting on a VCC pad does not make a track VCC");
});

test("CLAUSE 5 — a track cannot mint a net by naming one", () => {
  const graph = circuitOf(PCB_TEXT);
  assert.throws(
    () =>
      addBoardTrack(graph, {
        points: [
          { x: 50, y: 40 },
          { x: 52, y: 40 },
        ],
        widthMm: 0.25,
        layer: "F.Cu",
        net: "A_NET_NOBODY_DECLARED",
      }),
    /has no net called "A_NET_NOBODY_DECLARED"/,
  );
});

/** Move `who`'s footprint so its first pad lands exactly on `onto`'s pad 1. */
function movePartOnto(graph: OpGraph, who: string, onto: string): OpGraph {
  const board = projectBoard(graph);
  const target = board.footprints().find((f) => f.ref === onto)!;
  const targetPad = target.pads.find((p) => p.number === "1")!;
  const mover = board.footprints().find((f) => f.ref === who)!;
  const local = mover.pads[0]!.local;
  board.setFootprintPlacement(mover.id, targetPad.at.x - local.x, targetPad.at.y - local.y, 0);
  return board.graph;
}
