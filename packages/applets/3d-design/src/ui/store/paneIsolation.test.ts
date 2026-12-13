import assert from "node:assert/strict";
import test from "node:test";
import { createDocumentStore } from "./document";
import { addExternalPart } from "@commandagi/3d-core/assembly";
import { newDocument } from "@commandagi/3d-core/document";

test("CAD and embedded board panes own separate documents, undo histories and host lifetimes", async () => {
  const cad = createDocumentStore();
  const board = createDocumentStore();
  let cadSignal: AbortSignal | undefined;
  let boardSignal: AbortSignal | undefined;
  try {
    const part = newDocument("Enclosure");
    const pcb = newDocument("Controller PCB");
    cad.getState().commitDoc(part);
    board.getState().commitDoc(pcb);
    cad.getState().commitDoc({ ...part, name: "Enclosure revised" });
    board.getState().commitDoc({ ...pcb, name: "Controller PCB revised" });
    cad.getState().undo();
    assert.equal(cad.getState().doc.name, "Enclosure");
    assert.equal(board.getState().doc.name, "Controller PCB revised");
    assert.equal(board.getState().past.length, 2);

    cad.hostBridge.set({
      observe: async (_text, _digest, signal) => {
        cadSignal = signal;
        return null;
      },
    });
    const closeBoard = board.hostBridge.set({
      observe: async (_text, _digest, signal) => {
        boardSignal = signal;
        return null;
      },
    });
    await Promise.all([
      cad.hostBridge.get()!.observe!("cad", "cad"),
      board.hostBridge.get()!.observe!("board", "board"),
    ]);
    assert.equal(cadSignal?.aborted, false, "mounting the board leaves CAD requests alive");
    closeBoard();
    board.dispose();
    assert.equal(boardSignal?.aborted, true);
    assert.equal(cadSignal?.aborted, false, "closing the board leaves CAD requests alive");
    cad.getState().redo();
    assert.equal(cad.getState().doc.name, "Enclosure revised", "board disposal preserves CAD redo");
  } finally {
    cad.dispose();
    board.dispose();
  }
  assert.equal(cadSignal?.aborted, true);
});

test("a linked part load from an earlier document cannot publish into the next document", async () => {
  const store = createDocumentStore();
  let finish!: (bytes: ArrayBuffer | null) => void;
  try {
    store.setState({
      doc: addExternalPart(newDocument("Old assembly"), { fileName: "missing.3d.tsx" }).doc,
    });
    store.hostBridge.set({
      resolvePart: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    const loading = store.getState().loadParts();
    assert.ok(finish);
    store.setState({ doc: newDocument("New assembly") });
    finish(null);
    await loading;
    assert.deepEqual(store.getState().partLoadIssues, {});
    assert.equal(store.getState().partGeomCache.size, 0);
  } finally {
    store.dispose();
  }
});
