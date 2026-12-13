// TYPE LAYERS, LAYER STYLES AND BRUSH MASKS IN CODE — golden rewrites in TSX (from a blank `.paint.tsx`), Python and
// Rust (the shipped `Sketch.paint.py|.rs`), through the one write-back. Each edit is made the way the editor makes it
// (`addTypeLayer`, `patchLayer` with `fx`, `addBrushMask`, `addMaskStroke`, `setMaskEnabled`, `invertMask`); each
// written file runs back to the edited document. Then the pixels: a type layer draws real glyphs, a style draws the
// same on a tiled render as on a whole one, and a mask stroke hides what it paints over.
//
// Run:  cd packages/applets/paint && node --import tsx --test src/type-fx-code.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { closeLanguages, repo, runCode, skipPython, skipRust } from "@commandagi/document/code/languages.test-util";
import { DocumentRenderCache } from "@commandagi/2d-core/2d/doccache";
import { addFillLayer, createDocument, patchLayer, stackLayers } from "./document";
import { addShapeLayer } from "./edit";
import { emptyStack, stackMeaning, writeBackStack } from "./code-source";
import { addTypeLayer, typeLayout, typeParams } from "./type/text";
import { registerTypeFacesFromPackage } from "./type/fonts-node";
import { defaultStyle, type LayerStyle } from "./fx/styles";
import { withStyle } from "./studio/LayerExtras";
import { addBrushMask, addMaskStroke, deleteMask, invertMask, maskTop, setMaskEnabled } from "./masks";
import { renderDocument, renderDocumentWithReport } from "./plan";
import type { StrokeParams } from "./brush";

after(closeLanguages);
registerTypeFacesFromPackage();

const MASK_STROKE: StrokeParams = {
  points: [
    { x: 300, y: 0, pressure: 1, t: 0 },
    { x: 300, y: 200, pressure: 1, t: 16 },
  ],
  brush: { kind: "round", size: 80, opacity: 1, flow: 1, spacing: 0.15, jitter: 0 },
  color: [0, 0, 0, 1],
};
const SHADOW = defaultStyle("dropShadow");
const OUTLINE = { ...(defaultStyle("stroke") as Extract<LayerStyle, { type: "stroke" }>), color: [1, 1, 1] as [number, number, number], size: 4 };
const titled = (g: OpGraph) => stackLayers(g).find((id) => g.nodes[id]!.type === "paint.text")!;

