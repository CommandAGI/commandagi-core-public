/**
 * A file this page cannot write says so when it opens, in the shell's words, with the way forward; and a problem says
 * what failed: the edit was not saved, or the code did not run (owner, 2026-11-21: a drag on a file shared to view
 * read "The code was not written or did not run: office-1970s.3d.tsx cannot be written here").
 *
 * Run: cd packages/applets/3d-design && node --import tsx --test src/ui/ui/read-only-banner.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CodeSourceBanners } from "../../../../../appkit/appkit-ui/_shared/CodeSourceBanners";
import { PaneChromeContext, type PaneChrome } from "@commandagi/appkit-ui/paneChrome";
import "../../messages";

(globalThis as { React?: typeof React }).React = React;

const reason = "office-1970s.3d.tsx is in CommandAGI's Drive, which you may read but not change. Ask CommandAGI to share its folder with you to edit.";
const chrome = (note: { reason: string; actions: { id: string; label: string; run: () => void }[] } | null): PaneChrome => ({
  title: null,
  setCommands: () => {},
  readOnly: { get: () => note, follow: () => () => {} },
});
const banners = (c: PaneChrome, props: Partial<Parameters<typeof CodeSourceBanners>[0]> = {}) =>
  renderToStaticMarkup(createElement(PaneChromeContext.Provider, { value: c }, createElement(CodeSourceBanners, { file: "office-1970s.3d.tsx", problem: null, blocked: null, ...props })));

test("a file that cannot be written says why and offers a copy before any edit", () => {
  const html = banners(chrome({ reason, actions: [{ id: "copy", label: "Save a copy to your Drive", run: () => {} }] }));
  assert.match(html, /data-read-only=""/);
  assert.ok(html.includes("you may read but not change"), "the reason, in plain words");
  assert.match(html, /data-read-only-action="copy"[^>]*>Save a copy to your Drive</);
  assert.doesNotMatch(html, /did not run/);
  assert.doesNotMatch(banners(chrome(null)), /data-read-only/, "a file that can be written has no note");
});

test("a problem says whether the edit was not saved or the code did not run", () => {
  const c = chrome(null);
  assert.ok(banners(c, { problem: "HTTP 503", problemKind: "write" }).includes("Your edit was not saved: HTTP 503"));
  assert.ok(banners(c, { problem: "line 3: x is not defined", problemKind: "run" }).includes("The code did not run: line 3: x is not defined"));
});
