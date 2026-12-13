/** Rebuild every tracked public mechanical standard part with the exact headless editor kernel. */
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { evalThreeD } from "../src/eval.js";
import { serializeDocument } from "@commandagi/3d-core/io";
import { readThreeD } from "./read-code.js";

const root = join(import.meta.dirname, "../../../../../assets");

function walk(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? walk(path) : path.endsWith(".3d.tsx") ? [path] : [];
    });
}

// An optional path substring, so one family can be re-checked in seconds instead of rebuilding all
// 233 parts: `npx tsx scripts/validate-standard-parts.ts springs`. The geometry each part is HELD to
// lives in `scripts/checks/check-fixture-geometry.mjs`, which already rebuilds every shipped `.3d.tsx`; this
// file is the catalogue's own "does it still build" smoke test.
const only = process.argv[2];
const files = readdirSync(root)
  .filter((name) => name.startsWith("mechanical-"))
  .flatMap((name) => walk(join(root, name)))
  .filter((f) => !only || f.includes(only));
const failures: Array<{
  file: string;
  bodies?: number;
  triangles?: number;
  errors?: Record<string, string>;
  error?: string;
}> = [];

for (const [index, file] of files.entries()) {
  try {
    // The service takes the document's graph: the code runs here, as the editor runs it.
    const result = await evalThreeD(serializeDocument(await readThreeD(file)));
    if (result.bodies < 1 || result.meshTris < 1 || Object.keys(result.errors).length > 0) {
      failures.push({
        file,
        bodies: result.bodies,
        triangles: result.meshTris,
        errors: result.errors,
      });
    }
  } catch (error) {
    failures.push({ file, error: error instanceof Error ? error.message : String(error) });
  }
  if ((index + 1) % 25 === 0) console.log(`validated ${index + 1}/${files.length}`);
}

if (failures.length > 0) {
  console.error(JSON.stringify({ files: files.length, failures }, null, 2));
  process.exit(1);
}
console.log(`validated ${files.length} mechanical standard parts with no rebuild errors`);
