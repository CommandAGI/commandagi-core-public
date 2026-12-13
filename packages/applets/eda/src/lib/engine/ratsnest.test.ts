import assert from "node:assert/strict";
import test from "node:test";
import { buildCircuit, type EdaConductor, type EdaPartParams } from "../../model/circuit";
import { projectBoard } from "../model/board-view";
import { computeRatsnest } from "./ratsnest";
import { routeLayout } from "../layout/route";
import { constraintModel } from "../layout/constraints";
import type { DocumentBoard } from "../model/board-view";
import { importedBoard } from "../../model/kicad-raw.test-util";
import { exportKicadPcb } from "../../model/kicad-export";

function board(
  layers: string[][],
  copper: EdaConductor[] = [],
  positions = layers.map(() => 10),
  type = "smd",
) {
  return projectBoard(
    buildCircuit({
      id: "layer-routing",
      parts: layers.map(
        (padLayers, i): EdaPartParams => ({
          ref: `J${i + 1}`,
          footprint: "Test:Pad",
          placement: { x: positions[i]!, y: 10, rot: 0, side: "top" },
          pins: [
            {
              id: "pad",
              number: "1",
              pad: {
                type,
                shape: "circle",
                at: { x: 0, y: 0 },
                size: { w: 1, h: 1 },
                layers: padLayers,
              },
            },
          ],
        }),
      ),
      nets: [
        {
          name: "SIGNAL",
          contacts: layers.map((_, i) => ({ ref: `J${i + 1}`, pin: "pad" })),
          copper: copper.map((_, i) => i),
        },
      ],
      conductors: copper,
      board: {
        thicknessMm: 1.6,
        layers: ["F.Cu", "In1.Cu", "B.Cu"].map((name, ordinal) => ({
          ordinal,
          name,
          type: "signal",
        })),
      },
    }),
  );
}
const route = (doc: DocumentBoard, layers: string[]) => routeLayout(doc, constraintModel(doc.graph), { layers });
const foreign = (doc: ReturnType<typeof board>) => importedBoard(exportKicadPcb(doc.graph)!);
const run = (layer: string, a = 10, b = 20): EdaConductor => ({
  kind: "run",
  points: [
    { id: "a", x: a, y: 10 },
    { id: "b", x: b, y: 10 },
  ],
  layer,
  widthMm: 0.2,
  rule: "any",
});
const via = (layers: string[]): EdaConductor => ({
  kind: "via",
  points: [{ x: 10, y: 10 }],
  layers,
  drillMm: 0.3,
  padDiameterMm: 0.6,
});

test("opposite-layer coincident pads remain unrouted and the single-layer consumer refuses", () => {
  const doc = board([["F.Cu"], ["B.Cu"]]);
  assert.equal(computeRatsnest(doc).length, 1);
  const result = route(doc, ["F.Cu"]);
  assert.equal(result.connections, 0);
  assert.equal(result.unrouted.length, 1);
  assert.match(result.unrouted[0]?.reason ?? "", /layer/i);
  assert.equal(doc.tracks().length, 0);
});

test("tracks connect their exact own layer endpoints, not the first XY match", () => {
  const doc = board([["F.Cu"], ["B.Cu"], ["B.Cu"]], [run("B.Cu")], [10, 10, 20]);
  assert.equal(computeRatsnest(doc).length, 1, "copper joins the pads its ends are in, on its own layer, as KiCad's does");
  assert.equal(computeRatsnest(foreign(doc)).length, 1);
  const wrong = board([["F.Cu"], ["F.Cu"]], [run("B.Cu")], [10, 20]);
  assert.equal(computeRatsnest(wrong).length, 2);
});

test("plated spans bridge only the actual copper layers they reach", () => {
  assert.equal(
    computeRatsnest(foreign(board([["F.Cu"], ["B.Cu"]], [via(["F.Cu", "B.Cu"])]))).length,
    0,
  );
  assert.equal(
    computeRatsnest(foreign(board([["F.Cu"], ["In1.Cu"]], [via(["F.Cu", "B.Cu"])]))).length,
    0,
  );
  assert.equal(
    computeRatsnest(foreign(board([["F.Cu"], ["B.Cu"]], [via(["F.Cu", "In1.Cu"])]))).length,
    1,
  );
  assert.equal(computeRatsnest(board([["F.Cu"], ["B.Cu"]], [via([])])).length, 2);
});

test("only a plated through-hole pad joins its layer faces", () => {
  assert.equal(computeRatsnest(board([["*.Cu"]], [], [10], "thru_hole")).length, 0);
  assert.equal(computeRatsnest(board([["F.Cu", "B.Cu"]], [], [10], "np_thru_hole")).length, 1);
});

test("same-layer authoring actually routes and reloads as connected", () => {
  const doc = board([["F.Cu"], ["F.Cu"]], [], [10, 20]);
  assert.equal(computeRatsnest(doc).length, 1);
  assert.equal(route(doc, ["F.Cu"]).connections, 1);
  assert.equal(computeRatsnest(projectBoard(doc.graph)).length, 0);
});

test("the KiCad PCB view and native projection agree on the layer refusal", () => {
  const native = board([["F.Cu"], ["B.Cu"]]);
  const text = exportKicadPcb(native.graph);
  assert.ok(text);
  const kicad = importedBoard(text);
  assert.equal(computeRatsnest(kicad).length, 1);
  assert.equal(route(kicad, ["F.Cu"]).unrouted.length, 1);
  assert.equal(kicad.tracks().length, 0);
});

test("arcs retain their own layer and can join real tracks on that layer", () => {
  const arc: EdaConductor = {
    kind: "arc",
    points: [
      { x: 10, y: 10 },
      { x: 15, y: 15 },
      { x: 20, y: 10 },
    ],
    layer: "B.Cu",
    widthMm: 0.2,
  };
  assert.equal(computeRatsnest(board([["F.Cu"], ["F.Cu"]], [arc], [10, 20])).length, 2);
  assert.equal(
    computeRatsnest(board([["B.Cu"], ["B.Cu"]], [arc], [10, 20])).length,
    0,
    "an arc joins the pads its ends are in, on its own layer",
  );
  assert.equal(computeRatsnest(foreign(board([["B.Cu"], ["B.Cu"]], [arc], [10, 20]))).length, 0);
});

test("routing chooses a reachable point of a plated island without moving its layer to another XY", () => {
  const doc = board([["B.Cu"], ["F.Cu"]], [run("B.Cu", 10, 15), via(["F.Cu", "B.Cu"])], [15, 20]);
  const target = doc.tracks()[0]!.node;
  doc.declareRunContacts(target, [
    { point: 0, contact: { kind: "via", id: doc.vias()[0]!.id } },
    { point: 1, contact: { kind: "pad", id: doc.footprints()[0]!.pads[0]!.id } },
  ]);
  const wire = computeRatsnest(doc, "F.Cu")[0]!;
  assert.equal(wire.a.x, 10, "front copper is at the via, not the bottom-only pad");
  assert.equal(route(doc, ["F.Cu"]).connections, 1);
  assert.equal(computeRatsnest(projectBoard(doc.graph)).length, 0);
});
