// ASSEMBLY-HOUSE RULES (docs/eda-board-rules.md § assembly-house rules): with the JLCPCB set, a board's picked parts are
// all in its basic library, none is smaller than 0603, and a part outside the rules is refused with its reason.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/model/assembly-rules.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCodeSource } from "@commandagi/document/code/runner";
import { ASSEMBLY_HOUSES, assemblyRules, assemblyHouseOk, pickableParts, chipSizeOf, partRefusals, boardRefusals } from "@commandagi/world/assembly-house.js";
import { SETTINGS } from "@commandagi/world/settings.js";
import { assemblyParts, guardedByAssembly } from "./assembly-rules";
import { readParts, setPartField } from "./circuit";
import { assignFootprint } from "./schematic/board-authoring";

const SCH = `export default () => (
  <group name="Parts">
    <resistor name="R1" resistance="20k" schX={114.3} schY={88.9} />
    <resistor name="R2" resistance="1.5k" schX={139.7} schY={88.9} />
    <trace from=".R1 > .pin2" to=".R2 > .pin1" />
  </group>
);
`;
const graph = () => runCodeSource({ path: "Parts.sch.tsx", source: SCH, inputs: {} }).graph;
const rules = assemblyRules({ house: "JLCPCB" })!;

test("the JLCPCB set is a real, dated, pinned list, and a setting value", () => {
  const s = ASSEMBLY_HOUSES.JLCPCB!.source as Record<string, string>;
  assert.match(s.retrieved!, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(s.revision!, /^[0-9a-f]{40}$/);
  assert.match(s.url!, /^https:\/\//);
  assert.ok(ASSEMBLY_HOUSES.JLCPCB!.basic.size > 300);
  assert.deepEqual([rules.basicOnly, rules.minPackage, rules.handSolder], [true, "0603", false]);
  assert.equal(SETTINGS["eda.assemblyHouse"]!.default, null);
  assert.equal(assemblyHouseOk({ house: "Nowhere" }), false);
  assert.equal(assemblyHouseOk({ basicOnly: true }), false, "a basic library needs a house that has one");
});

test("a part outside the rules is refused with its reason; a basic 0603 part is accepted", () => {
  let g = graph();
  assert.throws(() => guardedByAssembly(g, rules, "R1", (h) => setPartField(h, "R1", "LCSC Part", "C2040")), /C2040 is not in JLCPCB's basic library/);
  g = guardedByAssembly(g, rules, "R1", (h) => setPartField(h, "R1", "LCSC Part", "C4184"));
  assert.equal(boardRefusals(rules, assemblyParts(g)).some((f) => f.ref === "R1"), false);
  // R2 states no number yet: the board check names it.
  assert.match(boardRefusals(rules, assemblyParts(g)).find((f) => f.ref === "R2")!.reasons[0]!, /no LCSC part number/);
  // No rules: nothing is refused.
  assert.doesNotThrow(() => guardedByAssembly(g, null, "R1", (h) => setPartField(h, "R1", "LCSC Part", "C2040")));
});

test("no package under 0603: the picker offers none, a 0402 part is refused, hand-solder refuses hidden joints", () => {
  const offered = pickableParts(rules)!;
  assert.ok(offered.length > 200);
  for (const p of offered) assert.ok(!["01005", "0201", "0402"].includes(chipSizeOf(p.package) ?? ""), `${p.lcsc} ${p.package}`);
  const small = ASSEMBLY_HOUSES.JLCPCB!.basic.get("C1525")!;
  assert.equal(small.package, "0402");
  const g = graph();
  assert.throws(() => guardedByAssembly(g, rules, "R1", (h) => setPartField(h, "R1", "LCSC Part", small.lcsc)), /0402 is smaller than the smallest package allowed, 0603/);
  // The built-in 0805 footprint is allowed under the set.
  assert.doesNotThrow(() => guardedByAssembly(g, rules, "R1", (h) => assignFootprint(h, readParts(h)[0]!.node.id, "smd-0805")));
  const hand = assemblyRules({ handSolder: true })!;
  assert.match(partRefusals(hand, { ref: "U1", package: "QFN-32-EP(5x5)" })[0]!, /cannot be soldered by hand/);
  assert.deepEqual(partRefusals(hand, { ref: "U2", package: "SOIC-8" }), []);
});
