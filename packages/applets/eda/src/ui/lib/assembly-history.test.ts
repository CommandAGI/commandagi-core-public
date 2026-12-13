import test from "node:test";
import assert from "node:assert/strict";
import { createAssemblyHistory } from "./assembly-history";
import {
  newPcbAssembly,
  addAssemblyBoard,
  connectAssemblyPins,
  setBoardPlacement,
} from "../../model/pcb-assembly";
import { serializeDocument, deserializeDocument } from "@commandagi/3d-core/io";

test("assembly history restores cable and placement edits and remains attached to its draft", () => {
  let doc = addAssemblyBoard(newPcbAssembly(), "one.pcb.tsx");
  doc = addAssemblyBoard(doc, "two.pcb.tsx");
  const [a, b] = Object.keys(doc.features);
  const history = createAssemblyHistory(doc);
  const wired = connectAssemblyPins(
    doc,
    { component: a!, ref: "J1", pin: "1" },
    { component: b!, ref: "J1", pin: "1" },
  );
  history.change(wired);
  const moved = setBoardPlacement(wired, b!, {
    position: [40, 0, 10],
    quaternion: [0, 0, 0, 1],
    scale: 1,
  });
  history.change(moved);
  assert.equal(history.undo(), wired);
  assert.equal(history.undo(), doc);
  assert.equal(history.redo(), wired);
  const draft = { document: history.current(), history };
  assert.equal(draft.history.redo(), moved, "retaining a draft retains the actual command stack");
  assert.deepEqual(
    deserializeDocument(serializeDocument(history.current())).assembly?.electrical,
    moved.assembly?.electrical,
  );
  assert.equal(history.canUndo(), true, "saving does not clear undo");
  history.replace(newPcbAssembly());
  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), false);
});
