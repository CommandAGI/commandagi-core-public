// A DECK IN CODE, EDITED WITH THE DECK'S OWN MUTATORS — golden rewrites of the shipped `Pitch.deck.tsx`
// (working/home+user-commandagi+examples/office/code). Each case runs the file through the sandbox's runner (the SDK reads its JSX), edits the
// deck with the pure mutators the editor calls (a box moved, text committed, a slide or element added, removed or
// moved), writes the edit back, and checks two things: the new text is exactly the old text with the smallest change,
// and the new text runs to the edited deck (the round trip). The refusals are the named cases: a computed position, a
// slide made in a loop, the theme, and the deck's vocabulary that is not in the code (a stock layout removed, an
// embed, a slide's transition).
//
// Run:  cd packages/applets/decks && node --import tsx --test src/code-source.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { wire } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { adoptDeckIds, deckFromCode, deckMeaning, emptyDeck, writeBackDeck } from "./code-source";
import { addElement, addSlide, elementIds, makeElement, moveSlide, removeElement, removeSlide, resolvedTheme, resolveSlide, masterNode, layoutByName, setDeckStyle, setElementBox, setElementParams, setMasterTextStyle, setPlaceholder, setSlideParams, setThemeParams, shapeElement, slideIds } from "./document";
import { groupElements, groupsOf, restackUnits, ungroupElements } from "./groups";
import { compileSlideScene } from "./scene";
import type { SceneNode } from "@commandagi/2d-core/2d/scene";
import { parseInlineHtml } from "./richtext";
import { DECK_NODE, MASTER_PORT, type DeckGraph, type DeckTextParams } from "./types";
import { fileImages } from "./export";

const PITCH = readFileSync(new URL("../../../../working/home+user-commandagi+examples/office/code/Pitch.deck.tsx", import.meta.url), "utf8");
const PATH = "Pitch.deck.tsx";

const run = (text: string): DeckGraph => (text.trim() ? deckFromCode(runCodeSource({ path: PATH, source: text, inputs: {} }).graph) : emptyDeck("Pitch"));

/** Write `edit` back into `text`; the result must run to the edited deck. → the new text. */
function written(text: string, edit: (g: DeckGraph) => DeckGraph): string {
  const before = run(text);
  const after = edit(before);
  const r = writeBackDeck(text, before, after, "Pitch");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(deckMeaning(adoptDeckIds(run(r.text), after)), deckMeaning(after), "the written file declares the edited deck");
  return r.text;
}
function refused(text: string, edit: (g: DeckGraph) => DeckGraph): string {
  const before = run(text);
  const r = writeBackDeck(text, before, edit(before), "Pitch");
  assert.equal(r.kind, "refused");
  return r.kind === "refused" ? r.reason : "";
}
function replaced(text: string, from: string, to: string): string {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
}
const slide = (g: DeckGraph, i: number) => slideIds(g)[i]!;
const element = (g: DeckGraph, i: number, k: number) => elementIds(g, slide(g, i))[k]!;

test("a moved box rewrites its x and y; a resized one its w and h; nothing else changes", () => {
  assert.equal(written(PITCH, (g) => setElementBox(g, element(g, 2, 0), { x: 200, y: 140 })), replaced(PITCH, "x={160} y={160} w={400}", "x={200} y={140} w={400}"));
  assert.equal(written(PITCH, (g) => setElementBox(g, element(g, 2, 1), { w: 520.5 })), replaced(PITCH, "w={480}", "w={520.5}"));
  // A placeholder text dragged gets the box it now states.
  assert.equal(written(PITCH, (g) => setElementBox(g, element(g, 0, 0), { y: 200 })), replaced(PITCH, `<text placeholder="title">Lights-out`, `<text placeholder="title" y={200}>Lights-out`));
});

test("typed text is the element's children; a param is its attribute", () => {
  const commit = (html: string) => (g: DeckGraph) => setElementParams(g, element(g, 0, 0), { text: parseInlineHtml(html) } as Partial<DeckTextParams>);
  assert.equal(written(PITCH, commit("Lights-out <b>fabrication</b>")), replaced(PITCH, ">Lights-out fabrication<", ">Lights-out <b>fabrication</b><"));
  assert.equal(written(PITCH, (g) => setElementParams(g, element(g, 2, 0), { fill: "#fee2e2" })), replaced(PITCH, `fill="#dbeafe"`, `fill="#fee2e2"`));
  assert.equal(written(PITCH, (g) => setSlideParams(g, slide(g, 1), { notes: "Say it twice." })), replaced(PITCH, `notes="Say why the record comes first."`, `notes="Say it twice."`));
});