test("a blank .paint.tsx takes a type layer, its styles and a brush mask, each written as code", () => {
  const run = (text: string) => (text.trim() ? runCodeSource({ path: "Title.paint.tsx", source: text, inputs: {} }).graph : emptyStack("paint", "Title"));
  const step = (text: string, edit: (g: OpGraph) => OpGraph): string => {
    const before = run(text);
    const next = edit(before);
    const r = writeBackStack(text, "paint", before, next, "Title");
    if (r.kind !== "ok") assert.fail(r.reason);
    assert.equal(stackMeaning(run(r.text), "paint"), stackMeaning(next, "paint"), "the written file declares the edited document");
    return r.text;
  };
  const typed = step("", (g) => addTypeLayer(g, { text: "Harbour\nLights", x: 120, y: 200, size: 96, weight: 700, color: [1, 1, 1, 1] }).graph);
  assert.match(typed.replace(/\n\s*/g, " "), /<textLayer name="Harbour" visible opacity=\{1\} blend="normal" text=\{`Harbour Lights`\} x=\{120\} y=\{200\} size=\{96\} font="Liberation Sans" weight=\{700\} color=\{\[1, 1, 1, 1\]\} align="left" \/>/);
  assert.ok(typed.includes("text={`Harbour\nLights`}"), "two lines are a template literal");
  const tracked = step(typed, (g) => patchLayer(g, titled(g), { tracking: 6, leading: 110 }));
  assert.match(tracked, /\n\s+tracking=\{6\}\n\s+leading=\{110\}\n/, "the Character's tracking and leading are the layer's attributes");

  const styled = step(tracked, (g) => patchLayer(g, titled(g), { fx: [SHADOW, OUTLINE] }));
  assert.match(styled, /<textLayer\s[^>]*>\n\s+<fx>\n\s+<dropShadow color=\{\[0, 0, 0\]\} opacity=\{0.75\} angle=\{120\} distance=\{8\} spread=\{0\} size=\{10\} \/>\n\s+<stroke color=\{\[1, 1, 1\]\} opacity=\{1\} size=\{4\} position="outside" \/>\n\s+<\/fx>\n\s+<\/textLayer>/);

  // The eye on a style is one attribute; a slider on it rewrites one literal.
  const hidden = step(styled, (g) => patchLayer(g, titled(g), { fx: [{ ...SHADOW, visible: false }, OUTLINE] }));
  assert.match(hidden, /<dropShadow [^>]*visible=\{false\}/);
  assert.equal(hidden.replace(" visible={false}", ""), styled);
  const farther = step(styled, (g) => patchLayer(g, titled(g), { fx: [{ ...SHADOW, distance: 20 }, OUTLINE] }));
  assert.equal(farther, styled.replace("distance={8}", "distance={20}"));

  const masked = step(styled, (g) => addBrushMask(g, titled(g)).graph);
  assert.match(masked, /<\/fx>\n\s+<mask>\n\s+<fill name="Mask" visible opacity=\{1\} blend="normal" color=\{\[1, 1, 1, 1\]\} \/>\n\s+<\/mask>/);
  const painted = step(masked, (g) => addMaskStroke(g, titled(g), MASK_STROKE).graph);
  assert.match(painted, /<fill name="Mask" [^>]*>\n\s+<stroke\n\s+points=\{\[\[300, 0, 1, 0\], \[300, 200, 1, 16\]\]\}/);
  const off = step(painted, (g) => setMaskEnabled(g, titled(g), false));
  assert.equal(off, painted.replace("<mask>", "<mask enabled={false}>"));
  const on = step(off, (g) => setMaskEnabled(g, titled(g), true));
  assert.equal(on, painted);
  const inverted = step(painted, (g) => invertMask(g, titled(g)));
  assert.ok(inverted.includes("color={[0, 0, 0, 1]} />") || /<fill name="Mask" [^>]*color=\{\[0, 0, 0, 1\]\}/.test(inverted), inverted);
  assert.ok(inverted.includes("color={[1, 1, 1, 1]}\n"), "the black stroke is white");
  const unmasked = step(painted, (g) => deleteMask(g, titled(g)));
  assert.equal(unmasked, styled);
});

