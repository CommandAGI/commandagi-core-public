/**
 * WOFF2 read back: KaTeX's Main Regular face as its authors ship it, the TrueType file and the WOFF2 file of the same
 * face (`fixtures/KaTeX_Main-Regular.*`, MIT, its licence beside them). The WOFF2's glyf is transformed (packed
 * triplets, its loca left out) and its tables in one Brotli stream; read back, every glyph draws the same outline and
 * every advance is the same as the TrueType file's.
 * Run: cd packages/domain/2d-core && node --import tsx --test text/woff2.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { brotliDecompressSync } from "node:zlib";
import { glyphPath, parseFont } from "./index.js";
import { woffToSfnt } from "./sfnt.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const brotli = (data: Uint8Array) => new Uint8Array(brotliDecompressSync(data));

test("a WOFF2 face is the TrueType face: the same glyphs, outlines and advances", async () => {
  const ttf = parseFont(fixture("KaTeX_Main-Regular.ttf"));
  const woff2 = parseFont(await woffToSfnt(fixture("KaTeX_Main-Regular.woff2"), { brotli }));
  assert.equal(woff2.unitsPerEm, ttf.unitsPerEm);
  assert.deepEqual([...woff2.advances], [...ttf.advances]);
  let drawn = 0;
  for (const ch of "AZagx8&(){}+=") {
    const g = ttf.cmap.map.get(ch.codePointAt(0)!)!;
    assert.equal(woff2.cmap.map.get(ch.codePointAt(0)!), g, ch);
    const a = JSON.stringify(glyphPath(ttf, g, 1000).subpaths);
    const b = JSON.stringify(glyphPath(woff2, g, 1000).subpaths);
    assert.equal(b, a, `the outline of "${ch}"`);
    drawn += glyphPath(ttf, g, 1000).subpaths.length;
  }
  assert.ok(drawn > 15, `the glyphs compared have outlines (${drawn} contours)`);
});

test("a WOFF2 with no Brotli decoder, and a font collection, are refused by name", async () => {
  await assert.rejects(woffToSfnt(fixture("KaTeX_Main-Regular.woff2")), /unsupported WOFF2 font: .*no Brotli decoder/);
  const ttc = fixture("KaTeX_Main-Regular.woff2").slice();
  ttc.set([0x74, 0x74, 0x63, 0x66], 4);
  await assert.rejects(woffToSfnt(ttc, { brotli }), /font collection/);
});
