import assert from "node:assert/strict";
import { test } from "node:test";
import { newDocument, addFeature } from "@commandagi/3d-core/document";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { observeRebuild, observeBody } from "@commandagi/app-3d-design/ui/model/observe";
import { payloadKernel } from "@commandagi/app-3d-design/ui/kernel/occ/payload";
import {
  rectangularFaceChart,
  planarFaceChart,
  validatePlanarFaceCharts,
} from "@commandagi/app-3d-design/ui/model/planar-face";
import { getKernel } from "../src/kernel";

test("exact face charts survive the real kernel observation boundary; curved and drilled faces refuse", async () => {
  const kernel = await getKernel();
  let doc = addFeature(newDocument("Surface face"), {
    id: "box",
    name: "Box",
    type: "box",
    center: [0, 0, 0],
    size: [40, 30, 5],
    operation: "new",
  });
  const result = rebuild(doc, kernel);
  const thin = payloadKernel(observeRebuild(result, "surface", "surface"));
  const faces = thin.occ.getFaces(thin.bodyHandles[0]!);
  assert.equal(faces.length, 6);
  for (let i = 0; i < faces.length; i++) {
    const realChart = rectangularFaceChart(
      kernel.occ,
      kernel.occ.getFaces(result.meshes[0]!.shape)[i]!,
      `face-${i}`,
      "box",
    );
    const chart = rectangularFaceChart(thin.occ, faces[i]!, `face-${i}`, "box");
    assert.deepEqual(chart, realChart);
    assert.ok(
      Math.abs(
        (chart.rect.uMax - chart.rect.uMin) * (chart.rect.vMax - chart.rect.vMin) -
          thin.occ.faceArea(faces[i]!),
      ) < 1e-7,
    );
  }
  doc = addFeature(doc, {
    id: "hole",
    name: "Hole",
    type: "cylinder",
    center: [0, 0, -10],
    axis: [0, 0, 1],
    radius: 3,
    height: 30,
    operation: "cut",
  });
  const drilled = rebuild(doc, kernel);
  assert.deepEqual(drilled.errors, {});
  const observed = payloadKernel(observeRebuild(drilled, "drilled", "drilled"));
  const drilledFaces = observed.occ.getFaces(observed.bodyHandles[0]!);
  const curved = drilledFaces.find((face) => observed.occ.getFaceType(face) === "cylinder");
  assert.ok(curved);
  assert.throws(() => rectangularFaceChart(observed.occ, curved!, "curve"), /planar/);
  const holed = drilledFaces.find(
    (face) => observed.occ.getFaceType(face) === "plane" && observed.occ.getEdges(face).length > 4,
  );
  assert.ok(holed);
  assert.throws(() => rectangularFaceChart(observed.occ, holed!, "hole"), /no holes/);
});

test("saved face charts refuse changed source solids but survive face enumeration and atlas placement", async () => {
  const kernel = await getKernel();
  const doc = addFeature(newDocument("Mounted circuit"), {
    id: "support",
    name: "Support",
    type: "box",
    center: [0, 0, 0],
    size: [40, 30, 5],
    operation: "new",
  });
  const observation = observeRebuild(rebuild(doc, kernel), "support", "first");
  const thin = payloadKernel(observation);
  const charts = thin.occ
    .getFaces(thin.bodyHandles[0]!)
    .map((face, i) => rectangularFaceChart(thin.occ, face, `chart-${i}`, "support"));
  charts[0]!.placement = { origin: [20, 100], angle: 0.2 };
  assert.deepEqual(validatePlanarFaceCharts(observation, charts), []);
  const reordered = structuredClone(observation);
  reordered.bodies[0]!.faces.reverse();
  assert.deepEqual(validatePlanarFaceCharts(reordered, charts), []);
  const moved = structuredClone(doc);
  (moved.features.support as any).center = [3, 0, 0];
  assert.ok(
    validatePlanarFaceCharts(observeRebuild(rebuild(moved, kernel), "support", "moved"), charts)
      .length > 0,
  );
  const resized = structuredClone(doc);
  (resized.features.support as any).size = [41, 30, 5];
  assert.ok(
    validatePlanarFaceCharts(observeRebuild(rebuild(resized, kernel), "support", "resized"), charts)
      .length > 0,
  );
  const staleChart = structuredClone(charts[0]!);
  staleChart.rect.uMax += 1;
  assert.equal(validatePlanarFaceCharts(observation, [staleChart]).length, 1);
  assert.ok(validatePlanarFaceCharts(null, charts).length > 0);
  const failed = structuredClone(observation);
  failed.errors.support = "rebuild failed";
  assert.ok(validatePlanarFaceCharts(failed, charts).length > 0);
});

