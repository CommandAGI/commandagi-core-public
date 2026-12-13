import assert from "node:assert/strict";
import { test } from "node:test";
import { newDocument, addFeature } from "@commandagi/3d-core/document";
import {
  captureSceneMeshTarget,
  solveSceneConstraints,
} from "@commandagi/3d-core/scene-constraints";
import { serializeDocument } from "@commandagi/3d-core/io";
import { createSceneSolveTask } from "./sceneSolveTask";
function source() {
  let d = addFeature(newDocument("draft"), {
    id: "m",
    name: "M",
    type: "meshBody",
    positions: [0, 0, 0, 10, 0, 0, 0, 10, 0],
    indices: [0, 1, 2],
  });
  d.sceneConstraints = {
    version: 1,
    variables: [{ featureId: "m", field: "positions.3", min: 1, max: 20 }],
    constraints: [
      {
        id: "d",
        kind: "distance",
        a: captureSceneMeshTarget(d, "m", [0]),
        b: captureSceneMeshTarget(d, "m", [1]),
        value: 4,
        tolerance: 0.001,
      },
    ],
  };
  return d;
}
test("late old solve cannot overwrite a new document and cancellation reaches host", async () => {
  const d = source();
  let current = d,
    commits = 0;
  let done!: (v: any) => void;
  let signal: AbortSignal | undefined;
  const task = createSceneSolveTask();
  const promise = task.run(
    d,
    (_text, s) => {
      signal = s;
      return new Promise((r) => (done = r));
    },
    () => current,
    () => {
      commits++;
    },
  );
  current = { ...d, name: "newer draft" };
  task.cancel();
  const solved = solveSceneConstraints(d);
  done({
    docText: serializeDocument(solved.doc),
    sceneStatus: solved.status,
    residuals: solved.residuals,
    evaluations: solved.evaluations,
  });
  assert.equal(await promise, null);
  assert.equal(commits, 0);
  assert.equal(signal?.aborted, true);
});
test("only an actually satisfied unchanged draft is committed once; refused or false success preserves source", async () => {
  const d = source(),
    task = createSceneSolveTask();
  let current = d,
    commits = 0;
  const apply = (v: typeof d) => {
    current = v;
    commits++;
  };
  const refused = {
    docText: serializeDocument(d),
    sceneStatus: "refused" as const,
    residuals: [],
    evaluations: 0,
  };
  assert.equal(
    (
      await task.run(
        d,
        async () => refused,
        () => current,
        apply,
      )
    )?.sceneStatus,
    "refused",
  );
  assert.equal(commits, 0);
  await assert.rejects(
    task.run(
      d,
      async () => ({ ...refused, sceneStatus: "satisfied" }),
      () => current,
      apply,
    ),
    /satisf/,
  );
  assert.equal(commits, 0);
  const solved = solveSceneConstraints(d);
  await task.run(
    d,
    async () => ({
      docText: serializeDocument(solved.doc),
      sceneStatus: "satisfied",
      residuals: solved.residuals,
      evaluations: solved.evaluations,
    }),
    () => current,
    apply,
  );
  assert.equal(commits, 1);
  assert.notEqual(current, d);
});

test("a satisfied response cannot overwrite unrelated metadata, geometry or topology", async () => {
  const d = source(),
    task = createSceneSolveTask();
  let commits = 0;
  const solved = solveSceneConstraints(d);
  for (const mutate of [
    (v: typeof d) => {
      v.name = "unrelated replacement";
    },
    (v: typeof d) => {
      v.planes.plane_xy!.origin[2] = 99;
    },
  ]) {
    const changed = structuredClone(solved.doc);
    mutate(changed);
    await assert.rejects(
      task.run(
        d,
        async () => ({
          docText: serializeDocument(changed),
          sceneStatus: "satisfied",
          residuals: solved.residuals,
          evaluations: solved.evaluations,
        }),
        () => d,
        () => {
          commits++;
        },
      ),
      /outside declared variables/,
    );
  }
  assert.equal(commits, 0);
});
