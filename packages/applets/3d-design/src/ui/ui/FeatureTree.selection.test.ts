/**
 * One selection in two views (owner, 2026-11-21): a body picked in the viewport marks its feature's row in the Tree and
 * scrolls it into view, and a row picked in the Tree selects the body its feature made, which the viewport outlines.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import React, { createElement } from "react";
import { flushSync } from "react-dom";
import { JSDOM } from "jsdom";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import "../../messages";
import { DocumentStoreProvider } from "../store/context";
import { createDocumentStore } from "../store/document";
import { FeatureTree } from "./FeatureTree";

(globalThis as { React?: typeof React }).React = React;
const dom = new JSDOM(`<!doctype html><div id="root"></div>`);
Object.assign(globalThis, { window: dom.window, document: dom.window.document, CSS: { escape: (s: string) => s } });
const { createRoot } = await import("react-dom/client");

test("a body picked in the viewport marks its feature's row and scrolls to it; a row picked selects its body", () => {
  const store = createDocumentStore();
  const page = dom.window.document, root = createRoot(page.getElementById("root")!);
  const scrolled: string[] = [];
  (dom.window.HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this.dataset.feature ?? "");
  };
  try {
    let doc = newDocument("office");
    for (const [id, name] of [["floor-1", "floor"], ["ceiling-1", "ceiling"]] as const)
      doc = addFeature(doc, { id, name, type: "box", center: [0, 0, 0], size: [10, 10, 1], operation: "new" } as never);
    doc = addFeature(doc, { id: "desk-1", name: "desk", type: "externalPart", fileName: "desk.glb", importer: "glb", placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }, operation: "new" } as never);
    doc = addFeature(doc, { id: "sketch-1", name: "a sketch", type: "sketch", plane: { type: "datum", plane: "XY" }, sketch: emptySketch() } as never);
    // The bodies a rebuild names: each by the feature that made it, a placed model's triangles by their placement.
    store.setState({ doc, rebuildResult: { bodies: [{ id: "floor-1", featureIds: ["floor-1"] }, { id: "ceiling-1", featureIds: ["ceiling-1"] }], meshBodies: [{ id: "desk-1/mesh0", featureId: "desk-1" }], errors: {}, sketches: new Map() } as never });
    flushSync(() => root.render(createElement(DocumentStoreProvider, { store, children: createElement(FeatureTree) })));
    const marked = () => [...page.querySelectorAll(".tree-item.selected")].map((r) => (r as HTMLElement).dataset.feature);

    // The viewport picks the ceiling's solid: its row is marked and scrolled to, and its fields are the inspector's.
    flushSync(() => store.getState().selectBody("ceiling-1"));
    assert.deepEqual(marked(), ["ceiling-1"]);
    assert.equal(store.getState().selectedFeature, "ceiling-1");
    assert.equal(scrolled.at(-1), "ceiling-1");
    // A face of the floor: the face selects no feature, and the floor's row is still the one marked.
    flushSync(() => {
      store.getState().selectBody("floor-1");
      // What `selectFace` leaves (its face reference reads the kernel, which this test has none of).
      store.setState({ selectedFeature: null, selFaces: [{ bodyId: "floor-1", faceIndex: 0 }] });
    });
    assert.deepEqual(marked(), ["floor-1"]);
    // A placed model's triangles mark the placement's row.
    flushSync(() => store.getState().selectBody("desk-1/mesh0"));
    assert.deepEqual(marked(), ["desk-1"]);

    // The Tree picks the ceiling's row: the viewport's selection is the ceiling's body.
    flushSync(() => (page.querySelector('.tree-item[data-feature="ceiling-1"]') as HTMLElement).click());
    assert.equal(store.getState().selectedBody, "ceiling-1");
    assert.deepEqual(marked(), ["ceiling-1"]);
    // The desk's row picks its triangles; a sketch's row picks no body.
    flushSync(() => (page.querySelector('.tree-item[data-feature="desk-1"]') as HTMLElement).click());
    assert.equal(store.getState().selectedBody, "desk-1/mesh0");
    flushSync(() => (page.querySelector('.tree-item[data-feature="sketch-1"]') as HTMLElement).click());
    assert.equal(store.getState().selectedBody, null);
    assert.deepEqual(marked(), ["sketch-1"]);
  } finally {
    flushSync(() => root.unmount());
    store.dispose();
  }
});
