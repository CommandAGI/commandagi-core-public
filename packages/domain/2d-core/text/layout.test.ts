// The text layout engine, checked against PUBLISHED values rather than its own output.
//
// The advance widths asserted below come from the Adobe Core 14 AFM files, not from this code: a
// Helvetica capital A IS 667/1000 em, and `layoutText` either agrees with the published metric or it
// is wrong. The bidi cases come from the UAX#9 conformance examples. That is the point of the rule in
// docs/ops/ENGINEERING_LESSONS.md — a test written from current output locks the bug in.

import { strict as assert } from "node:assert";
import { test } from "node:test";
import { layoutText } from "./layout.js";
import { anchorOrigin } from "./anchor.js";
import { TextLayoutCache } from "./cache.js";
import { builtinMetricsProvider } from "./metrics.js";
import { bidi, reorderVisual } from "./bidi.js";
import { lineBreakOpportunities } from "./linebreak.js";
import type { TextBlock, TextStyle } from "./types.js";

const style = (over: Partial<TextStyle> = {}): TextStyle => ({
  font: { family: "Helvetica", weight: 400, style: "normal" },
  sizePx: 100,
  lineHeight: 1.2,
  ...over,
});

const block = (text: string, over: Partial<TextBlock> = {}): TextBlock => ({
  runs: [{ text, style: style() }],
  align: "start",
  direction: "auto",
  verticalAlign: "top",
  overflow: "visible",
  ...over,
});

test("advances match the published Helvetica AFM widths", () => {
  const plan = layoutText(block("AV"));
  const glyphs = plan.lines[0]!.runs[0]!.glyphs;
  // Helvetica: A = 667, V = 667 (per 1000 em) -> 66.7px each at size 100.
  assert.equal(Math.round(glyphs[0]!.advance * 10) / 10, 66.7);
  assert.equal(Math.round(glyphs[1]!.advance * 10) / 10, 66.7);
  assert.equal(Math.round(plan.lines[0]!.width * 10) / 10, 133.4);
});

test("Times-Roman is a different published table, not a scaled Helvetica", () => {
  const plan = layoutText({
    ...block("A"),
    runs: [{ text: "A", style: style({ font: { family: "Times", weight: 400, style: "normal" } }) }],
  });
  // Times-Roman A = 722/1000; Helvetica A = 667/1000. If these ever agree, the face is not being used.
  assert.equal(Math.round(plan.lines[0]!.runs[0]!.glyphs[0]!.advance * 10) / 10, 72.2);
});

test("bold selects the bold metrics", () => {
  const regular = layoutText({
    ...block("f"),
    runs: [{ text: "f", style: style() }],
  });
  const bold = layoutText({
    ...block("f"),
    runs: [
      { text: "f", style: style({ font: { family: "Helvetica", weight: 700, style: "normal" } }) },
    ],
  });
  // Helvetica f = 278, Helvetica-Bold f = 333.
  assert.equal(Math.round(regular.lines[0]!.runs[0]!.glyphs[0]!.advance), 28);
  assert.equal(Math.round(bold.lines[0]!.runs[0]!.glyphs[0]!.advance), 33);
});

test("explicit newlines produce hard line breaks", () => {
  const plan = layoutText(block("a\nb\nc"));
  assert.equal(plan.lines.length, 3);
  assert.ok(plan.lines.every((l) => l.hardBreak));
  assert.equal(plan.lines[1]!.y, plan.lines[0]!.height);
});

test("wrapping breaks at a space, not mid-word", () => {
  // "AA AA" at size 100 is 66.7*4 + 27.8 = 294.6; a 200px box must break at the space.
  const plan = layoutText(block("AA AA", { width: 200 }));
  assert.equal(plan.lines.length, 2);
  assert.equal(plan.plainText.slice(plan.lines[0]!.start, plan.lines[0]!.end).trim(), "AA");
  assert.equal(plan.lines[1]!.hardBreak, true);
});