test("a layer holds two styles of one kind, each with its own blend mode and a gradient aligned to the layer", () => {
  const run = (text: string) => (text.trim() ? runCodeSource({ path: "Shade.paint.tsx", source: text, inputs: {} }).graph : emptyStack("paint", "Shade"));
  const step = (text: string, edit: (g: OpGraph) => OpGraph): string => {
    const before = run(text);
    const next = edit(before);
    const r = writeBackStack(text, "paint", before, next, "Shade");
    if (r.kind !== "ok") assert.fail(r.reason);
    assert.equal(stackMeaning(run(r.text), "paint"), stackMeaning(next, "paint"), "the written file declares the edited document");
    return r.text;
  };
  const typed = step("", (g) => addTypeLayer(g, { text: "Shade", x: 20, y: 90, size: 60 }).graph);
  // Two drop shadows: both are written, and the second one's blend mode with them.
  const near = { ...SHADOW, distance: 4, color: [1, 0, 0] as [number, number, number] };
  const far = { ...SHADOW, distance: 24, color: [0, 0, 1] as [number, number, number], blend: "multiply" as const };
  const two = step(typed, (g) => patchLayer(g, titled(g), { fx: [near, far] }));
  assert.equal((two.match(/<dropShadow\b/g) ?? []).length, 2, two);
  const squash = (t: string) => t.replace(/\s+/g, " ");
  assert.match(squash(two), /<dropShadow color=\{\[0, 0, 1\]\} opacity=\{0\.75\} angle=\{120\} distance=\{24\} spread=\{0\} size=\{10\} blend="multiply" \/>/);
  // A gradient overlay runs across the layer's box when its align says so; the canvas stays the default.
  const aligned = step(two, (g) => patchLayer(g, titled(g), { fx: [near, far, { ...defaultStyle("gradientOverlay"), align: "layer" }] }));
  assert.match(squash(aligned), /<gradientOverlay from=\{\[0, 0, 0\]\} to=\{\[1, 1, 1\]\} opacity=\{1\} angle=\{90\} align="layer" \/>/);
  // Removing one of the two leaves the other.
  const one = step(aligned, (g) => patchLayer(g, titled(g), { fx: [far, { ...defaultStyle("gradientOverlay"), align: "layer" }] }));
  assert.equal((one.match(/<dropShadow\b/g) ?? []).length, 1, one);
  assert.match(squash(one), /<dropShadow [^>]*distance=\{24\}/);
});

test("a style's blend mode mixes it inside the layer, not with the layers below; a layer-aligned gradient runs across the layer's box", () => {
  // A red overlay multiplied with the layer's own grey fill: 0.5 × 1 = 0.5 red, and 0.5 × 0 = 0 green and blue.
  let g = createDocument({ width: 40, height: 40 });
  g = addFillLayer(g, [0.5, 0.5, 0.5, 1]).graph;
  const fill = stackLayers(g).at(-1)!;
  const pixel = (graph: OpGraph) => Array.from((renderDocument(graph, {}).data as Float32Array).slice(0, 3)).map((v) => Math.round(v * 100) / 100);
  assert.deepEqual(pixel(patchLayer(g, fill, { fx: [{ ...defaultStyle("colorOverlay"), color: [1, 0, 0], blend: "multiply" }] })), [0.5, 0, 0]);
  assert.deepEqual(pixel(patchLayer(g, fill, { fx: [defaultStyle("colorOverlay")] })), [1, 0, 0], "without a blend mode the overlay is its own colour");

  // A gradient aligned to a shape's box runs black to white across x = 50…150, not across the 200-pixel canvas.
  let shape = createDocument({ width: 200, height: 100 });
  shape = addShapeLayer(shape, { shape: "rect", x: 50, y: 20, w: 100, h: 60, fill: [1, 1, 1, 1] }, "Bar").graph;
  const at = (graph: OpGraph, x: number, y: number) => (renderDocument(graph, {}).data as Float32Array)[(y * 200 + x) * 4]!;
  const layerAligned = patchLayer(shape, stackLayers(shape).at(-1)!, { fx: [{ ...defaultStyle("gradientOverlay"), from: [0, 0, 0], to: [1, 1, 1], angle: 0, align: "layer" }] });
  const onCanvas = patchLayer(shape, stackLayers(shape).at(-1)!, { fx: [{ ...defaultStyle("gradientOverlay"), from: [0, 0, 0], to: [1, 1, 1], angle: 0 }] });
  assert.ok(at(layerAligned, 55, 50) < 0.2, `the layer's box holds the gradient's dark end (${at(layerAligned, 55, 50)})`);
  assert.ok(at(layerAligned, 145, 50) > 0.8, "and its light end");
  assert.ok(at(onCanvas, 55, 50) > 0.2, `across the canvas the same pixel is well into the gradient (${at(onCanvas, 55, 50)})`);
  // Tiled, the layer's box is the same box: tiles agree with the whole render.
  const tiled = renderDocument(layerAligned, {}, { tiles: { cache: new DocumentRenderCache({ maxBytes: 64 * 1024 * 1024, tileSize: 32 }) } }).data as Float32Array;
  const whole = renderDocument(layerAligned, {}).data as Float32Array;
  let worst = 0;
  for (let i = 0; i < whole.length; i++) worst = Math.max(worst, Math.abs(whole[i]! - tiled[i]!));
  assert.ok(worst < 1e-4, `tiles match the whole render (max ${worst})`);
});