test("picked polygonal faces keep exact concave boundaries and holes through the observation", async () => {
  const kernel = await getKernel();
  let doc = addFeature(newDocument("Trimmed mount"), {
    id: "base",
    name: "Base",
    type: "box",
    center: [0, 0, 0],
    size: [40, 30, 5],
    operation: "new",
  });
  doc = addFeature(doc, {
    id: "hole",
    name: "Hole",
    type: "box",
    center: [0, 0, 0],
    size: [8, 6, 20],
    operation: "cut",
  });
  doc = addFeature(doc, {
    id: "notch",
    name: "Notch",
    type: "box",
    center: [18, 12, 0],
    size: [10, 10, 20],
    operation: "cut",
  });
  const result = rebuild(doc, kernel);
  assert.deepEqual(result.errors, {});
  const observation = observeRebuild(result, "trimmed", "trimmed");
  const thin = payloadKernel(observation);
  const face = thin.occ
    .getFaces(thin.bodyHandles[0]!)
    .find((face) => thin.occ.faceNormal(face)[2] > 0.99)!;
  assert.ok(face);
  const pick = planarFaceChart(thin.occ, face, "trimmed", "notch");
  assert.ok(pick.trimLoops);
  assert.equal(pick.trimLoops.length, 2);
  assert.equal(pick.trimLoops[0]!.length, 6);
  assert.equal(pick.trimLoops[1]!.length, 4);
  assert.deepEqual(
    validatePlanarFaceCharts(observation, [pick.chart], { trimmed: pick.trimLoops }),
    [],
  );
  assert.ok(
    validatePlanarFaceCharts(observation, [pick.chart]).length > 0,
    "A bounding rectangle cannot replace the trim",
  );
  const missingHole = { trimmed: [pick.trimLoops[0]!] };
  assert.ok(validatePlanarFaceCharts(observation, [pick.chart], missingHole).length > 0);
  const alteredHole = structuredClone(pick.trimLoops);
  alteredHole[1]![0]![0] += 1;
  assert.ok(
    validatePlanarFaceCharts(observation, [pick.chart], { trimmed: alteredHole }).length > 0,
  );
});