test("a run's own colour, size and family, and a list paragraph, are written where the file says them", () => {
  const body = (paragraphs: DeckTextParams["text"]["paragraphs"]) => (g: DeckGraph) => setElementParams(g, element(g, 1, 1), { text: { paragraphs } } as Partial<DeckTextParams>);
  const writtenText = written(
    PITCH,
    body([
      { runs: [{ text: "Recorded before it is sent." }] },
      { runs: [{ text: "A lost link is " }, { text: "unknown", bold: true, color: "#b91c1c", sizePx: 20, fontFamily: "Georgia" }, { text: ", never success." }], listLevel: 2, bullet: "number" },
      { runs: [{ text: "Every send is logged." }], listLevel: 1, bullet: "disc" },
    ]),
  );
  assert.equal(
    writtenText,
    replaced(
      PITCH,
      `        <p>Recorded before it is sent.</p>\n        <p>A lost link is <b>unknown</b>, never success.</p>\n`,
      `        <p>Recorded before it is sent.</p><li bullet="number" level={2}>A lost link is <span color="#b91c1c" size={20} font="Georgia"><b>unknown</b></span>, never success.</li><li>Every send is logged.</li>\n`,
    ),
  );
});

test("an image element names a picture beside the deck by its relative path, which the stage loads", () => {
  const text = written(PITCH, (g) => addElement(g, slide(g, 2), DECK_NODE.image, { ...makeElement(DECK_NODE.image), src: "photos/panel.jpg" }).graph);
  assert.match(text, /<image [^>]*src="photos\/panel\.jpg"/);
  // What the stage and the export read: the deck's file refs (useDeckImages → readSibling).
  assert.deepEqual(fileImages(run(text)).map((r) => r.src), ["photos/panel.jpg"]);
});

test("prose breaks a line only after a sentence and before text: a sentence that starts with a mark joins the line before it", () => {
  const commit = (html: string) => (g: DeckGraph) => setElementParams(g, element(g, 2, 1), { text: parseInlineHtml(html) } as Partial<DeckTextParams>);
  // A long text: the writer breaks it after a sentence's end before text, but never before the mark that starts
  // the next one, since JSX drops the space at a break before an element (`written` checks the round trip holds it).
  const text = "A run is not a world. <i>We</i> kept the record as it is. So every run can be read again, and the same run can be made twice, at any site, by any machine.";
  const wrapped = written(PITCH, commit(text));
  assert.match(wrapped, /A run is not a world\. <i>We<\/i> kept the record as it is\.\n\s+So every run can be read again/);
  assert.ok(!/^[ \t]*<i>/.test(wrapped), "no line starts with the mark");
});

test("a new slide and a new element are new elements after the ones before them; a removed one loses its lines", () => {
  const added = written(PITCH, (g) => addSlide(g, { layout: "Blank", at: 1 }).graph);
  assert.equal(added, replaced(PITCH, `    </slide>\n    <slide layout="Title and body"`, `    </slide>\n    <slide layout="Blank" />\n    <slide layout="Title and body"`));
  assert.equal(
    written(PITCH, (g) => addElement(g, slide(g, 2), DECK_NODE.shape, makeElement(DECK_NODE.shape)).graph),
    replaced(PITCH, `A run is not a world.</text>\n`, `A run is not a world.</text>\n      <shape x={300} y={220} w={680} h={320} strokeWidth={0} fill="theme:accent" />\n`),
  );
  assert.equal(written(PITCH, (g) => removeElement(g, slide(g, 0), element(g, 0, 1))), replaced(PITCH, `      <text placeholder="subtitle">One world, many devices</text>\n`, ""));
  assert.equal(written(added, (g) => removeSlide(g, slide(g, 1))), PITCH);
});

test("a moved slide is written where it now is", () => {
  const moved = written(PITCH, (g) => moveSlide(g, slide(g, 2), 0));
  assert.ok(moved.indexOf("A run is not a world.") < moved.indexOf(`<slide layout="Title">`), "the moved slide comes first");
  assert.ok(moved.includes(`<shape shape="ellipse" x={160} y={160}`), "the moved slide keeps its shape as the file writes it");
});

