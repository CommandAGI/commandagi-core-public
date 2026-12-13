// A body the kernel cannot measure makes the optimiser's measurement unknown, never 0 (docs/research/cad-kernels.md
// § CommandAGI's weaknesses 1, as `model/measure.ts` was fixed 2026-10-14). The optimiser counted such a body as
// weighing 0, so a design that failed to measure looked lighter and won a mass objective.
// The kernel's refusal to measure is the one fake: OCCT measures every box, so `getVolume` refuses here for the
// bodies wider than 20 mm, as it can refuse for a broken shape.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import type { Feature } from "@commandagi/3d-core/types";
import { measure, runOptimization } from "@commandagi/app-3d-design/ui/model/targets/opt-run";
import { getKernel } from "../src/kernel.js";

function twoBoxes() {
  const boxes = [
    { id: "a", name: "A", type: "box", center: [0, 0, 0], size: [10, 10, 10], operation: "new" },
    { id: "b", name: "B", type: "box", center: [100, 0, 0], size: [10, 10, 10], operation: "new" },
  ] as Feature[];
  return boxes.reduce((doc, f) => addFeature(doc, f), newDocument("Unmeasured"));
}

async function withWideBodiesUnmeasured<T>(work: (kernel: Awaited<ReturnType<typeof getKernel>>) => Promise<T> | T): Promise<T> {
  const kernel = await getKernel();
  const getVolume = kernel.occ.getVolume;
  kernel.occ.getVolume = function (shape) {
    const { min, max } = this.getBoundingBox(shape);
    if (max[0] - min[0] > 20) throw new Error("the kernel could not integrate this body");
    return getVolume.call(this, shape);
  };
  try {
    return await work(kernel);
  } finally {
    kernel.occ.getVolume = getVolume;
  }
}

test("a body whose volume the kernel cannot measure leaves the volume and mass unknown, not the other bodies' sum", async () => {
  await withWideBodiesUnmeasured((kernel) => {
    const wide = structuredClone(twoBoxes());
    (wide.features.a as { size: number[] }).size = [24, 10, 10];
    const m = measure(wide, kernel as never);
    assert.equal(m.volume, null, "a total missing one body is not a total");
    assert.equal(m.mass, null);
    assert.deepEqual(m.unmeasured, ["volume of a"]);
    assert.ok(Math.abs(m.bboxX! - 117) < 1e-6, "what was measured is still given");
    const ok = measure(twoBoxes(), kernel as never);
    assert.ok(Math.abs(ok.volume! - 2000) < 1e-6);
    assert.deepEqual(ok.unmeasured, []);
  });
});

test("the optimiser does not choose a design because it failed to measure", { timeout: 120_000 }, async () => {
  await withWideBodiesUnmeasured(async (kernel) => {
    // 1 g at 1 g/cm³ is B alone: a design weighed without A meets it exactly. A real one weighs more; the
    // lightest is A at its narrowest. Starting at 18 mm, the search's first step (a quarter of the range) tries 23.
    const spec = {
      params: [{ featureId: "a", field: "size.0", min: 5, max: 25 }],
      objectives: [{ id: "light", kind: "mass" as const, density: 1, target: 1, comparator: "eq" as const, weight: 1, tolerance: 0.001 }],
    };
    const start = twoBoxes();
    (start.features.a as { size: number[] }).size = [18, 10, 10];
    const result = await runOptimization(start, kernel as never, spec, 40);
    assert.ok(result.values[0]! <= 20, `chose a width of ${result.values[0]}: a body it could not weigh counted as 0 g`);
    assert.ok(Number.isFinite(result.residuals[0]!.achieved) && result.residuals[0]!.achieved > 0);
  });
});

test("the optimiser weighs a body by its engineering grade, and a body with only a look has no mass", async () => {
  // The measure panel, the density shade and the optimiser read one mass (docs/engineering.md § a material is a
  // grade): a render preset ("steel" here) once gave a density, so a body with no grade weighed 7.85 g/cm³.
  const kernel = await getKernel();
  const graded = { engineering: { material: "6061-T6" } };
  const doc = { ...twoBoxes(), bodyMeta: { a: graded, b: graded } };
  const m = measure(doc as never, kernel as never);
  assert.ok(Math.abs(m.mass! - 2 * 2.7) < 1e-6, `2 cm³ of 6061-T6 (2.70 g/cm³) weighs 5.4 g, not ${m.mass}`);
  const looks = { ...doc, bodyMeta: { a: graded, b: { material: { preset: "steel", color: "#888", metalness: 1, roughness: 0.3 } } } };
  const unknown = measure(looks as never, kernel as never);
  assert.equal(unknown.mass, null, "a body with no grade leaves the mass unknown");
  assert.ok(Math.abs(unknown.volume! - 2000) < 1e-6, "the volume is still measured");
});

test("the optimiser weighs a folder's grade: the caller's materials rows go with the request", async () => {
  // The service has no files: a grade that lives in the document's folder's materials table, not in the shipped
  // one, once left the mass unknown in the service (docs/next.md § engineering data). The rows travel with
  // `/optimize` as they do with the `check` op, and the whole HTTP path is what is tested here.
  const doc = addFeature(newDocument("A folder's grade"), {
    id: "box",
    name: "Box",
    type: "box",
    center: [0, 0, 0],
    size: [10, 20, 30],
    operation: "new",
  });
  doc.bodyMeta = { box: { engineering: { material: "prop-grade-42" } } };
  doc.optimization = {
    params: [{ featureId: "box", field: "size.0", min: 5, max: 25 }],
    objectives: [{ id: "weigh", kind: "mass" as const, target: 25.2, comparator: "eq" as const, weight: 1, tolerance: 0.001 }],
  };
  const ROW = { id: "prop-grade-42", densityGCm3: 4.2, source: "this repository's test" };
  const kernel = await getKernel();
  // Directly: the row weighs the body; the shipped table alone does not.
  const unknown = measure({ ...doc } as never, kernel as never);
  assert.equal(unknown.mass, null, "the shipped table has no row for this grade");
  const weighed = measure({ ...doc } as never, kernel as never, undefined, [ROW]);
  assert.ok(Math.abs(weighed.mass! - 25.2) < 1e-6, `6000 mm³ at 4.2 g/cm³ weighs 25.2 g, not ${weighed.mass}`);
  const tuned = await runOptimization({ ...doc } as never, kernel as never, doc.optimization!, 8, undefined, [ROW]);
  assert.ok(tuned.residuals[0]!.satisfied, "the mass objective reads the caller's row");
  // Through the service's HTTP edge: a row without id, density or source is dropped, a whole row is used.
  const { createServer } = await import("node:http");
  const { handleOptimize } = await import("../src/optimize-http.js");
  const { serializeDocument } = await import("@commandagi/3d-core/io");
  const server = createServer((req, res) => {
    void handleOptimize(req, res, async (input) => {
      let body = "";
      for await (const chunk of input) body += chunk;
      return body;
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as { port: number }).port;
    const post = async (payload: unknown) =>
      fetch(`http://127.0.0.1:${port}/optimize`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
    const withRows = await post({ docText: serializeDocument(doc), materials: [{ id: "prop-grade-42" }, ROW] });
    assert.equal(withRows.status, 200);
    const answer = (await withRows.json()) as { converged: boolean };
    assert.ok(answer.converged, "the well-formed row weighs the objective's mass");
    const withoutRows = await post({ docText: serializeDocument(doc) });
    assert.notEqual(withoutRows.status, 200, "no row anywhere leaves the mass unknown, so the solve is refused");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
