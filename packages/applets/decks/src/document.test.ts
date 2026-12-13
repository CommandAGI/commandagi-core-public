/**
 * The deck MODEL — inheritance, ordering, and the container round-trip.
 *
 * These assert against things that are not this code: the CSS Color 4 value of a named colour and
 * the inheritance rule stated in APPLET_SPEC terms ("a fact about one
 * app belongs on that app's declaration"). A test written from current output could lock in
 * `cornflowerblue === black`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { DECK_NODE } from "./types";
import {
  STOCK_LAYOUT,
  addElement,
  addSlide,
  blankDeck,
  createDeck,
  deckFromOutline,
  duplicateSlide,
  elementIds,
  moveSlide,
  placeholderElement,
  removeSlide,
  resolveSlide,
  resolvedTheme,
  setElementBox,
  setElementParams,
  setSlideLayout,
  setThemeParams,
  slideIds,
} from "./document";
import { parseInlineHtml, plainText, richTextFromPlain } from "./richtext";

test("a new deck is a graph with a doc, a theme, a master and the stock layouts", () => {
  const g = createDeck({ name: "Fresh" });
  const types = Object.values(g.nodes).map((n) => n.type);
  assert.equal(types.filter((t) => t === DECK_NODE.doc).length, 1);
  assert.equal(types.filter((t) => t === DECK_NODE.theme).length, 1);
  assert.equal(types.filter((t) => t === DECK_NODE.master).length, 1);
  assert.equal(types.filter((t) => t === DECK_NODE.layout).length, 4);
  assert.deepEqual(slideIds(g), []);
});

test("slides are an ORDERED variadic set, so reorder is a move and not a rewrite", () => {
  let g = createDeck();
  const a = addSlide(g, {});
  g = a.graph;
  const b = addSlide(g, {});
  g = b.graph;
  const c = addSlide(g, {});
  g = c.graph;
  assert.deepEqual(slideIds(g), [a.slideId, b.slideId, c.slideId]);
  g = moveSlide(g, c.slideId, 0);
  assert.deepEqual(slideIds(g), [c.slideId, a.slideId, b.slideId]);
  g = removeSlide(g, a.slideId);
  assert.deepEqual(slideIds(g), [c.slideId, b.slideId]);
});

test("a new slide is its layout's empty slide: one empty element per placeholder, and none on a Blank layout", () => {
  let g = createDeck();
  const content = addSlide(g, { layout: STOCK_LAYOUT.titleAndBody });
  g = content.graph;
  const elements = resolveSlide(g, content.slideId).elements;
  assert.deepEqual(
    elements.map((e) => e.placeholder?.name),
    ["title", "body"],
    "the layout's placeholders, in the layout's order",
  );
  for (const e of elements) assert.equal(plainText((e.params as { text: unknown }).text as Parameters<typeof plainText>[0]), "", "empty");
  const blank = addSlide(g, { layout: STOCK_LAYOUT.blank });
  assert.deepEqual(resolveSlide(blank.graph, blank.slideId).elements, [], "a Blank layout offers no placeholder");
});

test("an element bound to a placeholder inherits the layout's box and type ramp", () => {
  let g = createDeck();
  const s = addSlide(g, { layout: STOCK_LAYOUT.title });
  g = s.graph;
  const title = placeholderElement(g, s.slideId, "title")!;
  g = setElementParams(g, title, { text: richTextFromPlain("Hello") });
  const resolved = resolveSlide(g, s.slideId);
  const e = resolved.elements[0]!;
  // The layout's title placeholder, not anything the element states.
  assert.deepEqual(e.box, { x: 120, y: 250, w: 1040, h: 160 });
  assert.equal(e.placeholder?.role, "title");
  assert.equal(e.placeholder?.fontSizePx, 72);
});

test("moving a placeholder element overrides ONLY what it states", () => {
  let g = createDeck();
  const s = addSlide(g, { layout: STOCK_LAYOUT.title });
  g = s.graph;
  g = setElementBox(g, placeholderElement(g, s.slideId, "title")!, { y: 40 });
  const e = resolveSlide(g, s.slideId).elements[0]!;
  assert.equal(e.box.y, 40, "the override lands");
  assert.equal(e.box.x, 120, "everything else still inherits");
  assert.equal(e.box.w, 1040);
});

test("changing the slide's LAYOUT re-inherits every placeholder element — one edit, not forty", () => {
  let g = createDeck();
  const s = addSlide(g, { layout: STOCK_LAYOUT.title });
  g = s.graph;
  assert.equal(resolveSlide(g, s.slideId).elements[0]!.box.y, 250);
  g = setSlideLayout(g, s.slideId, STOCK_LAYOUT.titleAndBody);
  assert.equal(resolveSlide(g, s.slideId).elements[0]!.box.y, 72);
});

test("a theme edit reaches every slide, because a slide stores no colours", () => {
  let g = deckFromOutline("T", "S", ["One"]);
  assert.equal(resolveSlide(g, slideIds(g)[0]!).background, "#ffffff");
  g = setThemeParams(g, { background: "cornflowerblue" });
  for (const id of slideIds(g)) assert.equal(resolveSlide(g, id).background, "cornflowerblue");
  assert.equal(resolvedTheme(g).background, "cornflowerblue");
});

test("duplicating a slide copies its elements rather than aliasing them", () => {
  let g = deckFromOutline("T", "S", ["One"]);
  const first = slideIds(g)[1]!;
  const dup = duplicateSlide(g, first);
  g = dup.graph;
  assert.equal(slideIds(g).length, 3);
  assert.equal(slideIds(g)[2], dup.slideId);
  const a = elementIds(g, first);
  const b = elementIds(g, dup.slideId);
  assert.equal(a.length, b.length);
  assert.equal(
    a.some((id) => b.includes(id)),
    false,
    "no element id is shared",
  );
});

test("inline HTML is parsed to runs, and its colours are carried AS AUTHORED", () => {
  const rt = parseInlineHtml(
    'A <b>bold</b> claim and a <span style="color:cornflowerblue">blue</span> one.',
  );
  assert.equal(plainText(rt), "A bold claim and a blue one.");
  const runs = rt.paragraphs[0]!.runs;
  assert.equal(runs.find((r) => r.text === "bold")?.bold, true);
  // Not normalised here: a 23-name table would turn this run "000000" before anything could see it.
  assert.equal(runs.find((r) => r.text === "blue")?.color, "cornflowerblue");
});

test("inline HTML lists become list paragraphs, not a run of literal bullets", () => {
  const rt = parseInlineHtml("<ul><li>One</li><li>Two</li></ul>");
  const items = rt.paragraphs.filter((p) => p.runs.length);
  assert.equal(items.length, 2);
  assert.equal(items[0]!.bullet, "disc");
  assert.equal(items[0]!.listLevel, 1);
  assert.equal(plainText({ paragraphs: items }), "One\nTwo");
});