test("a slide that only moved keeps what the file says inside it: a comment travels with it", () => {
  const noted = replaced(PITCH, `    <slide layout="Blank">\n`, `    <slide layout="Blank">\n      {/* the closing image */}\n`);
  const moved = written(noted, (g) => moveSlide(g, slide(g, 2), 0));
  assert.ok(moved.includes("{/* the closing image */}"), "the comment travels with the slide");
  assert.ok(moved.includes("A run is not a world."), "the slide keeps its text");
});

test("a slide that moved and changed keeps what the file says inside it: a comment travels with it", () => {
  const noted = replaced(PITCH, `    <slide layout="Blank">\n`, `    <slide layout="Blank">\n      {/* the closing image */}\n`);
  const moved = written(noted, (g) => {
    const id = slide(g, 2);
    return setSlideParams(moveSlide(g, id, 0), id, { notes: "Close on the run." });
  });
  assert.ok(moved.includes("{/* the closing image */}"), "the comment travels with its slide");
  assert.ok(moved.includes(`notes="Close on the run."`), "the change is written");
  assert.ok(moved.indexOf("{/* the closing image */}") < moved.indexOf(`<slide layout="Title">`), "its slide is at its new place");
});

test("an empty file (a new deck: one title slide, its title and subtitle the layout's empty placeholders) is written whole by its first edit, and runs to it", () => {
  const text = written("", (g) => {
    const a = addSlide(g, { layout: "Blank" });
    return addElement(a.graph, a.slideId, DECK_NODE.text, makeElement(DECK_NODE.text)).graph;
  });
  assert.equal(
    text,
    [
      "// Pitch: a deck in code. The decks editor writes each edit to this file; edit it here as well.",
      "export default () => (",
      '  <deck name="Pitch">',
      '    <slide layout="Title">',
      '      <text placeholder="title" />',
      '      <text placeholder="subtitle" />',
      "    </slide>",
      '    <slide layout="Blank">',
      "      <text x={200} y={200} w={640} h={120} fontSize={36}>Text</text>",
      "    </slide>",
      "  </deck>",
      ");",
      "",
    ].join("\n"),
  );
});

test("a style is the deck's one attribute; a lock is an element's", () => {
  const ink = written(PITCH, (g) => setDeckStyle(g, "ink"));
  assert.equal(ink, replaced(PITCH, `<deck name="Pitch">`, `<deck name="Pitch" style="ink">`));
  assert.equal(resolvedTheme(run(ink)).background, "#121315", "the file declares the style's theme");
  assert.equal(written(ink, (g) => setDeckStyle(g, "plain")), PITCH);
  const locked = written(PITCH, (g) => setElementParams(g, element(g, 2, 0), { locked: true }));
  assert.equal(locked, replaced(PITCH, `strokeWidth={2} />`, `strokeWidth={2} locked />`));
  assert.equal(written(locked, (g) => setElementParams(g, element(g, 2, 0), { locked: false })), PITCH);
});

