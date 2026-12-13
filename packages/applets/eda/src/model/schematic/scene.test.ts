import test from "node:test";
import assert from "node:assert/strict";
import { nodeBounds, walkScene } from "@commandagi/2d-core/2d/scene";
import { View2D, point } from "@commandagi/2d-core/2d/view";
import { buildCircuit, readParts } from "../circuit";
import { lm358 } from "./lm358.test-util";
import { placeSymbolUnit, nameNet } from "./commands";
import { partIndex } from "./bind";
import { drawnPins, sheetScene } from "./scene";
import { sheetHit } from "../../ui/lib/sheet-editor";

test("long net labels and part values stay inside fitted scene bounds and preserve source identity", () => {
  const part = lm358();
  part.value = "A very long component value that extends far beyond the pin roots";
  const base = buildCircuit({ id: "text", parts: [part], nets: [] });
  const placed = placeSymbolUnit(base, {
    part: readParts(base)[0]!.node.id,
    at: { x: 25.4, y: 25.4 },
    unit: 1,
  });
  assert.equal(placed.kind, "ok");
  if (placed.kind !== "ok") return;
  const pin = drawnPins(placed.graph, partIndex(placed.graph))[0]!;
  const named = nameNet(
    placed.graph,
    { kind: "terminal", ref: { holder: pin.placement, terminal: pin.terminal } },
    "A_LONG_EXTERNAL_SIGNAL_NAME_REQUIRING_MORE_THAN_FIVE_MM_MARGIN",
  );
  assert.equal(named.kind, "ok");
  if (named.kind !== "ok") return;
  const scene = sheetScene(named.graph, partIndex(named.graph));
  const words = [...walkScene(scene.nodes)]
    .map((x) => x.node)
    .filter((node) => node.kind === "text");
  assert.ok(words.length > 3);
  for (const word of words) {
    const bounds = nodeBounds(word).rect!;
    assert.ok(bounds.x >= scene.bounds.x && bounds.y >= scene.bounds.y);
    assert.ok(bounds.x + bounds.width <= scene.bounds.x + scene.bounds.width);
    assert.ok(bounds.y + bounds.height <= scene.bounds.y + scene.bounds.height);
    assert.ok(word.source?.node && named.graph.nodes[word.source.node]);
  }
  const label = words.find((node) => node.source?.node === named.label)!;
  const b = nodeBounds(label).rect!;
  const center = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  const viewport = View2D.of(800, 400).fit(scene.bounds, 24).panBy(10, 30);
  const client = viewport.toClient(point("document", center.x, center.y));
  assert.equal(
    sheetHit(scene, viewport.toDocument(client)),
    named.label,
    "the actual viewport transform selects the graph label, not a guessed SVG ID",
  );
});
