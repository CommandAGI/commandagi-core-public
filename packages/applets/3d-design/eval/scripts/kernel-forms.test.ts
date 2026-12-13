// Three kernel faults that kept CommandAGI-Assistant-001's parts boxy (docs/next § 32, 2026-11-23): a loft through
// rounded rectangles that folded between its sections, a union that lost a feature where a plate grazed a spline floor,
// and a round on a finger whose mesh read as open. Each is built from code as a part file would build it, and judged
// as the print check judges it (`@commandagi/world/dfm.js`: points within 0.1 µm are one, every edge used once each way).
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCodeHeadless } from "@commandagi/code-headless";
import { closedness, meshOf } from "@commandagi/world/dfm.js";
import { rebuildDocument } from "../src/rebuilds.js";

async function built(source: string) {
  const graph = JSON.stringify((await runCodeHeadless({ path: "part.3d.tsx", source, inputs: {} } as never)).graph);
  const { result } = await rebuildDocument(graph);
  assert.deepEqual(result.errors, {});
  return result;
}

/** A rounded rectangle as sketch children: four lines and four tangent arcs, counter-clockwise. */
function roundedRect(w: number, d: number, r: number): string {
  const x = w / 2, y = d / 2, P = (id: string, a: number, b: number) => `<point id="${id}" x={${a}} y={${b}} />`;
  return [
    P("s0", -x + r, -y), P("e0", x - r, -y), P("c1", x - r, -y + r), P("s1", x, -y + r), P("e1", x, y - r), P("c2", x - r, y - r),
    P("s2", x - r, y), P("e2", -x + r, y), P("c3", -x + r, y - r), P("s3", -x, y - r), P("e3", -x, -y + r), P("c0", -x + r, -y + r),
    `<line id="l0" a="s0" b="e0" />`, `<arc id="a1" center="c1" start="e0" end="s1" radius={${r}} />`,
    `<line id="l1" a="s1" b="e1" />`, `<arc id="a2" center="c2" start="e1" end="s2" radius={${r}} />`,
    `<line id="l2" a="s2" b="e2" />`, `<arc id="a3" center="c3" start="e2" end="s3" radius={${r}} />`,
    `<line id="l3" a="s3" b="e3" />`, `<arc id="a0" center="c0" start="e3" end="s0" radius={${r}} />`,
  ].join("\n");
}

function closed(result: Awaited<ReturnType<typeof built>>) {
  const mesh = result.meshes[0]!.mesh;
  return closedness(meshOf({ positions: mesh.positions, indices: mesh.indices }));
}

test("a skin through five rounded rectangles that lean and widen is closed: its sides do not fold between sections", { timeout: 300_000 }, async () => {
  // The first neck of CommandAGI-Assistant-001 (the stalk from the pan horn to the tilt fork): [y, z, lean deg, width, depth, corner].
  const stations = [[0, 38, 0, 30, 24, 10], [-8, 95, 14, 26, 18, 8.5], [-30, 150, 30, 26, 18, 8.5], [-50, 170, 37, 30, 18, 8.5], [-60, 180, 37, 46, 18, 6]];
  const planes = stations.map(([y, z, deg, w, d, r], i) => {
    const a = (deg! * Math.PI) / 180;
    return `<plane id="pl${i}" origin={[0, ${y}, ${z}]} normal={[0, ${-Math.sin(a)}, ${Math.cos(a)}]} xAxis={[1, 0, 0]} />
    <sketch id="s${i}" plane={{ type: "datum", plane: "pl${i}" }}>${roundedRect(w!, d!, r!)}</sketch>`;
  });
  const result = await built(`export default () => (
  <part name="stalk">
    ${planes.join("\n    ")}
    <loft id="stalk" profiles={[${stations.map((_, i) => `{ sketch: "s${i}" }`).join(", ")}]} operation="new" />
  </part>
);`);
  const c = closed(result);
  assert.equal(c.open.length + c.shared.length, 0, `${c.open.length} open and ${c.shared.length} over-shared edges`);
  // Each straight side's width, across the skin: it narrows from 10 mm to 9 and widens to 34, never through zero.
  const occ = result.occ;
  const shape = result.bodies[0]!.shape;
  const front = occ.getFaces(shape)[0]!;
  for (let k = 0; k <= 40; k++) {
    const v = k / 40;
    const a = occ.evaluateFaceAtUV(front, 0, v), b = occ.evaluateFaceAtUV(front, 1, v);
    assert.ok(b[0] - a[0] > 5, `the front side at v ${v} runs from x ${a[0].toFixed(2)} to ${b[0].toFixed(2)}`);
  }
});

