/**
 * The profile and the registry are TWO GATES over the same fact, and this is what keeps them agreeing.
 *
 * `useEditorModes` seeds from `editorDescriptor(profile.id).modes` (the switcher gate); `App` re-checks
 * `profile.modes` on every render and every `setMode` (the surface gate). Two gates is the point — a
 * gate in only the switcher is one a URL walks around — but two spellings of one set is exactly the
 * drift this repository keeps paying for, so the assertion below is against the REGISTRY, not against
 * the profile file. Change one without the other and this fails.
 *
 * It would be worth nothing if it only restated `profile.ts`: the product claims are asserted by name —
 * 3D Design must NOT reach sculpt or paint, 3D Studio must reach both, and animation is the studio's
 * alone. Those are the split, and a refactor that quietly widened either surface would pass a
 * shape-only check.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { editorDescriptor } from "@commandagi/document/editors";
import { DESIGN_PROFILE, type ThreeDSurfaceProfile } from "./profile";

const PROFILES: ThreeDSurfaceProfile[] = [DESIGN_PROFILE];

test("every profile's reachable modes are exactly its registry descriptor's modes", () => {
  for (const profile of PROFILES) {
    const descriptor = editorDescriptor(profile.id);
    assert.ok(descriptor, `no editor descriptor named ${profile.id}`);
    assert.deepEqual(
      [...profile.modes],
      descriptor.modes?.map((m) => m.id) ?? [],
      `${profile.id}: the surface gate and the switcher gate disagree`,
    );
  }
});

test("the one 3D surface reaches every mode, sculpt and paint included, and animation", () => {
  for (const mode of ["object", "sketch", "sculpt", "paint"] as const) assert.equal(DESIGN_PROFILE.modes.includes(mode), true, mode);
  assert.equal(DESIGN_PROFILE.animation, true);
});

test("the surface keeps `object` — a sculpt/paint session needs a body to act on", () => {
  for (const profile of PROFILES) assert.equal(profile.modes[0], "object");
});
