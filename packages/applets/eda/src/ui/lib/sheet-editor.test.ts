import test from "node:test";
import assert from "node:assert/strict";
import { buildCircuit, documentNetlist, readParts } from "../../model/circuit";
import { lm358 } from "../../model/schematic/lm358.test-util";
import { drawnPins } from "../../model/schematic/scene";
import { partIndex } from "../../model/schematic/bind";
import type { EdaDocument } from "../../model/package";
import { reopenEda } from "../../model/reopen.test-util";
import { sheetView } from "./sheet-view";
import { createSheetEditor, serialDocumentWriter, sheetHit } from "./sheet-editor";

function fixture() {
  let graph = buildCircuit({ id: "editable", parts: [lm358()], nets: [] });
  let writable = true;
  let pending: { part: string; unit: number } | null = null;
  let saved: EdaDocument | null = null;
  let writes = 0;
  let fail = false;
  const write = serialDocumentWriter();
  const editor = createSheetEditor({
    graph: () => graph,
    canEdit: () => writable,
    publish: (next) => {
      graph = next;
    },
    persist: (next) =>
      write(async () => {
        writes++;
        if (fail) throw new Error("Drive unavailable");
        saved = next;
      }),
    pendingSymbol: () => pending,
  });
  return {
    editor,
    graph: () => graph,
    saved: () => saved,
    writes: () => writes,
    setWritable: (value: boolean) => {
      writable = value;
    },
    setFail: (value: boolean) => {
      fail = value;
    },
    choose: (unit: number) => {
      pending = { part: readParts(graph)[0]!.node.id, unit };
    },
  };
}

test("actual native gestures preserve part/unit bindings through scene selection, undo, save and reload", async () => {
  const f = fixture();
  assert.equal(f.editor.host.placeSymbol({ x: 25.4, y: 25.4 }).kind, "refused");
  f.choose(1);
  const a = f.editor.host.placeSymbol({ x: 25.4, y: 25.4 });
  f.choose(2);
  const b = f.editor.host.placeSymbol({ x: 25.4, y: 50.8 });
  assert.equal(a.kind, "ok");
  assert.equal(b.kind, "ok");
  const pins = drawnPins(f.graph(), partIndex(f.graph()));
  const out = pins.find((p) => p.number === "1")!;
  const input = pins.find((p) => p.number === "6")!;
  const connected = f.editor.host.connect(out.tip, input.tip);
  assert.equal(connected.kind, "ok");
  if (connected.kind !== "ok") return;
  const view = sheetView(f.graph())!;
  const middle = { x: (out.tip.x + input.tip.x) / 2, y: (out.tip.y + input.tip.y) / 2 };
  assert.equal(sheetHit(view.scene, middle), connected.node);
  assert.equal(f.editor.host.nameNet(out.tip, "EXACT_LINK").kind, "ok");
  assert.equal(f.editor.host.remove(connected.node).kind, "ok");
  assert.equal(f.graph().nodes[connected.node], undefined);
  assert.equal(f.editor.undo(), true);
  assert.ok(f.graph().nodes[connected.node]);
  assert.equal(f.editor.redo(), true);
  assert.equal(f.graph().nodes[connected.node], undefined);
  f.editor.undo();
  await f.editor.save();
  assert.equal(f.editor.state().dirty, false);
  const restored = reopenEda(f.saved()!);
  const net = documentNetlist(restored).nets.find((n) => n.name === "EXACT_LINK")!;
  assert.deepEqual(net.nodes.map((n) => `${n.ref}.${n.pin}`).sort(), ["U1.1", "U1.6"]);
  assert.deepEqual(
    drawnPins(restored, partIndex(restored)),
    drawnPins(f.graph(), partIndex(f.graph())),
  );
  assert.equal(sheetHit(sheetView(restored)!.scene, middle), connected.node);
});

