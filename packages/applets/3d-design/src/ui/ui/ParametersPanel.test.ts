/**
 * The Object tab's PARAMETERS sit in the right dock's inset, as SELECTED and ENGINEERING DATA do (docs/regions.md §
 * property rows): each row is in a section's body, which the inspector pads by `--rdock-inset`, and each row is the
 * inspector's grid (`--rdock-cols`), so its value field ends where every other section's does. Before 2026-11-05 the
 * list was drawn bare in the dock, its names and fields against the panel's left edge (bunker's care unit).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React, { createElement } from "react";
import { flushSync } from "react-dom";
import { JSDOM } from "jsdom";
import { newDocument } from "@commandagi/3d-core/document";
import "../../messages";
import { DocumentStoreProvider } from "../store/context";
import { createDocumentStore } from "../store/document";
import { ParametersPanel } from "./ParametersPanel";

// tsx compiles the kit's .tsx files (outside this package's tsconfig) with the classic JSX runtime.
(globalThis as { React?: typeof React }).React = React;
const dom = new JSDOM(`<!doctype html><div id="root"></div>`);
Object.assign(globalThis, { window: dom.window, document: dom.window.document });
const { createRoot } = await import("react-dom/client");

test("the parameter rows are in a section's body, inset and on the inspector's grid like the sections above them", () => {
  const store = createDocumentStore();
  const page = dom.window.document, root = createRoot(page.getElementById("root")!);
  try {
    const doc = newDocument("care unit");
    store.setState({ doc: { ...doc, parameters: { interior_length: { name: "interior_length", value: 5800, unit: "mm" }, partition_x: { name: "partition_x", value: 1500, unit: "mm" } } } as never });
    // The client renderer: a server render reads a store's first state, before the document was given.
    const dock = createElement("div", { className: "tab-body threed-inspector" }, createElement(ParametersPanel));
    flushSync(() => root.render(createElement(DocumentStoreProvider, { store, children: dock })));
    const inputs = [...page.querySelectorAll("input[type=number]")];
    assert.equal(inputs.length, 2);
    for (const input of inputs) {
      const body = input.closest(".section-body");
      assert.ok(body?.closest(".threed-inspector"), "a row is in a section body of the inspector, which carries the dock's inset");
      assert.ok(input.closest(".threed-params"), "a row is on the inspector's property grid");
    }
    assert.match(page.querySelector(".section .section-title")?.textContent ?? "", /parameters/i, "the heading is a section title, as SELECTED's is");

    // What those classes are given: the inset and the value column of every other section (the dock's tokens).
    const css = readFileSync(new URL("../editor.css", import.meta.url), "utf8").replace(/\s+/g, " ");
    assert.match(css, /\.threed-root \.threed-inspector \.section-body,[^{]*\{ padding: 6px var\(--rdock-inset, 14px\) 12px; \}/);
    assert.match(css, /\.threed-root \.threed-inspector \.threed-params label \{[^}]*grid-template-columns: var\(--rdock-cols, minmax\(0, 1fr\) minmax\(0, 48%\)\)/);
  } finally {
    flushSync(() => root.unmount());
    store.dispose();
  }
});
