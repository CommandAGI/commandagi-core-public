// The service's `observe` of 3D documents on disk, as a reference another place's answer is compared with
// (tests/workbench/browser_page_kernel.mjs: the page's kernel in Chrome).
//
//   tsx scripts/observe-reference.ts <file.3d.tsx>…   → JSON [{ path, docText, fingerprint }] on stdout
//
// fingerprint: each body's volume as the hex of its float64 bytes, its face and edge counts, and the sha256 of the
// meshes' JSON.
import { createHash } from "node:crypto";
import { serializeDocument } from "@commandagi/3d-core/io";
import { observeThreeD } from "../src/observe.js";
import { readThreeD } from "./read-code.js";

const files = process.argv.slice(2);
if (!files.length) {
  console.error("usage: tsx scripts/observe-reference.ts <file.3d.tsx>…");
  process.exit(2);
}
const out = [];
for (const path of files) {
  const docText = serializeDocument(await readThreeD(path));
  const r = await observeThreeD(docText, "");
  out.push({
    path,
    docText,
    fingerprint: {
      volumes: r.observation.bodies.map((b) => Buffer.from(new Float64Array([b.mass.volume]).buffer).toString("hex")),
      faces: r.observation.bodies.map((b) => b.faces.length),
      edges: r.observation.bodies.map((b) => b.edges.length),
      meshes: createHash("sha256").update(JSON.stringify(r.meshes)).digest("hex"),
    },
  });
}
process.stdout.write(JSON.stringify(out));
process.exit(0);