test("read-only or unmounted editor refuses every mutator and never writes", async () => {
  const f = fixture();
  f.choose(1);
  f.editor.host.placeSymbol({ x: 25.4, y: 25.4 });
  const before = f.graph();
  f.setWritable(false);
  for (const result of [
    f.editor.host.placeSymbol({ x: 50.8, y: 25.4 }),
    f.editor.host.placeVertex({ x: 0, y: 0 }),
    f.editor.host.connect({ x: 0, y: 0 }, { x: 1, y: 1 }),
    f.editor.host.nameNet({ x: 0, y: 0 }, "X"),
    f.editor.host.remove(Object.keys(before.nodes)[0]!),
  ]) {
    assert.equal(result.kind, "refused");
    if (result.kind === "refused") assert.equal(result.code, "sheet-read-only");
  }
  assert.equal(f.editor.undo(), false);
  assert.equal(f.editor.redo(), false);
  await assert.rejects(f.editor.save(), /read-only/);
  assert.equal(f.graph(), before);
  assert.equal(f.writes(), 0);
  assert.equal(f.editor.host.placeVertex({ x: 0, y: 0 }).kind, "refused");
  await assert.rejects(f.editor.save(), /closed/);
});

test("failed save retains the actual graph and dirty status for explicit retry", async () => {
  const f = fixture();
  f.choose(2);
  f.editor.host.placeSymbol({ x: 25.4, y: 25.4 });
  const draft = f.graph();
  f.setFail(true);
  await assert.rejects(f.editor.save(), /Drive unavailable/);
  assert.equal(f.editor.state().dirty, true);
  assert.equal(f.graph(), draft);
  f.setFail(false);
  await f.editor.save();
  assert.equal(f.editor.state().dirty, false);
  assert.deepEqual(
    drawnPins(reopenEda(f.saved()!), partIndex(draft))
      .map((p) => p.number)
      .sort(),
    ["4", "5", "6", "7", "8"],
  );
});

test("whole-container writer serializes concurrent saves and a late ACK cannot mark a newer draft saved", async () => {
  let graph = buildCircuit({ id: "race", parts: [lm358()], nets: [] });
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const write = serialDocumentWriter();
  const persisted: EdaDocument[] = [];
  const editor = createSheetEditor({
    graph: () => graph,
    canEdit: () => true,
    publish: (next) => {
      graph = next;
    },
    pendingSymbol: () => null,
    persist: (next) =>
      write(async () => {
        if (!persisted.length) await blocked;
        persisted.push(next);
      }),
  });
  editor.host.placeVertex({ x: 0, y: 0 });
  const first = editor.save();
  editor.host.placeVertex({ x: 12.7, y: 0 });
  release();
  await first;
  assert.equal(editor.state().dirty, true);
  assert.equal(
    Object.values(reopenEda(persisted[0]!).nodes).filter((n) => n.type === "sch.junction")
      .length,
    1,
  );
  await editor.save();
  assert.equal(editor.state().dirty, false);
  assert.equal(
    Object.values(reopenEda(persisted[1]!).nodes).filter((n) => n.type === "sch.junction")
      .length,
    2,
  );
  const order: number[] = [];
  await Promise.all([
    write(async () => {
      order.push(1);
      throw new Error("failed");
    }).catch(() => {}),
    write(async () => {
      order.push(2);
    }),
  ]);
  assert.deepEqual(order, [1, 2], "a failed write does not poison subsequent retries");
});

test("deleting the last placement keeps the empty native sheet editable and undoable", async () => {
  const f = fixture();
  f.choose(1);
  const placed = f.editor.host.placeSymbol({ x: 25.4, y: 25.4 });
  assert.equal(placed.kind, "ok");
  if (placed.kind !== "ok") return;
  f.editor.host.remove(placed.node);
  assert.ok(sheetView(f.graph(), { allowEmpty: true }));
  await f.editor.save();
  assert.equal(drawnPins(reopenEda(f.saved()!), partIndex(f.graph())).length, 0);
  assert.equal(f.editor.undo(), true);
  assert.ok(drawnPins(f.graph(), partIndex(f.graph())).length > 0);
});