test("trailing whitespace is not counted in a line's width", () => {
  const bare = layoutText(block("AA"));
  const trailing = layoutText(block("AA   "));
  assert.equal(Math.round(bare.lines[0]!.width), Math.round(trailing.lines[0]!.width));
});

test("centre alignment shifts by half the slack", () => {
  const plan = layoutText(block("AA", { width: 400, align: "center" }));
  const line = plan.lines[0]!;
  assert.equal(Math.round(line.x), Math.round((400 - line.width) / 2));
  assert.equal(Math.round(line.runs[0]!.glyphs[0]!.x), Math.round(line.x));
});

test("vertical centring offsets every glyph, not just the line box", () => {
  const plan = layoutText(block("A", { height: 500, verticalAlign: "middle" }));
  const line = plan.lines[0]!;
  const expected = (500 - line.height) / 2;
  assert.equal(Math.round(line.y), Math.round(expected));
  assert.equal(Math.round(line.runs[0]!.glyphs[0]!.y), Math.round(expected + line.baseline));
});

test("a plan digests by content, not by identity", () => {
  assert.equal(layoutText(block("hello")).digest, layoutText(block("hello")).digest);
  assert.notEqual(layoutText(block("hello")).digest, layoutText(block("hellp")).digest);
});

test("an unknown family is reported as a substitution, never silently used", () => {
  const plan = layoutText({
    ...block("A"),
    runs: [
      { text: "A", style: style({ font: { family: "Nonexistent Grotesk", weight: 400, style: "normal" } }) },
    ],
  });
  assert.equal(plan.substitutions.length, 1);
  assert.equal(plan.substitutions[0]!.requested, "Nonexistent Grotesk");
  assert.equal(plan.fonts[0]!.source, "substituted");
});

test("non-Latin advances are flagged as approximate rather than claimed exact", () => {
  const plan = layoutText(block("漢字"));
  assert.equal(plan.approximateAdvances, 2);
  const provider = builtinMetricsProvider();
  const a = provider.advance({ family: "Helvetica", weight: 400, style: "normal" }, 0x6f22);
  assert.equal(a.exact, false);
  assert.equal(a.advance, 1); // one em, the CJK convention
});

test("bidi resolves an RTL paragraph and reorders it visually", () => {
  const cps = [..."אבג abc"].map((c) => c.codePointAt(0)!);
  const res = bidi(cps);
  assert.equal(res.paragraphLevel, 1);
  const order = reorderVisual(res.levels, 0, cps.length);
  // The Latin word keeps its own left-to-right order inside an RTL paragraph.
  const latin = order.filter((i) => cps[i]! >= 0x61 && cps[i]! <= 0x7a);
  assert.deepEqual(latin, [4, 5, 6]);
  // ...and the Hebrew word is reversed relative to logical order.
  const hebrew = order.filter((i) => cps[i]! >= 0x5d0 && cps[i]! <= 0x5ea);
  assert.deepEqual(hebrew, [2, 1, 0]);
});

test("a Latin paragraph containing one Hebrew word stays LTR overall", () => {
  const cps = [..."a אב b"].map((c) => c.codePointAt(0)!);
  const res = bidi(cps);
  assert.equal(res.paragraphLevel, 0);
  assert.equal(res.levels[0], 0);
  assert.equal(res.levels[2]! % 2, 1);
});

test("line-break opportunities land after spaces and hyphens, never before a full stop", () => {
  const cps = [...[..."ab cd-ef."].map((c) => c.codePointAt(0)!)];
  const ops = lineBreakOpportunities(cps);
  assert.equal(ops[3], "allowed"); // before 'c', i.e. after the space
  assert.equal(ops[6], "allowed"); // after the hyphen
  assert.equal(ops[8], "prohibited"); // never before the final '.'
  assert.equal(ops[cps.length], "mandatory");
});

