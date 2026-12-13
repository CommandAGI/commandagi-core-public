import assert from "node:assert/strict";
import test from "node:test";
import { shouldBeginTouchEdit } from "./modes/touchEdit";

test("selected cells enter edit mode from a deliberate touch or pen tap", () => {
  assert.equal(shouldBeginTouchEdit("touch", true, 2, 3), true);
  assert.equal(shouldBeginTouchEdit("pen", true, 0, 0), true);
});

test("cell touch editing ignores first taps, mouse clicks, and scroll gestures", () => {
  assert.equal(shouldBeginTouchEdit("touch", false, 0, 0), false);
  assert.equal(shouldBeginTouchEdit("mouse", true, 0, 0), false);
  assert.equal(shouldBeginTouchEdit("touch", true, 9, 0), false);
});
