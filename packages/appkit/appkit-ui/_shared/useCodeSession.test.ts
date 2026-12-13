// THE FIRST SAVE OF A NEW DOCUMENT, BY ITS TEXT — the name the person gives replaces the pane's `untitled-1` in the
// places the shell wrote it (the header line and the root's name), and nowhere else. The rule lives in
// `useCodeSession`'s `namedText`; the editors that use it are driven in `browser_docs_code` and `browser_decks_code`.
//
// Run: cd packages/appkit/appkit-ui && node --import tsx --test _shared/useCodeSession.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { namedText } from "./useCodeSession";

const header = (mark: string, name: string) => `${mark} ${name}: a deck in code. The decks editor writes each edit to this file; edit it here as well.`;

test("the first save renames the header line and the root, in each language", () => {
  // TSX: the root's `name` attribute. A deck's title slide is the person's text and is left as typed.
  const tsx = `${header("//", "untitled-1")}\nexport default () => (\n  <deck name="untitled-1">\n    <slide layout="Title">\n      <text placeholder="title">untitled-1</text>\n    </slide>\n  </deck>\n);\n`;
  const deck = namedText(tsx, "untitled-1.deck.tsx", "Pitch.deck.tsx");
  assert.ok(deck.startsWith(header("//", "Pitch")), "the header line says the name given");
  assert.ok(deck.includes('<deck name="Pitch">'), "the deck says the name given");
  assert.ok(deck.includes('<text placeholder="title">untitled-1</text>'), "the title the person typed is kept");

  // A page's title is renamed only where the code already says one (a page has no title until one is given).
  const page = `<page title="untitled-2">\n  <p>untitled-2</p>\n</page>`;
  const titled = namedText(page, "untitled-2.page.tsx", "Notes.page.tsx");
  assert.ok(titled.includes('<page title="Notes">'), "the page's title says the name given");
  assert.ok(titled.includes("<p>untitled-2</p>"), "a paragraph that says the pane's name is the person's text");

  // Python: the root's keyword argument, on one line or on its own.
  assert.equal(namedText('world(name="untitled-3")', "untitled-3.deck.py", "shop.deck.py"), 'world(name="shop")');
  assert.ok(namedText('world(\n    name="untitled-3",\n)', "untitled-3.deck.py", "shop.deck.py").includes('name="shop"'));

  // Rust: the builder's `.name("…")`.
  assert.equal(namedText('world([\n]).name("untitled-4")', "untitled-4.deck.rs", "shop.deck.rs"), 'world([\n]).name("shop")');
});

test("the same stem is the same name: the first save writes the text as it is", () => {
  const text = `${header("//", "untitled-1")}\n<deck name="untitled-1" />\n`;
  assert.equal(namedText(text, "untitled-1.deck.tsx", "untitled-1.deck.tsx"), text);
});