test("a group is a <group name> holding its elements, as they were written; a group of groups nests; ungrouping writes the file back", () => {
  const shapes = (g: DeckGraph) => {
    const a = addElement(g, slide(g, 2), DECK_NODE.shape, shapeElement("rect", { x: 40, y: 600, w: 80, h: 80 })).graph;
    return addElement(a, slide(a, 2), DECK_NODE.shape, shapeElement("rect", { x: 160, y: 600, w: 80, h: 80 })).graph;
  };
  const four = written(PITCH, shapes);
  const one = written(four, (g) => groupElements(g, slide(g, 2), [element(g, 2, 0), element(g, 2, 1)], "Group 1"));
  assert.equal(
    one,
    replaced(
      four,
      `      <shape shape="ellipse" x={160} y={160} w={400} h={400} fill="#dbeafe" stroke="#2563eb" strokeWidth={2} />\n      <text x={640} y={300} w={480} h={120} fontSize={40}>A run is not a world.</text>\n`,
      `      <group name="Group 1">\n        <shape shape="ellipse" x={160} y={160} w={400} h={400} fill="#dbeafe" stroke="#2563eb" strokeWidth={2} />\n        <text x={640} y={300} w={480} h={120} fontSize={40}>A run is not a world.</text>\n      </group>\n`,
    ),
  );
  const two = written(one, (g) => groupElements(g, slide(g, 2), [element(g, 2, 2), element(g, 2, 3)], "Group 2"));
  // The two groups selected (all of each): a group of groups.
  const nested = written(two, (g) => groupElements(g, slide(g, 2), elementIds(g, slide(g, 2)), "Group 3"));
  assert.match(nested, /<group name="Group 3">\n\s+<group name="Group 1">\n\s+<shape shape="ellipse"[^\n]*\n\s+<text [^\n]*\n\s+<\/group>\n\s+<group name="Group 2">\n\s+<shape x=\{40\}[^\n]*\n\s+<shape x=\{160\}[^\n]*\n\s+<\/group>\n\s+<\/group>/);
  const g = run(nested);
  assert.deepEqual(elementIds(g, slide(g, 2)).map((id) => groupsOf(g, id)), [["Group 3", "Group 1"], ["Group 3", "Group 1"], ["Group 3", "Group 2"], ["Group 3", "Group 2"]]);
  // An edit inside the nest is the element's attribute, where it is.
  assert.equal(written(nested, (x) => setElementBox(x, element(x, 2, 2), { x: 48 })), replaced(nested, "x={40}", "x={48}"));
  // Ungrouped level by level, the file is as it was.
  const flat = written(written(nested, (x) => ungroupElements(x, slide(x, 2), elementIds(x, slide(x, 2)))), (x) => ungroupElements(x, slide(x, 2), elementIds(x, slide(x, 2))));
  assert.equal(flat, four);
  // A renamed group keeps its element; restacking a group moves it whole.
  assert.equal(written(one, (x) => setElementParams(setElementParams(x, element(x, 2, 0), { groups: ["Logo"] }), element(x, 2, 1), { groups: ["Logo"] })), replaced(one, `name="Group 1"`, `name="Logo"`));
  const back = written(two, (x) => restackUnits(x, slide(x, 2), [element(x, 2, 2)], "back"));
  assert.match(back, /<slide layout="Blank">\n\s+<group name="Group 2">[\s\S]*<\/group>\n\s+<group name="Group 1">/);
});

test("the master: its text style of a role, a layout's placeholder and its own elements are written where the code says them, or in a <master> written for them", () => {
  const titled = written(PITCH, (g) => setMasterTextStyle(g, "title", { color: "#1d4ed8", italic: true }));
  assert.equal(titled, replaced(PITCH, `<deck name="Pitch">\n`, `<deck name="Pitch">\n    <master>\n      <textStyle role="title" color="#1d4ed8" italic />\n    </master>\n`));
  const g = run(titled);
  assert.equal(resolveSlide(g, slide(g, 1)).elements[0]!.placeholder?.color, "#1d4ed8", "every title takes the master's style");
  // Once written, the style's attribute is rewritten in place; the layout's placeholder joins the master.
  assert.equal(written(titled, (x) => setMasterTextStyle(x, "title", { color: "#b91c1c" })), replaced(titled, `color="#1d4ed8"`, `color="#b91c1c"`));
  const moved = written(titled, (x) => setPlaceholder(x, "Title and body", "title", { box: { x: 96, y: 48, w: 1088, h: 120 } }));
  assert.equal(moved, replaced(titled, `italic />\n    </master>`, `italic />\n      <layout name="Title and body">\n        <placeholder name="title" y={48} />\n      </layout>\n    </master>`));
  assert.equal(written(moved, (x) => setPlaceholder(x, "Title and body", "title", { fontSizePx: 40 })), replaced(moved, `<placeholder name="title" y={48} />`, `<placeholder name="title" y={48} fontSize={40} />`));
  const decorated = written(titled, (x) => addElement(x, masterNode(x).id, DECK_NODE.shape, shapeElement("rect", { x: 0, y: 700, w: 1280, h: 20 })).graph);
  assert.match(decorated, /<textStyle role="title" color="#1d4ed8" italic \/>\n\s+<shape x=\{0\} y=\{700\} w=\{1280\} h=\{20\}[^\n]*\/>\n\s+<\/master>/);
  assert.equal(resolveSlide(run(decorated), slide(g, 2)).masterElements.length, 1, "every slide shows the master's elements");
});

