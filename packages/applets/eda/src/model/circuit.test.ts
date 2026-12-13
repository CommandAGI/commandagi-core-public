// THE NATIVE CIRCUIT DOCUMENT — a graph that is the file, not a picture of one.
//
// What is worth pinning down here is exactly what the old projection could not do:
//
//   · every mutation the node editor can make is a legal edit to the DOCUMENT — connect, disconnect,
//     rename, retype, add a part that is not on any board yet — and every one of them survives a save,
//   · none of it needs a projection declaration, a confirm sheet or a read-only lock, because there is no
//     second document for the edit to fail to reach,
//   · every node names a type the registry defines, or it would render with no sockets and no wires,
//   · a part's type is its PIN SIGNATURE, derived deterministically, so a saved node file still means the
//     same thing when it is read back,
//   · dragging a node is not an edit to the circuit,
//   · a new document invents no cross-section, and says its solid is not derivable.

import assert from "node:assert/strict";
import test from "node:test";
import {
  addNode,
  connect,
  disconnect,
  moveNode,
  setLiterals,
  type OpGraph,
} from "@commandagi/document/graph";
import { unextrudableReason } from "./layer-stack";
import {
  BOARD_NODE_TYPE,
  NET_NODE_TYPE,
  blankCircuit,
  boardParams,
  circuitSubstance,
  circuitSubstanceChanged,
  documentNetlist,
  edaRegistry,
  partTypeFor,
  readNets,
  readParts,
  stackOf,
} from "./circuit";
import { importKicad } from "./kicad-import";
import { exportKicadPcb } from "./kicad-export";
import { reopenEda } from "./reopen.test-util";
import { PCB_TEXT } from "./fixtures.test-util";

import { literals, appendChannel, removeChannelFrom } from "@commandagi/document/graph";
function circuit(): OpGraph {
  return importKicad({ pcbText: PCB_TEXT }, { id: "f", name: "Divider" }).graph;
}

function nodeIdOf(graph: OpGraph, label: string): string {
  const node = Object.values(graph.nodes).find((n) => n.label === label);
  assert.ok(node, `no node labelled ${label}`);
  return node.id;
}

function wiring(graph: OpGraph): string[] {
  const out: string[] = [];
  for (const net of documentNetlist(graph).nets)
    for (const n of net.nodes) out.push(`${n.ref}.${n.pin} -> ${net.name}`);
  return out.sort();
}

test("every node names a type the registry actually defines, with a socket per pin", () => {
  const graph = circuit();
  const registry = edaRegistry(graph);
  for (const node of Object.values(graph.nodes)) {
    const def = registry.get(node.type);
    // An unregistered type is not a cosmetic miss: the node view reads sockets from the DEF, so the node
    // would render with no pins and every one of its wires would disappear.
    assert.ok(def, `node ${node.label} has unregistered type ${node.type}`);
  }
  const r1 = readParts(graph).find((p) => p.params.ref === "R1")!;
  const def = registry.get(r1.node.type)!;
  // A socket per pin, PLUS the one `@part` body port a schematic placement consumes the part on —
  // which is what makes "this symbol shows that part" a graph edge rather than a string in params.
  // `@` is outside `slugId`'s alphabet, so it can never be a pin socket id.
  assert.deepEqual(
    def.outputs.map((o) => o.id),
    ["1", "2", "@part"],
    "a part declares a socket per pin, and the body port",
  );
  assert.equal(
    def.inputs.length,
    0,
    "a part is a source: its pins are outputs and the nets consume them",
  );
  // A net's pins are CHANNELS — one wire each — declared as a set on the net's op.
  for (const net of readNets(graph))
    assert.ok(
      Object.keys(net.node.inputs).some((k) => k.startsWith("pins.")),
      `${net.name} binds its pins on channels`,
    );
});

