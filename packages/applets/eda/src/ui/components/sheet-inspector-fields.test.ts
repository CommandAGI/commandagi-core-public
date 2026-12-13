/**
 * A schematic in code takes a part's BOM identity from the sheet's own inspector (docs/eda-authoring.md § a part's
 * engineering data). The real SheetView is mounted in a DOM over a blank `.sch.tsx`: a part is placed with the
 * palette's Add component and a click on the sheet, then the inspector's MPN, rating and a free attribute are set,
 * and the file's text is read after each edit. Each edit adds or removes that one attribute and nothing else.
 *
 * Run:  cd packages/applets/eda && node --import tsx --test src/ui/components/sheet-inspector-fields.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import React, { createElement, useState } from "react";
import { flushSync } from "react-dom";
import { createRequire, registerHooks } from "node:module";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import "../../messages";
import { resolveIdealSymbols } from "../../model/schematic/authoring";
import { adoptIds, emptySheet, writeBackSheet } from "../../model/schematic/code-source";
import { createSheetEditor } from "../lib/sheet-editor";
import { sheetView } from "../lib/sheet-view";

(globalThis as { React?: typeof React }).React = React;
const { JSDOM } = createRequire(import.meta.url)("jsdom") as { JSDOM: new (html: string, options?: object) => { window: Window & typeof globalThis } };
const dom = new JSDOM(`<!doctype html><div id="root"></div>`, { url: "http://localhost/" });
const win = dom.window;
Object.assign(globalThis, {
  window: win,
  document: win.document,
  Node: win.Node,
  HTMLElement: win.HTMLElement,
  HTMLInputElement: win.HTMLInputElement,
  HTMLIFrameElement: win.HTMLIFrameElement,
  getComputedStyle: win.getComputedStyle.bind(win),
  MutationObserver: win.MutationObserver,
  Element: win.Element,
  Event: win.Event,
  KeyboardEvent: win.KeyboardEvent,
  MouseEvent: win.MouseEvent,
  localStorage: win.localStorage,
  requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
  cancelAnimationFrame: clearTimeout,
});
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
(globalThis as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
// A style file is no code here: its module is empty and its class names are their own words.
registerHooks({
  load: (url, context, next) =>
    /\.css$/.test(url) ? { format: "module", source: "export default new Proxy({}, { get: (_, key) => String(key) });", shortCircuit: true } : next(url, context),
});
const { createRoot } = await import("react-dom/client");
const { default: SheetView } = await import("./SheetView");

const PATH = "Blank.sch.tsx";
const run = (text: string): OpGraph => (text.trim() ? resolveIdealSymbols(runCodeSource({ path: PATH, source: text, inputs: {} }).graph) : emptySheet("Blank"));

test("the inspector sets a part's MPN, rating and a free attribute in a blank .sch.tsx, one attribute per edit", async () => {
  const page = dom.window.document;
  const root = createRoot(page.getElementById("root")!);
  const file = { text: "", graph: emptySheet("Blank") };
  let pending: { part: string; unit?: number } | null = null;
  let bump: () => void = () => {};
  const editor = createSheetEditor({
    graph: () => file.graph,
    canEdit: () => true,
    admit: (next) => {
      const r = writeBackSheet(file.text, file.graph, next, "Blank");
      return r.kind === "ok" ? null : r.reason;
    },
    publish: (next) => {
      const r = writeBackSheet(file.text, file.graph, next, "Blank");
      if (r.kind !== "ok") throw new Error(r.reason);
      file.text = r.text;
      file.graph = adoptIds(run(r.text), next);
      bump();
    },
    persist: async () => {},
    pendingSymbol: () => pending,
  });
  const Harness = () => {
    const [, setRev] = useState(0);
    bump = () => setRev((n) => n + 1);
    return createElement(SheetView, {
      view: sheetView(file.graph, { allowEmpty: true })!,
      graph: file.graph,
      editor,
      canEdit: true,
      chooseSymbol: (symbol: { part: string; unit?: number } | null) => {
        pending = symbol;
      },
      toolbarTarget: null,
      onReady() {},
      stem: "Blank",
      code: true,
    });
  };
  const act = (fn: () => void) => flushSync(fn);
  const typeInto = (input: Element, value: string) =>
    act(() => {
      const set = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!;
      set.call(input, value);
      input.dispatchEvent(new win.Event("input", { bubbles: true }));
    });
  const enter = (input: Element) => act(() => void input.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  const field = (name: string) => page.querySelector(`[data-field="${name}"] input`)!;
  try {
    act(() => root.render(createElement(Harness)));

    // Place a part through the palette and the sheet: Add component, then a click on the canvas.
    act(() => (page.querySelector('button[aria-label="Add component"]') as HTMLElement).click());
    act(() => void page.querySelector(".eda-sheet-canvas")!.dispatchEvent(new win.MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 40, clientY: 40 })));
    assert.match(file.text, /<resistor\b/, "the part is in the file");
    assert.ok(field("mpn"), "the selected part's inspector shows an MPN field");
    for (const name of ["partNumber", "manufacturer", "rating"]) assert.ok(field(name), `${name} is in the inspector`);

    const placed = file.text;
    typeInto(field("mpn"), "RC0603FR-0710KL");
    enter(field("mpn"));
    assert.notEqual(file.text, placed, "setting the MPN changed the file");
    assert.equal(file.text.replace(/ mpn="RC0603FR-0710KL"/, ""), placed, "the diff is the one attribute");
    assert.equal((field("mpn") as HTMLInputElement).value, "RC0603FR-0710KL");

    const withMpn = file.text;
    typeInto(field("rating"), "0.1W");
    enter(field("rating"));
    assert.equal(file.text.replace(/ rating="0\.1W"/, ""), withMpn, "the rating is the one attribute added");

    // A free attribute: name and value, then Add attribute.
    const withRating = file.text;
    typeInto(page.querySelectorAll("[data-attr-new] input")[0]!, "Tolerance");
    typeInto(page.querySelectorAll("[data-attr-new] input")[1]!, "1%");
    act(() => (page.querySelector('button[aria-label="Add attribute"]') as HTMLElement).click());
    assert.match(file.text, /attrs=\{\{[^}]*Tolerance: "1%"/, "the free attribute is in attrs");
    assert.equal(file.text.slice(0, withRating.indexOf("/>")), withRating.slice(0, withRating.indexOf("/>")), "the file before the element's end is kept");

    // An attribute named like a field of its own is refused with a sentence and nothing is written.
    const before = file.text;
    typeInto(page.querySelectorAll("[data-attr-new] input")[0]!, "MPN");
    act(() => (page.querySelector('button[aria-label="Add attribute"]') as HTMLElement).click());
    assert.equal(file.text, before);
    assert.match(page.body.textContent ?? "", /has its own field above/);

    // Empty removes: the MPN goes back out of the file.
    typeInto(field("mpn"), "");
    enter(field("mpn"));
    assert.doesNotMatch(file.text, /mpn=/);
    assert.match(file.text, /rating="0\.1W"/, "the other attributes stay");
  } finally {
    act(() => root.unmount());
  }
});
