import assert from "node:assert/strict";
import test from "node:test";
import { selectionHandleMetrics, shouldBeginTouchTextEdit } from "./SlideStage";

test("selection handles remain 44 screen pixels at every stage scale", () => {
  assert.equal(selectionHandleMetrics(1).hitSize, 44);
  assert.equal(selectionHandleMetrics(0.25).hitSize * 0.25, 44);
  assert.equal(selectionHandleMetrics(0).hitSize, 44);
});

test("selected text enters edit mode from a deliberate second touch", () => {
  assert.equal(shouldBeginTouchTextEdit("touch", true, "text", 2, 2), true);
  assert.equal(shouldBeginTouchTextEdit("pen", true, "text", 0, 0), true);
  assert.equal(shouldBeginTouchTextEdit("touch", false, "text", 0, 0), false);
  assert.equal(shouldBeginTouchTextEdit("touch", true, "shape", 0, 0), false);
  assert.equal(shouldBeginTouchTextEdit("mouse", true, "text", 0, 0), false);
  assert.equal(shouldBeginTouchTextEdit("touch", true, "text", 9, 0), false);
});