test("an external canonical graph edit invalidates old undo snapshots instead of losing other-pane work", () => {
  let graph = buildCircuit({ id: "external", parts: [lm358()], nets: [] });
  const editor = createSheetEditor({
    graph: () => graph,
    canEdit: () => true,
    publish: (g) => {
      graph = g;
    },
    persist: async () => {},
    pendingSymbol: () => null,
  });
  editor.host.placeVertex({ x: 0, y: 0 });
  graph = {
    ...graph,
    nodes: {
      ...graph.nodes,
      external: {
        id: "external",
        type: "group",
        label: "Changed by graph editor",
        inputs: {},
      },
    },
  };
  const external = graph;
  assert.equal(editor.undo(), false);
  assert.equal(graph, external);
});

test("junction-only authored wiring survives reload and its label becomes electrical when joined to a pin", async () => {
  const f = fixture();
  f.editor.host.placeVertex({ x: 0, y: 0 });
  f.editor.host.placeVertex({ x: 12.7, y: 0 });
  f.editor.host.connect({ x: 0, y: 0 }, { x: 12.7, y: 0 });
  f.editor.host.nameNet({ x: 0, y: 0 }, "JUNCTION_NET");
  assert.ok(sheetView(f.graph()));
  // Pinless draft wiring is visible, but the existing netlist contract only lists component pins.
  assert.deepEqual(documentNetlist(f.graph()).nets, []);
  await f.editor.save();
  const restored = reopenEda(f.saved()!);
  assert.match(sheetView(restored)!.svg, /JUNCTION_NET/);
  assert.deepEqual(restored.nodes, f.graph().nodes);
  f.choose(1);
  f.editor.host.placeSymbol({ x: 25.4, y: 25.4 });
  const pin = drawnPins(f.graph(), partIndex(f.graph())).find((p) => p.number === "1")!;
  assert.equal(f.editor.host.connect(pin.tip, { x: 0, y: 0 }).kind, "ok");
  assert.ok(documentNetlist(f.graph()).nets.some((n) => n.name === "JUNCTION_NET"));
});

test("junction authoring refuses a second connectivity account on stored-net imports", () => {
  let graph = buildCircuit({
    id: "imported",
    parts: [lm358()],
    nets: [{ name: "VCC", contacts: [{ ref: "U1", pin: "8" }] }],
  });
  const before = graph;
  const editor = createSheetEditor({
    graph: () => graph,
    canEdit: () => true,
    publish: (g) => {
      graph = g;
    },
    persist: async () => {},
    pendingSymbol: () => null,
  });
  const result = editor.host.placeVertex({ x: 0, y: 0 });
  assert.equal(result.kind, "refused");
  assert.equal(graph, before);
});

test("Save As joins concurrent requests before the IO queue and a completed handoff cannot create another file", async () => {
  const { createSaveAsHandoff } = await import("./sheet-editor");
  const handoff = createSaveAsHandoff();
  const write = serialDocumentWriter();
  let release!: () => void;
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  let files = 0;
  const create = () =>
    write(async () => {
      await paused;
      files++;
    });
  const first = handoff.run(create);
  const second = handoff.run(create);
  release();
  await Promise.all([first, second]);
  assert.equal(files, 1);
  // onClose may have been called but React has not run the unmount cleanup yet.
  await assert.rejects(handoff.run(create), /new native tab/);
  assert.equal(files, 1);
  const retry = createSaveAsHandoff();
  await assert.rejects(
    retry.run(() =>
      write(async () => {
        throw new Error("Drive unavailable");
      }),
    ),
    /Drive unavailable/,
  );
  await retry.run(create);
  assert.equal(files, 2, "failed creation permits a deliberate retry");
});

test("a save ACK after the surface unmounts cannot notify or authorize more edits", async () => {
  let graph = buildCircuit({ id: "unmounted", parts: [], nets: [] });
  let mounted = true;
  let changed = 0;
  let release!: () => void;
  const editor = createSheetEditor({
    graph: () => graph,
    canEdit: () => mounted,
    publish: (next) => {
      graph = next;
    },
    pendingSymbol: () => null,
    persist: () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    changed: () => {
      changed++;
    },
  });
  editor.host.placeVertex({ x: 0, y: 0 });
  const pending = editor.save();
  mounted = false;
  const before = changed;
  release();
  await pending;
  assert.equal(changed, before);
  assert.equal(editor.host.placeVertex({ x: 12.7, y: 0 }).kind, "refused");
  await assert.rejects(editor.save(), /closed/);
});
