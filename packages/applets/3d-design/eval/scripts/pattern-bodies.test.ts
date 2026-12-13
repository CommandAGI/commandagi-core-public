// A transform or a pattern of a feature that made a body of its own acts on that body: a transform moves it, and a
// pattern's copies join it. Until 2026-11-03 both fused into the document's first body (`bodies[0]`): a part of three
// boxes, each moved, came back as one body holding all three moved copies beside the three unmoved boxes, and a
// patterned tooth joined the rail made before it (bunker's gantry, design/README.md, platform gap 2).
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCodeHeadless } from "@commandagi/code-headless";
import { tessellateAt } from "../src/kernel-ops.js";

const graphOf = async (name: string, source: string) => JSON.stringify((await runCodeHeadless({ path: name, source, inputs: {} })).graph);

/** Each body's id and its bounds, rounded to the millimetre. */
async function bounds(docText: string): Promise<Record<string, { min: number[]; max: number[] }>> {
  const out: Record<string, { min: number[]; max: number[] }> = {};
  for (const b of await tessellateAt({ docText, deflection: 0.5 })) {
    const bytes = Buffer.from(b.mesh.positions as unknown as string, "base64");
    const p = new Float32Array(Uint8Array.from(bytes).buffer);
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) (min[k] = Math.min(min[k]!, p[i + k]!)), (max[k] = Math.max(max[k]!, p[i + k]!));
    out[b.id] = { min: min.map(Math.round), max: max.map(Math.round) };
  }
  return out;
}

test("a transform moves the body its seed made, and each moved body keeps its own id", { timeout: 300_000 }, async () => {
  const docText = await graphOf(
    "Three.3d.tsx",
    `export default () => (
  <part name="Three">
    <box id="a" center={[0, 0, 0]} size={[10, 10, 10]} operation="new" />
    <transform id="a_moved" seedFeature="a" translate={[100, 0, 0]} />
    <box id="b" center={[0, 50, 0]} size={[10, 10, 10]} operation="new" />
    <transform id="b_moved" seedFeature="b" translate={[0, 0, 100]} />
    <box id="c" center={[0, 100, 0]} size={[10, 10, 10]} operation="new" />
    <transform id="c_moved" seedFeature="c" translate={[-100, 0, 0]} />
  </part>
);`,
  );
  assert.deepEqual(await bounds(docText), {
    a: { min: [95, -5, -5], max: [105, 5, 5] },
    b: { min: [-5, 45, 95], max: [5, 55, 105] },
    c: { min: [-105, 95, -5], max: [-95, 105, 5] },
  });
});

test("a pattern of a feature that made its own body joins its copies to that body, not to the first body", { timeout: 300_000 }, async () => {
  const docText = await graphOf(
    "Rack.3d.tsx",
    `export default () => (
  <part name="Rack">
    <box id="rail" center={[0, -100, 0]} size={[200, 10, 10]} operation="new" />
    <box id="tooth" center={[-90, -90, 0]} size={[4, 10, 10]} operation="new" />
    <linearPattern id="teeth" seedFeature="tooth" direction={[1, 0, 0]} spacing={20} count={5} />
  </part>
);`,
  );
  assert.deepEqual(await bounds(docText), {
    rail: { min: [-100, -105, -5], max: [100, -95, 5] },
    tooth: { min: [-92, -95, -5], max: [-8, -85, 5] },
  });
});