test("the newer layer styles have their tags: inner glow, bevel and emboss, satin and pattern overlay are written as code and run back", () => {
  const run = (text: string) => (text.trim() ? runCodeSource({ path: "Kinds.paint.tsx", source: text, inputs: {} }).graph : emptyStack("paint", "Kinds"));
  const step = (text: string, edit: (g: OpGraph) => OpGraph): string => {
    const before = run(text);
    const next = edit(before);
    const r = writeBackStack(text, "paint", before, next, "Kinds");
    if (r.kind !== "ok") assert.fail(r.reason);
    assert.equal(stackMeaning(run(r.text), "paint"), stackMeaning(next, "paint"), "the written file declares the edited document");
    return r.text;
  };
  const typed = step("", (g) => addTypeLayer(g, { text: "Kinds", x: 20, y: 90, size: 60 }).graph);
  const more = step(typed, (g) => patchLayer(g, titled(g), { fx: [defaultStyle("innerGlow"), defaultStyle("bevelEmboss"), defaultStyle("satin"), defaultStyle("patternOverlay")] }));
  for (const tag of ["innerGlow", "bevelEmboss", "satin", "patternOverlay"]) assert.match(more, new RegExp(`<${tag}\\s`), `${tag} in ${more}`);
  // The fx menu adds a second of a kind.
  assert.equal(withStyle(withStyle([], "satin"), "satin").filter((s) => s.type === "satin").length, 2);
});

test("a type layer draws the face's glyphs; point text sits on its baseline anchor; a paragraph wraps in its box", () => {
  const point = typeParams({ id: "t", type: "paint.text", inputs: { text: "Hi", x: 100, y: 80, size: 50, align: "center" } });
  const p = typeLayout(point);
  assert.equal(p.layout.lines.length, 1);
  assert.ok(Math.abs(p.rect.x + p.rect.width / 2 - 100) < 0.5, "centred on x");
  assert.ok(p.rect.y < 80 && p.rect.y + p.rect.height > 80, "the baseline is inside the line");
  const para = typeLayout(typeParams({ id: "t", type: "paint.text", inputs: { text: "one two three four five six", x: 10, y: 10, size: 20, width: 120, height: 200 } }));
  assert.ok(para.layout.lines.length >= 2, "wrapped");
  assert.deepEqual([para.rect.x, para.rect.y, para.rect.width], [10, 10, 120]);

  // Tracking widens the line; leading moves the second line down (both are the layer's own attributes).
  const plain = typeLayout(typeParams({ id: "t", type: "paint.text", inputs: { text: "HARBOUR", x: 0, y: 0, size: 40 } }));
  const tracked = typeLayout(typeParams({ id: "t", type: "paint.text", inputs: { text: "HARBOUR", x: 0, y: 0, size: 40, tracking: 6 } }));
  assert.ok(tracked.rect.width > plain.rect.width + 5 * 7 * 0.9, `tracking widens the line (${plain.rect.width} → ${tracked.rect.width})`);
  const tight = typeLayout(typeParams({ id: "t", type: "paint.text", inputs: { text: "ONE\nTWO", x: 0, y: 0, size: 40 } }));
  const roomy = typeLayout(typeParams({ id: "t", type: "paint.text", inputs: { text: "ONE\nTWO", x: 0, y: 0, size: 40, leading: 120 } }));
  const second = (l: typeof tight) => l.layout.lines[1]!.y;
  assert.ok(second(roomy) - second(tight) > 70, `leading pushes the second line down (${second(tight)} → ${second(roomy)})`);

  let g = createDocument({ width: 200, height: 120 });
  g = addTypeLayer(g, { text: "Hi", x: 20, y: 90, size: 80 }).graph;
  const { surface, report } = renderDocumentWithReport(g, {});
  assert.ok(!report.degradations.some((d) => d.code === "glyph-outlines-unavailable"), JSON.stringify(report.degradations));
  const data = surface.data as Float32Array;
  let ink = 0;
  for (let i = 3; i < data.length; i += 4) ink += data[i]!;
  assert.ok(ink > 400 && ink < 200 * 120 * 0.5, `glyphs, not a box or nothing (${ink})`);
});

