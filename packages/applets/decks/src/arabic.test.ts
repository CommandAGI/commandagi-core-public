/**
 * ARABIC ON A SLIDE — joined, right to left, and the same in the editor's SVG and the PDF.
 *
 * Base-14 has no Arabic glyphs, so before the script faces (`fonts.ts`) each letter was placed alone, in logical
 * order, and the PDF dropped the run. These cases fail if the shaping layout or either backend's outlines is lost.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { SceneNode, SceneText } from "@commandagi/2d-core/2d/scene";
import { deckFromOutline, resolveSlide, slideIds } from "./document";
import { renderSlide } from "./export";
import { exportDeckPdf } from "./export-pdf";
import { layoutText } from "@commandagi/2d-core/text";
import { deckMetricsProvider, loadScriptFaces } from "./fonts";
import { compileSlideScene } from "./scene";

// The ar translation of the title placeholder, and a Latin subtitle on the same slide.
const TITLE = "انقر لإضافة عنوان";
const ARABIC = /[؀-ۿ]/;

const texts = (nodes: readonly SceneNode[]): SceneText[] =>
  nodes.flatMap((n) => (n.kind === "text" ? [n] : n.kind === "group" ? texts(n.children) : []));

test("an Arabic title is shaped, ordered right to left, and drawn from outlines in the SVG and the PDF", async () => {
  assert.equal(await loadScriptFaces(), true, "the faces load from the package on Node");
  const g = deckFromOutline(TITLE, "Hello world", []);
  const slide = resolveSlide(g, slideIds(g)[0]!);

  const title = texts(compileSlideScene(slide).scene.nodes).find((t) => t.layout.plainText === TITLE)!;
  assert.ok(title, "the title is a text node");
  const plan = title.layout;
  assert.deepEqual(plan.missingCodepoints, [], "every Arabic letter has a glyph");
  const glyphs = plan.lines.flatMap((l) => l.runs.flatMap((r) => r.glyphs));
  const arabicRuns = plan.lines.flatMap((l) => l.runs).filter((r) => ARABIC.test(String.fromCodePoint(r.glyphs[0]!.codepoint)));
  assert.ok(arabicRuns.length && arabicRuns.every((r) => r.direction === "rtl" && r.font.resolved === "Noto Sans Arabic"));

  // Joined: the noon of انقر is initial, the first noon of عنوان medial and its last isolated (after an alef, which
  // does not join forward). The face draws noon as a dotless skeleton and a dot (`ccmp`), so each noon is a cluster
  // of two glyphs: three positions, three skeletons.
  const noonClusters = [...new Set(glyphs.filter((x) => x.codepoint === 0x0646).map((x) => x.cluster))];
  assert.equal(noonClusters.length, 3);
  const skeletons = noonClusters.map((c) => {
    const cluster = glyphs.filter((x) => x.cluster === c);
    assert.equal(cluster.length, 2, "skeleton and dot");
    const [dot, skeleton] = [...cluster].sort((a, b) => a.advance - b.advance);
    // The dot sits over its own skeleton, not over the next letter: its origin is inside the skeleton's advance.
    const at = dot!.x - skeleton!.x;
    assert.ok(at >= 0 && at <= skeleton!.advance, `the dot is over its noon (${at.toFixed(1)} of ${skeleton!.advance.toFixed(1)})`);
    return skeleton!.glyphId;
  });
  assert.equal(new Set(skeletons).size, 3, "a letter takes its positional form");
  // lam-alef is mandatory (rlig). This face writes it as a contextual form of the alef: the hamza-alef after the lam
  // (its skeleton; the hamza is a mark) is not the one a beh joins to.
  const alefAfter = (word: string) =>
    layoutText(
      { runs: [{ text: word, style: title.layout.lines[0]!.runs[0]!.style }], align: "start", direction: "auto", verticalAlign: "top", overflow: "visible" },
      { provider: deckMetricsProvider() },
    )
      .lines.flatMap((l) => l.runs.flatMap((r) => r.glyphs))
      .filter((x) => x.codepoint === 0x0625)
      .sort((a, b) => b.advance - a.advance)[0]!.glyphId; // the alef, not its hamza mark
  assert.notEqual(alefAfter("لإ"), alefAfter("بإ"), "lam-alef takes its required form");
  // Right to left: the first letter of the line sits to the right of the last one.
  const first = glyphs.find((x) => x.cluster === 0)!;
  const last = glyphs.find((x) => x.cluster === TITLE.length - 1)!;
  assert.ok(first.x > last.x, "the line reads right to left");

  const svg = renderSlide(slide);
  assert.ok(!/<tspan[^>]*>[^<]*[؀-ۿ]/.test(svg.svg), "no Arabic is left to the viewer as positioned characters");
  assert.ok(svg.svg.includes(">Hello world</tspan>"), "the Latin subtitle stays selectable text");
  const codes = (r: { report: { degradations: { code: string }[] } }) => r.report.degradations.map((d) => d.code);
  assert.ok(codes(svg).includes("text-outlined"));
  assert.ok(!codes(svg).includes("text-reshaped-by-platform"));

  const pdf = await exportDeckPdf(g);
  assert.ok(codes(pdf).includes("text-outlined"));
  for (const lost of ["text-unencodable", "codepoints-missing"]) assert.ok(!codes(pdf).includes(lost), `the PDF reports ${lost}`);
  assert.ok(pdf.bytes.length > 1000);
});
