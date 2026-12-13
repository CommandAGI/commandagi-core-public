// (c) — THE TWELVE LINES OF JSX THAT CARRY THE RATSNEST TO A PIXEL.
//
// A SOURCE SCAN, because the claim is about a React tree with three.js in it and there is no DOM here.
// Everything that can be a value is one: `ui/lib/ratsnest-view.ts` holds the logic and is driven
// directly by `ratsnest-view.test.ts`, and `RatsnestPanel` is rendered for real by
// `ratsnest-panel.test.ts`. What is LEFT in `Board3D.tsx` is the wiring between them — and the wiring
// is precisely what was measured broken twice: the diff was computed and discarded, and the refusal
// was swallowed by a bare `catch {}`. Both were repaired in the source and guarded by nothing:
// mutations restoring each of them (`diff={derived.diff}` → `diff={null}`, and the bound refusal →
// `null`) survived the package's whole suite.
//
// Every assertion carries a POSITIVE CONTROL or a COUNT, because a scan that finds nothing is
// indistinguishable from a scan run against the wrong file — the same "green tick that means not
// examined" this arc exists to delete.

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const source = readFileSync(fileURLToPath(new URL("./Board3D.tsx", import.meta.url)), "utf8");
/** The file with its comments removed, so a claim can never be satisfied by a sentence about it. */
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const occurrences = (needle: string) => code.split(needle).length - 1;

test("(c) THE VIEW IS COMPUTED BY THE FUNCTION A TEST CAN DRIVE, and its answer is kept", () => {
  // POSITIVE CONTROL: this is the file that renders the board, so the scan is not on a decoy.
  assert.match(code, /<ThreeDScene/, "Board3D.tsx no longer renders the scene");
  assert.match(code, /import \{ ratsnestView \} from "\.\.\/lib\/ratsnest-view"/);
  // The last computed diff is handed IN and the new one is stored back, which is what makes the panel
  // keep saying what the design says across a render that recomputed nothing.
  assert.match(code, /lastDiff: diffRef\.current/);
  assert.match(code, /diffRef\.current = view\.diff/);
  // …and the refusal is not re-derived here: there is no second try/catch around the overlay.
  assert.equal(occurrences("overlay.refresh("), 0, "the refresh belongs to ratsnestView now");
});

test("(c) THE DIFF, THE REFUSAL AND BOTH PROJECTION ABSENCES ARE PASSED TO THE PANEL", () => {
  // The panel is mounted TWICE on purpose — once beside the producer rows, and once for the state in
  // which nothing has ever been published (`readAll` is `[]` on the first refresh, so gating the
  // loudest failures behind it is how they became invisible). Exactly one of those carries the diff.
  assert.equal(occurrences("<RatsnestPanel"), 2, "the panel is mounted for both states");
  assert.equal(
    occurrences("diff={derived.diff}"),
    1,
    "the ratsnest diff no longer reaches the panel — six named lists render as nothing at all",
  );
  assert.equal(
    occurrences("diff={null}"),
    1,
    "the pre-publish branch must pass no diff, and only that branch may",
  );
  assert.equal(
    occurrences("refusal={derived.refusal ?? pcbMode.refusal}"),
    2,
    "both mounts must carry the refusal sentence — this is the half a bare catch used to eat",
  );
  assert.equal(occurrences("padRefusals={projection.pads.refusals}"), 2);
  assert.equal(occurrences("unheld={pcbMode.skipped}"), 2);
});

test("(c) THE CROSSHAIRS THEMSELVES REACH THE RENDERER, through the producer eye and nothing else", () => {
  assert.match(code, /derivedAnnotations=\{shownAnnotations\}/);
  // `shownAnnotations` is `derived.annotations` minus a hidden producer — a VIEW preference of this
  // embed. If it were anything else, the crosshairs would not be the ones the diff produced.
  assert.match(
    code,
    /hiddenProducers\.includes\(RATSNEST_PRODUCER_ID\) \? \[\] : derived\.annotations/,
  );
  // MUST-FAIL CONTROL for this whole file: a pattern that is NOT in the source, proving the matcher
  // is not inert. (`assert.match` on a string that contains everything would pass every test above.)
  assert.doesNotMatch(code, /derivedAnnotations=\{\[\]\}/);
});

// (d) — THE THERMAL CONTROL'S ELECTRODE WIRING. The DECISION (which pin is the supply, which is the
// output) lives in `electrodesForPart`, `ui/lib/thermal-view.ts`, driven directly by
// `thermal-view.test.ts`. What must be true HERE, where no test can run the component, is that this
// file actually CALLS that function instead of a pad-id sort it wrote itself back in — a defect a
// verifier found: sorting a part's pads lexicographically and taking first/last happens to agree with
// the declared pin function on a 5-pin SOT-23 and disagrees with it on the first part with ten-plus
// pins ("p10" sorts before "p2"), with no refusal and no test anywhere near it.

test("(d) THE ELECTRODES ARE THE FUNCTION'S ANSWER, not a pad-id sort reinvented in this file", () => {
  assert.match(code, /import \{[^}]*electrodesForPart[^}]*\} from "\.\.\/lib\/thermal-view"/s);
  assert.match(code, /electrodesForPart\(heat\.ref, part, pads\)/);
  // The control this replaces sorted pads by id and took the first/last as the two electrodes — gone.
  assert.equal(occurrences(".sort((a, b) => a.id.localeCompare(b.id))"), 0);
  assert.equal(occurrences("ordered[0]"), 0);
  assert.equal(occurrences("ordered[ordered.length - 1]"), 0);
});

test("(d) A PAD WITH NO RESOLVED PLANE IS A REFUSAL, never its (u,v) plotted as a world point", () => {
  // The fallback this replaces returned `[pad.at[0], pad.at[1], 0]` when `documentPlane` found
  // nothing — silently treating a LOCAL layer-plane coordinate as a WORLD one. Gone, with nothing of
  // its shape left: `world` now returns `null` on that path and the caller turns `null` into a named
  // refusal instead of a point.
  assert.equal(occurrences("[pad.at[0], pad.at[1], 0]"), 0);
  assert.match(code, /const world = \(pad: Pad\): \[number, number, number\] \| null =>/);
  assert.match(code, /does not hold, so ` \+\s*\n\s*`there is nowhere in world space to put it/s);
});