test("styles render the same tiled as whole (their reach is declared), and a mask stroke hides the layer under it", () => {
  let g = createDocument({ width: 320, height: 200 });
  g = addFillLayer(g, [0.2, 0.3, 0.5, 1]).graph;
  const t = addTypeLayer(g, { text: "Fx", x: 40, y: 150, size: 140, weight: 700, color: [1, 0.8, 0.2, 1] });
  g = patchLayer(t.graph, t.id, { fx: [{ ...SHADOW, distance: 14, size: 18 }, defaultStyle("outerGlow"), { ...OUTLINE, position: "center" }, defaultStyle("innerShadow"), { ...defaultStyle("gradientOverlay"), opacity: 0.4 }] });
  const whole = renderDocument(g, {}).data as Float32Array;
  const tiled = renderDocument(g, {}, { tiles: { cache: new DocumentRenderCache({ maxBytes: 64 * 1024 * 1024, tileSize: 64 }) } }).data as Float32Array;
  let worst = 0;
  for (let i = 0; i < whole.length; i++) worst = Math.max(worst, Math.abs(whole[i]! - tiled[i]!));
  assert.ok(worst < 1e-4, `tiles match the whole render (max ${worst})`);

  const m = addBrushMask(g, t.id);
  const hiddenStrip = addMaskStroke(m.graph, t.id, { ...MASK_STROKE, points: MASK_STROKE.points.map((p) => ({ ...p, x: 90 })) }).graph;
  assert.ok(maskTop(hiddenStrip, t.id), "the mask moved to the stroke");
  const before = renderDocument(g, {}), after_ = renderDocument(hiddenStrip, {});
  const px = (s: typeof before, x: number, y: number) => Array.from((s.data as Float32Array).slice((y * 320 + x) * 4, (y * 320 + x) * 4 + 3));
  assert.deepEqual(px(after_, 90, 120).map((v) => Math.round(v * 100) / 100), [0.2, 0.3, 0.5], "under the stroke only the fill shows");
  assert.notDeepEqual(px(before, 90, 120).map((v) => Math.round(v * 100) / 100), [0.2, 0.3, 0.5], "the type was there");
});

const style = <T extends LayerStyle["type"]>(t: T) => defaultStyle(t) as Extract<LayerStyle, { type: T }>;

