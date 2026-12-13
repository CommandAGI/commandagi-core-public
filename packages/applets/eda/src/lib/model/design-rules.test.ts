import test from "node:test";
import assert from "node:assert/strict";
import { DesignRules } from "./design-rules";

test("declared net classes reject invalid dimensions and ambiguous assignments", () => {
  assert.throws(() => DesignRules.fromProjectText("{"), /JSON/);
  for (const value of [-1, 0, "0.2"]) {
    assert.throws(
      () =>
        DesignRules.fromProjectText(
          JSON.stringify({ net_settings: { classes: [{ name: "Default", track_width: value }] } }),
        ),
      /track_width/,
    );
  }
  assert.throws(
    () =>
      DesignRules.fromProjectText(
        JSON.stringify({
          net_settings: { classes: [{ name: "Default", via_diameter: 0.3, via_drill: 0.4 }] },
        }),
      ),
    /drill/,
  );
  assert.throws(
    () =>
      DesignRules.fromProjectText(
        JSON.stringify({
          net_settings: {
            classes: [
              { name: "Power", nets: ["VCC"] },
              { name: "Signal", nets: ["VCC"] },
            ],
          },
        }),
      ),
    /VCC/,
  );
});

test("net assignments inherit Default dimensions and board manufacturing minima", () => {
  const rules = DesignRules.fromProjectText(
    JSON.stringify({
      board: { design_settings: { rules: { min_clearance: 0.25 } } },
      net_settings: {
        classes: [
          { name: "Default", track_width: 0.7, via_diameter: 1, via_drill: 0.5 },
          { name: "Power", clearance: 0.4 },
        ],
        netclass_assignments: { VCC: "Power" },
      },
    }),
  );
  assert.equal(rules.ruleForNet("VCC").trackWidth, 0.7);
  assert.equal(rules.ruleForNet("VCC").viaDrill, 0.5);
  assert.equal(rules.clearanceBetween("VCC", "GND"), 0.4);
  assert.equal(rules.ruleForNet("GND").clearance, 0.25);
});
