// A MULTI-UNIT SYMBOL IS SEVERAL PLACEMENTS OF ONE PART, AND EACH ONE SHOWS ONLY ITS OWN UNIT.
//
// KiCad splits an LM358 into three sub-symbols — `LM358_1_1` (amplifier A), `LM358_2_1` (amplifier B)
// and `LM358_3_1` (the two supply pins) — placed separately on the sheet, each carrying `(unit N)`.
// `SchDocument.parseLibSymbol` FLATTENS all three into one `LibSymbol`, which is right for the library
// and wrong for a placement: every unit is drawn at the SAME local coordinates, so amp A's `+` (pin 3)
// and amp B's `+` (pin 5) sit on one point.
//
// The anchor is the DATASHEET, not this code: an LM358's two amplifiers are independent, so its eight
// pins reach eight different places and the only pins that are common to both halves are 8 (V+) and
// 4 (V-). Anything that merges the other six is describing a different part.
//
// The failure this guards is silent: the netlist that came out was well-formed, every pin appeared in
// it, and both amplifiers were shorted output-to-output.
import test from "node:test";
import assert from "node:assert/strict";
import { SchDocument } from "../model/sch-doc";
import { computeNetlist } from "./connectivity";
import { runErc } from "./erc";

// Pin geometry copied from Amplifier_Operational:LM358 in KiCad's own library: the two amplifiers are
// byte-identical bodies at identical local coordinates, differing ONLY in pin number.
const LM358_LIB = `
    (symbol "Amplifier_Operational:LM358"
      (symbol "LM358_0_1"
        (polyline (pts (xy -5.08 5.08) (xy 5.08 0) (xy -5.08 -5.08) (xy -5.08 5.08)) (fill (type background)))
      )
      (symbol "LM358_1_1"
        (pin output line (at 7.62 0 180) (length 2.54) (name "~") (number "1"))
        (pin input line (at -7.62 -2.54 0) (length 2.54) (name "-") (number "2"))
        (pin input line (at -7.62 2.54 0) (length 2.54) (name "+") (number "3"))
      )
      (symbol "LM358_2_1"
        (pin input line (at -7.62 2.54 0) (length 2.54) (name "+") (number "5"))
        (pin input line (at -7.62 -2.54 0) (length 2.54) (name "-") (number "6"))
        (pin output line (at 7.62 0 180) (length 2.54) (name "~") (number "7"))
      )
      (symbol "LM358_3_1"
        (pin power_in line (at 0 7.62 270) (length 3.81) (name "V+") (number "8"))
        (pin power_in line (at 0 -7.62 90) (length 3.81) (name "V-") (number "4"))
      )
    )`;

function sheet(instances: string): SchDocument {
  return SchDocument.parse(`(kicad_sch (version 20231120) (generator "test")
  (lib_symbols ${LM358_LIB})
  ${instances}
)`);
}

const DUAL = `
  (symbol (lib_id "Amplifier_Operational:LM358") (at 100 100 0) (unit 1) (uuid "u1a")
    (property "Reference" "U1" (at 100 90 0)) (property "Value" "LM358" (at 100 92 0)))
  (symbol (lib_id "Amplifier_Operational:LM358") (at 150 100 0) (unit 2) (uuid "u1b")
    (property "Reference" "U1" (at 150 90 0)) (property "Value" "LM358" (at 150 92 0)))
  (symbol (lib_id "Amplifier_Operational:LM358") (at 200 100 0) (unit 3) (uuid "u1c")
    (property "Reference" "U1" (at 200 90 0)) (property "Value" "LM358" (at 200 92 0)))`;

test("a dual opamp's two amplifiers are eight separate pins, not four shorted pairs", () => {
  const nl = computeNetlist(sheet(DUAL));
  const netOf = new Map<string, string>();
  for (const net of nl.nets) {
    for (const node of net.nodes) {
      assert.equal(
        netOf.has(node.pin),
        false,
        `pin ${node.pin} appears twice — a unit's pins were placed at more than one instance`,
      );
      netOf.set(node.pin, net.name);
    }
  }

  // Every pin of every placed unit is present, and no pin of a unit that was not placed.
  assert.deepEqual([...netOf.keys()].sort(), ["1", "2", "3", "4", "5", "6", "7", "8"]);

  // The datasheet claim: nothing is common between the two amplifiers. Six pins, six nets.
  const ampPins = ["1", "2", "3", "5", "6", "7"];
  const ampNets = new Set(ampPins.map((p) => netOf.get(p)!));
  assert.equal(ampNets.size, 6, "the two amplifiers share a net with each other");

  // The one that mattered: two outputs on one net is a short between two driving stages.
  assert.notEqual(netOf.get("1"), netOf.get("7"), "amp A's output is shorted to amp B's output");
});