test("a part's type is its pin signature — deterministic, and stable across documents", () => {
  const pins = [
    { id: "1", number: "1" },
    { id: "2", number: "2" },
  ];
  assert.equal(
    partTypeFor(pins),
    partTypeFor([
      { id: "1", number: "1" },
      { id: "2", number: "2" },
    ]),
  );
  // MUST-FAIL CONTROL: two different shapes must not collide into one type, or a 2-pin part and a 3-pin
  // part would share sockets and one of them would render wrong.
  assert.notEqual(partTypeFor(pins), partTypeFor([...pins, { id: "3", number: "3" }]));
  assert.notEqual(
    partTypeFor(pins),
    partTypeFor([
      { id: "1", number: "1", name: "VCC" },
      { id: "2", number: "2" },
    ]),
  );
  // Both resistors in one document share a type; the capacitor's differs only if its pins do.
  const graph = circuit();
  const r1 = readParts(graph).find((p) => p.params.ref === "R1")!;
  const c1 = readParts(graph).find((p) => p.params.ref === "C1")!;
  assert.equal(
    r1.node.type,
    c1.node.type,
    "same pin signature → same type, in one document or a thousand",
  );
});

test("a re-wire is an edit to the document, and it is still there after a save", () => {
  const graph = circuit();
  const r1 = nodeIdOf(graph, "R1");
  let next = removeChannelFrom(graph, nodeIdOf(graph, "OUT"), "pins", { node: r1, port: "2" });
  next = appendChannel(next, r1, "2", nodeIdOf(graph, "GND"), "pins");

  const reopened = reopenEda(next);
  assert.ok(wiring(reopened).includes("R1.2 -> GND"));
  assert.equal(wiring(reopened).includes("R1.2 -> OUT"), false);
  // The whole document survives, not just the bit that changed.
  assert.deepEqual(wiring(reopened), wiring(next));
  assert.deepEqual(
    readParts(reopened).map((p) => p.params),
    readParts(next).map((p) => p.params),
  );
  // MUST-FAIL CONTROL: the unedited document must NOT already look like the edited one, or the assertions
  // above would pass for a save path that discarded the edit entirely.
  assert.ok(wiring(reopenEda(graph)).includes("R1.2 -> OUT"));
});

test("a part that is on no board is a legal document — the format holds it, only the export refuses", () => {
  const graph = circuit();
  const type = partTypeFor([
    { id: "1", number: "1" },
    { id: "2", number: "2" },
  ]);
  const withNew = addNode(graph, {
    id: "part_U9",
    type,
    label: "U9",
    inputs: {
      ref: "U9",
      pins: [
        { id: "1", number: "1" },
        { id: "2", number: "2" },
      ],
    },
  });
  const wired = appendChannel(withNew, "part_U9", "1", nodeIdOf(graph, "GND"), "pins");

  const reopened = reopenEda(wired);
  assert.ok(wiring(reopened).includes("U9.1 -> GND"), "the new part and its wire are in the file");
  assert.equal(readParts(reopened).length, 4);
  // The circuit is complete and the BOARD is the thing that cannot be written — which is the truth.
  assert.throws(() => exportKicadPcb(reopened), /U9.*has not been placed/s);
});

test("renaming a net and changing a part's value are ordinary param edits", () => {
  const graph = circuit();
  const renamed: OpGraph = {
    ...graph,
    nodes: {
      ...graph.nodes,
      [nodeIdOf(graph, "OUT")]: { ...graph.nodes[nodeIdOf(graph, "OUT")]!, label: "SENSE" },
    },
  };
  const revalued = setLiterals(renamed, nodeIdOf(graph, "R1"), { value: "22k" });
  const reopened = reopenEda(revalued);
  assert.ok(wiring(reopened).includes("R1.2 -> SENSE"));
  assert.equal(readParts(reopened).find((p) => p.params.ref === "R1")!.params.value, "22k");
  // …and they reach the board an export writes, because that board is written FROM this document.
  const text = exportKicadPcb(reopened)!;
  assert.ok(text.includes('"SENSE"'));
  assert.ok(text.includes('"22k"'));
});