test("a plate that grazes a superellipse floor's edge is one solid with the floor, the floor whole", { timeout: 300_000 }, async () => {
  const A = 105.8, B = 93.8;
  const pts = Array.from({ length: 32 }, (_, i) => {
    const t = (2 * Math.PI * i) / 32, c = Math.cos(t), s = Math.sin(t);
    return [A * Math.sign(c) * Math.abs(c) ** 0.5, B * Math.sign(s) * Math.abs(s) ** 0.5].map((v) => Math.round(v * 1e4) / 1e4);
  });
  const floor = `<sketch id="plan" plane={{ type: "datum", plane: "plane_xy" }}>
      ${pts.map(([x, y], i) => `<point id="p${i}" x={${x}} y={${y}} />`).join("\n      ")}
      <spline id="s" points={${JSON.stringify(pts.map((_, i) => `p${i}`))}} closed nurbs={{ degree: 3, periodic: true }} />
    </sketch>
    <extrude id="floor" profile={{ sketch: "plan" }} distance={3} operation="new" />`;
  const alone = await built(`export default () => (<part name="floor">${floor}</part>);`);
  const floorVolume = alone.occ.getVolume(alone.bodies[0]!.shape);
  // The plate's outer face 0.2 mm inside the floor's edge, and 0.2 mm past it: before, each left two solids, and the
  // second a floor 15,000 mm³ short.
  for (const inside of [0.2, -0.2]) {
    const size = [19.4, 3 - inside, 34];
    const result = await built(`export default () => (
  <part name="tray">
    ${floor}
    <box id="plate" center={[0, ${B - 1.5 - inside / 2}, 17]} size={${JSON.stringify(size)}} operation="add" consumes={["floor"]} />
  </part>
);`);
    const occ = result.occ, shape = result.bodies[0]!.shape;
    assert.equal(occ.getSolids(shape).length, 1, `the plate ${inside} mm inside: one solid`);
    const volume = occ.getVolume(shape), plate = size[0]! * size[1]! * size[2]!;
    assert.ok(volume > floorVolume + plate - 3 * 19.4 * 3.4 && volume < floorVolume + plate, `the plate ${inside} mm inside: ${volume} mm³ beside a floor of ${floorVolume}`);
  }
});

test("a round larger than the corner it turns is drawn closed: no triangle on its patch's collapsed edge", { timeout: 300_000 }, async () => {
  // A gripper finger's plan: a 2 mm corner at its tip, and a 2.5 mm round along its top edge.
  const result = await built(`export default () => (
  <part name="finger">
    <sketch id="s" plane={{ type: "datum", plane: "plane_xy" }}>
      <point id="a" x={0} y={0} /><point id="b" x={30} y={0} /><point id="c0" x={30} y={10} /><point id="cc" x={28} y={10} /><point id="c1" x={28} y={12} /><point id="d" x={0} y={12} />
      <line id="l0" a="a" b="b" /><line id="l1" a="b" b="c0" /><arc id="r" center="cc" start="c0" end="c1" radius={2} /><line id="l2" a="c1" b="d" /><line id="l3" a="d" b="a" />
    </sketch>
    <extrude id="f" profile={{ sketch: "s" }} distance={12} operation="new" />
    <fillet id="round" radius={2.5} edges={[{ kind: "edge", select: { inBox: { min: [-1, -1, 11.9], max: [31, 13, 12.1] } } }]} consumes={["f"]} />
  </part>
);`);
  const c = closed(result);
  assert.equal(c.open.length + c.shared.length, 0, `${c.open.length} open and ${c.shared.length} over-shared edges`);
});
