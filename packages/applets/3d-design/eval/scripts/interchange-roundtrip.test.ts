// STEP and IGES out and back in, over the seed corpus: every `.3d.tsx` in working/ that builds solids with no failed
// feature. Each body is written alone in each format and read back by the same kernel; it must come back as the same
// number of solids with the same number of faces and the same volume, within 1e-6 relative. A document whose solids
// need a code part this process does not run builds no body and is not counted.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { getKernel } from "../src/kernel.js";
import { readThreeD } from "./read-code.js";

const repo = fileURLToPath(new URL("../../../../../", import.meta.url));

function corpus(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (name !== "assets" && !name.endsWith(".assets") && name !== "node_modules") walk(path);
      } else if (name.endsWith(".3d.tsx")) out.push(path);
    }
  };
  // The shipped trees and the folders of CommandAGI's Drives this repository tracks (.gitignore).
  for (const top of ["working/home+user-commandagi+global", "working/home+user-commandagi+examples", "working/home+org-commandagi+hardware", "working/home+user-commandagi+templates", "working/home+org-commandagi+Demos"]) walk(join(repo, top));
  return out.sort();
}

test("every seed body comes back from STEP and from IGES with its solids, faces and volume", { timeout: 600_000 }, async () => {
  const kernel = await getKernel();
  const { occ } = kernel;
  const shape = (s: number) => ({ solids: occ.getSolids(s).length, faces: occ.getFaces(s).length, volume: occ.getVolume(s) });
  let documents = 0;
  let bodies = 0;
  const worst: Record<string, number> = { STEP: 0, IGES: 0 };
  for (const path of corpus()) {
    const name = relative(repo, path);
    let result;
    try {
      result = rebuild(await readThreeD(path), kernel as never);
    } catch {
      continue;
    }
    if (!result.bodies.length || Object.keys(result.errors ?? {}).length) continue;
    documents++;
    occ.withTemporaryShapes(() => {
      for (const body of result.bodies as { id: string; shape: number }[]) {
        const want = shape(body.shape);
        for (const [format, write, read] of [
          ["STEP", () => occ.exportShapeToSTEP(body.shape), (t: string) => occ.importSTEP(t)],
          ["IGES", () => occ.exportIGES([body.shape]), (t: string) => occ.importIGES(t)],
        ] as const) {
          const text = write();
          assert.ok(text, `${name} ${body.id}: ${format} wrote nothing`);
          const back = read(text!);
          assert.equal(back.length, 1, `${name} ${body.id}: ${format} read back ${back.length} shapes`);
          const got = shape(back[0]!);
          const at = `${name} ${body.id} through ${format}`;
          worst[format] = Math.max(worst[format]!, Math.abs(got.volume - want.volume) / Math.abs(want.volume));
          assert.equal(got.solids, want.solids, `${at}: solids`);
          assert.equal(got.faces, want.faces, `${at}: faces`);
          assert.ok(Math.abs(got.volume - want.volume) <= 1e-6 * Math.abs(want.volume), `${at}: volume ${got.volume} against ${want.volume}`);
        }
        bodies++;
      }
    });
  }
  console.log(`${documents} documents, ${bodies} bodies, each through STEP and IGES; the largest volume change: STEP ${worst.STEP!.toExponential(1)}, IGES ${worst.IGES!.toExponential(1)}`);
  assert.ok(documents >= 15, `only ${documents} seed documents built solids`);
});
