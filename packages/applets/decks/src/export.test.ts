/**
 * EXPORT — the scene goes out, and the report says what did not survive.
 *
 * The assertions that matter here are about HONESTY, not about bytes: a dropped transition, a linked
 * image that could not be embedded, and a hidden slide each have to appear in the report by NAME.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from "pdf-lib";
import { strFromU8, unzipSync } from "fflate";
import { runCodeSource } from "@commandagi/document/code/runner";
import { deckFromCode } from "./code-source";
import { DECK_NODE } from "./types";
import {
  STOCK_LAYOUT,
  addElement,
  addSlide,
  createDeck,
  deckFromOutline,
  resolveSlide,
  setSlideParams,
  slideIds,
} from "./document";
import { exportDeckHtml, exportSlidesSvg, renderSlide } from "./export";
import { exportDeckFile } from "./deck-operations";
import { richTextFromPlain } from "./richtext";

// A 1x1 transparent PNG — the smallest thing that exercises the embed path for real.
const PNG_1x1 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

test("a slide renders to SVG through the shared backend, with the text as real <text>", () => {
  const g = deckFromOutline("Hello", "World", []);
  const r = renderSlide(resolveSlide(g, slideIds(g)[0]!));
  assert.ok(r.svg.startsWith("<svg "), "an SVG document");
  assert.ok(r.svg.includes('viewBox="0 0 1280 720"'));
  assert.ok(r.svg.includes("<text"), "text stays selectable, not outlined");
  assert.equal(r.report.backend, "commandagi/svg");
});

test("a slide's text is drawn in a family the browser has, the metric twin of the face it was laid out with", () => {
  const g = deckFromOutline("Hello", "World", []);
  const svg = renderSlide(resolveSlide(g, slideIds(g)[0]!)).svg;
  const families = [...svg.matchAll(/font-family="([^"]*)"/g)].map((m) => m[1]!);
  assert.ok(families.length > 0);
  // A base-14 PostScript name ("Helvetica-Bold") is no browser family: the text fell back to serif at Helvetica's advances.
  for (const f of families) assert.match(f, /Liberation Sans.*sans-serif|Liberation Serif.*serif|Liberation Mono.*monospace/);
});

test("the report always names the font rendering trade — no backend claims both", () => {
  const g = deckFromOutline("Hello", "", []);
  const r = renderSlide(resolveSlide(g, slideIds(g)[0]!));
  const codes = r.report.degradations.map((d) => d.code);
  assert.ok(codes.includes("font-rendering-delegated"), codes.join(","));
});

test("a PNG data URL is EMBEDDED in the scene at its own z-position", () => {
  let g = createDeck();
  const s = addSlide(g, { layout: STOCK_LAYOUT.blank });
  g = addElement(s.graph, s.slideId, DECK_NODE.image, {
    src: PNG_1x1,
    box: { x: 10, y: 10, w: 100, h: 100 },
  }).graph;
  const r = renderSlide(resolveSlide(g, s.slideId));
  assert.ok(r.svg.includes("<image"), "the image is in the scene");
  assert.equal(
    r.report.degradations.some((d) => d.code === "image-linked-above-scene"),
    false,
  );
});

test("a picture at a URL stays in the scene, referenced, and the report names that", () => {
  let g = createDeck();
  const s = addSlide(g, { layout: STOCK_LAYOUT.blank });
  g = addElement(s.graph, s.slideId, DECK_NODE.image, {
    src: "https://example.com/chart.jpg",
    box: { x: 10, y: 10, w: 100, h: 100 },
  }).graph;
  const r = renderSlide(resolveSlide(g, s.slideId));
  assert.ok(r.svg.includes('href="https://example.com/chart.jpg"'));
  assert.ok(r.report.degradations.some((x) => x.code === "image-referenced-not-embedded"), "a reference is named, not hidden");
  assert.equal(r.report.degradations.some((x) => x.code === "asset-unresolved"), false);
});

// ── stacking order: pictures of every format sit where the code puts them ─────────────────────────────

const b64 = (b: Uint8Array | string) => Buffer.from(b).toString("base64");
// Pictures the exporter cannot decode: it carries their bytes as they are, so only the format's signature matters.
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
const SVG_TEXT = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#c00"/></svg>';
const WEBP_BYTES = new Uint8Array([...Buffer.from("RIFF"), 4, 0, 0, 0, ...Buffer.from("WEBP")]);
const GIF_BYTES = new Uint8Array(Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "latin1"));
const EXPECTED = ["image/png", "shape", "image/jpeg", "image/svg+xml", "image/webp", "image/gif"];

// The deck's code is the source of truth: the slide is declared here, bottom to top, and every item overlaps the next.
const OVERLAP_DECK = `export default () => (
  <deck name="Order">
    <slide layout="Blank"><text x={20} y={20} w={300} h={60}>First</text></slide>
    <slide layout="Blank">
      <image src="${PNG_1x1}" x={10} y={10} w={200} h={200} />
      <shape shape="rect" x={60} y={60} w={200} h={200} fill="#00ff00" />
      <image src="data:image/jpeg;base64,${b64(JPEG_BYTES)}" x={110} y={110} w={200} h={200} />
      <image src="data:image/svg+xml;base64,${b64(SVG_TEXT)}" x={160} y={160} w={200} h={200} />
      <image src="data:image/webp;base64,${b64(WEBP_BYTES)}" x={210} y={210} w={200} h={200} />
      <image src="data:image/gif;base64,${b64(GIF_BYTES)}" x={260} y={260} w={200} h={200} />
    </slide>
  </deck>
);`;
const fromCode = (source: string) => deckFromCode(runCodeSource({ path: "Order.deck.tsx", source, inputs: {} }).graph);

/** The SVG's drawn items in document order: a picture by its media type, a shape as "shape". */
function drawnOrder(svg: string): string[] {
  return [...svg.matchAll(/<image\b[^>]*?href="data:([^;"]+)|<path\b[^>]*fill="#00FF00"/g)].map((m) => m[1] ?? "shape");
}