test("the newer layer styles draw, and each tiles like the whole render", () => {
  const W = 200, H = 120;
  const shaped = (fill: [number, number, number, number], fx: LayerStyle[], size = { x: 60, y: 40, w: 80, h: 40 }) => {
    const g = createDocument({ width: W, height: H });
    const { graph, id } = addShapeLayer(g, { shape: "rect", ...size, fill }, "Box");
    return { graph: patchLayer(graph, id, { fx }), id };
  };
  const px = (d: Float32Array, x: number, y: number) => Array.from(d.slice((y * W + x) * 4, (y * W + x) * 4 + 3));
  // Inner glow: a red light inside the edge, the middle untouched.
  const glow = shaped([1, 1, 1, 1], [{ ...style("innerGlow"), color: [1, 0, 0], size: 10, opacity: 1 }]).graph;
  const glowPix = renderDocument(glow, {}).data as Float32Array;
  assert.ok(px(glowPix, 61, 60)[1]! < 0.8 && px(glowPix, 61, 60)[0]! > 0.95, "the edge picks up the glow's red");
  assert.ok(px(glowPix, 100, 60)[1]! > 0.95, "the middle does not");

  // Bevel and emboss: one side of the edge catches the light, the opposite side falls into shadow.
  const bevel = shaped([0.5, 0.5, 0.5, 1], [{ ...style("bevelEmboss"), size: 8, opacity: 1, highlight: [1, 1, 1], shadow: [0, 0, 0] }]).graph;
  const bevelPix = renderDocument(bevel, {}).data as Float32Array;
  const lights: number[] = [];
  for (let x = 61; x < 139; x++) for (const y of [41, 78]) lights.push(px(bevelPix, x, y)[0]!);
  assert.ok(Math.max(...lights) > 0.6 && Math.min(...lights) < 0.4, `both light and shade on the bevel (${Math.min(...lights)} … ${Math.max(...lights)})`);

  // Satin: a soft dark band inside one edge of the layer.
  const satin = shaped([0.5, 0.5, 0.5, 1], [{ ...style("satin"), color: [0, 0, 0], opacity: 1, size: 10, distance: 10 }]).graph;
  const satinPix = renderDocument(satin, {}).data as Float32Array;
  let darkest = 1;
  for (let x = 61; x < 139; x++) for (let y = 41; y < 79; y++) darkest = Math.min(darkest, px(satinPix, x, y)[0]!);
  assert.ok(darkest < 0.3, `satin darkens a band inside the layer (${darkest})`);

  // Pattern overlay: a checker, so neighbouring tiles of the same layer differ.
  const pattern = shaped([1, 1, 1, 1], [{ ...style("patternOverlay"), pattern: "checks", color: [1, 0, 0], size: 8 }]).graph;
  const patPix = renderDocument(pattern, {}).data as Float32Array;
  const a = px(patPix, 64, 60), b = px(patPix, 72, 60);
  assert.ok((a[1]! < 0.2 && b[1]! > 0.8) || (b[1]! < 0.2 && a[1]! > 0.8), `an inked tile beside a clear one (${a} / ${b})`);

  // Each new kind declares its reach, so its tiles match the whole render.
  const all = shaped([0.5, 0.5, 0.5, 1], [
    { ...style("dropShadow"), distance: 14, size: 18 },
    { ...style("outerGlow"), size: 12 },
    { ...style("innerGlow"), size: 12 },
    { ...style("bevelEmboss"), size: 8, soften: 4 },
    { ...style("satin") },
    { ...style("innerShadow") },
    { ...style("stroke"), position: "center" },
    { ...style("gradientOverlay"), opacity: 0.4 },
    { ...style("patternOverlay") },
  ]).graph;
  const whole = renderDocument(all, {}).data as Float32Array;
  const tiled = renderDocument(all, {}, { tiles: { cache: new DocumentRenderCache({ maxBytes: 64 * 1024 * 1024, tileSize: 64 }) } }).data as Float32Array;
  let worst = 0;
  for (let i = 0; i < whole.length; i++) worst = Math.max(worst, Math.abs(whole[i]! - tiled[i]!));
  assert.ok(worst < 1e-4, `tiles match the whole render (max ${worst})`);
});

