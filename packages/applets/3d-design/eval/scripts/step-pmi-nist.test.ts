// NIST MBE PMI test models through CommandAGI and back (docs/engineering.md § PMI in STEP): each file placed by a
// `.3d.tsx` whose annotation elements are its semantic PMI, the code read back by the SDK, the document rebuilt by the
// service's kernel and exported as STEP, and the export's PMI graph held to the file's (packages/domain/3d-core/
// step-pmi-graph.ts). The fixtures are public domain (packages/domain/3d-core/fixtures/step-pmi/nist/README.md); all 16
// files of the NIST archive run with `node --import tsx step-pmi-roundtrip.ts <folder>`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { roundTrip } from "./step-pmi-roundtrip.js";

const nist = (name: string) => readFileSync(fileURLToPath(new URL(`../../../../domain/3d-core/fixtures/step-pmi/nist/${name}`, import.meta.url)), "utf8");

for (const file of ["nist_ctc_01_asme1_ap242-e1.stp", "nist_ctc_03_asme1_ap242-e2.stp", "nist_ctc_05_asme1_ap242-e1.stp"])
  test(`${file}: its semantic PMI goes into the .3d.tsx as elements and comes back out of the kernel's STEP whole`, { timeout: 300_000 }, async () => {
    const r = await roundTrip(file, nist(file));
    assert.deepEqual(r.unread, []);
    assert.deepEqual(r.unplaced, []);
    assert.deepEqual({ onlyBefore: r.onlyBefore, onlyAfter: r.onlyAfter }, { onlyBefore: [], onlyAfter: [] });
    // The code places the file and declares each annotation as its element: no slot.
    assert.match(r.code, new RegExp(`<externalPart[^>]*fileName="${file.replace(/\./g, "\\.")}"`));
    assert.match(r.code, /<featureControlFrame\s/);
    assert.match(r.code, /<datumFeature\s/);
    assert.doesNotMatch(r.code, /name="annotations"/);
    // The kernel wrote the export (its geometry is the kernel's, not the file's text), with AP242's schema.
    assert.match(r.step, /Open CASCADE/);
    assert.match(r.step, /FILE_SCHEMA\(\('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF/);
  });
