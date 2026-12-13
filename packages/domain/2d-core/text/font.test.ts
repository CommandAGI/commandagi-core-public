/**
 * FONT PARSING, AGAINST BYTES NOBODY IN THIS PACKAGE PRODUCED.
 *
 * The fixture is written by hand from the OpenType spec (`fixtures/buildTestFont.ts`) and every
 * assertion below names the number the writer wrote, not "whatever came out". That is the anchor: a
 * test built from the parser's own output would pass just as happily with the parser wrong.
 *
 * No system font is committed — every font on a developer's machine is licensed. The last test in this
 * file reads one IF the machine happens to have it and SKIPS cleanly otherwise, because CI does not.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildTestFont, CFF_FIXTURE, FIXTURE } from "./fixtures/buildTestFont.js";
import { parseSfnt, sfntFaceCount, verifyChecksums, fontName, NAME_ID, woffToSfnt } from "./sfnt.js";
import { readCmap, GlyfOutlines } from "./truetype.js";
import { readCff } from "./cff.js";
import { CffOutlines } from "./cff.js";
import {
  clearGlyphOutlines,
  fontFileMetricsProvider,
  glyphOutlinesFor,
  glyphPath,
  parseFont,
} from "./fontFile.js";
import { layoutText } from "./layout.js";
import { pathBounds } from "../2d/geometry.js";
import type { Vec2 } from "../2d/geometry.js";

const FONT_BYTES = buildTestFont();

const near = (actual: number, expected: number, tolerance = 1e-9, what = ""): void => {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${what || "value"}: expected ${expected}, got ${actual}`,
  );
};

const nearPoint = (actual: Vec2, expected: Vec2, what: string, tolerance = 1e-9): void => {
  near(actual.x, expected.x, tolerance, `${what}.x`);
  near(actual.y, expected.y, tolerance, `${what}.y`);
};

// ── the container ─────────────────────────────────────────────────────────────────────────────────

test("the fixture is a genuine sfnt: the directory, the checksums and head all verify", () => {
  const font = parseSfnt(FONT_BYTES);
  assert.equal(font.flavour, "truetype");
  assert.equal(font.head.unitsPerEm, FIXTURE.unitsPerEm);
  assert.equal(font.head.indexToLocFormat, 1, "the fixture writes the LONG loca form");
  assert.equal(font.numGlyphs, FIXTURE.numGlyphs);
  assert.equal(font.hhea.ascender, FIXTURE.ascender);
  assert.equal(font.hhea.descender, FIXTURE.descender);
  assert.equal(font.hhea.lineGap, FIXTURE.lineGap);
  assert.equal(font.hhea.numberOfHMetrics, FIXTURE.numGlyphs);
  assert.equal(font.os2?.sCapHeight, FIXTURE.capHeight);
  assert.equal(font.os2?.sxHeight, FIXTURE.xHeight);

  // Every table the fixture wrote carries its real checksum. This is the half that makes the fixture
  // a FONT rather than a byte pattern only this parser accepts.
  assert.deepEqual(verifyChecksums(font), []);

  assert.equal(fontName(font, NAME_ID.family), FIXTURE.family);
  assert.equal(fontName(font, NAME_ID.subfamily), FIXTURE.subfamily);
  assert.equal(fontName(font, NAME_ID.postScriptName), FIXTURE.postScriptName);
  assert.equal(font.faceCount, 1);
});

test("a ttcf collection is read by face index, and an out-of-range face is refused by name", () => {
  const bytes = buildTestFont({ collection: true });
  assert.equal(sfntFaceCount(bytes), 2);
  assert.equal(sfntFaceCount(FONT_BYTES), 1);
  for (const faceIndex of [0, 1]) {
    const face = parseSfnt(bytes, faceIndex);
    assert.equal(face.faceIndex, faceIndex);
    assert.equal(face.numGlyphs, FIXTURE.numGlyphs);
  }
  assert.throws(() => parseSfnt(bytes, 2), /2 face\(s\); face 2 was requested/);
  assert.throws(() => parseSfnt(FONT_BYTES, 1), /not a font collection/);
});

test("WOFF, WOFF2 and an unknown sfnt version are each refused BY NAME", () => {
  const wrap = (tag: string): Uint8Array => {
    const b = new Uint8Array(64);
    for (let i = 0; i < 4; i++) b[i] = tag.charCodeAt(i);
    return b;
  };
  assert.throws(() => parseSfnt(wrap("wOFF")), /unsupported WOFF font/);
  assert.throws(() => parseSfnt(wrap("wOF2")), /unsupported WOFF2 font/);
  assert.throws(() => parseSfnt(wrap("junk")), /unsupported sfnt version/);
  assert.throws(() => parseSfnt(new Uint8Array(4)), /fewer than 12 bytes/);
});

test("a WOFF is read as the font it wraps: its compressed and its stored tables come back byte for byte", async () => {
  // A WOFF written as the format says (W3C WOFF 1.0): the head stored as it is, every other table zlib-compressed.
  const sfnt = parseSfnt(FONT_BYTES);
  const deflate = async (b: Uint8Array) =>
    new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  const tables = [...sfnt.tables.values()].sort((a, b) => (a.tag < b.tag ? -1 : 1));
  const stored = await Promise.all(
    tables.map(async (t) => {
      const raw = FONT_BYTES.subarray(t.offset, t.offset + t.length);
      const z = t.tag === "head" ? raw : await deflate(raw);
      return { t, raw, z: z.length < raw.length ? z : raw };
    }),
  );
  const size = 44 + tables.length * 20 + stored.reduce((n, s) => n + ((s.z.length + 3) & ~3), 0);
  const woff = new Uint8Array(size);
  const w = new DataView(woff.buffer);
  w.setUint32(0, 0x774f4646);
  w.setUint32(4, new DataView(FONT_BYTES.buffer, FONT_BYTES.byteOffset).getUint32(0));
  w.setUint32(8, size);
  w.setUint16(12, tables.length);
  let at = 44 + tables.length * 20;
  stored.forEach(({ t, raw, z }, i) => {
    const rec = 44 + i * 20;
    for (let k = 0; k < 4; k++) woff[rec + k] = t.tag.charCodeAt(k);
    w.setUint32(rec + 4, at);
    w.setUint32(rec + 8, z.length);
    w.setUint32(rec + 12, raw.length);
    w.setUint32(rec + 16, t.checkSum);
    woff.set(z, at);
    at += (z.length + 3) & ~3;
  });
  assert.ok(stored.some((s) => s.z.length < s.raw.length), "the fixture has a table zlib makes smaller");
  const back = await woffToSfnt(woff);
  const read = parseSfnt(back);
  for (const t of tables) {
    const r = read.tables.get(t.tag)!;
    assert.deepEqual(back.subarray(r.offset, r.offset + r.length), FONT_BYTES.subarray(t.offset, t.offset + t.length), t.tag);
  }
  assert.equal(await woffToSfnt(FONT_BYTES), FONT_BYTES, "a plain font comes back as it is");
  const woff2 = new Uint8Array(64);
  woff2.set([0x77, 0x4f, 0x46, 0x32]);
  await assert.rejects(woffToSfnt(woff2), /unsupported WOFF2 font/);
});

test("a CFF2 table is refused rather than read with the CFF interpreter", () => {
  // Only the major version byte matters for the refusal, which is the point: it is detected before a
  // single charstring is interpreted with semantics that do not apply to it.
  const cff2 = Uint8Array.from([2, 0, 5, 0, 0, 0, 0, 0]);
  assert.throws(() => new CffOutlines(cff2, 0, cff2.length), /unsupported CFF2 table/);
});

// ── cmap ──────────────────────────────────────────────────────────────────────────────────────────

test("cmap formats 4 and 12 each recover exactly the mapping the fixture wrote", () => {
  const only4 = readCmap(parseSfnt(buildTestFont({ cmap: 4 })));
  const only12 = readCmap(parseSfnt(buildTestFont({ cmap: 12 })));
  assert.equal(only4.format, 4);
  assert.equal(only12.format, 12);
  for (const [cp, gid] of Object.entries(FIXTURE.cmap)) {
    assert.equal(only4.map.get(Number(cp)), gid, `format 4: U+${Number(cp).toString(16)}`);
    assert.equal(only12.map.get(Number(cp)), gid, `format 12: U+${Number(cp).toString(16)}`);
  }
  // The mapping is exactly what was written and nothing either side of it — 'F' is one past the end of
  // the Latin segment, U+0649 one before the start of the Arabic one. A segmented cmap that is one
  // codepoint too wide reads as correct on every character anyone thought to check.
  assert.equal(only4.map.get(0x46), undefined, "'F' was never written and must not appear");
  assert.equal(only12.map.get(0x46), undefined);
  assert.equal(only4.map.get(0x649), undefined, "U+0649 is below the Arabic segment");
  assert.equal(only12.map.get(0x649), undefined);
  assert.equal(only4.map.get(0x64d), undefined, "U+064D is above it");
  assert.equal(only12.map.get(0x64d), undefined);
  // A font carrying both must prefer the UCS-4 subtable, which is the only one that can reach an
  // astral codepoint at all.
  assert.equal(readCmap(parseSfnt(FONT_BYTES)).format, 12);
});

// ── glyf ──────────────────────────────────────────────────────────────────────────────────────────

test("a quadratic contour is ELEVATED to the exact cubic, not sampled", () => {
  const font = parseSfnt(FONT_BYTES);
  const glyf = new GlyfOutlines(font);
  const path = glyf.path(1);
  assert.equal(path.subpaths.length, 1);
  const sp = path.subpaths[0]!;
  nearPoint(sp.start, FIXTURE.glyph1.start, "start");
  assert.equal(sp.closed, true);
  assert.equal(sp.segments.length, 2, "one curve back down, one line closing the base");

  const curve = sp.segments[0]!;
  assert.ok(curve.c1 && curve.c2, "the off-curve point became a cubic, not a line");
  nearPoint(curve.c1!, FIXTURE.glyph1.cubic1, "c1", 1e-9);
  nearPoint(curve.c2!, FIXTURE.glyph1.cubic2, "c2", 1e-9);
  nearPoint(curve.to, FIXTURE.glyph1.end, "end");
  nearPoint(sp.segments[1]!.to, FIXTURE.glyph1.start, "the base closes back to the start");

  // The independent half: degree elevation is EXACT, so the cubic and the original quadratic agree at
  // every t. Checking t = 1/2 against the quadratic's own formula uses no code from this package.
  const { start: p0, control: q, end: p2 } = FIXTURE.glyph1;
  const quadAtHalf = { x: (p0.x + 2 * q.x + p2.x) / 4, y: (p0.y + 2 * q.y + p2.y) / 4 };
  const c1 = curve.c1!;
  const c2 = curve.c2!;
  const cubicAtHalf = {
    x: (p0.x + 3 * c1.x + 3 * c2.x + curve.to.x) / 8,
    y: (p0.y + 3 * c1.y + 3 * c2.y + curve.to.y) / 8,
  };
  nearPoint(cubicAtHalf, quadAtHalf, "the elevated cubic at t=1/2", 1e-9);
});

test("the REPEAT flag and sign-carrying one-byte deltas produce the square that was written", () => {
  const glyf = new GlyfOutlines(parseSfnt(FONT_BYTES));
  const sp = glyf.path(2).subpaths[0]!;
  const { x, y, size } = FIXTURE.glyph2Square;
  nearPoint(sp.start, { x, y }, "square start");
  const corners = [sp.start, ...sp.segments.map((s) => s.to)];
  // Four corners plus the explicit close back to the first point.
  nearPoint(corners[1]!, { x: x + size, y }, "corner 1");
  nearPoint(corners[2]!, { x: x + size, y: y + size }, "corner 2");
  nearPoint(corners[3]!, { x, y: y + size }, "corner 3");
  const bounds = pathBounds(glyf.path(2))!;
  assert.deepEqual(
    [bounds.x, bounds.y, bounds.width, bounds.height],
    [x, y, size, size],
    "the sign of the last delta came from its FLAG, not from its byte",
  );
});

test("a composite glyph places both components, offset and scale included", () => {
  const glyf = new GlyfOutlines(parseSfnt(FONT_BYTES));
  const path = glyf.path(3);
  assert.equal(path.subpaths.length, 2, "one subpath per component contour");

  const offset = FIXTURE.glyph3.componentOffset;
  const square = path.subpaths[0]!;
  nearPoint(square.start, { x: offset.x, y: offset.y }, "the plain component is translated");
  const squareBounds = pathBounds({ subpaths: [square] })!;
  assert.deepEqual(
    [squareBounds.x, squareBounds.y, squareBounds.width, squareBounds.height],
    [offset.x, offset.y, FIXTURE.glyph2Square.size, FIXTURE.glyph2Square.size],
  );

  const { scale, offset: o2 } = FIXTURE.glyph3.scaledComponent;
  const scaled = path.subpaths[1]!;
  nearPoint(
    scaled.start,
    { x: FIXTURE.glyph1.start.x * scale + o2.x, y: FIXTURE.glyph1.start.y * scale + o2.y },
    "the scaled component's start",
  );
  const curve = scaled.segments[0]!;
  nearPoint(
    curve.c1!,
    { x: FIXTURE.glyph1.cubic1.x * scale + o2.x, y: FIXTURE.glyph1.cubic1.y * scale + o2.y },
    "the scaled component's first control point",
  );
  nearPoint(
    curve.to,
    { x: FIXTURE.glyph1.end.x * scale + o2.x, y: FIXTURE.glyph1.end.y * scale + o2.y },
    "the scaled component's curve end",
  );
});

test("glyph 0 is a legitimately BLANK glyph, not a missing one", () => {
  const glyf = new GlyfOutlines(parseSfnt(FONT_BYTES));
  assert.equal(glyf.has(0), true);
  assert.deepEqual(glyf.path(0).subpaths, []);
  assert.equal(glyf.has(FIXTURE.numGlyphs), false);
});

const style = (sizePx: number) => ({
  font: { family: FIXTURE.family, weight: 400, style: "normal" as const },
  sizePx,
});

const block = (text: string, sizePx = 1000) => ({
  runs: [{ text, style: style(sizePx) }],
  align: "start" as const,
  direction: "ltr" as const,
  verticalAlign: "top" as const,
  overflow: "visible" as const,
});

// ── CFF / Type 2 charstrings ──────────────────────────────────────────────────────────────────────

test("an OTTO font's Type 2 charstrings produce the outlines the fixture assembled", () => {
  const bytes = buildTestFont({ outlines: "cff" });
  const sfnt = parseSfnt(bytes);
  assert.equal(sfnt.flavour, "cff");
  assert.deepEqual(verifyChecksums(sfnt), []);
  const cff = readCff(sfnt);
  assert.equal(cff.unitsPerEm, FIXTURE.unitsPerEm, "what the default FontMatrix claims");
  assert.deepEqual([...cff.fontMatrix], [0.001, 0, 0, 0.001, 0, 0], "the default matrix, read verbatim");
  assert.equal(parseFont(bytes).fontMatrixUnitsPerEm, null, "and it agrees with head, so nothing to report");
  assert.equal(cff.isCid, false);
  assert.equal(cff.numGlyphs, FIXTURE.numGlyphs);

  // Glyph 1 opens with `hstem`, so its WIDTH arrives on a stem operator rather than a moveto.
  const a = cff.path(1).subpaths[0]!;
  nearPoint(a.start, CFF_FIXTURE.glyph1.start, "glyph 1 start");
  assert.equal(a.closed, true);
  assert.equal(a.segments.length, 2);
  nearPoint(a.segments[0]!.to, CFF_FIXTURE.glyph1.lineTo, "rlineto");
  const curve = a.segments[1]!;
  nearPoint(curve.c1!, CFF_FIXTURE.glyph1.curve.c1, "rrcurveto c1");
  nearPoint(curve.c2!, CFF_FIXTURE.glyph1.curve.c2, "rrcurveto c2");
  nearPoint(curve.to, CFF_FIXTURE.glyph1.curve.to, "rrcurveto end");

  // Glyph 2 draws two of its four sides from a LOCAL subr and a GLOBAL one, after a `hintmask` whose
  // mask-byte count comes from the stem hints. Get the stem count wrong and the mask byte is read as
  // an operator, which is the failure this asserts against.
  const b = cff.path(2).subpaths[0]!;
  const corners = [b.start, ...b.segments.map((s) => s.to)];
  assert.equal(corners.length, CFF_FIXTURE.glyph2.corners.length);
  CFF_FIXTURE.glyph2.corners.forEach((expected, i) => nearPoint(corners[i]!, expected, `corner ${i}`));
  assert.equal(b.closed, true);

  assert.equal(cff.width(1), CFF_FIXTURE.widths[1], "the charstring's own width, off a stem operator");
  assert.equal(cff.width(2), CFF_FIXTURE.widths[2], "and off a hstemhm + hintmask opening");
  assert.equal(cff.width(0), CFF_FIXTURE.widths[0], "an endchar-only glyph falls back to defaultWidthX");
  assert.deepEqual(cff.path(0).subpaths, [], "and draws nothing");
});

test("a CFF face is a full metrics provider and outline source, exactly like a TrueType one", () => {
  const font = parseFont(buildTestFont({ outlines: "cff" }));
  assert.equal(font.outlineFormat, "cff");
  assert.deepEqual([...font.advances], FIXTURE.advances, "hmtx stays authoritative for advances");
  const provider = fontFileMetricsProvider(font);
  try {
    const plan = layoutText(block("AB"), { provider });
    assert.equal(plan.approximateAdvances, 0);
    const outlines = glyphOutlinesFor(plan.fonts[0]!);
    assert.ok(outlines, "a CFF face registers outlines the same way a glyf face does");
    const scaled = outlines!.path(1, 500).subpaths[0]!;
    near(scaled.start.x, CFF_FIXTURE.glyph1.start.x / 2, 1e-9, "start.x at half size");
    near(scaled.start.y, -CFF_FIXTURE.glyph1.start.y / 2, 1e-9, "start.y is flipped");
  } finally {
    clearGlyphOutlines();
  }
});

test("head WINS over a non-conforming CFF FontMatrix, and the disagreement is REPORTED", () => {
  // Hiragino ships `head` 1083 against a CFF FontMatrix of 1000. Which is right is not a matter of
  // taste: `OS/2`'s sCapHeight is defined in `head` units and equals the raw charstring top of 'H'
  // exactly (766 = 766), so the matrix is stale. Applying it would draw the face 8.3% too large.
  const headUnitsPerEm = 1083;
  const font = parseFont(buildTestFont({ outlines: "cff", headUnitsPerEm }));
  assert.equal(font.unitsPerEm, headUnitsPerEm);
  assert.equal(font.fontMatrixUnitsPerEm, FIXTURE.unitsPerEm, "the matrix's claim is not hidden");

  // At sizePx == head's em, one font unit is one pixel — so the outline comes out at its raw
  // charstring coordinates. Had the FontMatrix been applied it would be 1.083x that.
  const sp = glyphPath(font, 1, headUnitsPerEm).subpaths[0]!;
  near(sp.start.x, CFF_FIXTURE.glyph1.start.x, 1e-9, "start.x uses head's em");
  near(sp.segments[0]!.to.x, CFF_FIXTURE.glyph1.lineTo.x, 1e-9, "and so does the rest of the contour");
  clearGlyphOutlines();
});

test("an unreadable kern subtable is named and NON-FATAL: the face still works", () => {
  // Refusing the whole face over a kern subtable it cannot read made 13 of 788 installed faces
  // unusable for a reason that only ever affected their kerning.
  const font = parseFont(buildTestFont({ kern: "with-unreadable" }));
  assert.equal(font.kerningSource, "kern+gpos", "the readable subtable was still read");
  assert.equal(
    font.kerning.lookup(FIXTURE.kernPair.left, FIXTURE.kernPair.right),
    FIXTURE.kernPair.value,
  );
  assert.equal(font.kerning.refusals.length, 1);
  assert.match(font.kerning.refusals[0]!, /format 2/);

  const provider = fontFileMetricsProvider(font);
  try {
    assert.match(provider.kerningConformance!, /REFUSED: 'kern' subtable 1: format 2/);
    assert.match(layoutText(block("AB"), { provider }).shaper.kerning, /REFUSED/);
  } finally {
    clearGlyphOutlines();
  }
});

// ── metrics, kerning, and the provider ────────────────────────────────────────────────────────────

test("hmtx advances are EXACT and the provider says so", () => {
  const font = parseFont(FONT_BYTES);
  assert.deepEqual([...font.advances], FIXTURE.advances);
  assert.deepEqual([...font.leftSideBearings], FIXTURE.leftSideBearings);
  const provider = fontFileMetricsProvider(font);
  try {
    const resolved = provider.resolve({ family: FIXTURE.family, weight: 400, style: "normal" }, 0x41);
    assert.equal(resolved.digest, font.digest);
    assert.equal(resolved.source, "embedded", "the requested family IS this font, so nothing was substituted");
    const a = provider.advance(resolved, 0x41);
    assert.equal(a.exact, true);
    assert.equal(a.hasGlyph, true);
    assert.equal(a.glyphId, FIXTURE.cmap[0x41]);
    near(a.advance, FIXTURE.advances[1]! / FIXTURE.unitsPerEm, 1e-12, "'A' advance in em");

    const missing = provider.advance(resolved, 0x5a);
    assert.equal(missing.hasGlyph, false, "'Z' is not in the cmap");
    assert.equal(missing.glyphId, -1);
    assert.equal(missing.exact, true, "the .notdef advance is KNOWN, not estimated");

    const substituted = provider.resolve({ family: "Helvetica", weight: 400, style: "normal" }, 0x41);
    assert.equal(substituted.source, "substituted", "a different family is reported, not silently used");

    // The provider's identity carries the font's digest, so two builds of one family are two layouts.
    assert.ok(provider.id.includes(font.digest), provider.id);
    assert.notEqual(font.digest, parseFont(buildTestFont({ kern: false })).digest);
  } finally {
    clearGlyphOutlines();
  }
});

test("vertical metrics come from hhea when the face does not set USE_TYPO_METRICS", () => {
  const font = parseFont(FONT_BYTES);
  near(font.metrics.ascent, FIXTURE.ascender / FIXTURE.unitsPerEm, 1e-12, "ascent");
  near(font.metrics.descent, -FIXTURE.descender / FIXTURE.unitsPerEm, 1e-12, "descent");
  near(font.metrics.lineGap, FIXTURE.lineGap / FIXTURE.unitsPerEm, 1e-12, "lineGap");
  near(font.metrics.capHeight, FIXTURE.capHeight / FIXTURE.unitsPerEm, 1e-12, "capHeight");
  near(font.metrics.xHeight, FIXTURE.xHeight / FIXTURE.unitsPerEm, 1e-12, "xHeight");
  clearGlyphOutlines();
});

test("kerning comes from the legacy kern table AND from GPOS PairPos formats 1 and 2", () => {
  const both = parseFont(FONT_BYTES);
  assert.equal(both.kerningSource, "kern+gpos");
  assert.equal(
    both.kerning.lookup(FIXTURE.kernPair.left, FIXTURE.kernPair.right),
    FIXTURE.kernPair.value,
    "the legacy kern format 0 pair",
  );
  assert.equal(
    both.kerning.lookup(FIXTURE.gposPairPos1.left, FIXTURE.gposPairPos1.right),
    FIXTURE.gposPairPos1.value,
    "GPOS PairPos format 1",
  );
  assert.equal(
    both.kerning.lookup(FIXTURE.gposPairPos2.left, FIXTURE.gposPairPos2.right),
    FIXTURE.gposPairPos2.value,
    "GPOS PairPos format 2 (class-based)",
  );
  assert.equal(both.kerning.lookup(3, 1), 0, "and a pair no table names adjusts nothing");

  // The class table is stored AS a matrix. Expanding it per glyph pair is what made a Nastaliq face
  // exceed V8's maximum Map size, so "2 explicit pairs and 1 class table" is the shape being asserted.
  assert.equal(both.kerning.explicitPairs, 2, "the legacy pair plus PairPos format 1");
  assert.equal(both.kerning.classTables, 1, "PairPos format 2 stays a class matrix");
  assert.deepEqual(both.kerning.refusals, []);

  assert.equal(parseFont(buildTestFont({ gpos: false })).kerningSource, "kern");
  assert.equal(parseFont(buildTestFont({ kern: false })).kerningSource, "gpos");
  assert.equal(parseFont(buildTestFont({ kern: false, gpos: false })).kerningSource, "none");
  assert.equal(parseFont(buildTestFont({ kern: false, gpos: false })).kerning.isEmpty, true);
});

test("glyphPath scales out of font units and flips y onto the baseline", () => {
  const font = parseFont(FONT_BYTES);
  const scale = 0.5; // sizePx 500 against a 1000-unit em
  const sp = glyphPath(font, 1, 500).subpaths[0]!;
  near(sp.start.x, FIXTURE.glyph1.start.x * scale, 1e-9, "start.x");
  near(sp.start.y, -FIXTURE.glyph1.start.y * scale, 1e-9, "start.y");
  const curve = sp.segments[0]!;
  near(curve.c1!.x, FIXTURE.glyph1.cubic1.x * scale, 1e-9, "c1.x");
  near(curve.c1!.y, -FIXTURE.glyph1.cubic1.y * scale, 1e-9, "c1.y is NEGATIVE: font units are y-up");
  clearGlyphOutlines();
});

// ── the layout plan ───────────────────────────────────────────────────────────────────────────────

test("a plan laid out against a real font estimates NOTHING and applies its kerning", () => {
  const font = parseFont(FONT_BYTES);
  const provider = fontFileMetricsProvider(font);
  try {
    const plan = layoutText(block("AB"), { provider });
    assert.equal(plan.approximateAdvances, 0, "every advance came out of hmtx");
    assert.equal(plan.missingCodepoints.length, 0);
    assert.equal(plan.fonts[0]?.digest, font.digest);
    assert.equal(plan.shaper.openTypeShaping, false, "kerning is positioning, NOT shaping");
    assert.match(plan.shaper.kerning, /1 pair\(s\) adjusted/);
    // The claim, in full, and every clause of it is something this package can defend.
    assert.match(plan.shaper.kerning, /GPOS 'kern' feature, PairPos formats 1-2/);
    assert.match(plan.shaper.kerning, /merged over the legacy 'kern' table format 0/);
    assert.match(plan.shaper.kerning, /no GSUB substitution, no mark\/cursive attachment/);
    assert.equal(
      provider.kerningConformance,
      "GPOS 'kern' feature, PairPos formats 1-2 (XAdvance of the first value record only), all scripts, " +
        "Extension lookups followed, merged over the legacy 'kern' table format 0; no GSUB substitution, " +
        "no mark/cursive attachment, no contextual positioning",
    );

    // 'A' 600 + 'B' 700 in font units, at 1000px on a 1000-unit em, less the -50 kern pair.
    const unkerned = FIXTURE.advances[1]! + FIXTURE.advances[2]!;
    near(plan.width, unkerned + FIXTURE.kernPair.value, 1e-9, "line width");

    const noKern = fontFileMetricsProvider(parseFont(buildTestFont({ kern: false, gpos: false })));
    const plain = layoutText(block("AB"), { provider: noKern });
    near(plain.width, unkerned, 1e-9, "the same text with a font that declares no kerning");
    assert.match(plain.shaper.kerning, /^none/);
  } finally {
    clearGlyphOutlines();
  }
});

test("a codepoint the cmap lacks is REPORTED missing, never silently substituted", () => {
  const provider = fontFileMetricsProvider(parseFont(FONT_BYTES));
  try {
    const plan = layoutText(block("AZ"), { provider });
    assert.deepEqual(plan.missingCodepoints, [0x5a]);
  } finally {
    clearGlyphOutlines();
  }
});

test("the outline registry answers by CONTENT DIGEST and never by family name", () => {
  const font = parseFont(FONT_BYTES);
  const provider = fontFileMetricsProvider(font);
  try {
    const resolved = provider.resolve({ family: FIXTURE.family, weight: 400, style: "normal" }, 0x41);
    assert.ok(glyphOutlinesFor(resolved), "the registered face resolves");
    assert.equal(
      glyphOutlinesFor({ ...resolved, digest: "not-the-same-font" }),
      null,
      "a face with the same NAME and a different digest gets nothing, not a near match",
    );
    assert.equal(glyphOutlinesFor({ family: FIXTURE.family, weight: 400, style: "normal" }), null);
  } finally {
    clearGlyphOutlines();
  }
  assert.equal(glyphOutlinesFor(fontFileMetricsProvider(font, { registerOutlines: false }).resolve({ family: FIXTURE.family, weight: 400, style: "normal" }, 0x41)), null);
  clearGlyphOutlines();
});

// ── a system font, if and only if this machine has one ────────────────────────────────────────────

const SYSTEM_FONT_CANDIDATES = [
  "/System/Library/Fonts/Supplemental/Arial.ttf",
  "/System/Library/Fonts/Supplemental/Times New Roman.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
];

test("a real system font parses, when this machine happens to have one", (t) => {
  let bytes: Uint8Array | null = null;
  let path = "";
  for (const candidate of SYSTEM_FONT_CANDIDATES) {
    try {
      bytes = new Uint8Array(readFileSync(candidate));
      path = candidate;
      break;
    } catch {
      // Not on this machine. CI has none of them, which is why this must skip and not fail.
    }
  }
  if (!bytes) {
    t.skip("no readable system font on this machine (expected in CI; no font may be committed here)");
    return;
  }

  const font = parseFont(bytes);
  assert.ok(font.unitsPerEm >= 16 && font.unitsPerEm <= 16384, `${path}: unitsPerEm ${font.unitsPerEm}`);
  assert.ok(font.numGlyphs > 100, `${path}: ${font.numGlyphs} glyphs`);

  // Published, checkable facts about ANY Latin text face, none of them derived from this parser.
  const gidA = font.cmap.map.get(0x41);
  assert.ok(gidA != null && gidA > 0, `${path}: no glyph for 'A'`);
  const advanceA = font.advances[gidA]! / font.unitsPerEm;
  assert.ok(advanceA > 0.3 && advanceA < 1.2, `${path}: 'A' advances ${advanceA} em`);
  assert.ok(font.metrics.ascent > 0.6 && font.metrics.ascent < 1.3, `${path}: ascent ${font.metrics.ascent}`);
  assert.ok(font.metrics.descent > 0.1 && font.metrics.descent < 0.6, `${path}: descent ${font.metrics.descent}`);

  const outline = glyphPath(font, gidA, 100);
  const bounds = pathBounds(outline);
  assert.ok(bounds, `${path}: 'A' has no outline`);
  // A capital 'A' at 100px sits on the baseline and rises: y is negative and roughly cap height.
  assert.ok(bounds!.height > 40 && bounds!.height < 100, `${path}: 'A' is ${bounds!.height}px tall`);
  assert.ok(bounds!.y < -40 && bounds!.y > -100, `${path}: 'A' top is at ${bounds!.y}`);

  // Arial's published advance for 'A' is 667/1000 em — the same number the AFM tables carry for
  // Helvetica, which is a fact about the metric-compatible design and not about this code.
  if (/Arial/.test(path)) near(advanceA, 0.667, 0.002, "Arial 'A' advance");
  clearGlyphOutlines();
});
