import { EditorState } from "@codemirror/state";
import { javascript } from "@codemirror/lang-javascript";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { parserCodeCompletions, parserCodeSymbols, syntaxErrors } from "./codeSyntax";

test("parserCodeSymbols uses the JavaScript grammar for declarations and methods", () => {
  const state = EditorState.create({
    doc: "export class App { method() {} }\nconst render = () => {};\nfunction run() {}",
    extensions: [javascript({ typescript: true })],
  });
  assert.deepEqual(parserCodeSymbols(state), [
    { name: "App", kind: "class", line: 1 },
    { name: "method", kind: "function", line: 1 },
    { name: "render", kind: "variable", line: 2 },
    { name: "run", kind: "function", line: 3 },
  ]);
});

test("parserCodeSymbols uses the Python and Markdown grammars instead of source regexes", () => {
  const py = EditorState.create({
    doc: "class App:\n  def method(self): pass\n\ndef run(): pass",
    extensions: [python()],
  });
  assert.deepEqual(parserCodeSymbols(py), [
    { name: "App", kind: "class", line: 1 },
    { name: "method", kind: "function", line: 2 },
    { name: "run", kind: "function", line: 4 },
  ]);
  const md = EditorState.create({ doc: "# Intro\n\n## Details", extensions: [markdown()] });
  assert.deepEqual(parserCodeSymbols(md), [
    { name: "Intro", kind: "heading", line: 1 },
    { name: "Details", kind: "heading", line: 3 },
  ]);
});

test("parserCodeCompletions completes parsed identifiers without misclassifying keywords", () => {
  const state = EditorState.create({
    doc: "const renderCard = () => renderCard(renderCard);",
    extensions: [javascript({ typescript: true })],
  });
  const completions = parserCodeCompletions(state);
  assert.equal(completions[0]?.label, "renderCard");
  assert.equal(completions[0]?.type, "variable");
  assert.equal(
    completions.some((item) => item.label === "const"),
    false,
  );
});

test("a comment among an element's children is no syntax error, in a .tsx and a .jsx document", () => {
  // The three lines of examples/media/code/Lantern.mus.tsx that the code view marked (23:71, 25:34, 61:65).
  const song = [
    "export default () => (",
    "  <song>",
    "    {/* B C B G: a held fifth that leans up and falls to the third. */}",
    '    <motif name="call" notes="5:4. 6:8 5:4 3:4" />',
    "    {/* A run up to the fifth. */}",
    '    <motif name="climb" notes="1:8( 2 3 4) 5:2" />',
    "    {/* A again: the violin fills its leaps with passing notes. */}",
    "    <section />",
    "    {",
    "      // a line comment",
    "    }",
    "  </song>",
    ");",
  ].join("\n");
  // The whole example too: a comment after an element, between elements, and before the closing tag.
  const lantern = readFileSync(new URL("../../../../../../working/home+user-commandagi+examples/media/code/Lantern.mus.tsx", import.meta.url), "utf8");
  assert.equal(lantern.includes("{/* A run up to the fifth. */}"), true);
  for (const doc of [song, lantern])
    for (const typescript of [true, false]) {
      const state = EditorState.create({ doc, extensions: [javascript({ jsx: true, typescript })] });
      assert.deepEqual(syntaxErrors(state), []);
    }
});

test("what JSX does not allow is still a syntax error", () => {
  const errorsOf = (doc: string) => {
    const state = EditorState.create({ doc, extensions: [javascript({ jsx: true, typescript: true })] });
    return syntaxErrors(state).map((e) => e.from);
  };
  // An attribute needs its value; an expression that is cut short is not an empty one.
  assert.deepEqual(errorsOf("const a = <b x={} />;"), [16]);
  assert.deepEqual(errorsOf("const a = <b x={/* none */} />;"), [26]);
  assert.equal(errorsOf("const a = <b>{1 +}</b>;").length, 1);
  assert.equal(errorsOf("const a = <b>{/* open */</b>;").length > 0, true);
});
