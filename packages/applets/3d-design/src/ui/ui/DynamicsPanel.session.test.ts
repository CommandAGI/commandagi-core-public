/**
 * Turning physics on is viewing, not editing (owner, 2026-11-21): the switch holds for the session and never writes the
 * file. A read-only viewer sees no error and no offer to save; a person who can write the file may keep the setting in
 * it, and only then is the file changed.
 *
 * Run: cd packages/applets/3d-design && node --import tsx --test src/ui/ui/DynamicsPanel.session.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import React, { createElement } from "react";
import { flushSync } from "react-dom";
import { JSDOM } from "jsdom";
import { newDocument } from "@commandagi/3d-core/document";
import { PaneChromeContext, type PaneChrome } from "@commandagi/appkit-ui/paneChrome";
import "../../messages";
import { DocumentStoreProvider } from "../store/context";
import { createDocumentStore } from "../store/document";
import { DynamicsPanel } from "./DynamicsPanel";
import { ThreeDHostProvider, type ThreeDHost } from "./host";

(globalThis as { React?: typeof React }).React = React;
const dom = new JSDOM(`<!doctype html><div id="root"></div>`);
Object.assign(globalThis, { window: dom.window, document: dom.window.document, CSS: { escape: (s: string) => s } });
const { createRoot } = await import("react-dom/client");

const chrome = (readOnly: boolean): PaneChrome => ({
  title: null,
  setCommands: () => {},
  readOnly: { get: () => (readOnly ? { reason: "This file is read-only.", actions: [] } : null), follow: () => () => {} },
});

function open(readOnly: boolean) {
  const store = createDocumentStore();
  store.setState({ doc: newDocument("line") });
  const page = dom.window.document, root = createRoot(page.getElementById("root")!);
  flushSync(() => root.render(createElement(PaneChromeContext.Provider, { value: chrome(readOnly) }, createElement(ThreeDHostProvider, { value: {} as ThreeDHost }, createElement(DocumentStoreProvider, { store, children: createElement(DynamicsPanel) })))));
  const switchButton = () => page.querySelector(".threed-dyn-primary") as HTMLButtonElement;
  const save = () => page.querySelector("[data-save-physics]") as HTMLButtonElement | null;
  return { store, root, switchButton, save };
}

test("a read-only viewer turns physics on for the session: the file is not written and nothing offers to save it", () => {
  const { store, root, switchButton, save } = open(true);
  try {
    const before = store.getState().doc;
    flushSync(() => switchButton().click());
    assert.equal(store.getState().physicsSession, true);
    assert.equal(switchButton().getAttribute("aria-pressed"), "true", "the switch reads on");
    assert.equal(store.getState().doc, before, "the document is not changed, so nothing is written");
    assert.equal(save(), null, "no offer to save on a file the viewer may not change");
  } finally {
    flushSync(() => root.unmount());
    store.dispose();
  }
});

test("a person who can write the file keeps the setting in it only by saving it", () => {
  const { store, root, switchButton, save } = open(false);
  try {
    const before = store.getState().doc;
    flushSync(() => switchButton().click());
    assert.equal(store.getState().doc, before, "turning it on writes nothing");
    assert.ok(save(), "the offer to save the setting");
    flushSync(() => save()!.click());
    assert.equal(store.getState().physicsSession, null);
    assert.equal(store.getState().doc.dynamics?.activation?.rigid, "always", "saved: the file's own dynamics say it");
    assert.equal(switchButton().getAttribute("aria-pressed"), "true");
    assert.equal(save(), null, "nothing left to save");
  } finally {
    flushSync(() => root.unmount());
    store.dispose();
  }
});