/** A strict XML parser decides: the output is well-formed and its root is an SVG element. */
function parsesAsSvg(svg: string): void {
  const py = "import sys, xml.etree.ElementTree as E\nr = E.fromstring(sys.stdin.buffer.read())\nassert r.tag == '{http://www.w3.org/2000/svg}svg', r.tag";
  execFileSync("python3", ["-I", "-c", py], { input: svg, stdio: ["pipe", "pipe", "pipe"] });
}

test("pictures of every format draw in the order the slide's code gives, and each slide exports as an SVG that keeps it", () => {
  const g = fromCode(OVERLAP_DECK);
  const r = renderSlide(resolveSlide(g, slideIds(g)[1]!));
  assert.deepEqual(r.scene.nodes.map((n) => n.kind), ["image", "path", "image", "image", "image", "image"], "the scene is in code order");
  assert.deepEqual(drawnOrder(r.svg), EXPECTED, "and so is what the stage draws");

  const files = exportSlidesSvg(g, { stem: "Order" });
  assert.deepEqual(files.map((f) => f.name), ["Order-01.svg", "Order-02.svg"], "one SVG per slide, named in slide order");
  for (const f of files) parsesAsSvg(f.svg);
  const file = files[1]!;
  assert.deepEqual(drawnOrder(file.svg), EXPECTED, "the exported SVG has the same order");
  // The JPEG and the SVG are carried as the files they are, not re-encoded.
  assert.ok(file.svg.includes(`data:image/jpeg;base64,${b64(JPEG_BYTES)}`));
  assert.ok(file.svg.includes(`data:image/svg+xml;base64,${b64(SVG_TEXT)}`));
  assert.equal(file.report.degradations.some((d) => d.code === "image-linked-above-scene"), false);
  assert.deepEqual(drawnOrder(exportDeckHtml(g).html), EXPECTED, "the HTML export holds the same order");
});