test("a text frame's columns, gutter and inset are its attributes, and the scene pours the text down the columns", () => {
  const framed = written(PITCH, (g) => setElementParams(g, element(g, 2, 1), { columns: 2, gutter: 32, inset: 12 }));
  assert.equal(framed, replaced(PITCH, `fontSize={40}>`, `fontSize={40} columns={2} gutter={32} inset={12}>`));
  const g = setElementParams(run(framed), element(run(framed), 2, 1), { text: parseInlineHtml("one two three four five six seven eight nine ten eleven twelve") } as Partial<DeckTextParams>);
  const scene = compileSlideScene(resolveSlide(g, slide(g, 2))).scene;
  const find = (nodes: readonly SceneNode[]): SceneNode[] => nodes.flatMap((n) => (n.kind === "group" ? (n.id === element(g, 2, 1) ? n.children : find(n.children)) : []));
  const frame = find(scene.nodes);
  assert.equal(frame.length, 2, "two columns");
  const [a, b] = frame as { origin: { x: number; y: number } }[];
  assert.equal(a!.origin.y, 312, "the inset");
  assert.equal(b!.origin.x - a!.origin.x, (480 - 24 - 32) / 2 + 32, "a column and the gutter");
});

test("refused, by name: a computed position, a slide made in a loop, a theme of its own", () => {
  const computed = replaced(PITCH, "x={160}", "x={80 * 2}");
  assert.equal(refused(computed, (g) => setElementBox(g, element(g, 2, 0), { x: 10 })), "the shape 1 of slide 3's x is computed by `80 * 2` in line 20; change it in the code");
  const loop = replaced(PITCH, `    <slide layout="Blank">`, `    {["Blank", "Title"].map((l) => <slide layout={l} />)}\n    <slide layout="Blank">`);
  assert.match(refused(loop, (g) => setSlideParams(g, slide(g, 2), { notes: "x" })), /^slide 3 comes from the <slide> in line 19, which runs 2 times \(a loop\)/);
  assert.equal(refused(PITCH, (g) => setThemeParams(g, { accent: "#ff0000" })), "a theme of its own is not written into code yet: pick one of the deck's styles");
});

test("a custom layout is written under the master, edited in place and removed without changing stock layouts", () => {
  const custom = (g: DeckGraph): DeckGraph => ({ ...g, nodes: { ...g.nodes, custom: {
    id: "custom", type: DECK_NODE.layout, inputs: { name: "Caption", placeholders: [
      { name: "caption", role: "body", box: { x: 80, y: 600, w: 1120, h: 80 }, fontSizePx: 28 },
    ], [MASTER_PORT]: wire(masterNode(g).id, "out") },
  } } });
  const added = written(PITCH, custom);
  assert.match(added, /<master>\n\s+<layout name="Caption">\n\s+<placeholder name="caption" role="body" x=\{80\} y=\{600\} w=\{1120\} h=\{80\} fontSize=\{28\} \/>/);
  const edited = written(added, g => setPlaceholder(g, "Caption", "caption", { fontSizePx: 32 }));
  assert.equal(edited, replaced(added, "fontSize={28}", "fontSize={32}"));
  const used = written(edited, g => addSlide(g, { layout: "Caption" }).graph);
  assert.equal(resolveSlide(run(used), slide(run(used), 3)).elements[0]?.placeholder?.fontSizePx, 32);
  const removed = written(edited, g => {
    const nodes = { ...g.nodes };
    delete nodes[layoutByName(g, "Caption")!.id];
    return { ...g, nodes };
  });
  assert.ok(!removed.includes('<layout name="Caption">'));
  assert.ok(layoutByName(run(removed), "Title"));
  // First save must include a custom layout too.
  assert.match(written("", custom), /<layout name="Caption">/);
  assert.match(refused(PITCH, g => {
    const nodes = { ...g.nodes };
    delete nodes[layoutByName(g, "Blank")!.id];
    return { ...g, nodes };
  }), /layout/);
});

test("the write-back refuses, by name, an embed element and a slide's transition", () => {
  assert.equal(
    refused(PITCH, (g) => addElement(g, slide(g, 2), DECK_NODE.embed, makeElement(DECK_NODE.embed)).graph),
    "the new element of slide 3 is a embed; a deck in code declares text, shapes and images",
  );
  assert.equal(
    refused(PITCH, (g) => setSlideParams(g, slide(g, 1), { transition: { kind: "fade", durationMs: 300 } })),
    "slide 2's transition is not written into code yet",
  );
});

test("saving a new deck without an edit writes the code of the empty deck, which opens again as the same deck", () => {
  const before = emptyDeck("Pitch");
  const r = writeBackDeck("", before, before, "Pitch");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.ok(r.text.trim().length > 0, "the file is not empty");
  assert.equal(deckMeaning(adoptDeckIds(run(r.text), before)), deckMeaning(before));
});
