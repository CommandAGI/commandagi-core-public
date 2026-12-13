// A sweep along a curve in space, end to end: a `.3d.tsx` read by the SDK's reader, rebuilt with OCCT as the service
// rebuilds it, observed, and written as STEP (docs/formats.md § 3D documents, a curve). The volume of a tube is its
// section's area times its centre line's length; the spline's length is integrated here from the exact curve the
// kernel is given (`space-curve.ts`), not asked of the kernel.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serializeDocument } from "@commandagi/3d-core/io";
import { sampleCurve } from "@commandagi/app-3d-design/ui/model/space-curve";
import { exportDocument } from "../src/kernel-ops.js";
import { observeThreeD } from "../src/observe.js";
import { observeResult } from "../src/observe-core.js";
import { readThreeD } from "./read-code.js";

const LEAD = { points: [[0, 0, 0], [30, 10, 15], [60, 0, 40], [80, -20, 40]] as [number, number, number][], startTangent: [1, 0, 0] as [number, number, number], endTangent: [1, -1, 0] as [number, number, number] };

/** A part whose elements are `body`, read from a `.3d.tsx` file as the editor and the service read one. */
async function docText(body: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "sweep-in-space-"));
  try {
    const file = join(dir, "Part.3d.tsx");
    await writeFile(file, `export default () => (\n  <part name="Part">\n${body}\n  </part>\n);\n`);
    return serializeDocument(await readThreeD(file));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const section = (radii: number[], plane = "lead") => `
    <sketch id="section" plane={{ type: "datum", plane: "${plane}" }}>
      <point id="o" x={0} y={0} />
      ${radii.map((r, i) => `<circle id="c${i}" center="o" radius={${r}} />`).join("\n      ")}
    </sketch>`;
const lead = `    <curve id="lead" points={${JSON.stringify(LEAD.points)}} startTangent={${JSON.stringify(LEAD.startTangent)}} endTangent={${JSON.stringify(LEAD.endTangent)}} />`;

test("a hose swept along a spline in space: one body of the annulus's area times the spline's length, and a STEP file", async () => {
  const text = await docText(`${lead}${section([2, 1.5])}
    <sweep id="hose" profile={{ sketch: "section" }} path={{ curve: "lead" }} operation="new" />`);
  const { observation } = observeResult(await observeThreeD(text, "hose")) as any;
  assert.deepEqual(observation.errors, {});
  assert.equal(observation.bodies.length, 1);
  const L = sampleCurve({ kind: "spline", ...LEAD }, 0.01).length;
  const expected = Math.PI * (2 * 2 - 1.5 * 1.5) * L;
  const volume = observation.bodies[0].mass.volume;
  // OCCT approximates the swept surfaces: 4.1e-5 here, 2026-10-22 (the conformance fixture F40 holds 1e-5 on its own).
  assert.ok(Math.abs(volume / expected - 1) < 1e-4, `volume ${volume}, expected ${expected}`);
  const step = await exportDocument({ docText: text, format: "step" });
  assert.match(step.content, /^ISO-10303-21;/);
  assert.match(step.content, /MANIFOLD_SOLID_BREP/);
  assert.equal(step.products?.length, 1);
});

test("a sweep that would cross itself fails by name, and the document cannot be exported", async () => {
  // A tube of radius 3 about a helix of pitch 4: each turn overlaps the next.
  const text = await docText(`    <curve id="lead" kind="helix" radius={10} pitch={4} turns={3} />${section([3])}
    <sweep id="coil" profile={{ sketch: "section" }} path={{ curve: "lead" }} operation="new" />`);
  const { observation } = observeResult(await observeThreeD(text, "coil")) as any;
  assert.equal(observation.bodies.length, 0);
  assert.match(observation.errors.coil, /^sweep: the path comes within .* of itself, .* the solid would cross itself\. \(self_intersection\)$/);
  await assert.rejects(exportDocument({ docText: text, format: "step" }), /coil/);
});

test("a sweep names a curve feature as its path; anything else is said", async () => {
  const text = await docText(`${section([1], "plane_yz")}
    <box id="lead" size={[1, 1, 1]} operation="new" />
    <sweep id="s" profile={{ sketch: "section" }} path={{ curve: "lead" }} operation="new" />`);
  const { observation } = observeResult(await observeThreeD(text, "not-a-curve")) as any;
  assert.match(observation.errors.s, /the sweep's path "lead" is not a curve feature of this part/);
});

test("an L section clears the next turn through its recess; an overlapping turn still cannot be exported", async () => {
  // A 4 by 4 L, arms 0.4 wide, rotated 45 degrees: translated diagonally it fits in its own recess, although
  // its convex hulls overlap. Centre the section at its area centroid, so area times length is independent evidence.
  const area = 3.04, centroid = 3.488 / area;
  const points = [[0, 0], [4, 0], [4, 0.4], [0.4, 0.4], [0.4, 4], [0, 4]]
    .map(([a, b]) => [(a! - b!) / Math.SQRT2, (a! + b! - 2 * centroid) / Math.SQRT2]);
  for (const pitch of [3, 0.4]) {
    const text = await docText(`    <curve id="lead" kind="helix" radius={10} pitch={${pitch}} turns={2} xAxis={[-1,0,0]} />
    <sketch id="section" plane={{ type: "datum", plane: "lead" }}>
      ${points.map(([x, y], i) => `<point id="p${i}" x={${x}} y={${y}} />`).join("\n      ")}
      ${points.map((_, i) => `<line id="e${i}" a="p${i}" b="p${(i + 1) % points.length}" />`).join("\n      ")}
    </sketch>
    <sweep id="coil" profile={{ sketch: "section" }} path={{ curve: "lead" }} frame="up" up={[0,0,1]} operation="new" />`);
    const { observation } = observeResult(await observeThreeD(text, `L-${pitch}`)) as any;
    if (pitch === 3) {
      assert.deepEqual(observation.errors, {});
      assert.equal(observation.bodies.length, 1);
      const expected = area * 2 * Math.hypot(20 * Math.PI, pitch);
      assert.ok(Math.abs(observation.bodies[0].mass.volume / expected - 1) < 1e-4, `${observation.bodies[0].mass.volume}, expected ${expected}`);
      assert.match((await exportDocument({ docText: text, format: "step" })).content, /MANIFOLD_SOLID_BREP/);
    } else {
      assert.equal(observation.bodies.length, 0);
      assert.match(observation.errors.coil, /self_intersection/);
      await assert.rejects(exportDocument({ docText: text, format: "step" }), /coil/);
    }
  }
});

test("a rounded L clears the next turn as its sharp corners do; a filleted recess still does not", async () => {
  // The same L with its two far corners rounded (r 0.2): the tube check stands each rounding in for the corner
  // its tangents meet, so the recess still counts and the coil is built at pitch 3, where its convex hulls
  // overlap. The notch's inner corner filleted instead has no straight enclosure: the hull, refused.
  const round = 0.2;
  const area = 3.04 - 2 * (1 - Math.PI / 4) * round * round, centroid = 3.488 / 3.04;
  const T = (a: number, b: number): [number, number] => [(a - b) / Math.SQRT2, (a + b - 2 * centroid) / Math.SQRT2];
  const p = (a: number, b: number, i: string) => `<point id="${i}" x={${T(a, b)[0]}} y={${T(a, b)[1]}} />`;
  // The rounded L: lines, and the two roundings as CCW arcs (the far corners at (4, 0) and (0, 4)).
  const loop: ({ line: [number, number][] } | { arc: { center: [number, number]; start: [number, number]; end: [number, number] } })[] = [
    { line: [[0, 0], [4 - round, 0]] },
    { arc: { center: [4 - round, round], start: [4 - round, 0], end: [4, round] } },
    { line: [[4, round], [4, 0.4]] },
    { line: [[4, 0.4], [0.4, 0.4]] },
    { line: [[0.4, 0.4], [0.4, 4]] },
    { line: [[0.4, 4], [round, 4]] },
    { arc: { center: [round, 4 - round], start: [round, 4], end: [0, 4 - round] } },
    { line: [[0, 4 - round], [0, 0]] },
  ];
  // The same with the notch's inner corner (0.4, 0.4) filleted: the arc adds material toward the corner.
  const filleted = [
    ...loop.slice(0, 3),
    { line: [[4, 0.4], [0.4 + round, 0.4]] },
    { arc: { center: [0.4 + round, 0.4 + round], start: [0.4, 0.4 + round], end: [0.4 + round, 0.4] } },
    { line: [[0.4, 0.4 + round], [0.4, 4]] },
    ...loop.slice(5),
  ];
  const sketch = (l: typeof loop) => {
    const pts = new Map<string, string>();
    let n = 0;
    const id = (q: [number, number]) => {
      const key = q.join(",");
      if (!pts.has(key)) pts.set(key, `q${n++}`);
      return pts.get(key)!;
    };
    const out: string[] = [];
    for (const e of l) {
      if ("line" in e) {
        const [a, b] = e.line;
        out.push(`<line id="l${out.length}" a="${id(a!)}" b="${id(b!)}" />`);
      } else {
        const { center, start, end } = e.arc;
        const radius = Math.hypot(start[0] - center[0], start[1] - center[1]);
        out.push(`<arc id="a${out.length}" center="${id(center)}" start="${id(start)}" end="${id(end)}" radius={${radius}} />`);
      }
    }
    return [...pts.entries()].map(([key, i]) => p(...key.split(",").map(Number) as [number, number], i)).join("\n      ") + "\n      " + out.join("\n      ");
  };
  const body = (l: typeof loop) => `    <curve id="lead" kind="helix" radius={10} pitch={3} turns={2} xAxis={[-1,0,0]} />
    <sketch id="section" plane={{ type: "datum", plane: "lead" }}>
      ${sketch(l)}
    </sketch>
    <sweep id="coil" profile={{ sketch: "section" }} path={{ curve: "lead" }} frame="up" up={[0,0,1]} operation="new" />`;
  const rounded = await docText(body(loop));
  {
    const { observation } = observeResult(await observeThreeD(rounded, "rounded-L")) as any;
    assert.deepEqual(observation.errors, {});
    assert.equal(observation.bodies.length, 1);
    const expected = area * 2 * Math.hypot(20 * Math.PI, 3);
    assert.ok(Math.abs(observation.bodies[0].mass.volume / expected - 1) < 1e-4, `${observation.bodies[0].mass.volume}, expected ${expected}`);
  }
  const hull = await docText(body(filleted));
  {
    const { observation } = observeResult(await observeThreeD(hull, "filleted-L")) as any;
    assert.equal(observation.bodies.length, 0);
    assert.match(observation.errors.coil, /self_intersection/);
  }
});

test("a spline with a tangent at an inner point and looser ends: the hose follows the curve its code says", async () => {
  const curve = { ...LEAD, tangents: [{ at: 1, direction: [1, 0, 1] as [number, number, number] }], tangentScale: 1.5 };
  const text = await docText(`    <curve id="lead" points={${JSON.stringify(curve.points)}} startTangent={${JSON.stringify(curve.startTangent)}} endTangent={${JSON.stringify(curve.endTangent)}} tangents={${JSON.stringify(curve.tangents)}} tangentScale={1.5} />${section([2, 1.5])}
    <sweep id="hose" profile={{ sketch: "section" }} path={{ curve: "lead" }} operation="new" />`);
  const { observation } = observeResult(await observeThreeD(text, "tangents")) as any;
  assert.deepEqual(observation.errors, {});
  const L = sampleCurve({ kind: "spline", ...curve }, 0.01).length;
  // Not the spline without them: the tangents reach the kernel.
  assert.ok(Math.abs(L - sampleCurve({ kind: "spline", ...LEAD }, 0.01).length) > 0.5);
  const volume = observation.bodies[0].mass.volume;
  const expected = Math.PI * (2 * 2 - 1.5 * 1.5) * L;
  assert.ok(Math.abs(volume / expected - 1) < 1e-4, `volume ${volume}, expected ${expected}`);
});

test("a path pattern along a curve in space: a copy at each even length along it, aligned or not", async () => {
  for (const align of [false, true]) {
    const text = await docText(`    <curve id="lead" kind="helix" radius={20} pitch={10} turns={1} />
    <sphere id="bead" center={[20, 0, 0]} radius={2} operation="new" />
    <pathPattern id="beads" seedFeature="bead" path={{ curve: "lead" }} count={4} alignToPath={${align}} />`);
    const { observation } = observeResult(await observeThreeD(text, `beads-${align}`)) as any;
    assert.deepEqual(observation.errors, {});
    // The copies join the seed's body: one body of four beads, at 0, 1/3, 2/3 and 1 turn (z 0 to 10, x down to −10).
    assert.equal(observation.bodies.length, 1);
    const [body] = observation.bodies;
    assert.ok(Math.abs(body.mass.volume / (4 * (4 / 3) * Math.PI * 8) - 1) < 1e-6, `${body.mass.volume}`);
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-3;
    assert.ok(near(body.bounds.min[2], -2) && near(body.bounds.max[2], 12) && near(body.bounds.min[0], -12) && near(body.bounds.max[0], 22), JSON.stringify(body.bounds));
  }
});

test("one tangent scale per tangent: the hose follows the spline its list says", async () => {
  // Speeds near 1: OCCT's swept surfaces drift from area × length as the speed grows (2.6e-4 at speed 2 on every
  // tangent, 2026-10-23), whether the speeds are one number or a list.
  const curve = { ...LEAD, tangents: [{ at: 1, direction: [1, 0, 1] as [number, number, number] }], tangentScale: [1.5, 1, 1.2] };
  const text = await docText(`    <curve id="lead" points={${JSON.stringify(curve.points)}} startTangent={${JSON.stringify(curve.startTangent)}} endTangent={${JSON.stringify(curve.endTangent)}} tangents={${JSON.stringify(curve.tangents)}} tangentScale={[1.5, 1, 1.2]} />${section([2, 1.5])}
    <sweep id="hose" profile={{ sketch: "section" }} path={{ curve: "lead" }} operation="new" />`);
  const { observation } = observeResult(await observeThreeD(text, "tangent-scales")) as any;
  assert.deepEqual(observation.errors, {});
  const L = sampleCurve({ kind: "spline", ...curve }, 0.01).length;
  // Not the spline of one scale for all: each number reaches the kernel.
  assert.ok(Math.abs(L - sampleCurve({ kind: "spline", ...curve, tangentScale: 1 }, 0.01).length) > 0.5);
  const expected = Math.PI * (2 * 2 - 1.5 * 1.5) * L;
  assert.ok(Math.abs(observation.bodies[0].mass.volume / expected - 1) < 1e-4, `volume ${observation.bodies[0].mass.volume}, expected ${expected}`);
  // A list that does not hold one scale per given tangent is refused by name.
  const short = await docText(`    <curve id="lead" points={${JSON.stringify(curve.points)}} startTangent={${JSON.stringify(curve.startTangent)}} endTangent={${JSON.stringify(curve.endTangent)}} tangentScale={[3, 1, 1]} />${section([1])}
    <sweep id="hose" profile={{ sketch: "section" }} path={{ curve: "lead" }} operation="new" />`);
  const refused = observeResult(await observeThreeD(short, "tangent-scales-short")) as any;
  assert.match(JSON.stringify(refused.observation.errors), /one per given tangent, in order along the spline: this spline gives 2, and the list holds 3/);
});
