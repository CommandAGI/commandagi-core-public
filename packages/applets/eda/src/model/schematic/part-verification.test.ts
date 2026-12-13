// A PART'S "VERIFIED" FIELDS, SET FROM THE INSPECTOR, WRITTEN BACK INTO THE .sch.tsx (browser_eda_part_verify sets them
// through the same function): the file gains `pinoutVerified="…"` on the part and nothing else changes; a value off the
// grammar is refused and writes nothing; an empty value removes the attribute.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/model/schematic/part-verification.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { resolveIdealSymbols } from "./authoring";
import { writeBackSheet } from "./code-source";
import { setPartVerified, verifiedText } from "./part-verification";

const DIVIDER = readFileSync(new URL("../../../../../../working/home+user-commandagi+examples/eda/code/Divider.sch.tsx", import.meta.url), "utf8");
const run = (text: string): OpGraph => resolveIdealSymbols(runCodeSource({ path: "Divider.sch.tsx", source: text, inputs: {} }).graph);
const written = (text: string, edit: (g: OpGraph) => OpGraph) => {
  const before = run(text);
  const r = writeBackSheet(text, before, edit(before), "Divider");
  if (r.kind !== "ok") assert.fail(r.reason);
  return r.text;
};
const DATASHEET = "datasheet https://example.com/r.pdf p. 4, 2026-10-30";

test("pinoutVerified set in the inspector is written into the part's code and read back", () => {
  const text = written(DIVIDER, (g) => setPartVerified(g, "R2", "pinoutVerified", DATASHEET));
  assert.match(text, /pinoutVerified="datasheet https:\/\/example\.com\/r\.pdf p\. 4, 2026-10-30"/);
  assert.equal(text.split("pinoutVerified").length, 2, "one part carries it");
  const again = run(text);
  assert.equal(verifiedText(again, "R2", "pinoutVerified"), DATASHEET);
  assert.equal(verifiedText(again, "R1", "pinoutVerified"), "", "another part is unchanged");
  assert.equal(text.replace(/\s+pinoutVerified="[^"]*"/, ""), DIVIDER.replace(/\s+pinoutVerified="[^"]*"/, ""), "nothing else in the file moved");
});

test("footprintVerified is written the same way, and an empty value removes it", () => {
  const set = written(DIVIDER, (g) => setPartVerified(g, "R1", "footprintVerified", "measured 2026-10-30, calipers"));
  assert.match(set, /footprintVerified="measured 2026-10-30, calipers"/);
  const cleared = written(set, (g) => setPartVerified(g, "R1", "footprintVerified", ""));
  assert.equal(cleared, DIVIDER);
});

test("a value off the grammar is refused with a sentence and writes nothing", () => {
  assert.throws(() => setPartVerified(run(DIVIDER), "R2", "pinoutVerified", "looks right"), /not a way a pinout is known/);
});
