import { test } from "node:test";
import assert from "node:assert/strict";
import {
  kernelReplyOutputs,
  parseCodeNotebook,
  serializeCodeNotebook,
  type CodeNotebookDocument,
  type CodeNotebookOutput,
} from "./codeNotebook";

test("a kernel reply keeps its kind: stdout and a value are text, an error, a picture, a rich MIME", () => {
  assert.deepEqual(
    kernelReplyOutputs([
      { kind: "text", value: "hello\n" },
      { kind: "result", value: "42" },
      { kind: "error", value: "Traceback" },
      { kind: "image", value: "iVBORw0K" },
      { kind: "image", value: "/9j/4A", mime: "image/jpeg" },
      { kind: "rich", value: "<b>x</b>", mime: "text/html" },
    ]),
    [
      { kind: "text", value: "hello\n" },
      { kind: "text", value: "42" },
      { kind: "error", value: "Traceback" },
      { kind: "image", value: "iVBORw0K", mime: "image/png" },
      { kind: "image", value: "/9j/4A", mime: "image/jpeg" },
      { kind: "rich", value: "<b>x</b>", mime: "text/html" },
    ],
  );
});

test("a picture and a rich output are saved into the .ipynb as the MIME data they came from", () => {
  const outputs: CodeNotebookOutput[] = [
    { kind: "image", value: "iVBORw0K", mime: "image/png" },
    { kind: "rich", value: "<b>x</b>", mime: "text/html" },
  ];
  const doc: CodeNotebookDocument = {
    nbformat: 4,
    nbformatMinor: 5,
    metadata: {},
    raw: {},
    cells: [{ id: "c1", type: "code" as const, source: "x", outputs }],
  };
  const saved = JSON.parse(serializeCodeNotebook(doc));
  const cell = saved.cells[0];
  assert.deepEqual(cell.outputs, [
    { output_type: "display_data", data: { "image/png": "iVBORw0K" }, metadata: {} },
    { output_type: "display_data", data: { "text/html": ["<b>x</b>"] }, metadata: {} },
  ]);
  const back = parseCodeNotebook(JSON.stringify(saved), "no data");
  assert.deepEqual(
    back.cells[0]!.outputs.map((o) => [o.kind, o.mime, o.value]),
    [
      ["image", "image/png", "iVBORw0K"],
      ["rich", "text/html", "<b>x</b>"],
    ],
    "reading the file back shows the same picture and rich output",
  );
});