for (const { lang, skip: noToolchain } of [{ lang: "py" as const, skip: skipPython }, { lang: "rs" as const, skip: skipRust }]) {
  const file = `Sketch.paint.${lang}`;
  const path = repo(`working/home+user-commandagi+examples/2d/code/${file}`);
  const skip = noToolchain || (!existsSync(path) && `${file} is not written yet`);
  const source = skip ? "" : readFileSync(path, "utf8");
  test(`${file}: a type layer, its styles and a brush mask are written in the file's language and run back`, { skip }, async () => {
    const run = async (text: string) => (await runCode(file, text)).graph;
    const step = async (text: string, edit: (g: OpGraph) => OpGraph) => {
      const before = await run(text);
      const next = edit(before);
      const r = writeBackStack(text, "paint", before, next, "Sketch", new Set(), { language: lang });
      if (r.kind !== "ok") assert.fail(r.reason);
      assert.equal(stackMeaning(await run(r.text), "paint"), stackMeaning(next, "paint"), "the written file declares the edited document");
      return r.text;
    };
    const typed = await step(source, (g) => addTypeLayer(g, { text: "Harbour", x: 40, y: 80, size: 48 }).graph);
    assert.match(typed, lang === "py" ? /textLayer\(/ : /text_layer\(\[\]\)/);
    const styled = await step(typed, (g) => patchLayer(g, titled(g), { fx: [SHADOW, OUTLINE] }));
    assert.match(styled.replace(/\s+/g, " "), lang === "py" ? /fx\( dropShadow\(/ : /fx\(\[ ?drop_shadow\(\)/);
    const farther = await step(styled, (g) => patchLayer(g, titled(g), { fx: [{ ...SHADOW, distance: 20 }, OUTLINE] }));
    assert.equal(farther, styled.replace(lang === "py" ? "distance=8" : '.attr("distance", 8)', lang === "py" ? "distance=20" : '.attr("distance", 20)'));
    // A style's blend mode and a gradient's layer alignment are attributes like a distance: written and run back.
    const blended = await step(farther, (g) =>
      patchLayer(g, titled(g), { fx: [{ ...SHADOW, distance: 20, blend: "multiply" }, OUTLINE, { ...defaultStyle("gradientOverlay"), align: "layer" }] }),
    );
    assert.match(blended.replace(/\s+/g, " "), lang === "py" ? /blend="multiply"/ : /\.attr\("blend", "multiply"\)/);
    assert.match(blended.replace(/\s+/g, " "), lang === "py" ? /align="layer"/ : /\.attr\("align", "layer"\)/);
    // The newer styles' tags, in the file's own spelling.
    const kinds = await step(farther, (g) => patchLayer(g, titled(g), { fx: [{ ...SHADOW }, OUTLINE, defaultStyle("innerGlow"), defaultStyle("patternOverlay"), defaultStyle("bevelEmboss"), defaultStyle("satin")] }));
    for (const [py, rs] of [["innerGlow", "inner_glow"], ["patternOverlay", "pattern_overlay"], ["bevelEmboss", "bevel_emboss"], ["satin", "satin"]])
      assert.match(kinds, new RegExp(lang === "py" ? `${py}\\(` : `${rs}\\(`), `${py} in ${file}`);
    const masked = await step(styled, (g) => addBrushMask(g, titled(g)).graph);
    const painted = await step(masked, (g) => addMaskStroke(g, titled(g), MASK_STROKE).graph);
    const off = await step(painted, (g) => setMaskEnabled(g, titled(g), false));
    assert.match(off, lang === "py" ? /enabled=False/ : /\.attr\("enabled", false\)/);
  });
}

test("a crop and the Move tool move a type layer's anchor (its words stay words)", async () => {
  const { cropPainting, moveContent } = await import("./edit");
  const t = addTypeLayer(createDocument({ width: 400, height: 300 }), { text: "Hi", x: 100, y: 120, size: 40 });
  const cropped = cropPainting(t.graph, { x: 30, y: 20, width: 200, height: 150 });
  assert.deepEqual([cropped.nodes[t.id]!.inputs.x, cropped.nodes[t.id]!.inputs.y], [70, 100]);
  const moved = moveContent(cropped, t.id, 5, -10).graph;
  assert.deepEqual([moved.nodes[t.id]!.inputs.x, moved.nodes[t.id]!.inputs.y, moved.nodes[t.id]!.type], [75, 90, "paint.text"]);
});
