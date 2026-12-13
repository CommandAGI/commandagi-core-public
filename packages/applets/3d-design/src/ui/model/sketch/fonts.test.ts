import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { SKETCH_FONTS, loadSketchFont } from "./fonts";
import { loadFont, textToContours } from "./text";

test("every shipped typeface parses, outlines text, and carries its licence", async () => {
  for (const f of SKETCH_FONTS) {
    assert.ok(existsSync(new URL(`../../../../fonts/${f.id}.LICENSE`, import.meta.url)), `${f.id} has its licence`);
    const font = await loadSketchFont(f.id);
    const contours = textToContours(font, "Ag", 10);
    assert.ok(contours.length >= 3, `${f.id}: "Ag" is ${contours.length} contours`);
    const ys = contours.flat().map((p) => p[1]);
    assert.ok(Math.max(...ys) > 6 && Math.max(...ys) < 10, `${f.id}: a capital stands about 7 mm tall at 10 mm (${Math.max(...ys)})`);
    assert.ok(Math.min(...ys) < -1, `${f.id}: the g descends below the baseline`);
  }
  assert.equal(await loadFont(), await loadSketchFont(SKETCH_FONTS[0]!.id), "no URL: the default shipped face, no CDN");
  await assert.rejects(loadSketchFont("comic-sans"), /no typeface "comic-sans"/);
});

test("a font file in the design's folder is a typeface: read through the folder's reader, a WOFF inflated, the same outlines", async () => {
  const { readFile } = await import("node:fs/promises");
  const ttf = new Uint8Array(await readFile(new URL("../../../../fonts/noto-serif.ttf", import.meta.url)));
  const reads: string[] = [];
  const folder: Record<string, Uint8Array> = { "Mine.ttf": ttf, "Broken.otf": new Uint8Array(64) };
  const read = async (ref: string) => (reads.push(ref), folder[ref] ?? null);
  const own = textToContours(await loadSketchFont("Mine.ttf", read), "Ag", 10);
  const bundled = textToContours(await loadSketchFont("noto-serif"), "Ag", 10);
  assert.deepEqual(own, bundled, "the file's face draws what the same face bundled draws");
  await loadSketchFont("Mine.ttf", read);
  assert.deepEqual(reads, ["Mine.ttf"], "one read per file and folder");
  await assert.rejects(loadSketchFont("Gone.woff", read), /Gone\.woff is not in the design's folder/);
  await assert.rejects(loadSketchFont("Broken.otf", read), /Broken\.otf is not a font this sketch can draw/);
  await assert.rejects(loadSketchFont("Mine.ttf"), /nothing here reads the design's folder/);
});

test("a WOFF2 font file is a typeface too: the same outlines as the face's TrueType file", async () => {
  const { readFile } = await import("node:fs/promises");
  const at = (name: string) => new URL(`../../../../../../domain/2d-core/text/fixtures/${name}`, import.meta.url);
  const folder: Record<string, Uint8Array> = {
    "Main.ttf": new Uint8Array(await readFile(at("KaTeX_Main-Regular.ttf"))),
    "Main.woff2": new Uint8Array(await readFile(at("KaTeX_Main-Regular.woff2"))),
  };
  const read = async (ref: string) => folder[ref] ?? null;
  assert.deepEqual(
    textToContours(await loadSketchFont("Main.woff2", read), "Ag8", 10),
    textToContours(await loadSketchFont("Main.ttf", read), "Ag8", 10),
  );
});
