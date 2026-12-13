/**
 * The SCENE COMPILER — the properties that must hold independently of this implementation.
 *
 * Two are asserted against published values rather than against our own output: `cornflowerblue` is
 * #6495ED in CSS Color 4 (a 23-entry colour table makes it black), and a `linear-gradient` keeps EVERY
 * stop.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { formatHex6 } from "@commandagi/2d-core/color";
import type { ScenePath, SceneText } from "@commandagi/2d-core/2d/scene";
import { DECK_NODE } from "./types";
import {
  STOCK_LAYOUT,
  addElement,
  addSlide,
  createDeck,
  deckFromOutline,
  setElementParams,
  setThemeParams,
  slideIds,
} from "./document";
import { compileDeck, sceneForSlide } from "./scene";
import { richTextFromPlain } from "./richtext";
import { parseInlineHtml } from "./richtext";

function oneSlide(): { graph: ReturnType<typeof createDeck>; slide: string } {
  const g = createDeck();
  const s = addSlide(g, { layout: STOCK_LAYOUT.blank });
  return { graph: s.graph, slide: s.slideId };
}

test("a named colour resolves to its CSS Color 4 value, not to black", () => {
  let { graph, slide } = oneSlide();
  graph = addElement(graph, slide, DECK_NODE.shape, {
    shape: "rect",
    box: { x: 0, y: 0, w: 100, h: 100 },
    fill: "cornflowerblue",
  }).graph;
  const { scene, degradations } = sceneForSlide(graph, slide);
  const node = scene.nodes[0] as ScenePath;
  assert.equal(node.fill?.kind, "solid");
  assert.equal(
    formatHex6((node.fill as { color: [number, number, number, number] }).color),
    "6495ED",
  );
  assert.deepEqual(degradations, []);
});

test("a gradient becomes a REAL gradient paint with every stop, not its first colour", () => {
  let { graph, slide } = oneSlide();
  graph = addElement(graph, slide, DECK_NODE.shape, {
    shape: "rect",
    box: { x: 0, y: 0, w: 200, h: 100 },
    fill: "linear-gradient(to right, #ff0000, #00ff00, #0000ff)",
  }).graph;
  const node = sceneForSlide(graph, slide).scene.nodes[0] as ScenePath;
  assert.equal(node.fill?.kind, "linear");
  const g = node.fill as { stops: { offset: number }[]; from: { x: number }; to: { x: number } };
  assert.equal(g.stops.length, 3);
  // CSS distributes unpositioned interior stops evenly.
  assert.deepEqual(
    g.stops.map((s) => s.offset),
    [0, 0.5, 1],
  );
  // "to right" runs the gradient line across the box's width, through its centre.
  assert.ok(g.to.x > g.from.x);
  assert.equal(Math.round(g.to.x - g.from.x), 200);
});

test("an unparseable colour is REPORTED, never quietly black", () => {
  let { graph, slide } = oneSlide();
  graph = addElement(graph, slide, DECK_NODE.shape, {
    shape: "rect",
    box: { x: 0, y: 0, w: 10, h: 10 },
    fill: "not-a-colour",
  }).graph;
  const { degradations } = sceneForSlide(graph, slide);
  assert.equal(degradations.length, 1);
  assert.equal(degradations[0]!.code, "color-unparsed");
  assert.equal(degradations[0]!.severity, "substitution");
});

test("text compiles to ONE canonical layout plan, and the plan decides the lines", () => {
  let { graph, slide } = oneSlide();
  graph = addElement(graph, slide, DECK_NODE.text, {
    text: richTextFromPlain("the quick brown fox jumps over the lazy dog again and again"),
    box: { x: 10, y: 20, w: 200, h: 400 },
    fontSizePx: 24,
  }).graph;
  const node = sceneForSlide(graph, slide).scene.nodes[0] as SceneText;
  assert.equal(node.kind, "text");
  assert.ok(node.layout.lines.length > 1, "it wrapped");
  assert.deepEqual(node.origin, { x: 10, y: 20 });
  // Every line is inside the wrap width the box states — the plan, not a backend, enforced that.
  for (const line of node.layout.lines) assert.ok(line.width <= 200 + 1e-6);
  assert.equal(node.layout.shaper.openTypeShaping, false, "the plan says what it is");
});

test("paragraphs become HARD breaks in the one plan, not separate layouts", () => {
  let { graph, slide } = oneSlide();
  graph = addElement(graph, slide, DECK_NODE.text, {
    text: parseInlineHtml("One<br>Two<br>Three"),
    box: { x: 0, y: 0, w: 1000, h: 400 },
    fontSizePx: 20,
  }).graph;
  const node = sceneForSlide(graph, slide).scene.nodes[0] as SceneText;
  assert.equal(node.layout.plainText, "One\nTwo\nThree");
  assert.equal(node.layout.lines.length, 3);
  assert.equal(
    node.layout.lines.every((l) => l.hardBreak || l.index === 2),
    true,
  );
});

test("vertical and horizontal alignment live in the plan, so every backend agrees", () => {
  let { graph, slide } = oneSlide();
  const el = addElement(graph, slide, DECK_NODE.text, {
    text: richTextFromPlain("x"),
    box: { x: 0, y: 0, w: 400, h: 200 },
    fontSizePx: 20,
    align: "center",
    valign: "middle",
  });
  const node = sceneForSlide(el.graph, slide).scene.nodes[0] as SceneText;
  const line = node.layout.lines[0]!;
  assert.ok(line.x > 100, `centred line starts at ${line.x}, not at 0`);
  assert.ok(line.y > 50, `middle-aligned line sits at ${line.y}, not at the top`);
});

test("a run's own colour overrides the element's, and a bad one is reported", () => {
  let { graph, slide } = oneSlide();
  graph = addElement(graph, slide, DECK_NODE.text, {
    text: parseInlineHtml(
      'plain <span style="color:rebeccapurple">purple</span> <span style="color:nope">bad</span>',
    ),
    box: { x: 0, y: 0, w: 800, h: 100 },
  }).graph;
  const { scene, degradations } = sceneForSlide(graph, slide);
  const node = scene.nodes[0] as SceneText;
  const purple = node.layout.block.runs.find((r) => r.text === "purple")!;
  assert.equal(formatHex6(purple.style.color!), "663399");
  assert.equal(degradations.filter((d) => d.code === "color-unparsed").length, 1);
});

test("the master's decoration is a group UNDER the slide's own elements", () => {
  let g = createDeck();
  g = addElement(g, "master", DECK_NODE.shape, {
    shape: "rect",
    box: { x: 0, y: 700, w: 1280, h: 20 },
    fill: "#eeeeee",
  }).graph;
  const s = addSlide(g, { layout: STOCK_LAYOUT.blank });
  g = addElement(s.graph, s.slideId, DECK_NODE.shape, {
    shape: "rect",
    box: { x: 0, y: 0, w: 10, h: 10 },
    fill: "#000000",
  }).graph;
  const { scene } = sceneForSlide(g, s.slideId);
  assert.equal(scene.nodes.length, 2);
  assert.equal(scene.nodes[0]!.kind, "group", "the master group is first, so it paints first");
  assert.equal(scene.nodes[0]!.label, "Master");
});

test("an embed compiles to a LIVE renderable reference, not a flattened copy", () => {
  let { graph, slide } = oneSlide();
  graph = addElement(graph, slide, DECK_NODE.embed, {
    locator: "user-x:designs/logo.draw.tsx",
    digest: "sha256:abc",
    fileKind: "draw",
    view: "page-1",
    box: { x: 0, y: 0, w: 400, h: 300 },
  }).graph;
  const node = sceneForSlide(graph, slide).scene.nodes[0];
  assert.equal(node!.kind, "renderable");
  assert.equal(
    (node as { ref: { locator: string; digest?: string } }).ref.locator,
    "user-x:designs/logo.draw.tsx",
  );
  assert.equal((node as { ref: { digest?: string } }).ref.digest, "sha256:abc");
});

test("every slide in a deck compiles, and hidden slides are compiled rather than dropped", () => {
  const g = deckFromOutline("T", "S", ["A", "B"]);
  const compiled = compileDeck(g);
  assert.equal(compiled.length, 3);
  assert.equal(compiled[0]!.scene.bounds.width, 1280);
  assert.equal(compiled[0]!.scene.unit, "px");
});

test("a theme colour ROLE that the theme does not define is reported, not silently black", () => {
  let { graph, slide } = oneSlide();
  graph = addElement(graph, slide, DECK_NODE.shape, {
    shape: "rect",
    box: { x: 0, y: 0, w: 10, h: 10 },
    fill: "theme:nonexistent",
  }).graph;
  const { degradations } = sceneForSlide(graph, slide);
  assert.equal(degradations[0]!.code, "theme-role-unknown");
});