test("a picture whose bytes the container loaded is typed by its content, whatever type came with it", () => {
  const g = fromCode(OVERLAP_DECK.replace(/src="data:image\/jpeg;[^"]*"/, 'src="pictures/photo.bin"'));
  const slide = resolveSlide(g, slideIds(g)[1]!);
  const jpeg = slide.elements[2]!.id;
  const svg = renderSlide(slide, { images: { [jpeg]: { bytes: JPEG_BYTES, mime: "application/octet-stream" } } }).svg;
  assert.deepEqual(drawnOrder(svg), EXPECTED);
  parsesAsSvg(svg);
});

test("a slide transition is DROPPED by a static export, and says so", () => {
  let g = deckFromOutline("T", "", ["A"]);
  const s = slideIds(g)[1]!;
  g = setSlideParams(g, s, { transition: { kind: "fade", durationMs: 300 } });
  const r = renderSlide(resolveSlide(g, s));
  const d = r.report.degradations.find((x) => x.code === "transition-dropped");
  assert.ok(d);
  assert.equal(d!.severity, "dropped");
});

test("the HTML export is one section per slide over the SAME scenes the editor shows", () => {
  const g = deckFromOutline("Deck", "Sub", ["One", "Two"]);
  const out = exportDeckHtml(g);
  assert.equal(out.slides, 3);
  assert.equal((out.html.match(/<section class="slide"/g) ?? []).length, 3);
  assert.equal((out.html.match(/<svg /g) ?? []).length, 3);
  assert.ok(out.html.includes("<!doctype html>"));
  assert.ok(out.html.includes("width:1280px;height:720px"));
});

test("speaker notes ride along hidden, and a hidden slide is skipped WITH a report line", () => {
  let g = deckFromOutline("Deck", "", ["One", "Two"]);
  const [, a, b] = slideIds(g);
  g = setSlideParams(g, a!, { notes: "Say the thing" });
  g = setSlideParams(g, b!, { hidden: true });
  const out = exportDeckHtml(g);
  assert.equal(out.slides, 2);
  assert.ok(out.html.includes("Say the thing"));
  const d = out.report.degradations.find((x) => x.code === "slide-hidden-skipped");
  assert.ok(d, "the skip is named, not silent");
  assert.equal(d!.nodeId, b);
});

test("compiler degradations reach the backend's report rather than being lost on the way", () => {
  let g = createDeck();
  const s = addSlide(g, { layout: STOCK_LAYOUT.blank });
  g = addElement(s.graph, s.slideId, DECK_NODE.text, {
    text: richTextFromPlain("x"),
    box: { x: 0, y: 0, w: 100, h: 50 },
    color: "not-a-colour",
  }).graph;
  const out = exportDeckHtml(g);
  assert.ok(out.report.degradations.some((d) => d.code === "color-unparsed"));
});

// ── an image that is a file beside the deck ─────────────────────────────────────────────────────────

test("an image named by a path is embedded when its bytes are given, and named as a loss when they are not", async () => {
  const { exportDeckFile, insertImage } = await import("./deck-operations");
  const { fileImages, isFileRef } = await import("./export");
  const base = deckFromOutline("Hello", "World", []);
  const { graph, elementId } = insertImage(base, slideIds(base)[0]!, { src: "pictures/chart.png", slide: 1, fit: "contain" });
  assert.deepEqual(fileImages(graph), [{ id: elementId, src: "pictures/chart.png" }]);
  assert.equal(isFileRef("https://example.com/a.png"), false);
  assert.equal(isFileRef(PNG_1x1), false);
  assert.equal(isFileRef("cloud://home/user-commandagi/assets/backdrops/home.jpg"), true, "a ref on another drive is its address");
  const bytes = new Uint8Array(Buffer.from(PNG_1x1.slice(PNG_1x1.indexOf(",") + 1), "base64"));

  const held = await exportDeckFile(graph, "pptx", "Deck", { [elementId]: { bytes, mime: "image/png" } });
  assert.ok(Buffer.from(held.bytes).includes(Buffer.from("ppt/media/")), "the PowerPoint holds the picture");
  assert.ok(!held.degradations.some((c) => /^(image|asset)-/.test(c)), held.degradations.join(" "));
  const pdf = await exportDeckFile(graph, "pdf", "Deck", { [elementId]: { bytes, mime: "image/png" } });
  assert.ok(!pdf.degradations.some((c) => /^(image|asset)-/.test(c)), pdf.degradations.join(" "));

  // Where the file cannot be read (no bytes), each format says what became of the picture.
  for (const format of ["pptx", "pdf", "html"] as const) {
    const bare = await exportDeckFile(graph, format, "Deck");
    assert.ok(bare.degradations.some((c) => /^(image|asset)-/.test(c)), `${format}: ${bare.degradations.join(" ")}`);
  }
});

// ── PDF and PowerPoint: every picture is embedded, in the order of the slide's code ────────────────────────────

const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`../../../domain/2d-core/image/codec/fixtures/${name}`, import.meta.url)));
// Pictures that decode, each of a size of its own, so a size says which picture it is.
const SIZED = {
  png: { bytes: fixture("rgb8.png"), size: "16x9" },
  jpeg: { bytes: fixture("quadrants-q30.jpg"), size: "64x64" },
  webp: { bytes: fixture("palette.webp"), size: "45x37" },
  gif: { bytes: fixture("transparent.gif"), size: "26x22" },
};
// The SVG is 10 x 10 in a 200 x 200 box: drawn at twice that, 400 x 400.
const SIZED_DECK = OVERLAP_DECK.replace(/<image src="data:image\/png[^"]*"/, `<image src="data:image/png;base64,${b64(SIZED.png.bytes)}"`)
  .replace(/<image src="data:image\/jpeg[^"]*"/, `<image src="data:image/jpeg;base64,${b64(SIZED.jpeg.bytes)}"`)
  .replace(/<image src="data:image\/webp[^"]*"/, `<image src="data:image/webp;base64,${b64(SIZED.webp.bytes)}"`)
  .replace(/<image src="data:image\/gif[^"]*"/, `<image src="data:image/gif;base64,${b64(SIZED.gif.bytes)}"`);