test("ellipsis overflow appends a real measured glyph", () => {
  const plan = layoutText(block("A\nB\nC", { height: 150, overflow: "ellipsis" }));
  assert.equal(plan.lines.length, 1);
  assert.equal(plan.lines[0]!.truncated, true);
  const glyphs = plan.lines[0]!.runs[0]!.glyphs;
  assert.equal(glyphs[glyphs.length - 1]!.codepoint, 0x2026);
  assert.ok(glyphs[glyphs.length - 1]!.advance > 0);
});

test("anchorOrigin centres the INK box, not the line box — which is where leading hides", () => {
  // A line box carries leading and leading is not ink, so centring the line box leaves glyphs looking
  // low by half of it. This arithmetic was wrong in the first lens compiled against `layoutText`:
  // value labels sat 6.58px below their gridline, and axis baselines pushed descenders out of frame.
  // It is asserted here as arithmetic on the plan's own measurements, because a test that reads the
  // anchored output back would agree with whatever the helper did.
  const plan = layoutText({
    runs: [{ text: "Hxy", style: { font: { family: "Helvetica", weight: 400, style: "normal" }, sizePx: 10 } }],
    align: "start",
    direction: "ltr",
    verticalAlign: "top",
    overflow: "visible",
  });
  const line = plan.lines[0]!;
  const at = { x: 100, y: 50 };

  assert.equal(anchorOrigin(plan, at, "left", "top").y, 50);
  assert.equal(anchorOrigin(plan, at, "left", "bottom").y, 50 - plan.height);
  // `baseline` puts the FIRST BASELINE on the point.
  assert.equal(anchorOrigin(plan, at, "left", "baseline").y, 50 - line.baseline);
  // `middle` centres ascent..descent about the point, which is strictly different from centring the
  // line box whenever there is leading — and there usually is.
  const middle = anchorOrigin(plan, at, "left", "middle").y;
  assert.equal(middle, 50 - (line.baseline - line.ascent + (line.ascent + line.descent) / 2));
  const lineBoxCentred = 50 - plan.height / 2;
  assert.notEqual(middle, lineBoxCentred, "the two differ, which is the whole point of the choice");

  // Horizontal is the measured width, so a right-aligned label ENDS at the point.
  assert.equal(anchorOrigin(plan, at, "right", "top").x + plan.width, 100);
  assert.equal(anchorOrigin(plan, at, "center", "top").x, 100 - plan.width / 2);
  assert.equal(anchorOrigin(plan, at, "left", "top").x, 100);
});

test("the layout cache keys on the PROVIDER too, not just the text", () => {
  // The trap this closes is the one `TextLayoutPlan.digest` closes downstream: the same string against
  // two metrics providers is genuinely two layouts, and a cache keyed on text alone would serve one
  // where the other was asked for. Closing it in the digest and reopening it in the cache would be
  // worse than having no cache.
  const cache = new TextLayoutCache({ max: 4 });
  const block = {
    runs: [
      { text: "Total", style: { font: { family: "Helvetica", weight: 400, style: "normal" as const }, sizePx: 12 } },
    ],
    align: "start" as const,
    direction: "ltr" as const,
    verticalAlign: "top" as const,
    overflow: "visible" as const,
  };

  const a = cache.layout(block);
  const b = cache.layout(block);
  assert.equal(a, b, "the same request returns the SAME plan object");
  assert.deepEqual(cache.stats().hits, 1);

  // A different provider is a different layout, and must miss.
  const other = { ...builtinMetricsProvider(), id: "test/other-metrics" };
  const c = cache.layout(block, { provider: other });
  assert.notEqual(c, a);
  assert.equal(cache.stats().misses, 2);

  // …and a different tab width, which changes where a tab stop lands.
  cache.layout(block, { tabSizeEm: 8 });
  assert.equal(cache.stats().misses, 3);
});

