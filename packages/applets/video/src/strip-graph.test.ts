// The strip panel's place (strip-graph.ts `placeStripPanel`): inside the view, above the strip when it fits, and never
// over the playhead, at every point of a strip across the width.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runCodeSource } from "@commandagi/document/code/runner";
import { graphToProject } from "./graph";
import { placeStripPanel, stripChain, stripNodeFamily } from "./strip-graph";
import messages from "../messages/en/editors.video.json" with { type: "json" };

test("the strip panel stays in the view, opens above the strip, and never covers the playhead", () => {
  const view = { width: 1280, height: 800 }, size = { width: 340, height: 300 };
  for (const playhead of [null, 40, 400, 640, 900, 1250])
    for (let x = 0; x <= view.width; x += 20) {
      const b = placeStripPanel({ x, top: 600, bottom: 640 }, size, view, playhead);
      assert.ok(b.left >= 8 && b.left + b.width <= view.width - 8 && b.top >= 8 && b.top + b.height <= view.height - 8, `inside the view at x=${x}`);
      assert.ok(b.top + b.height <= 600, `above the strip at x=${x}`);
      if (playhead !== null) assert.ok(playhead < b.left || playhead > b.left + b.width, `off the playhead (${playhead}) at x=${x}: ${b.left}–${b.left + b.width}`);
    }
  // A strip near the top has no room above it: the panel opens below.
  assert.ok(placeStripPanel({ x: 100, top: 100, bottom: 140 }, size, view).top >= 140);
});

// Every node of a strip's chain has a name in the editor's messages. A picture strip's `<effect>` is named by the
// library's picture effects: the panel once asked the audio effects for it and showed the key
// (`editors.video.library.audioEffects.names.vignette`).
test("every node of a strip's chain has a name in the messages, a picture effect's among the picture effects", () => {
  const graph = runCodeSource({ path: "Balcony.vid.tsx", source: readFileSync(new URL("../../../../working/home+user-commandagi+examples/media/code/Balcony.vid.tsx", import.meta.url), "utf8"), inputs: {} }).graph;
  const { project, assets } = graphToProject(graph);
  const names: string[] = [];
  for (const track of project.tracks)
    for (const clip of track.clips)
      for (const node of stripChain(project, assets, clip.id)) {
        const family = { own: messages.stripGraph.ops, picture: messages.library.effects.names, audio: messages.library.audioEffects.names }[stripNodeFamily(node)] as Record<string, string>;
        assert.equal(typeof family[node.op], "string", `${track.name} › ${clip.name}: ${node.op} has no name among the ${stripNodeFamily(node)} names`);
        names.push(family[node.op]!);
      }
  assert.ok(names.includes("Vignette"), "the sky clip's vignette is in its chain");
  assert.ok(names.includes("Fader"), "the tone's chain has its track's fader");
});
