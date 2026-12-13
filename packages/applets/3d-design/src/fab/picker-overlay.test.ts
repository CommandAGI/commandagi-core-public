/**
 * The CAM operation picker and the slicing profile picker are the shell's `Select`, inside the side panel's scroll box.
 * Their list is drawn outside that box (a portal), so the box cannot clip it, and a scroll of the box moves the list
 * with its trigger and does not close it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import React, { createElement, useState } from "react";
import { flushSync } from "react-dom";
import { JSDOM } from "jsdom";
import { Select } from "@commandagi/ui";

(globalThis as { React?: typeof React }).React = React;
const dom = new JSDOM(`<!doctype html><div id="root"></div>`);
Object.assign(globalThis, { window: dom.window, document: dom.window.document });
// jsdom has no layout: the list scrolls its active row into view, which it cannot do here.
(dom.window.HTMLElement.prototype as { scrollIntoView?: () => void }).scrollIntoView = () => {};
const { createRoot } = await import("react-dom/client");

const OPTIONS = ["Drill", "Face", "Pocket"].map((label) => ({ value: label.toLowerCase(), label }));

function Picker() {
  const [value, setValue] = useState("drill");
  return createElement(
    "div",
    { id: "panel", style: { overflow: "auto", height: 100 } },
    createElement(Select, { value, onChange: setValue, options: OPTIONS, placeholder: "Operation", "aria-label": "Operation to add" }),
  );
}

test("a picker's list is outside the side panel's scroll box and stays open when the box scrolls", async () => {
  const page = dom.window.document, root = createRoot(page.getElementById("root")!);
  try {
    flushSync(() => root.render(createElement(Picker)));
    const panel = page.getElementById("panel")!;
    page.querySelector<HTMLButtonElement>('button[aria-label="Operation to add"]')!.click();
    await new Promise((r) => setTimeout(r, 20));
    const list = page.querySelector('[role="listbox"]');
    assert.ok(list, "the list opened");
    assert.equal(panel.contains(list), false, "the list is not inside the scroll box");
    assert.equal(list!.parentElement, page.body, "the list is on the page's overlay layer");

    flushSync(() => panel.dispatchEvent(new dom.window.Event("scroll")));
    assert.ok(page.querySelector('[role="listbox"]'), "the list survives a scroll of the box");

    flushSync(() => [...page.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === "Face")!.click());
    assert.equal(page.querySelector('[role="listbox"]'), null, "a choice closes the list");
    assert.match(page.querySelector('button[aria-label="Operation to add"]')!.textContent ?? "", /Face/, "the picker shows the choice");
  } finally {
    flushSync(() => root.unmount());
  }
});
