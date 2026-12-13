// THE ELECTRICAL RULES, HELD TO KICAD'S OWN ERC (golden: tests/workbench/fixtures/kicad/erc-pins/erc.json).
//
// The rules are this repository's (`./erc.ts`), and an engineer reads their answer as an ERC's. So for the rules that
// are about pin types they give KiCad's answer: `kicad-cli sch erc` (KiCad 10.0.6, default severities) was run on a
// schematic with every pair of pin types on one wire, every type alone, every type alone under a no-connect marker,
// and a marker on a connected pin (tests/workbench/kicad-erc-pins.mjs; `node scripts/workbench/kicad-fixtures.mjs
// erc-pins` records it). Here the same schematic text goes through this ERC, and each case must get the same
// violations at the same severities.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/lib/engine/erc-kicad.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
// @ts-expect-error a plain .mjs test helper, no declarations
import { kicadVerdicts, pinPairSchematic, PIN_PAIRS, PIN_TYPES } from "../../../../../../tests/workbench/kicad-erc-pins.mjs";
import { SchDocument } from "../model/sch-doc";
import { runErc } from "./erc";

const recorded = JSON.parse(readFileSync(new URL("../../../../../../tests/workbench/fixtures/kicad/erc-pins/erc.json", import.meta.url), "utf8"));
/** This ERC's rule, as KiCad names the same check. */
const KICAD_TYPE: Record<string, string> = {
  pin_conflict: "pin_to_pin",
  input_not_driven: "pin_not_driven",
  power_not_driven: "power_pin_not_driven",
  unconnected_pin: "pin_not_connected",
  noconnect_connected: "no_connect_connected",
};
const caseOf = (ref: string) => (ref[0] === "A" || ref[0] === "B" ? `A${ref.slice(1)}+B${ref.slice(1)}` : ref[0] === "X" || ref[0] === "Y" ? "X0+Y0" : ref);

test("each pair of pin types, each type alone and each no-connect marker gets KiCad's violations at KiCad's severities", () => {
  const kicad = kicadVerdicts(recorded) as Map<string, string[]>;
  const ours = new Map<string, string[]>();
  for (const v of runErc(SchDocument.parse(pinPairSchematic()))) {
    assert.ok(KICAD_TYPE[v.rule], `${v.rule} is a rule of this record`);
    for (const c of new Set((v.pins ?? []).map((p) => caseOf(p.ref)))) ours.set(c, [...(ours.get(c) ?? []), `${KICAD_TYPE[v.rule]}:${v.severity}`]);
  }
  const cases = [
    ...(PIN_PAIRS as [string, string][]).map(([a, b], i) => [`A${i}+B${i}`, `${a} with ${b}`]),
    ...(PIN_TYPES as string[]).map((type, i) => [`S${i}`, `${type} alone`]),
    ...(PIN_TYPES as string[]).map((type, i) => [`N${i}`, `${type} alone under a no-connect marker`]),
    ["X0+Y0", "a no-connect marker on an input that an output drives"],
  ] as [string, string][];
  const differences = cases
    .map(([key, what]) => ({ what, kicad: (kicad.get(key) ?? []).join(" "), ours: (ours.get(key) ?? []).sort().join(" ") }))
    .filter((c) => c.kicad !== c.ours);
  assert.deepEqual(differences, []);
  assert.equal(cases.length, 78 + 12 + 12 + 1);
});