const SIZES = [SIZED.png.size, "shape", SIZED.jpeg.size, "400x400", SIZED.webp.size, SIZED.gif.size];

/** Width x height of a PNG, a baseline JPEG or a GIF, from its bytes. */
function pixelSize(b: Uint8Array): string {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b[0] === 0x89) return `${dv.getUint32(16)}x${dv.getUint32(20)}`;
  if (b[0] === 0x47) return `${dv.getUint16(6, true)}x${dv.getUint16(8, true)}`;
  for (let i = 2; i < b.length; ) {
    if (b[i + 1] === 0xc0 || b[i + 1] === 0xc2) return `${dv.getUint16(i + 7)}x${dv.getUint16(i + 5)}`;
    i += 2 + dv.getUint16(i + 2);
  }
  throw new Error("not a PNG, JPEG or GIF");
}

test("a PDF holds every picture of the slide, an SVG, a WebP and a GIF too, in the order of the code", async () => {
  const g = fromCode(SIZED_DECK);
  const file = await exportDeckFile(g, "pdf", "Order");
  assert.ok(file.degradations.includes("picture-rasterized"), "the PDF says the SVG, the WebP and the GIF became PNG");
  assert.ok(!file.degradations.some((c) => /^(image|asset)-/.test(c)), file.degradations.join(" "));

  const pdf = await PDFDocument.load(file.bytes);
  const page = pdf.getPage(1);
  const xobjects = page.node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
  const images = new Map<string, string>();
  for (const [name, ref] of xobjects.entries()) {
    const stream = pdf.context.lookup(ref as PDFRef) as PDFRawStream;
    if (stream.dict.get(PDFName.of("Subtype")) !== PDFName.of("Image")) continue;
    images.set(name.decodeText(), `${stream.dict.lookup(PDFName.of("Width"))}x${stream.dict.lookup(PDFName.of("Height"))}`);
  }
  const contents = page.node.Contents();
  const parts = contents instanceof PDFArray ? contents.asArray().map((r) => pdf.context.lookup(r)) : [contents];
  const ops = parts.map((p) => Buffer.from(decodePDFRawStream(p as PDFRawStream).decode()).toString("latin1")).join("\n");
  // Drawn in the content stream's order: a picture is `/Name Do`, the green rectangle its fill colour.
  const drawn = [...ops.matchAll(/\/(\S+) Do|\b0 1 0 rg\b/g)].map((m) => (m[1] ? images.get(m[1]) : "shape"));
  assert.deepEqual(drawn, SIZES);
});

