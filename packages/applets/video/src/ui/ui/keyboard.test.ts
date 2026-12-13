import assert from "node:assert/strict";
import { test } from "node:test";

import { isInteractiveKeyboardTarget } from "./keyboard";
import { controlKeepsKey } from "./useShortcuts";

test("NLE shortcuts do not hijack focused editor controls", () => {
  for (const tagName of ["input", "textarea", "select", "button", "a", "summary"]) {
    assert.equal(isInteractiveKeyboardTarget({ tagName } as unknown as EventTarget), true, tagName);
  }
  assert.equal(
    isInteractiveKeyboardTarget({
      tagName: "DIV",
      isContentEditable: true,
    } as unknown as EventTarget),
    true,
  );
  assert.equal(isInteractiveKeyboardTarget({ tagName: "CANVAS" } as unknown as EventTarget), false);
});

test("a focused button keeps only the keys that press it; a field keeps every key", () => {
  const button = { tagName: "BUTTON" } as unknown as EventTarget;
  const field = { tagName: "INPUT" } as unknown as EventTarget;
  // After a toolbar click the button is focused: Delete, J and the arrows must still reach the editor.
  for (const key of ["Delete", "j", "ArrowLeft", "s", "Home"])
    assert.equal(controlKeepsKey(button, key), false, key);
  for (const key of [" ", "Enter"]) assert.equal(controlKeepsKey(button, key), true, key);
  for (const key of ["Delete", "j", " ", "ArrowLeft"])
    assert.equal(controlKeepsKey(field, key), true, key);
  assert.equal(controlKeepsKey({ tagName: "CANVAS" } as unknown as EventTarget, "j"), false);
});