test("the layout cache is BOUNDED, and evicts least-recently-used", () => {
  // A chart's labels are a small working set; a document's are not. An unbounded map keyed on text is
  // a leak with a plausible excuse.
  const cache = new TextLayoutCache({ max: 2 });
  const of = (text: string) => ({
    runs: [
      { text, style: { font: { family: "Helvetica", weight: 400, style: "normal" as const }, sizePx: 12 } },
    ],
    align: "start" as const,
    direction: "ltr" as const,
    verticalAlign: "top" as const,
    overflow: "visible" as const,
  });

  const first = cache.layout(of("a"));
  cache.layout(of("b"));
  // Touch "a" so "b" becomes the oldest, which is what makes this LRU rather than FIFO.
  assert.equal(cache.layout(of("a")), first);
  cache.layout(of("c"));

  assert.equal(cache.stats().size, 2);
  assert.equal(cache.stats().evictions, 1);
  // "a" was touched after "b" was inserted, so "b" is what left. That is the assertion that separates
  // LRU from FIFO: under FIFO the eviction would have taken "a", the entry most recently asked for.
  assert.equal(cache.layout(of("a")), first, "the recently used entry survived");
  const beforeB = cache.stats().misses;
  cache.layout(of("b"));
  assert.equal(cache.stats().misses, beforeB + 1, "and 'b' is gone — it was the least recently used");
});

test("kerning none keeps the plain advances; auto applies the provider's pairs", () => {
  const base = builtinMetricsProvider();
  const provider = { ...base, kern: (_f: unknown, l: number, r: number) => (l === 65 && r === 86 ? -0.08 : 0) };
  const auto = layoutText(block("AV"), { provider });
  const none = layoutText({ ...block("AV"), runs: [{ text: "AV", style: style({ kerning: "none" }) }] }, { provider });
  const v = (p: typeof auto) => p.lines[0]!.runs[0]!.glyphs[1]!.x;
  assert.ok(Math.abs(v(auto) - (66.7 - 8)) < 1e-6, `kerned V at ${v(auto)}`);
  assert.ok(Math.abs(v(none) - 66.7) < 1e-6, `unkerned V at ${v(none)}`);
  assert.match(none.shaper.kerning, /1 pair\(s\) left unkerned/);
  assert.notEqual(auto.digest, none.digest);
});

test("paragraph indents narrow the wrap and shift the lines; spacing separates paragraphs", () => {
  // Helvetica at 100 px: "a" is 55.6 wide, a space 27.8; each line box is 120 tall (lineHeight 1.2).
  const para = { indentLeft: 10, indentRight: 20, firstLineIndent: 30, spaceBefore: 7, spaceAfter: 5 };
  const plan = layoutText(block("a a a\na", { width: 230, paragraph: para }));
  // The first line may fill 230 - 10 - 20 - 30 = 170: "a a" (138.9) fits, "a a a" (222.4) does not.
  assert.deepEqual(plan.lines.map((l) => l.end - l.start), [4, 1, 1]);
  assert.deepEqual(plan.lines.map((l) => l.x), [40, 10, 40]);
  assert.equal(plan.lines[0]!.runs[0]!.glyphs[0]!.x, 40);
  // Paragraph 1 (lines 0-1) ends: +5 after it, +7 before paragraph 2.
  assert.deepEqual(plan.lines.map((l) => l.y), [0, 120, 252]);
  assert.equal(plan.height, 372);
});

test("a hanging indent and right alignment within the indents; point type still shifts", () => {
  const hang = layoutText(block("a a", { width: 120, paragraph: { indentLeft: 40, firstLineIndent: -40 } }));
  assert.deepEqual(hang.lines.map((l) => l.x), [0, 40]);
  const right = layoutText(block("a", { width: 200, align: "right", paragraph: { indentRight: 30 } }));
  assert.ok(Math.abs(right.lines[0]!.x - (200 - 30 - 55.6)) < 1e-6);
  assert.ok(Math.abs(right.width - (200 - 30)) < 1e-6);
});
