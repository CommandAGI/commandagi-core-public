// THE OPEN'S FIRST FEATURE, DRAWN AT ONCE (src/ui/model/open-preview.ts): before a document's first build, the page
// meshes its first solid itself (a box, a cylinder, a cone, a sphere, an extrude of a sketch the page solved), and the
// draft holds it. Here each preview is held to the kernel's own build of that solid: the same body id (the build's first
// body replaces it), the same box to 0.05 mm, the same volume to 1 %. Real kernels; nothing mocked.
//
//   cd packages/applets/3d-design/eval && npx tsx --test scripts/open-preview.test.ts
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { runCodeSource } from "@commandagi/document/code/runner";
import { serializeDocument } from "@commandagi/3d-core/io";
import type { BodyObservation } from "@commandagi/3d-core/observation";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { openPreview } from "@commandagi/app-3d-design/ui/model/open-preview";
import { rebuildBeforeServer } from "@commandagi/app-3d-design/ui/model/rebuild-thin";
import { warmUpDocument } from "../../../../appkit/workbench/page-kernel.js";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";
import { bracket40 } from "./bracket40.js";

const docOf = (source: string) => documentOfGraph(runCodeSource({ path: "Open.3d.tsx", source, inputs: {} }).graph);
const part = (lines: string[]) => `export default () => (\n  <part name="open">\n${lines.map((l) => `    ${l}`).join("\n")}\n  </part>\n);\n`;
const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });

/** `doc` with only what its first solid reads: the planes, its sketch, and the features before it. */
function upToFirst(doc: ThreeDDocument, first: string): ThreeDDocument {
  const keep = Object.entries(doc.features).filter(([id, f]) => id === first || f.type === "sketch");
  return { ...doc, features: Object.fromEntries(keep) as ThreeDDocument["features"] };
}

const cases: [string, () => ThreeDDocument][] = [
  ["a box (the bracket's plate)", () => docOf(bracket40(1))],
  ["a cylinder", () => docOf(part([`<cylinder id="c" center={[5, -3, 2]} axis={[0, 1, 0]} radius={7} height={12} operation="new" />`, `<box id="b" center={[0, 0, 0]} size={[4, 4, 4]} operation="cut" />`]))],
  ["a cone", () => docOf(part([`<cone id="k" center={[0, 0, 0]} axis={[0, 0, 1]} radius1={8} radius2={3} height={10} operation="new" />`]))],
  ["an extrude of a sketch the page solved (the warm-up's L)", () => documentOfGraph(JSON.parse(warmUpDocument(3, 1)))],
];

test("each open's first solid is drawn before its build as the kernel builds it", { timeout: 300000 }, async () => {
  const gcs = await createNodePlaneGcs();
  const engine = createEngine({ occt: await loadOcct(), gcs, build: "test" });
  for (const [name, make] of cases) {
    const doc = make();
    const draft = rebuildBeforeServer(doc, gcs as never);
    const preview = openPreview(doc, draft.sketches);
    assert.ok(preview, `${name}: a preview`);
    const text = serializeDocument(upToFirst(doc, preview.body.id));
    const a = await engine.handle("/v1/observe", { inputs: { doc: docFile(text) }, params: { digest: "d" } });
    assert.equal(a.status, 200, JSON.stringify(a.body).slice(0, 300));
    const built = ((a.body as { result: { observation: { bodies: BodyObservation[] } } }).result.observation.bodies)[0]!;
    assert.equal(preview.body.id, built.id, `${name}: the build's first body has the preview's id`);
    for (const k of ["min", "max"] as const)
      for (let i = 0; i < 3; i++) assert.ok(Math.abs(preview.body.bounds[k][i]! - built.bounds[k][i]!) < 0.05, `${name}: ${k}[${i}] ${preview.body.bounds[k][i]} against ${built.bounds[k][i]}`);
    assert.ok(Math.abs(preview.body.mass.volume / built.mass.volume - 1) < 0.01, `${name}: volume ${preview.body.mass.volume} against ${built.mass.volume}`);
  }
});

test("a document whose first solid the page cannot mesh opens as before: no preview", () => {
  const doc = docOf(part([`<box id="b" center={[0, 0, 0]} size={[4, 4, 4]} operation="new" />`]));
  const revolved = { ...doc, features: { r: { id: "r", type: "revolve", name: "r", operation: "new" }, ...doc.features } } as unknown as ThreeDDocument;
  assert.equal(openPreview(revolved, new Map()), null);
});
