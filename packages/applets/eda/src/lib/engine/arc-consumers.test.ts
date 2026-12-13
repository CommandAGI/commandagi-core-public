import assert from "node:assert/strict";
import test from "node:test";
import { buildCircuit, type EdaConductor } from "../../model/circuit";
import { projectBoard } from "../model/board-view";
import { runDrc } from "./drc";
import { fillZone } from "./zone-fill";
import { pointInPoly } from "../core/geometry";

function board(
  conductors: EdaConductor[],
  copperByNet = new Map([
    ["A", [0]],
    ["B", [1]],
  ]),
) {
  return projectBoard(
    buildCircuit({
      id: "arc-consumers",
      parts: [],
      nets: [
        { name: "A", contacts: [], copper: copperByNet.get("A") },
        { name: "B", contacts: [], copper: copperByNet.get("B") },
      ],
      board: { thicknessMm: 1.6, layers: [{ ordinal: 0, name: "F.Cu", type: "signal" }] },
      conductors,
    }),
  );
}
const arc: EdaConductor = {
  kind: "arc",
  points: [
    { x: -5, y: 0, id: "p0" },
    { x: 0, y: 5, id: "p1" },
    { x: 5, y: 0, id: "p2" },
  ],
  widthMm: 0.2,
  layer: "F.Cu",
};
const q = 5 / Math.sqrt(2);

test("DRC detects another net crossing the actual circular copper between authored points", () => {
  const doc = board([
    arc,
    {
      kind: "run",
      points: [
        { x: q - 0.1, y: q },
        { x: q + 0.1, y: q },
      ],
      rule: "any",
      widthMm: 0.2,
      layer: "F.Cu",
    },
  ]);
  const violations = runDrc(doc);
  assert.ok(
    violations.some((v) => v.rule === "clearance"),
    "crossing actual circle must violate clearance",
  );
});

test("zone fill excludes other-net circular copper between authored points", () => {
  const doc = board([
    arc,
    {
      kind: "pour",
      points: [
        { x: -7, y: -2 },
        { x: 7, y: -2 },
        { x: 7, y: 7 },
        { x: -7, y: 7 },
      ],
      layers: ["F.Cu"],
    },
  ]);
  const result = fillZone(doc, doc.zones()[0]!, {
    clearance: 0.2,
    minThickness: 0.01,
    connect: "solid",
  });
  assert.ok(result.length > 0, "zone has copper");
  const filled = (x: number, y: number) =>
    result.filter((r) => pointInPoly({ x, y }, r.pts)).length % 2 === 1;
  assert.equal(filled(0, 0), true, "unobstructed copper remains");
  assert.equal(filled(q, q), false, "actual arc copper is excluded");
});

test("DRC connectivity joins copper where it is drawn: a track's end on an arc's end joins them, a gap does not", () => {
  const leg = (x: number): EdaConductor => ({
    kind: "run",
    points: [
      { x, y: 0, id: "a" },
      { x: x + 2, y: 0, id: "b" },
    ],
    rule: "any",
    widthMm: 0.2,
    layer: "F.Cu",
  });
  const unconnected = (x: number) => runDrc(board([arc, leg(x)], new Map([["A", [0, 1]]]))).some((v) => v.rule === "unconnected");
  assert.equal(unconnected(5), false, "the leg starts on the arc's end");
  assert.equal(unconnected(5.3), true, "0.3 mm off the arc's copper (its half width is 0.1 mm)");
});

test("Gerber preserves analytic arcs with circular interpolation and restores linear mode", async () => {
  const { exportGerbers } = await import("../export/gerber");
  // Ucamco Gerber Layer Format §4.7.2: I/J are signed offsets from arc start; G03 is CCW.
  // https://www.ucamco.com/files/downloads/file_en/416/the-gerber-layer-format-specification-revision-2021-02_en.pdf
  const content = exportGerbers(board([arc])).find((f) => f.name === "board-F_Cu.gbr")!.content;
  assert.match(content, /G75\*/);
  assert.match(content, /G03\*/);
  assert.match(content, /X0Y-5000000I5000000J0D01\*/);
  assert.match(content, /X5000000Y0I0J5000000D01\*/);
  assert.match(content, /X5000000Y0I0J5000000D01\*\nG01\*/);
});

test("ODB++ preserves circular records in its reflected Y-up frame", async () => {
  const { exportOdbpp } = await import("../export/odbpp");
  // Siemens ODB++Design spec, A — Arc Records: start/end/centre/symbol/polarity/dcode/cw.
  // https://odbplusplus.com/wp-content/uploads/sites/2/2024/08/odb_spec_user.pdf
  const content = exportOdbpp(board([arc]))
    .map((f) => f.content)
    .join("\n");
  assert.match(content, /^A -5 0 0 -5 0 0 0 P 0 N$/m);
  assert.match(content, /^A 0 -5 5 0 0 0 0 P 0 N$/m);
});

test("circular manufacturing export reverses handedness and refuses subresolution arcs", async () => {
  const { exportGerbers } = await import("../export/gerber");
  const { exportOdbpp } = await import("../export/odbpp");
  const reverse = board([{ ...arc, points: [arc.points[2], arc.points[1], arc.points[0]] }]);
  assert.match(exportGerbers(reverse)[0]!.content, /G02\*/);
  assert.match(
    exportOdbpp(reverse)
      .map((f) => f.content)
      .join("\n"),
    /^A 5 0 0 -5 0 0 0 P 0 Y$/m,
  );
  const tiny = board([
    {
      ...arc,
      points: [
        { x: 0, y: 0 },
        { x: 1e-8, y: 1e-8 },
        { x: 2e-8, y: 0 },
      ],
    },
  ]);
  assert.throws(() => exportGerbers(tiny), /coordinate resolution/);
  assert.throws(() => exportOdbpp(tiny), /coordinate resolution/);
});