test("a PowerPoint holds every picture of the slide in the order of the code: the SVG as an SVG with a PNG fallback", async () => {
  const g = fromCode(SIZED_DECK);
  const file = await exportDeckFile(g, "pptx", "Order");
  assert.ok(!file.degradations.some((c) => /^(image|asset|svg)-/.test(c)), file.degradations.join(" "));
  const zip = unzipSync(file.bytes);
  const xml = strFromU8(zip["ppt/slides/slide2.xml"]!);
  const rels = new Map([...strFromU8(zip["ppt/slides/_rels/slide2.xml.rels"]!).matchAll(/<Relationship [^>]*?Id="(rId\d+)"[^>]*?Target="\.\.\/([^"]+)"/g)].map((m) => [m[1]!, m[2]!]));
  const sizeOf = (rId: string): string => pixelSize(zip[`ppt/${rels.get(rId)}`]!);
  const drawn: string[] = [];
  for (const el of xml.matchAll(/<p:(pic|sp)>[\s\S]*?<\/p:\1>/g)) {
    if (el[1] === "sp") {
      drawn.push("shape");
      continue;
    }
    const svg = el[0].match(/<asvg:svgBlip [^>]*r:embed="(rId\d+)"/);
    if (svg) {
      const target = rels.get(svg[1]!)!;
      assert.match(target, /\.svg$/, "the SVG is in the file as an SVG");
      assert.ok(strFromU8(zip[`ppt/${target}`]!).includes("<circle"), "and it is the picture's own SVG");
    }
    drawn.push(sizeOf(el[0].match(/<a:blip r:embed="(rId\d+)"/)![1]!));
  }
  assert.deepEqual(drawn, SIZES, "the pictures are in the code's order, the SVG's fallback is the 400 x 400 PNG");
  // The GIF stays a GIF and the WebP became a PNG.
  const media = Object.keys(zip).filter((n) => n.startsWith("ppt/media/"));
  assert.ok(media.some((n) => n.endsWith(".gif")) && !media.some((n) => n.endsWith(".webp")));
});

test("PDF export draws math arrows, inequalities, radicals and checkmarks via Symbol/ZapfDingbats without dropping runs", async () => {
  const deck = `export default () => (
    <deck name="Symbols">
      <slide layout="Blank">
        <text x={40} y={40} w={800} h={80} fontSize={24} fontFamily="Helvetica">ASP $5k → $1.2k · Signals ≥20 mm · √N · ✅ Done</text>
      </slide>
    </deck>
  );`;
  const g = fromCode(deck);
  const file = await exportDeckFile(g, "pdf", "Symbols");
  assert.equal(file.degradations.filter((c) => c === "text-unencodable").length, 0, file.degradations.join(", "));

  const pdf = await PDFDocument.load(file.bytes);
  const page = pdf.getPage(0);
  const fonts = page.node.Resources()!.lookup(PDFName.of("Font"), PDFDict);
  const baseFonts = [...fonts.entries()].map(([, ref]) =>
    String((pdf.context.lookup(ref as PDFRef) as PDFDict).get(PDFName.of("BaseFont"))),
  );
  assert.ok(baseFonts.some((f) => f.includes("Helvetica")), baseFonts.join(", "));
  assert.ok(baseFonts.some((f) => f.includes("Symbol")), baseFonts.join(", "));
  assert.ok(baseFonts.some((f) => f.includes("ZapfDingbats")), baseFonts.join(", "));
});

test("PDF export clips fit='cover' images to their declared box", async () => {
  const deck = `export default () => (
    <deck name="CoverClip">
      <slide layout="Blank">
        <image src="${PNG_1x1}" x={50} y={50} w={400} h={100} fit="cover" />
      </slide>
    </deck>
  );`;
  const g = fromCode(deck);
  const file = await exportDeckFile(g, "pdf", "CoverClip");
  const pdf = await PDFDocument.load(file.bytes);
  const page = pdf.getPage(0);
  const contents = page.node.Contents();
  const parts = contents instanceof PDFArray ? contents.asArray().map((r) => pdf.context.lookup(r)) : [contents];
  const ops = parts.map((p) => Buffer.from(decodePDFRawStream(p as PDFRawStream).decode()).toString("latin1")).join("\n");
  assert.match(ops, /\bW\s+n\b/, "cover-fit image should be clipped to its box");
});
