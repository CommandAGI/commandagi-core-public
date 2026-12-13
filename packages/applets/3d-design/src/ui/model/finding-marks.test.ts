// The places a finding names, in the shapes the checks write them: a registered kind's `data.faces`, the
// manufacturability report's `data.where`, else the finding's own point. A wrong read draws the wrong face.
import assert from "node:assert/strict";
import test from "node:test";
import type { CheckReport, Finding } from "@commandagi/3d-core/design-checks";
import { findingMarks } from "./finding-marks";

const finding = (over: Partial<Finding>): Finding => ({ check: "c", kind: "k", rule: "r", severity: "error", message: "m", body: { id: "body_0", name: "Plate" }, ...over });
const report = (findings: Finding[]) => ({ findings }) as unknown as CheckReport;

test("faces from data.faces and data.where, points from where's at, else the finding's world point", () => {
  const r = report([
    finding({ data: { faces: [3, 4, -1, 2.5] }, world: [1, 2, 3] }),
    finding({ severity: "warning", data: { where: [{ body: "body_1", faces: [7], at: [9, 9, 9] }, { faces: [0] }] } }),
    finding({ world: [5, 5, 5], suppressedBy: "ok-1" }),
    finding({ body: undefined, data: { faces: [1] } }),
  ]);
  const marks = findingMarks(r, { hovered: null, selected: 1 }, true);
  assert.deepEqual(
    marks.map((m) => [m.index, m.strength, m.faces, m.points]),
    [
      [0, "standing", [{ body: "body_0", index: 3 }, { body: "body_0", index: 4 }], [[1, 2, 3]]],
      [2, "covered", [], [[5, 5, 5]]],
      // A finding with no body and no point names no place a viewport can draw.
      [1, "focus", [{ body: "body_1", index: 7 }, { body: "body_0", index: 0 }], [[9, 9, 9]]],
    ],
  );
  assert.deepEqual(findingMarks(r, { hovered: 0, selected: null }, false).map((m) => m.index), [0], "with the tab closed only the focused one");
  assert.deepEqual(findingMarks(r, { hovered: 9, selected: null }, false), [], "an index of an older report draws nothing");
});