test("dragging a node is not an edit to the circuit", () => {
  const graph = circuit();
  const moved = moveNode(graph, nodeIdOf(graph, "R1"), 420, 96);
  assert.equal(circuitSubstanceChanged(graph, moved), false);
  // MUST-FAIL CONTROL: the fingerprint has to be sensitive to the thing it is guarding. If it ignored
  // connectivity too, the line above would pass for the wrong reason and no edit would ever be saved.
  const rewired = removeChannelFrom(graph, nodeIdOf(graph, "OUT"), "pins", {
    node: nodeIdOf(graph, "R1"),
    port: "2",
  });
  assert.equal(circuitSubstanceChanged(graph, rewired), true);
  assert.notEqual(circuitSubstance(graph), circuitSubstance(rewired));
  // The position is still part of the document — it just rides along with the next real edit.
  assert.equal(
    reopenEda(moved).nodes[nodeIdOf(graph, "R1")]!.meta?.x,
    420,
  );
});

test("a new circuit invents no cross-section, and says its solid is not derivable", () => {
  const graph = blankCircuit("Untitled");
  assert.equal(stackOf(graph), null);
  const board = Object.values(graph.nodes).find((n) => n.type === BOARD_NODE_TYPE);
  assert.ok(board, "a new circuit has a board");
  assert.equal(
    (literals(board) as { thicknessMm?: number }).thicknessMm,
    undefined,
    "no thickness is invented either",
  );
  assert.deepEqual(readParts(graph), []);
  assert.deepEqual(readNets(graph), []);
  // It is a real document: it saves, reopens and exports a board KiCad would accept.
  const reopened = reopenEda(graph);
  assert.deepEqual(reopened, graph);
  assert.match(exportKicadPcb(reopened)!, /^\(kicad_pcb/);
  // MUST-FAIL CONTROL: a stack that IS authored has to be readable, or "no stack" would be unfalsifiable.
  const withStack = importKicad(
    {
      pcbText:
        '(kicad_pcb (layers (0 "F.Cu" signal)) (setup (stackup (layer "F.Cu" (type "copper")))) (net 0 ""))',
    },
    { id: "f" },
  ).graph;
  assert.ok(stackOf(withStack));
  assert.match(unextrudableReason(stackOf(withStack)!)!, /states no thickness/);
});

// ── The layer table, anchored on KiCad and not on this package ───────────────────────────────────────
//
// A layer's ORDINAL is the join key `EdaBoardParams.layers` advertises, and it is the one field in the
// table that cannot be checked by reading it back: a transposed pair round-trips through our own
// importer and exporter perfectly, because both carry the number verbatim. So the number has to be
// pinned against KiCad itself, or the only thing a test can confirm is that this file agrees with this
// file.
//
// The block below is copied VERBATIM out of a board KiCad wrote — `demos/complex_hierarchy/
// complex_hierarchy.kicad_pcb` at the `8.0` tag of https://gitlab.com/kicad/code/kicad. It is the same
// numbering as `PCB_LAYER_ID` in KiCad's `include/layer_ids.h` (`F_Cu = 0 … B_Cu = 31, B_Adhes = 32,
// F_Adhes = 33, B_Paste = 34, F_Paste = 35, B_SilkS = 36, F_SilkS = 37, B_Mask = 38, F_Mask = 39,
// Dwgs_User = 40 … Edge_Cuts = 44 … B_CrtYd = 46, F_CrtYd = 47, B_Fab = 48, F_Fab = 49`), whose comment
// records why the numbers can never be renumbered: they "must start at zero for compatibility with
// legacy board files".
//
// THE SHAPE THAT MATTERS: in every non-copper front/back pair the BACK layer takes the LOWER ordinal.
// That is counter-intuitive, it is the opposite of how the pairs read aloud, and writing the table out
// by hand in the order one says it ("F.SilkS, B.SilkS") is exactly how it gets transposed.
const KICAD_8_DEMO_LAYERS = `(kicad_pcb (version 20240108)
  (layers
    (0 "F.Cu" power "top_copper")
    (31 "B.Cu" signal "bottom_copper")
    (32 "B.Adhes" user "B.Adhesive")
    (33 "F.Adhes" user "F.Adhesive")
    (34 "B.Paste" user)
    (35 "F.Paste" user)
    (36 "B.SilkS" user "B.Silkscreen")
    (37 "F.SilkS" user "F.Silkscreen")
    (38 "B.Mask" user)
    (39 "F.Mask" user)
    (40 "Dwgs.User" user "User.Drawings")
    (41 "Cmts.User" user "User.Comments")
    (42 "Eco1.User" user "User.Eco1")
    (43 "Eco2.User" user "User.Eco2")
    (44 "Edge.Cuts" user)
    (45 "Margin" user)
    (46 "B.CrtYd" user "B.Courtyard")
    (47 "F.CrtYd" user "F.Courtyard")
    (48 "B.Fab" user)
    (49 "F.Fab" user)
  )
  (net 0 ""))`;

/** name → ordinal, read out of KiCad's own board by the importer. */
function kicadOrdinals(): Map<string, number> {
  const board = boardParams(importKicad({ pcbText: KICAD_8_DEMO_LAYERS }, { id: "kicad8" }).graph);
  assert.ok(board, "KiCad's own demo board has a board node");
  return new Map(board.layers.map((l) => [l.name, l.ordinal]));
}

test("KiCad's ordinals put the BACK layer first in every non-copper pair", () => {
  const canonical = kicadOrdinals();
  // GROUND-TRUTH ANCHOR. If this ever fails, the verbatim block above was edited — which is the one way
  // the rest of these assertions could be quietly re-pointed at whatever this package happens to do.
  assert.equal(canonical.size, 20, "the demo board declares 20 layers");
  assert.equal(canonical.get("F.Cu"), 0);
  assert.equal(canonical.get("B.Cu"), 31);
  assert.equal(canonical.get("B.SilkS"), 36);
  assert.equal(canonical.get("F.SilkS"), 37);
  assert.equal(canonical.get("Edge.Cuts"), 44);

  for (const stem of ["Adhes", "Paste", "SilkS", "Mask", "CrtYd", "Fab"]) {
    const back = canonical.get(`B.${stem}`);
    const front = canonical.get(`F.${stem}`);
    assert.ok(back !== undefined && front !== undefined, `both sides of .${stem} are declared`);
    assert.equal(front, back + 1, `F.${stem} is one ABOVE B.${stem}, never below it`);
  }
});

test("a new circuit's layer table carries KiCad's ordinals, not a hand-written guess", () => {
  const canonical = kicadOrdinals();
  const board = boardParams(blankCircuit("Untitled"));
  assert.ok(board, "a new circuit has a board");
  assert.ok(board.layers.length > 0, "…with a layer table");

  for (const layer of board.layers) {
    const expected = canonical.get(layer.name);
    assert.ok(expected !== undefined, `${layer.name} is a layer KiCad declares`);
    assert.equal(
      layer.ordinal,
      expected,
      `${layer.name} must be ordinal ${expected} — silkscreen carries the reference designators and ` +
        `polarity marks, so a transposed pair is a fabrication error, not a cosmetic one`,
    );
  }
});

test("a layer survives name → ordinal → KiCad → back, on the side it started", () => {
  // The compensating-bug check. Fixing the table would be worse than useless if the exporter or the
  // importer were transposing to cancel it out, so drive the whole loop and compare against KiCad's
  // numbers rather than against what went in.
  const canonical = kicadOrdinals();
  const pcbText = exportKicadPcb(blankCircuit("Untitled"));
  assert.ok(pcbText, "a new circuit exports a board");
  assert.match(pcbText, /\(\s*36\s+"B\.SilkS"/, "the emitted file states KiCad's number for B.SilkS");
  assert.match(pcbText, /\(\s*37\s+"F\.SilkS"/, "…and for F.SilkS");

  const round = boardParams(importKicad({ pcbText }, { id: "round" }).graph);
  assert.ok(round);
  for (const layer of round.layers) {
    assert.equal(layer.ordinal, canonical.get(layer.name), `${layer.name} came back on its own side`);
  }
});

test("the document is tagged with its domain, so the host looks up no other domain's declarations", () => {
  const graph = circuit();
  assert.equal(graph.meta?.domain, "eda");
  assert.equal(graph.meta?.rung, "board");
  assert.equal(graph.id, "eda:f");
  assert.equal(Object.values(graph.nodes).filter((n) => n.type === NET_NODE_TYPE).length, 3);
});
