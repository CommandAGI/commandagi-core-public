import assert from "node:assert/strict";
import test from "node:test";
import {
  countMatches,
  docToHtml,
  docToMarkdown,
  externalizeImages,
  internalizeImages,
  docFromMarkdown,
  replaceAll,
  safeImageSrc,
  safeLinkHref,
  sanitizeInlineHtml,
} from "./document";
import { docRenderPlan, renderPlanToHtml, safePageMargin } from "./render-model";
import type { DocDocument } from "./types";

test("find and replace reads text, never markup: entities are their characters, tags and addresses are not searched", () => {
  const doc: DocDocument = {
    format: "page",
    version: 1,
    blocks: [
      { id: "a", type: "p", html: 'R&amp;D &lt;amp&gt; at <a href="https://amp.example">the amp site</a>' },
      { id: "b", type: "image", src: "amp.png", alt: "amp" },
    ],
  };
  const o = { find: "amp", replace: "<b>", matchCase: false, wholeWord: false };
  // "&amp;" is "&", and the address and the image are not text.
  assert.equal(countMatches(doc, o), 2);
  const out = replaceAll(doc, o);
  assert.equal(out.replaced, 2);
  assert.equal(out.doc.blocks[0]!.html, 'R&amp;D &lt;&lt;b&gt;&gt; at <a href="https://amp.example">the &lt;b&gt; site</a>');
  assert.equal(countMatches(doc, { ...o, find: "&" }), 1);
  assert.equal(countMatches(doc, { ...o, find: "R&D", wholeWord: true }), 1);
  assert.equal(countMatches(doc, { ...o, find: "a.p" }), 0, "the find text is not a pattern");
  assert.throws(() => replaceAll(doc, { ...o, find: "pump" }), /no "pump"/);
});

test("markdown imports and renders as the supported document model", () => {
  const doc = docFromMarkdown("# Title\n\nA paragraph\n- one\n> quote", "Fallback");
  assert.equal(doc.format, "page");
  assert.deepEqual(
    doc.blocks.map((block) => block.type),
    ["h1", "p", "ul", "quote"],
  );
  const plan = docRenderPlan(doc);
  assert.equal(plan.nodes[0]?.kind, "heading");
  assert.match(renderPlanToHtml(plan), /<h1>Title<\/h1>/);
});

test("inline HTML is allowlisted and dangerous URLs are removed at every export boundary", () => {
  const dirty =
    '<img src=x onerror=alert(1)><strong onclick="x">ok</strong>' +
    '<a href="javascript:alert(1)">bad</a><a href="https://example.com">good</a>' +
    "<script>alert(2)</script>";
  assert.equal(
    sanitizeInlineHtml(dirty),
    '<strong>ok</strong><a>bad</a><a href="https://example.com">good</a>alert(2)',
  );
  assert.equal(safeLinkHref(" javascript:alert(1)"), "");
  assert.equal(safeImageSrc("file:///etc/passwd"), "");

  const doc: DocDocument = {
    format: "page",
    version: 1,
    blocks: [
      { id: "p", type: "p", html: dirty },
      {
        id: "img",
        type: "image",
        src: 'javascript:alert("image")',
        alt: '" onerror="alert(3)',
      },
    ],
    meta: { title: "<unsafe>" },
  };
  const html = docToHtml(doc);
  assert.doesNotMatch(
    html,
    /<script|<strong[^>]+onclick|<a[^>]+href="javascript:|<img[^>]+src="javascript:|<img src=x/i,
  );
  assert.match(html, /<title>&lt;unsafe&gt;<\/title>/);
  const print = renderPlanToHtml(docRenderPlan(doc));
  assert.doesNotMatch(
    print,
    /<script|<strong[^>]+onclick|<a[^>]+href="javascript:|<img[^>]+src="javascript:|<img src=x/i,
  );
});

test("JSON in a markdown file is imported as harmless text instead of trusted blocks", () => {
  const doc = docFromMarkdown(
    JSON.stringify({
      format: "page",
      version: 1,
      blocks: [{ id: "bad", type: "script", html: "<script>x</script>" }],
    }),
  );
  assert.equal(
    doc.blocks.every((block) => block.type === "p"),
    true,
  );
  assert.doesNotMatch(docToHtml(doc), /<script>/);
});

