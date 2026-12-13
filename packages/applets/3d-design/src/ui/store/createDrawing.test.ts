import assert from "node:assert/strict";
import test from "node:test";
import { createDocumentStore } from "./document";

test("Create drawing opens the Drawing tab with a request for a new sheet, spent once the sheet is made; the export dialog has no drawing mode", () => {
  const store = createDocumentStore();
  assert.equal(store.getState().newSheetRequested, false);
  store.getState().requestNewSheet();
  assert.equal(store.getState().rightTab, "drawing");
  assert.equal(store.getState().newSheetRequested, true);
  store.getState().clearNewSheetRequest();
  assert.equal(store.getState().newSheetRequested, false);
  assert.equal(store.getState().rightTab, "drawing", "the tab stays open");
  store.getState().openExportModal("model", "scene");
  assert.deepEqual(store.getState().exportModal, { mode: "model", scope: "scene" });
});
