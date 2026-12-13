/**
 * The theme is a view setting: a KiCad schematic (a real one, recorded from KiCad's examples) drawn on the dark sheet
 * holds none of KiCad's colours, and the SVG plot an export writes keeps its white paper in any theme.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SchDocument } from "../model/sch-doc";
import { plotSchSvg } from "../export/plot-sch";
import { renderSchSvg, SCH_COLORS } from "./sch-scene";
import { DARK_SHEET, sheetInTheme, sheetPalette, tokenRgb } from "./sch-theme";

const FIXTURE = new URL("../../../../../../tests/workbench/fixtures/previews/ecc83-pp.kicad_sch", import.meta.url);
// A dark page's tokens: every token a different grey, so a swap is visible in the output.
const tokens = [...new Set(Object.values(DARK_SHEET).map((list) => list[0]!))];
const rgb = (token: string) => {
  const i = tokens.indexOf(token);
  if (i < 0) return null;
  const v = (i + 1) / 40;
  return [v, v, v];
};

test("a KiCad schematic on the dark sheet holds none of KiCad's colours; its plot keeps them", () => {
  const doc = SchDocument.parse(readFileSync(FIXTURE, "utf8"));
  const { svg } = renderSchSvg(doc, { background: SCH_COLORS.background });
  const kicad = new Set(Object.values(SCH_COLORS).map((c) => c.toLowerCase()));
  const used = (s: string) => [...s.matchAll(/"(#[0-9a-f]{6})"/gi)].map((m) => m[1]!.toLowerCase());
  assert.ok(used(svg).filter((c) => kicad.has(c)).length > 10, "the sheet is drawn in KiCad's colours");

  const dark = sheetInTheme(svg, sheetPalette("dark", rgb));
  assert.deepEqual(used(dark).filter((c) => kicad.has(c)), []);
  assert.ok(used(dark).includes(sheetPalette("dark", rgb).background), "the paper is the dark sheet's ground");
  assert.equal(sheetInTheme(svg, sheetPalette("light", rgb)), svg);
  // A page without the shell's tokens has no dark sheet.
  assert.equal(sheetPalette("dark", () => null), SCH_COLORS);

  assert.ok(used(plotSchSvg(doc)).includes(SCH_COLORS.background.toLowerCase()), "the plot is on white paper");
});

test("both pages' dark tokens give the dark sheet: the workbench's (H S% L%) and the web app's (hex)", () => {
  // The tokens each page defines on its dark theme, read from its own stylesheet: the first rule's block that a
  // selector of `head` opens.
  const block = (file: string, head: RegExp) => {
    const css = readFileSync(new URL(file, import.meta.url), "utf8");
    const at = css.search(head);
    assert.ok(at >= 0, `${file} has ${head}`);
    const body = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
    return new Map([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!]));
  };
  const pages = {
    // style.css: the shell's own tokens; its first `:root` block is the dark theme.
    workbench: block("../../../../../appkit/workbench/style.css", /:root\s*\{/),
    // tokens.css: the web app's, under `[data-theme="dark"]` (lib/theme.ts stamps it on <html>).
    web: block("../../../../../appkit/ui/src/styles/tokens.css", /\[data-theme="dark"\]\s*\{/),
  };
  for (const [page, tokens] of Object.entries(pages)) {
    const dark = sheetPalette("dark", (t) => (tokens.has(t) ? tokenRgb(tokens.get(t)!) : null));
    assert.notEqual(dark, SCH_COLORS, `${page}: a dark sheet, not white paper`);
    assert.ok(dark.background < "#404040", `${page}: the paper is dark (${dark.background})`);
  }
});