test("print margin is a bounded CSS length shorthand, not an injection surface", () => {
  assert.equal(safePageMargin("12mm 10mm"), "12mm 10mm");
  assert.equal(safePageMargin("0 .5in 10px 2pt"), "0 .5in 10px 2pt");
  assert.equal(safePageMargin("1in; } body { background:url(http://127.0.0.1)"), "1in");
  const html = renderPlanToHtml(docRenderPlan(docFromMarkdown("safe")), {
    margin: "1in; } body { display:none",
  });
  assert.doesNotMatch(html, /display:none/);
  assert.match(html, /@page \{ size: letter; margin: 1in; \}/);
});

test("embedded images are saved as files the document owns and read back as data URLs", async () => {
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const doc: DocDocument = {
    format: "page",
    version: 1,
    blocks: [
      { id: "a", type: "image", src: png },
      { id: "b", type: "image", src: png },
      { id: "c", type: "image", src: "https://example.com/x.png" },
    ],
  };
  const { doc: onDisk, files } = externalizeImages(doc, "Notes.md");
  const paths = Object.keys(files);
  assert.equal(paths.length, 1, "one picture used twice is one file");
  assert.match(paths[0]!, /^Notes\.assets\/image-[0-9a-f]{8}-8\.png$/);
  assert.equal(onDisk.blocks[0]!.src, paths[0]);
  assert.equal(onDisk.blocks[2]!.src, "https://example.com/x.png");
  // The path survives the markdown and the sanitizer on the next open.
  assert.equal(docFromMarkdown(docToMarkdown(onDisk)).blocks[0]!.src, paths[0]);
  const back = await internalizeImages(onDisk, async (p) => files[p] ?? null);
  assert.deepEqual(back.missing, []);
  assert.equal(back.doc.blocks[0]!.src, png);
  // An image read from a path goes back to it, and a file the document does not own is never copied.
  const photo: DocDocument = { ...doc, blocks: [{ id: "p", type: "image", src: "../photos/a.png" }] };
  const read = await internalizeImages(photo, async () => files[paths[0]!]!);
  const again = externalizeImages(read.doc, "Notes.md", read.known);
  assert.deepEqual(again.files, {});
  assert.equal(again.doc.blocks[0]!.src, "../photos/a.png");
  const gone = await internalizeImages(onDisk, async () => null);
  assert.deepEqual(gone.missing, [paths[0], paths[0]]);
  assert.equal(gone.doc.blocks[0]!.src, paths[0], "an unreadable image keeps its path, never becomes empty");
  assert.equal(safeImageSrc("../photos/a.jpg"), "../photos/a.jpg");
  assert.equal(safeImageSrc("file:///etc/x.png"), "");
});

// Opening a `.md` here kept `**bold**` and links as literal text, and every blank line became an empty paragraph
// (wave D): markdown is imported as the blocks and inline HTML the editor renders.
test("a markdown file opens with its inline markdown rendered, and survives a round trip", () => {
  const md = [
    "# The **plan**",
    "",
    "Read the [guide](https://example.com/a_b_c) and `npm i **x**`, _then_ ~~stop~~ *go*.",
    "",
    "A wrapped line  ",
    "after a hard break, with snake_case_names and 2 * 3 * 4.",
    "",
    "- [x] done with [bad](javascript:alert(1))",
    "- item <b>raw</b>",
    "1. first",
    "> quoted **text**",
    "",
    "---",
    "![a cat](cat.png)",
    "```js",
    "const a = **b**;",
    "```",
  ].join("\n");
  const doc = docFromMarkdown(md, "Notes");
  assert.deepEqual(
    doc.blocks.map((b) => b.type),
    ["h1", "p", "p", "todo", "ul", "ol", "quote", "divider", "image", "code"],
  );
  const html = doc.blocks.map((b) => b.html);
  assert.equal(html[0], "The <strong>plan</strong>");
  assert.equal(
    html[1],
    'Read the <a href="https://example.com/a_b_c">guide</a> and <code>npm i **x**</code>, <em>then</em> <del>stop</del> <em>go</em>.',
  );
  assert.equal(
    html[2],
    "A wrapped line<br/>after a hard break, with snake_case_names and 2 * 3 * 4.",
  );
  assert.equal(html[3], "done with bad");
  assert.equal(doc.blocks[3]!.checked, true);
  assert.equal(html[4], "item &lt;b&gt;raw&lt;/b&gt;");
  assert.equal(html[6], "quoted <strong>text</strong>");
  assert.equal(doc.blocks[8]!.src, "cat.png");
  assert.equal(doc.blocks[9]!.lang, "js");
  assert.equal(html[9], "const a = **b**;");
  const again = docFromMarkdown(docToMarkdown(doc), "Notes");
  assert.deepEqual(
    again.blocks.map((b) => [b.type, b.html]),
    doc.blocks.map((b) => [b.type, b.html]),
  );
});
