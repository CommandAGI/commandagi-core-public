// THE TREE WRITE-BACK — over a reader that takes each element as a node (its literal attributes, its children), the
// edits a format makes: an attribute, a new element (first, between, last, into an empty or a self-closing parent), a
// removal, a reorder, a move into a new parent, and the refusals (an expression, a spread, a loop). Each written text
// must read back to the edited tree.
//
// Run:  cd packages/domain/document && node --import tsx --test code/write-back.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { scanJsx } from "./jsx-source.js";
import { pyDefAt, pyDefNamed, pyHelper } from "./py-source.js";
import { elementSource } from "./source-map.js";
import { SourceEdits, treeIdMap, treeMeaning, writeBack, writeBackTree, type CodeTree, type WriteBack } from "./write-back.js";

/** The toy reader: one node per element, id from its `id` attribute (else its index), its literal attributes. */
function read(text: string): CodeTree {
  const els = scanJsx(text);
  const counts = new Map<number, number>();
  // An element inside `.map(` runs more than once: the toy counts the ids it declares instead.
  const node = (i: number): CodeTree => {
    const el = els[i]!;
    const attrs: Record<string, unknown> = {};
    for (const p of el.props) if (p.name !== "id") attrs[p.name] = p.literal ? p.value : `expr:${p.expr}`;
    const id = String(el.props.find((p) => p.name === "id")?.value ?? `n${i}`);
    return {
      id,
      tag: el.tag,
      attrs,
      children: els.filter((c) => c.parent === i).map((c) => node(c.index)),
      source: elementSource(el, counts.get(i) ?? 1),
    };
  };
  if (/\.map\(/.test(text)) for (const el of els) if (/\.map\(/.test(text.slice(0, el.start)) && el.parent !== null) counts.set(el.index, 2);
  return node(els.findIndex((e) => e.parent === null));
}
const clone = (t: CodeTree): CodeTree => JSON.parse(JSON.stringify(t));
const find = (t: CodeTree, id: string): CodeTree | undefined => (t.id === id ? t : t.children.map((c) => find(c, id)).find(Boolean));
const parentOf = (t: CodeTree, id: string): CodeTree | undefined => (t.children.some((c) => c.id === id) ? t : t.children.map((c) => parentOf(c, id)).find(Boolean));
const strip = (t: CodeTree): CodeTree => ({ ...t, source: undefined, children: t.children.map(strip) });

function written(text: string, edit: (t: CodeTree) => void): string {
  const before = read(text);
  const after = clone(before);
  edit(after);
  const r = writeBackTree(text, before, after, { comment: ["toy"] });
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(treeMeaning(read(r.text)), treeMeaning(after), "the written text reads back to the edited tree");
  return r.text;
}
function refused(text: string, edit: (t: CodeTree) => void): string {
  const before = read(text);
  const after = clone(before);
  edit(after);
  const r = writeBackTree(text, before, after, { comment: ["toy"] });
  assert.equal(r.kind, "refused");
  return r.kind === "refused" ? r.reason : "";
}

const FILE = `// a comment that stays
export default () => (
  <drawing width={100}>
    <layer id="l1" name="A">
      <rect id="r1" x={1} y={2} />
      {/* between */}
      <rect id="r2" x={3} y={4} />
    </layer>
    <layer id="l2" name="B" />
  </drawing>
);
`;

test("an attribute is rewritten where it is; one that was absent is added; one set to nothing is removed", () => {
  assert.equal(written(FILE, (t) => (find(t, "r2")!.attrs.x = 30)), FILE.replace("x={3}", "x={30}"));
  assert.equal(written(FILE, (t) => (find(t, "r1")!.attrs.fill = "#fff")), FILE.replace("y={2} />", 'y={2} fill="#fff" />'));
  assert.equal(written(FILE, (t) => delete find(t, "r1")!.attrs.y), FILE.replace(" y={2}", ""));
  assert.equal(written(FILE, (t) => (t.attrs.width = 200)), FILE.replace("width={100}", "width={200}"));
});

test("a new element goes after its previous sibling, before its next one, or into an empty or self-closing parent", () => {
  const add = (parent: string, at: number) => (t: CodeTree) => find(t, parent)!.children.splice(at, 0, { id: "new", tag: "ellipse", attrs: { cx: 5 }, children: [] });
  assert.equal(written(FILE, add("l1", 2)), FILE.replace("<rect id=\"r2\" x={3} y={4} />", "<rect id=\"r2\" x={3} y={4} />\n      <ellipse cx={5} />"));
  assert.equal(written(FILE, add("l1", 0)), FILE.replace("      <rect id=\"r1\"", "      <ellipse cx={5} />\n      <rect id=\"r1\""));
  assert.equal(written(FILE, add("l2", 0)), FILE.replace('<layer id="l2" name="B" />', '<layer id="l2" name="B">\n      <ellipse cx={5} />\n    </layer>'));
  // A new parent with children is written whole, its children indented in it.
  const text = written(FILE, (t) => t.children.push({ id: "l3", tag: "layer", attrs: { name: "C" }, children: [{ id: "x", tag: "rect", attrs: { x: 9 }, children: [] }] }));
  assert.ok(text.includes('    <layer id="l2" name="B" />\n    <layer name="C">\n      <rect x={9} />\n    </layer>\n  </drawing>'), text);
});

test("a removed element loses its lines; a reorder cuts the element and writes it at its place, as it was written", () => {
  assert.equal(written(FILE, (t) => (find(t, "l1")!.children = find(t, "l1")!.children.filter((c) => c.id !== "r1"))), FILE.replace('      <rect id="r1" x={1} y={2} />\n', ""));
  const swapped = written(FILE, (t) => find(t, "l1")!.children.reverse());
  assert.ok(swapped.indexOf('id="r2"') < swapped.indexOf('id="r1"'), swapped);
  assert.ok(swapped.includes("{/* between */}"), "a comment between them stays");
});

test("removing the last child closes its JSX parent without discarding comments or text", () => {
  const source = '<drawing><layer id="l"><rect id="r" /></layer></drawing>';
  const remove = (t: CodeTree) => { find(t, "l")!.children = []; };
  assert.equal(written(source, remove), '<drawing><layer id="l" /></drawing>');
  for (const content of ["{/* keep this */}", "hello", '{" "}']) {
    const annotated = source.replace('<rect id="r" />', `<rect id="r" />${content}`);
    assert.equal(written(annotated, remove), annotated.replace('<rect id="r" />', ""));
  }
  const changed = written(source, (t) => { remove(t); find(t, "l")!.attrs.name = "Empty"; });
  assert.ok(changed.includes('name="Empty"'), changed);
});

test("grouping moves the elements into the new group as they were written, comments and all", () => {
  const text = `export default () => (
  <drawing>
    <layer id="l1">
      <rect id="r1"
        x={1} />
      <rect id="r2" x={3} />
    </layer>
  </drawing>
);
`;
  const out = written(text, (t) => {
    const l1 = find(t, "l1")!;
    l1.children = [{ id: "g", tag: "group", attrs: { name: "Group" }, children: l1.children }];
  });
  assert.equal(out, text.replace('      <rect id="r1"\n        x={1} />\n      <rect id="r2" x={3} />\n', '      <group name="Group">\n        <rect id="r1"\n          x={1} />\n        <rect id="r2" x={3} />\n      </group>\n'));
});

test("an empty file is written whole from the first edit", () => {
  const empty: CodeTree = { id: "root", tag: "drawing", attrs: { width: 10 }, children: [] };
  const after: CodeTree = { ...empty, children: [{ id: "a", tag: "layer", attrs: { name: "Layer 1" }, children: [] }] };
  const r = writeBackTree("", empty, after, { comment: ["Poster: a drawing in code."] });
  assert.equal(r.kind === "ok" && r.text, '// Poster: a drawing in code.\nexport default () => (\n  <drawing width={10}>\n    <layer name="Layer 1" />\n  </drawing>\n);\n');
  const untouched = writeBackTree("", empty, clone(empty));
  assert.equal(untouched.kind === "ok" && untouched.text, "export default () => (\n  <drawing width={10} />\n);\n", "an untouched save writes the empty document's code");
});

test("an empty file's first edit refuses what the vocabulary cannot say, as any edit does (not an element that does not run)", () => {
  const empty: CodeTree = { id: "root", tag: "drawing", attrs: {}, children: [] };
  const image: CodeTree = { ...empty, children: [{ id: "l", tag: "layer", attrs: {}, children: [{ id: "i", tag: "image", attrs: {}, children: [], unwritable: "a image is not written into code yet" }] }] };
  assert.deepEqual(writeBackTree("", empty, image), { kind: "refused", reason: "a image is not written into code yet", at: "i" });
  const extra: CodeTree = { ...empty, children: [{ id: "e", tag: "entity", attrs: {}, children: [], rest: '{"seal":"x"}', label: "the entity" }] };
  assert.equal(writeBackTree("", empty, extra).kind === "refused" && (writeBackTree("", empty, extra) as { reason: string }).reason, "the entity holds seal with no attribute in code yet");
});

test("refused by name: a computed attribute, a spread, an element in a loop, a move that would drop an expression", () => {
  const computed = FILE.replace("x={3}", "x={1 + 2}");
  assert.match(refused(computed, (t) => (find(t, "r2")!.attrs.x = 30)), /x is computed by `1 \+ 2` in line 7; change it in the code/);
  const spread = FILE.replace('<rect id="r1" x={1} y={2} />', '<rect id="r1" {...p} y={2} />');
  assert.match(refused(spread, (t) => (find(t, "r1")!.attrs.x = 30)), /x may come from \{\.\.\.p\} in line 5/);
  const loop = `export default () => (
  <drawing>
    <layer id="l1">{[1, 2].map((i) => <rect id="r" x={1} />)}</layer>
  </drawing>
);
`;
  assert.match(refused(loop, (t) => (find(t, "l1")!.children[0]!.attrs.x = 5)), /runs 2 times \(a loop\)/);
  // r2 moves to l2 as it is written: its expression goes with it.
  const kept = written(computed, (t) => {
    const r2 = find(t, "r2")!;
    parentOf(t, "r2")!.children = parentOf(t, "r2")!.children.filter((c) => c.id !== "r2");
    find(t, "l2")!.children.push({ ...r2, attrs: { ...r2.attrs, y: 9 } });
  });
  assert.ok(kept.includes('<layer id="l2" name="B">\n      <rect id="r2" x={1 + 2} y={9} />\n    </layer>'), kept);
  // l1 moves after l2 and loses r1, so its own tag is written again: its computed name would be lost.
  const named = computed.replace('name="A"', 'name={"A" + "!"}');
  const moved = refused(named, (t) => {
    const l1 = find(t, "l1")!;
    l1.children = l1.children.filter((c) => c.id !== "r1");
    t.children.reverse();
  });
  assert.match(moved, /moving the <layer> would write its element again, and its name is computed by `"A" \+ "!"` in line 4/);
});

test("a re-run's ids are mapped onto the edited tree's by place", () => {
  const evaluated = read(FILE.replace('id="r2" ', ""));
  const edited = strip(read(FILE));
  assert.deepEqual([...treeIdMap(evaluated, edited)], [["n3", "r2"]]);
});

// ── Parts without ids (a company's registrations, an RFC's options): matched by meaning among their siblings ──

/** The toy reader without ids: the identity of a part is what it says. */
const readPlain = (text: string): CodeTree => {
  const noIds = (t: CodeTree): CodeTree => ({ ...t, id: undefined, children: t.children.map(noIds) });
  return noIds(read(text));
};
const LIST = `import { Company, Registration } from "commandagi/design";
export default () => (
  <Company name="N">
    <Registration kind="a" />
    <Registration kind="b" />
    <Registration kind="c" />
  </Company>
);
`;
function writtenPlain(text: string, edit: (t: CodeTree) => void, opts = {}): string {
  const before = readPlain(text);
  const after = clone(before);
  edit(after);
  const r = writeBackTree(text, before, after, opts);
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(treeMeaning(readPlain(r.text)), treeMeaning(after), "the written text reads back to the edited tree");
  return r.text;
}

test("without ids, removing the second of three removes that element; a changed one is rewritten in place", () => {
  assert.equal(writtenPlain(LIST, (t) => t.children.splice(1, 1)), LIST.replace('    <Registration kind="b" />\n', ""));
  assert.equal(writtenPlain(LIST, (t) => (t.children[1]!.attrs.kind = "B")), LIST.replace('kind="b"', 'kind="B"'));
});

test("two registrations that say the same are interchangeable: one edit writes one change and the file keeps both", () => {
  // A part with no id is matched by meaning among its siblings, then in order. Two that say exactly the same have
  // no meaning to tell them apart, so either twin may carry the edit: the document is the same either way, and the
  // other twin is written untouched. This is why the engine does not need a position to fall back on.
  const twins = `export default () => (\n  <Company name="N">\n    <Registration kind="a" />\n    <Registration kind="a" />\n  </Company>\n);\n`;
  assert.equal(
    writtenPlain(twins, (t) => (t.children[1]!.attrs.kind = "b")),
    twins.replace('kind="a" />\n  </Company>', 'kind="b" />\n  </Company>'),
  );
  assert.equal(
    writtenPlain(twins, (t) => (t.children[0]!.attrs.kind = "b")),
    twins.replace('    <Registration kind="a" />', '    <Registration kind="b" />'),
  );
});

test("a new tag is added to the file's import; a text of several lines is a template literal", () => {
  const out = writtenPlain(LIST, (t) => t.children.push({ tag: "Books", attrs: { journal: "a.journal" }, children: [] }), { module: "commandagi/design" });
  assert.ok(out.startsWith('import { Company, Registration, Books } from "commandagi/design";'), out);
  assert.ok(out.includes('    <Books journal="a.journal" />\n  </Company>'), out);
  const about = writtenPlain(LIST, (t) => (t.attrs.about = "Line one.\nLine `two`."));
  assert.ok(about.includes('<Company name="N" about={`Line one.\nLine \\`two\\`.`}>'), about);
});

// ── SourceEdits: the checks and edits every adapter uses ──

test("SourceEdits writes a literal in its place, and refuses a computed attribute and a loop by name", () => {
  const text = "export default () => (\n  <group>\n    <resistor name=\"R1\" schX={10} schY={2 * 5} />\n  </group>\n);\n";
  const el = scanJsx(text)[1]!;
  const src = elementSource(el, 1);
  const ok = writeBack(() => {
    const e = new SourceEdits(text);
    e.setProp(src, "R1", "schX", 20);
    return e.text();
  });
  assert.deepEqual(ok, { kind: "ok", text: text.replace("schX={10}", "schX={20}") });
  const computed = writeBack(() => {
    const e = new SourceEdits(text);
    e.setProp(src, "R1", "schY", 20, "R1");
    return e.text();
  });
  assert.deepEqual(computed, {
    kind: "refused",
    reason: "R1's schY is computed by `2 * 5` in line 3; change it in the code",
    at: "R1",
    said: { key: "computedAttribute", values: { what: "R1", name: "schY", expr: "2 * 5", line: 3 } },
  });
  const loop = writeBack(() => {
    const e = new SourceEdits(text);
    e.remove(elementSource(el, 3), "R1");
    return e.text();
  });
  assert.match(loop.kind === "refused" ? loop.reason : "", /comes from the <resistor> in line 3, which runs 3 times \(a loop\)/);
});

test("an element inside an expression is not removed alone: that would change the code around it", () => {
  const text = 'export default () => (\n  <Company name="N">\n    {open && <Registration kind="a" />}\n    <Registration kind="b" />\n  </Company>\n);\n';
  const before = readPlain(text);
  const after = clone(before);
  after.children.splice(0, 1);
  const r = writeBackTree(text, before, after);
  assert.match(r.kind === "refused" ? r.reason : "", /is written inside an expression in line 3 \(`\{… <Registration …>\}`\): removing it would change that code/);
});

test("a part added after the parts a loop writes is written after the loop, as the parent's last child", () => {
  const loop = `export default () => (
  <drawing>
    <layer id="l1">
      {[1, 2].map((i) => <rect id="r" x={1} />)}
    </layer>
  </drawing>
);
`;
  const before = read(loop);
  const after = clone(before);
  find(after, "l1")!.children.push({ id: "r9", tag: "rect", attrs: { x: 5 }, children: [] });
  const r = writeBackTree(loop, before, after);
  assert.equal(r.kind === "ok" && r.text, loop.replace("x={1} />)}\n", "x={1} />)}\n      <rect x={5} />\n"));
});

// The general write-back writes a new 3D feature in Python and Rust by its signature: a feature the SDK's schema
// declares and the table lacks (`makeHuman` was spelled `makehuman`) is written as an unknown tag.
test("every 3D feature of the SDK's schema has a signature", async () => {
  const { SIGNATURES } = await import("./signatures.js");
  const { THREED_FEATURES } = await import("commandagi/src/design/threed");
  assert.deepEqual(THREED_FEATURES.filter((tag) => !(tag in SIGNATURES.threed!)), []);
});

test("literal() decodes each escape as JavaScript does; a text with a carriage return runs back byte for byte", async () => {
  const { literal, literalText } = await import("./jsx-source.js");
  for (const [src, want] of [
    ['"\\u00b5"', "µ"], ['"\\x41"', "A"], ['"a\\rb"', "a\rb"], ['"\\0"', "\0"], ['"\\u{1F600}"', "\u{1F600}"], ["'it\\'s'", "it's"], ['"\\b\\f\\v"', "\b\f\v"], ["`\\u00b5\\x41`", "µA"],
  ] as const) assert.deepEqual(literal(src), { ok: true, value: want }, src);
  for (const text of ["a\r\nb", "a\nb\r", "x\r\ny\nz", "a b\nc"]) {
    const back = literal(literalText(text));
    assert.deepEqual(back, { ok: true, value: text }, JSON.stringify(text));
    assert.equal((0, eval)(literalText(text)), text, "JavaScript reads it the same");
  }
});

test("sameValueNear forgives the noise of a solver and nothing a literal could say", async () => {
  const { sameValue, sameValueNear } = await import("./write-back.js");
  assert.equal(sameValueNear([10, { x: 2.5 }], [10 + 1e-12, { x: 2.5 - 1e-12 }]), true);
  assert.equal(sameValueNear(0, 1e-12), true);
  assert.equal(sameValueNear(4e-7, 2e-7), false);
  assert.equal(sameValueNear(1e6, 1e6 + 1), false);
  assert.equal(sameValue(4e-7, 2e-7), false);
  assert.equal(sameValue({ a: 1, b: undefined }, { a: 1 }), true);
});

test("rsLiteral writes Rust numbers: no plus in an exponent, a float beyond i64 is a float", async () => {
  const { rsLiteral } = await import("./rs-source.js");
  assert.equal(rsLiteral(1e21), "1e21");
  assert.equal(rsLiteral(2 ** 63), "9223372036854776000.0");
  assert.equal(rsLiteral([1e21, 1.5]), "[1e21, 1.5]");
  assert.equal(rsLiteral([1e21, 3]), "[1e21, 3.0]");
  assert.equal(rsLiteral(1700000000000), "1700000000000_i64");
  assert.equal(rsLiteral(1e-7), "1e-7");
});

test("a part in a helper is not removed from another parent's place; a part the edit rewrites keeps what it cannot say, or is refused", () => {
  const moved = `const w = 3;
export default () => (
  <drawing>
    <layer id="l1">
      <rect id="r1" x={w} y={2} />
    </layer>
    <layer id="l2">
      <rect id="r3" key="q" x={1} />
      <rect id="r4" />
    </layer>
  </drawing>
);
`;
  // The id is not an attribute here, so it cannot be rewritten in place. The new part would say the computed value as a
  // literal: refused, not written.
  const respelled = refused(moved, (t) => {
    const l1 = find(t, "l1")!, l2 = find(t, "l2")!;
    l2.children.push({ ...l1.children[0]!, id: "r9" });
    l1.children = [];
  });
  assert.match(respelled, /computed by `w` in line 5/);
  // Moved with a new child, the element is written again: an attribute the tree does not hold would be lost.
  const lost = `export default () => (
  <drawing>
    <layer id="l1" key="q"><rect id="r1" /></layer>
    <layer id="l2" />
  </drawing>
);
`;
  const before = read(lost);
  delete find(before, "l1")!.attrs.key;
  const after = clone(before);
  const l1 = after.children.shift()!;
  l1.children.push({ id: "r2", tag: "rect", attrs: {}, children: [] });
  find(after, "l2")!.children.push(l1);
  const r = writeBackTree(lost, before, after);
  assert.equal(r.kind, "refused");
  assert.match(r.kind === "refused" ? r.reason : "", /without its key in line 3/);
});

test("a helper's element inside a wrapper of its own is outside the part's parent: not removed, not an anchor", () => {
  const text = `const Pair = () => <frame><rect id="r1" x={1} /></frame>;
export default () => (
  <drawing>
    <layer id="l1">
      <Pair />
    </layer>
  </drawing>
);
`;
  const els = scanJsx(text);
  const tree = (): CodeTree => {
    const r1 = els.find((e) => e.tag === "rect")!;
    const l1 = els.find((e) => e.tag === "layer")!;
    const root = els.find((e) => e.tag === "drawing")!;
    return { id: "d", tag: "drawing", attrs: {}, source: elementSource(root, 1), children: [{ id: "l1", tag: "layer", attrs: {}, source: elementSource(l1, 1), children: [{ id: "r1", tag: "rect", attrs: { x: 1 }, source: elementSource(r1, 1), children: [] }] }] };
  };
  const removed = tree();
  removed.children[0]!.children = [];
  const r = writeBackTree(text, tree(), removed);
  assert.match(r.kind === "refused" ? r.reason : `wrote ${r.kind === "ok" ? r.text : ""}`, /<rect> is written by the <rect> in line 1|the <rect>.*line 1/);
  const pushed = tree();
  pushed.children[0]!.children.push({ id: "r2", tag: "rect", attrs: { x: 2 }, children: [] });
  const w = writeBackTree(text, tree(), pushed);
  assert.equal(w.kind, "ok");
  const out = w.kind === "ok" ? w.text : "";
  assert.ok(out.indexOf("<rect x={2} />") > out.indexOf("<Pair />") && out.indexOf("<rect x={2} />") < out.indexOf("</layer>"), out);
});

// An adapter that says each difference itself (the schematic, the board, the 3D document) gives the engine no tree
// parent: it calls `remove` with the element's source, as here.
function removal(text: string, tag: string): WriteBack {
  const e = new SourceEdits(text);
  const el = e.elements.find((x) => x.tag === tag)!;
  return writeBack(() => {
    e.remove(elementSource(el, 1), `the ${tag}`);
    return e.text();
  });
}

test("an element a helper wraps is not removed by an adapter with no tree parent: the helper's text stays, however the helper is written", () => {
  const helpers = [
    `const P = () => <group><rect id="a" /><circle /></group>;\nexport default () => <drawing><P /></drawing>;\n`,
    `const P = () => <><rect id="a" /><circle /></>;\nexport default () => <drawing><P /></drawing>;\n`,
    `function P() {\n  return <group><rect id="a" /><circle /></group>;\n}\nexport default function D() {\n  return <drawing><P /></drawing>;\n}\n`,
    `export default () => {\n  const P = () => <group><rect id="a" /><circle /></group>;\n  return <drawing><P /></drawing>;\n};\n`,
    `const P = () => <group><rect id="a" /><circle /></group>;\nconst Doc = () => <drawing><P /></drawing>;\nexport default Doc;\n`,
    `const o = { p() { return <group><rect id="a" /><circle /></group>; } };\nexport default () => <drawing>{o.p()}</drawing>;\n`,
    `const P = () => <group><rect id="a" /><circle /></group>;\nfunction Doc() {\n  return <drawing><P /></drawing>;\n}\nexport { Doc as default };\n`,
    `const P = () => <group><rect id="a" /><circle /></group>;\nconst Doc = () => <drawing><P /></drawing>;\nconst other = 1;\nexport { other, Doc as default };\n`,
  ];
  for (const text of helpers) {
    const r = removal(text, "rect");
    assert.equal(r.kind, "refused", text);
    assert.match(r.kind === "refused" ? r.reason : "", /outside the element that holds it \(a helper\)/, text);
  }
  // Called twice it ran twice: that says more than the helper's name.
  const twice = helpers[0]!.replace("<P /></drawing>", "<P /><P /></drawing>");
  const e = new SourceEdits(twice);
  const rect = elementSource(e.elements.find((x) => x.tag === "rect")!, 2);
  const r = writeBack(() => (e.remove(rect, "the rect"), e.text()));
  assert.match(r.kind === "refused" ? r.reason : "", /2/);
});

test("the tree write-back refuses a part of a helper's wrapper, and writes nothing into or beside it", () => {
  const text = `const P = () => <group id="g"><rect id="a" /><circle id="c" /></group>;
export default () => <drawing><P /></drawing>;
`;
  const els = scanJsx(text);
  const part = (tag: string, children: CodeTree[] = []): CodeTree => {
    const el = els.find((x) => x.tag === tag)!;
    return { id: tag, tag, attrs: {}, source: elementSource(el, 1), children };
  };
  const tree = (): CodeTree => part("drawing", [part("group", [part("rect"), part("circle")])]);
  const edited = (edit: (group: CodeTree) => void) => {
    const after = tree();
    edit(after.children[0]!);
    return writeBackTree(text, tree(), after);
  };
  const said = (r: WriteBack) => (r.kind === "refused" ? r.reason : `wrote ${r.kind === "ok" ? r.text : ""}`);
  assert.match(said(edited((g) => g.children.shift())), /outside the element that holds it/);
  assert.match(said(edited((g) => g.children.reverse())), /outside the element that holds it/);
  assert.match(said(edited((g) => g.children.unshift({ id: "n", tag: "rect", attrs: {}, children: [] }))), /beside the <rect> in line 1/);
  assert.match(said(edited((g) => g.children.push({ id: "n", tag: "rect", attrs: {}, children: [] }))), /beside the <group> in line 1/);
  // An attribute stays written where it is: one element ran, and one literal says it.
  const set = tree();
  const after = tree();
  after.children[0]!.children[0]!.attrs.x = 1;
  const w = writeBackTree(text, set, after);
  assert.equal(w.kind, "ok");
});

test("an element in a callback in the document's own element is inside an expression, even when it ran once", () => {
  const text = `export default () => <drawing>{[1].map((i) => <group><rect id="a" /></group>)}</drawing>;\n`;
  const r = removal(text, "rect");
  assert.match(r.kind === "refused" ? r.reason : "", /inside an expression in line 1/);
});

test("the document's own declaration is not a helper, however it is written", () => {
  const owned = [
    `export default () => <drawing><group><rect id="a" /><circle /></group></drawing>;\n`,
    `export default function D() {\n  return <drawing><group><rect id="a" /><circle /></group></drawing>;\n}\n`,
    `const Doc = () => <drawing><group><rect id="a" /><circle /></group></drawing>;\nexport default Doc;\n`,
    `function Doc() {\n  return <drawing><group><rect id="a" /><circle /></group></drawing>;\n}\nexport default Doc;\n`,
    `export default <drawing><group><rect id="a" /><circle /></group></drawing>;\nconst later = () => 1;\n`,
    `const Doc = <drawing><group><rect id="a" /><circle /></group></drawing>;\nconst later = () => 1;\nexport default Doc;\n`,
    `export default ({ w = 1 }: { w?: number }) => {\n  const n = [1].map((x) => x + w);\n  return <drawing><group><rect id="a" /><circle /></group></drawing>;\n};\n`,
    `function Doc() {\n  return <drawing><group><rect id="a" /><circle /></group></drawing>;\n}\nexport { Doc as default };\n`,
    `const Doc = () => <drawing><group><rect id="a" /><circle /></group></drawing>;\nexport { other, Doc as default, more };\nconst other = 1, more = 2;\n`,
    // A re-export names no function here, so none is called a helper.
    `const P = () => <group><rect id="a" /><circle /></group>;\nexport { Doc as default } from "./y";\n`,
    // No default export: nothing says which function is the document's, so none is called a helper.
    `export const d = () => <drawing><group><rect id="a" /><circle /></group></drawing>;\n`,
  ];
  for (const text of owned) {
    const r = removal(text, "rect");
    assert.equal(r.kind, "ok", r.kind === "refused" ? `${r.reason}\n${text}` : text);
    assert.ok(r.kind === "ok" && !r.text.includes("<rect") && r.text.includes("<circle"), text);
  }
});

test("Python: a position says which def a name reaches, and the document's own function is at module level", () => {
  const nested = `def wrap():\n    def main():\n        return 1\n    def build():\n        return 2\n    return main() + build()\n\n\ndef main():\n    return wrap()\n\n\nresult = build()\n`;
  assert.equal(pyHelper(nested, nested.indexOf("return 1")), true, "a nested main is no entry point");
  assert.equal(pyHelper(nested, nested.indexOf("return 2")), true, "a nested build is not what the file sets as result");
  assert.equal(pyHelper(nested, nested.indexOf("return wrap")), false);
  const twice = `def a():\n    return 1\n\n\ndef a():\n    return 2\n\n\nx = a\n\n\ndef a():\n    return 3\n`;
  assert.equal(pyDefNamed(twice, "a", twice.indexOf("x = a"))!.start, twice.indexOf("def a():\n    return 2"), "the last def before a name at its own level");
  const text = `s = """\ndef a():\n"""\n\n\ndef b(\n    w=(\n1),\n):\n    x = (\n1)\n    return a\n`;
  assert.equal(pyDefAt(text, text.indexOf("return a"))?.name, "b", "a string's lines and a bracket's lines are not the code's");
  assert.equal(pyDefNamed(text, "a", text.indexOf("return a")), null);
});

test("Python's and Rust's element in a helper is inside an expression, by the maps their runs give", () => {
  /** The two calls of the map, `layer` holding `rect`: the shape `source.py` and `sdk/rust/map` give. */
  const map = (text: string, language: "py" | "rs", passedOn: boolean) => {
    const call = (index: number, tag: string, whole: string, parent: number | null) => {
      const start = text.indexOf(whole), end = start + whole.length, child = parent !== null;
      return {
        index, tag, callee: tag, start, end, line: text.slice(0, start).split("\n").length, column: 1, parent, props: [], args: [],
        open: start + tag.length + 1, close: end - 1,
        spread: passedOn && !child ? { line: 1, expr: `${tag}(…), whose value the code passes on` } : null,
        slot: child ? { before: start, after: end, comma: false } : null, looped: false, placed: child,
      };
    };
    return { language, length: text.length, imports: [], elements: [call(0, "layer", language === "py" ? "layer(rect())" : "layer([rect()])", null), call(1, "rect", "rect()", 0)] };
  };
  const refusal = (text: string, language: "py" | "rs", passedOn = false) => {
    const m = map(text, language, passedOn);
    const e = new SourceEdits(text, { language, map: m });
    const r = writeBack(() => (e.remove(elementSource(e.elements[1]!, 1), "the rect"), e.text()));
    return r.kind === "refused" ? r.reason : "written";
  };
  const passes = /inside an expression in line \d+ \(.*whose value the code passes on\)/;
  assert.match(refusal(`def art():\n    return layer(rect())\n\nresult = drawing(art())\n`, "py"), passes);
  assert.match(refusal(`def art(\n    w=1,\n):\n    return layer(rect())\n\nresult = drawing(art())\n`, "py"), passes);
  assert.match(refusal(`def art(): return layer(rect())\n\nresult = drawing(art())\n`, "py"), passes);
  assert.match(refusal(`fn art() -> El {\n    layer([rect()])\n}\n`, "rs", true), passes);
  // In a function that is the document's own, and in a block at module level: not a helper.
  for (const text of [`def main():\n    return layer(rect())\n`, `def build():\n    return layer(rect())\n\nresult = build()\n`, `if True:\n    result = layer(rect())\n`]) {
    const e = new SourceEdits(text, { language: "py", map: map(text, "py", false) });
    assert.equal(e.file.helper(e.elements[1]!), false, text);
  }
});
