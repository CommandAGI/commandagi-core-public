/**
 * The first build of a document says it is building. Before 2026-11-06 the badge showed only when a previous result was
 * on screen, so bunker's care unit (its nested `.3d.tsx` parts take 30 s to minutes to build) opened as an empty grid
 * with no word that anything was happening, and the owner read it as "the 3D view shows nothing".
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import React, { createElement } from "react";
import { flushSync } from "react-dom";
import { JSDOM } from "jsdom";
import "../../messages";
import { DocumentStoreProvider } from "../store/context";
import { createDocumentStore } from "../store/document";
import { RebuildBadge } from "./RebuildBadge";
import { draftResults, editResults, emptyResults } from "@commandagi/3d-core/result-contract";

(globalThis as { React?: typeof React }).React = React;
const dom = new JSDOM(`<!doctype html><div id="root"></div>`);
Object.assign(globalThis, { window: dom.window, document: dom.window.document });
const { createRoot } = await import("react-dom/client");

test("the rebuild badge shows on the first build, with nothing on screen yet, and gives way to a shown failure", () => {
  const store = createDocumentStore();
  const page = dom.window.document, root = createRoot(page.getElementById("root")!);
  const badge = () => page.querySelector(".threed-rebuild-badge")?.textContent ?? null;
  const draw = () => flushSync(() => root.render(createElement(DocumentStoreProvider, { store, children: createElement(RebuildBadge) })));
  try {
    store.setState({ rebuilding: true, rebuildResult: null });
    draw();
    assert.match(badge() ?? "", /rebuilding/i, "the first build says so");
    flushSync(() => store.setState({ rebuildFailure: { message: "no service", features: [], retryable: true, dismissed: false, lastGood: null } as never }));
    assert.equal(badge(), null, "a shown failure takes the badge's place");
    flushSync(() => store.setState({ rebuilding: false, rebuildFailure: null }));
    assert.equal(badge(), null, "nothing building, no badge");
    // The page's draft before the first answer (the result contract's `how: "draft"`) says what it is.
    const draft = draftResults(editResults(emptyResults()), 1, [{ id: "mesh_scan", featureIds: ["scan"] }]);
    flushSync(() => store.setState({ results: draft }));
    assert.match(badge() ?? "", /drawn on this page/i);
  } finally {
    flushSync(() => root.unmount());
    store.dispose();
  }
});