test("circular holes and rounded planar boundaries retain exact arcs across the host boundary", async () => {
  const { occ } = await getKernel();
  const box = occ.makeBox([0, 0, 0], [40, 30, 5]);
  const upright = occ.getEdges(box).filter((edge) => Math.abs(occ.edgeLength(edge) - 5) < 1e-7);
  const uniqueUpright = upright.filter(
    (edge, i) =>
      upright.findIndex((other) =>
        occ.edgeMidpoint(other).every((x, j) => Math.abs(x - occ.edgeMidpoint(edge)[j]!) < 1e-7),
      ) === i,
  );
  assert.equal(uniqueUpright.length, 4);
  const rounded = occ.fillet(box, uniqueUpright, 3);
  const body = observeBody(occ, "rounded", rounded, ["rounded"]);
  const observation = {
    documentId: "rounded",
    digest: "round",
    bodies: [body],
    errors: {},
    rebuildMs: 0,
  };
  const thin = payloadKernel(observation);
  const face = thin.occ
    .getFaces(thin.bodyHandles[0]!)
    .find((face) => thin.occ.faceNormal(face)[2] > 0.99)!;
  const pick = planarFaceChart(thin.occ, face, "top", "rounded");
  const arcs = pick.curvedTrim.loops.flat().filter((edge) => edge.kind === "arc");
  assert.equal(arcs.length, 4);
  assert.ok(
    arcs.every(
      (arc) =>
        Math.abs(arc.radius - 3) < 1e-7 && Math.abs(Math.abs(arc.sweep) - Math.PI / 2) < 1e-7,
    ),
  );
  assert.equal(pick.trimLoops, undefined);
  assert.deepEqual(
    validatePlanarFaceCharts(observation, [pick.chart], {}, { top: pick.curvedTrim }),
    [],
  );
  const altered = structuredClone(pick.curvedTrim);
  const arc = altered.loops.flat().find((edge) => edge.kind === "arc")!;
  arc.radius += 0.1;
  assert.ok(validatePlanarFaceCharts(observation, [pick.chart], {}, { top: altered }).length > 0);
  const lowDetail = structuredClone(observation);
  for (const edge of lowDetail.bodies[0]!.edges) edge.polyline = [];
  const sparse = payloadKernel(lowDetail);
  const sparseFace = sparse.occ
    .getFaces(sparse.bodyHandles[0]!)
    .find((face) => sparse.occ.faceNormal(face)[2] > 0.99)!;
  assert.deepEqual(planarFaceChart(sparse.occ, sparseFace, "top", "rounded"), pick);

  let doc = addFeature(newDocument("Ring"), {
    id: "disc",
    name: "Disc",
    type: "cylinder",
    center: [0, 0, 0],
    axis: [0, 0, 1],
    radius: 12,
    height: 5,
    operation: "new",
  });
  doc = addFeature(doc, {
    id: "hole",
    name: "Hole",
    type: "cylinder",
    center: [0, 0, -10],
    axis: [0, 0, 1],
    radius: 4,
    height: 30,
    operation: "cut",
  });
  const kernel = await getKernel();
  const ringObs = observeRebuild(rebuild(doc, kernel), "ring", "ring");
  const ring = payloadKernel(ringObs);
  const ringFace = ring.occ
    .getFaces(ring.bodyHandles[0]!)
    .find((face) => ring.occ.faceNormal(face)[2] > 0.99 && ring.occ.getFaceType(face) === "plane")!;
  const ringPick = planarFaceChart(ring.occ, ringFace, "ring", "hole");
  assert.equal(ringPick.curvedTrim.loops.length, 2);
  assert.equal(ringPick.curvedTrim.loops[0]!.length, 1);
  assert.deepEqual(
    validatePlanarFaceCharts(ringObs, [ringPick.chart], {}, { ring: ringPick.curvedTrim }),
    [],
  );
  const majorDoc = addFeature(
    addFeature(newDocument("Major arc"), {
      id: "disc",
      name: "Disc",
      type: "cylinder",
      center: [0, 0, 0],
      axis: [0, 0, 1],
      radius: 12,
      height: 5,
      operation: "new",
    }),
    {
      id: "trim",
      name: "Trim",
      type: "box",
      center: [11, 0, 2.5],
      size: [8, 40, 20],
      operation: "cut",
    },
  );
  const majorObs = observeRebuild(rebuild(majorDoc, kernel), "major", "major");
  const major = payloadKernel(majorObs);
  const majorFace = major.occ
    .getFaces(major.bodyHandles[0]!)
    .find(
      (face) => major.occ.faceNormal(face)[2] > 0.99 && major.occ.getFaceType(face) === "plane",
    )!;
  const majorPick = planarFaceChart(major.occ, majorFace, "major", "trim");
  const majorArc = majorPick.curvedTrim.loops
    .flat()
    .find((edge) => edge.kind === "arc" && Math.abs(edge.sweep) > Math.PI);
  assert.ok(
    majorArc,
    "The trim must preserve the long circular arc rather than its short complement",
  );
  assert.deepEqual(
    validatePlanarFaceCharts(majorObs, [majorPick.chart], {}, { major: majorPick.curvedTrim }),
    [],
  );
  const circles = ringPick.curvedTrim.loops.flat();
  assert.ok(
    circles.every(
      (edge) => edge.kind === "arc" && Math.abs(Math.abs(edge.sweep) - 2 * Math.PI) < 1e-7,
    ),
  );
  assert.ok(
    validatePlanarFaceCharts(
      ringObs,
      [ringPick.chart],
      {},
      { ring: { loops: [ringPick.curvedTrim.loops[0]!] } },
    ).length > 0,
  );
});