test("the short was not merely wrong, it was reported as the USER's error", () => {
  // The control that shows the fix is load-bearing: with both units' pins at every placement, ERC's
  // output-vs-output rule fires on pins 1 and 7 — a real rule, correctly implemented, describing a
  // conflict the schematic does not contain. A false ERC error is worse than a missing one, because
  // it sends someone to look at their own drawing.
  const violations = runErc(sheet(DUAL));
  const conflicts = violations.filter((v) => v.rule === "pin_conflict");
  assert.deepEqual(conflicts, [], `spurious pin conflicts: ${conflicts.map((c) => c.message).join("; ")}`);
});

test("a unit placed alone shows its own pins and the common ones, and no others", () => {
  // Unit 2 alone. If the filter were `pin.unit === inst.unit` rather than `0 || inst.unit`, a symbol
  // whose body lives at `_0_1` would lose it — which is most of the KiCad library, including this one.
  const nl = computeNetlist(
    sheet(`(symbol (lib_id "Amplifier_Operational:LM358") (at 150 100 0) (unit 2) (uuid "u1b")
      (property "Reference" "U1" (at 150 90 0)) (property "Value" "LM358" (at 150 92 0)))`),
  );
  const pins = nl.nets.flatMap((n) => n.nodes.map((d) => d.pin)).sort();
  assert.deepEqual(pins, ["5", "6", "7"]);
});

test("the common body is drawn once per placement, not once per unit", () => {
  // `LM358_0_1` is unit 0 — common — so it must survive the filter at every unit. It is the triangle;
  // dropping it renders three amplifiers with no bodies.
  const doc = sheet(DUAL);
  const lib = doc.libSymbols().get("Amplifier_Operational:LM358")!;
  const common = lib.graphics.filter((g) => g.unit === 0);
  assert.equal(common.length, 1, "the shared body is the one graphic at unit 0");
  assert.equal(common[0]!.style, 1, "and it is body style 1, read from the sub-symbol's name");
  assert.deepEqual(
    lib.pins.map((p) => `${p.number}@u${p.unit}`),
    ["1@u1", "2@u1", "3@u1", "5@u2", "6@u2", "7@u2", "8@u3", "4@u3"],
    "every pin carries the unit it was drawn for",
  );
});

test("a single-unit symbol keeps its pins, which live at unit 0 in most of the KiCad library", () => {
  // THE CONTROL THIS FILE NEEDED. Every LM358 pin is at unit 1, 2 or 3, so a filter written as
  // `pin.unit === inst.unit` — dropping the "0 is common" clause — passes every test above while
  // silently emptying the netlist of every ordinary two-terminal part. Measured: the mutation survives
  // the four tests above and fails ten elsewhere in the suite. A guard whose own file cannot see its
  // most likely mutation is relying on someone else's fixture to notice.
  const doc = SchDocument.parse(`(kicad_sch (version 20231120) (generator "test")
  (lib_symbols
    (symbol "Device:R"
      (symbol "R_0_1"
        (rectangle (start -1.016 -2.54) (end 1.016 2.54) (fill (type none)))
        (pin passive line (at 0 3.81 270) (length 1.27) (name "~") (number "1"))
        (pin passive line (at 0 -3.81 90) (length 1.27) (name "~") (number "2"))
      )
    )
  )
  (symbol (lib_id "Device:R") (at 100 100 0) (unit 1) (uuid "r1")
    (property "Reference" "R1" (at 100 96 0)) (property "Value" "10k" (at 100 98 0)))
)`);
  const lib = doc.libSymbols().get("Device:R")!;
  assert.deepEqual(
    lib.pins.map((p) => p.unit),
    [0, 0],
    "KiCad puts a two-terminal part's pins in the COMMON sub-symbol",
  );
  const pins = computeNetlist(doc)
    .nets.flatMap((n) => n.nodes.map((d) => d.pin))
    .sort();
  assert.deepEqual(pins, ["1", "2"], "a resistor placed at unit 1 must still have both its pins");
});
