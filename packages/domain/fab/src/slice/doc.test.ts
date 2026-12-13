import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  DEFAULT_PROFILE,
  emptySliceDoc,
  isRecordableDesign,
  isSliceableMesh,
  parseSliceDoc,
  stemOf,
} from "./doc";

test("a fresh setup states a profile and NO overrides", () => {
  const doc = emptySliceDoc();
  assert.equal(doc.profile, DEFAULT_PROFILE);
  // Empty, not pre-filled: every seeded value would become an override that pins the document to
  // today's machine bundle and ignores the one it is updated with tomorrow.
  assert.deepEqual(doc.params, {});
  assert.equal(doc.source, null);
  assert.equal(doc.design, null);
  assert.equal(doc.machine, null);
  assert.equal(doc.spool.materialId, "pla");
  assert.equal(doc.spool.diameterMm, 1.75);
});

test("a setup reads back from the JSON its code declares", () => {
  const doc = emptySliceDoc();
  doc.source = { fileId: "f1", name: "bracket.stl" };
  doc.design = { fileId: "f2", name: "bracket.3d.tsx" };
  doc.params = { layerHeightMm: 0.16, infillPct: 30, supports: true, bedTempC: 0 };
  doc.machine = { unit: "local://h/home/shop/worlds/shop/world.tsx#printer-1", channel: "gcode", name: "printer 1" };
  assert.deepEqual(parseSliceDoc(JSON.stringify(doc)), doc);
});

test("a boolean-false and a zero override survive the round trip", () => {
  const doc = emptySliceDoc();
  doc.params = { supports: false, brim: false, bedTempC: 0 };
  const back = parseSliceDoc(JSON.stringify(doc));
  assert.equal(back.params.supports, false);
  assert.equal(back.params.brim, false);
  assert.equal(back.params.bedTempC, 0);
});

test("an unreadable setup THROWS — it never opens as an empty one", () => {
  // Opening a damaged file as a blank document is how somebody's tuned parameters get saved over.
  assert.throws(() => parseSliceDoc("not json at all"));
  assert.throws(() => parseSliceDoc("[]"));
  assert.throws(() => parseSliceDoc(JSON.stringify({})));
  assert.throws(() => parseSliceDoc(JSON.stringify({ profile: "p", source: { fileId: "x" } })));
  assert.throws(() => parseSliceDoc(JSON.stringify({ profile: "p", machine: { embodimentId: "e", threadId: "t", name: "n" } })));
  assert.throws(() => parseSliceDoc(JSON.stringify({ profile: "p", params: { layerHeightMm: "thin" } })));
});

test("the two file roles accept exactly what their routes accept", () => {
  // /fab/slice reads raw STL bytes.
  assert.equal(isSliceableMesh("bracket.stl"), true);
  assert.equal(isSliceableMesh("BRACKET.STL"), true);
  assert.equal(isSliceableMesh("bracket.obj"), false);
  assert.equal(isSliceableMesh("bracket.3d.tsx"), false);

  // A run is an overlay on a DESIGN — deployments/platform/cloudflare/api-worker/src/data/fab-run.ts pins a .3d.tsx and nothing else.
  assert.equal(isRecordableDesign("bracket.3d.tsx"), true);
  assert.equal(isRecordableDesign("bracket.stl"), false);
  assert.equal(isRecordableDesign("bracket.gcode"), false);
});

test("the stem is what an exported toolpath is named after", () => {
  assert.equal(stemOf("bracket.slice.tsx"), "bracket");
  assert.equal(stemOf("bracket.3d.tsx"), "bracket");
  assert.equal(stemOf("bracket.stl"), "bracket");
  assert.equal(stemOf("bracket"), "bracket");
  assert.equal(stemOf(".hidden"), ".hidden");
});
