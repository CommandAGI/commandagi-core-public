// A ROD'S STRANDS FILE REACHES THE SERVICE (docs/formats.md § a 3D document's rods): a `<rod file>` (a head of hair as an
// OBJ's polylines) is read from the document's folder into the request's parts, and the service's own rebuild places the
// rod from it, its roots held on the body that grows them. Before, only the page read the file, and a headless run (a
// study, the eval service) had no hair: "its strands are in hair.obj, which is not read yet".
//
// Run:  cd packages/applets/3d-design/eval && node --import tsx --test scripts/rod-file.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { placedRequest } from "@commandagi/app-3d-design/ui/model/placed-parts";
import { rebuildDocument } from "../src/rebuilds.js";

const OBJ = "v 0 0 10\nv 0 0 20\nv 0 2 29\nv 5 0 10\nv 5 0 20\nv 5 2 29\nl 1 2 3\nl 4 5 6\n";

test("a <rod file> is sent with the request and the service places its strands, each root on its body", async () => {
  let doc = newDocument("Head");
  doc = addFeature(doc, { id: "scalp", name: "Scalp", type: "box", center: [0, 0, 5], size: [20, 20, 10], operation: "new" } as never);
  doc = addFeature(doc, { id: "hair", name: "Hair", type: "rod", file: "models/hair.obj", section: { d: 0.07 }, from: { body: "scalp", hold: "solder" } } as never);
  const reads: string[] = [];
  const { docText, parts } = await placedRequest(doc, {
    read: async (path) => (reads.push(path), new TextEncoder().encode(OBJ)),
    open: async () => {
      throw new Error("no 3D document is placed here");
    },
  });
  assert.deepEqual(reads, ["models/hair.obj"], "the strands file is read from the document's folder");
  assert.deepEqual(Object.values(parts ?? {}), [{ format: "strands", data: OBJ }]);
  const { result } = await rebuildDocument(docText, parts);
  assert.equal(result.errors.hair, undefined, `the rod is placed: ${result.errors.hair}`);
  const rod = result.rods.find((r) => r.featureId === "hair")!;
  assert.deepEqual(rod.strands, [[[0, 0, 10], [0, 0, 20], [0, 2, 29]], [[5, 0, 10], [5, 0, 20], [5, 2, 29]]]);
  // Held on the box's body, whatever the kernel names it: the body the feature `scalp` made.
  const scalp = result.bodies.find((b) => b.featureIds.includes("scalp"))!;
  assert.equal(rod.from?.body, scalp.id);
});
