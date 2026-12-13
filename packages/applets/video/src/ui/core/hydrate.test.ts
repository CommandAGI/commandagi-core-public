// The media and LUTs a video in code names, read beside it: a `.cube` that changed on disk while the video is open is
// read and parsed again, and one that did not is kept (the cache is keyed by the file's bytes, not only its path).
import assert from "node:assert/strict";
import { test } from "node:test";
import { literals } from "@commandagi/document/graph";
import { VIDEO_OP, projectToGraph } from "../../graph";
import { clipFromAsset, createProject } from "../../project";
import type { EffectInstance, MediaAsset } from "../../types";
import { hydrateMedia } from "./hydrate";

const asset: MediaAsset = { id: "a", kind: "video", name: "a.mp4", url: "", duration: 5, width: 64, height: 36, hasAudio: true };

/** A 2×2×2 `.cube` whose entries are all `value`. */
const cube = (value: number) => `LUT_3D_SIZE 2\n${Array.from({ length: 8 }, () => `${value} ${value} ${value}`).join("\n")}\n`;

/** A video with one clip under a LUT effect that reads `looks/teal.cube`. */
function withLut(): ReturnType<typeof projectToGraph> {
  const project = createProject("t");
  const track = project.tracks[0]!;
  const effect: EffectInstance = { id: "fx1", type: "lut", enabled: true, params: {}, src: "looks/teal.cube" };
  project.tracks[0]!.clips.push({ ...clipFromAsset(asset, track.id, 0), effects: [effect] });
  return projectToGraph(project, { a: asset });
}

const lutOf = (graph: ReturnType<typeof projectToGraph>) => {
  const node = Object.values(graph.nodes).find((n) => n.type === VIDEO_OP.clip)!;
  return (literals(node).effects as EffectInstance[])[0]!.lut;
};

test("a .cube that changed on disk is read again; one that did not keeps the table it gave", async () => {
  const graph = withLut();
  let text = cube(0);
  const read = async () => new TextEncoder().encode(text);
  const luts = new Map();

  const first = await hydrateMedia(graph, {}, { read, luts });
  assert.deepEqual(lutOf(first.graph)!.data.slice(0, 3), [0, 0, 0]);

  // The same bytes: the parsed table is reused, not parsed again.
  const again = await hydrateMedia(graph, {}, { read, luts });
  assert.equal(lutOf(again.graph), lutOf(first.graph), "an unchanged .cube is the table already read");

  // The file changed on disk: the next read carries the new table, without reopening the video.
  text = cube(1);
  const changed = await hydrateMedia(graph, {}, { read, luts });
  assert.deepEqual(lutOf(changed.graph)!.data.slice(0, 3), [1, 1, 1]);
});

test("a .cube that did not parse is tried again once the file is fixed", async () => {
  const graph = withLut();
  let text = "LUT_3D_SIZE 2\nnot a table\n";
  const read = async () => new TextEncoder().encode(text);
  const luts = new Map();

  const broken = await hydrateMedia(graph, {}, { read, luts });
  assert.equal(lutOf(broken.graph), undefined, "a broken .cube gives no table");
  assert.ok(broken.missing.includes("looks/teal.cube"), "and the effect says the file is missing");

  text = cube(0.5);
  const fixed = await hydrateMedia(graph, {}, { read, luts });
  assert.deepEqual(lutOf(fixed.graph)!.data.slice(0, 3), [0.5, 0.5, 0.5]);
});
