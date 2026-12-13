// A section of a body's triangles by the plane x = const: the segments where the plane cuts them, so a person
// can see the profile a kernel built (used to study fixture F09, issue #10).
//
//   npx tsx src/section.ts <engine> <fixture> [x]      prints "y z y z" per segment, for the last body the fixture made
import type { Body, Geometry, Op } from "../../src/ui/model/geometry";
import { FIXTURES } from "./fixtures";
import { Ctx } from "./harness";
import { checkMesh } from "./check";

const [engineName, fixtureId, xs] = process.argv.slice(2);
if (!engineName || !fixtureId) {
  console.error("usage: npx tsx src/section.ts <engine> <fixture> [x]");
  process.exit(2);
}
const x0 = Number(xs ?? 0);
const engine: Geometry =
  engineName === "occt"
    ? (await import("./engines/occt")).occtEngine()
    : await (await import("./engines/smlib")).smlibEngine(engineName, process.env.SMLIB_WASM_DIR);

// Keep the last successful body.
let last: Body | null = null;
const run = engine.run.bind(engine);
engine.run = (op: Op, inputs, tol) => {
  const a = run(op, inputs, tol);
  if (!("refused" in a && a.refused)) last = (a as { body: Body }).body;
  return a;
};
FIXTURES.find((f) => f.id === fixtureId)!.run(new Ctx(engine), { full: false });
if (!last) throw new Error("no body");
const m = engine.tessellate(last, 0.01);
const verdict = checkMesh(m);
console.error(JSON.stringify({ measure: engine.measure(last), kernelValid: engine.kernelValid(last), mesh: { ...verdict } }));
const p = m.positions;
const t = m.triangles;
for (let i = 0; i + 2 < t.length; i += 3) {
  const pts = [t[i], t[i + 1], t[i + 2]].map((k) => [p[3 * k], p[3 * k + 1], p[3 * k + 2]]);
  const cut: number[][] = [];
  for (let a = 0; a < 3; a++) {
    const u = pts[a], v = pts[(a + 1) % 3];
    if ((u[0] - x0) * (v[0] - x0) < 0) {
      const s = (x0 - u[0]) / (v[0] - u[0]);
      cut.push([u[1] + s * (v[1] - u[1]), u[2] + s * (v[2] - u[2])]);
    }
  }
  if (cut.length === 2) console.log(cut[0][0].toFixed(3), cut[0][1].toFixed(3), cut[1][0].toFixed(3), cut[1][1].toFixed(3));
}
