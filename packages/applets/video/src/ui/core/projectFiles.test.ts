/**
 * What the Project panel offers from the folder (ui/core/projectFiles.ts): every media, video and drawing file, none
 * of another document's assets, none already used — and no cap, so a folder of recordings lists whole.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { offerable, type ProjectFile } from "./projectFiles";

const files = (n: number): ProjectFile[] =>
  Array.from({ length: n }, (_v, i) => ({ path: `media/take-${String(i).padStart(4, "0")}.mp4`, name: `take-${String(i).padStart(4, "0")}.mp4` }));

test("a folder of more than 300 recordings is listed whole", () => {
  const offered = offerable(files(350), new Set());
  assert.equal(offered.length, 350);
  assert.equal(offered[0]!.name, "take-0000.mp4");
  assert.equal(offered.at(-1)!.name, "take-0349.mp4", "sorted by path, and the last file is not cut off");
});

test("only what a clip can be made of is offered, and not what the sequence already uses", () => {
  const offered = offerable(
    [
      { path: "media/a.mp4", name: "a.mp4" },
      { path: "media/notes.txt", name: "notes.txt" },
      { path: "media/clip.wav", name: "clip.wav" },
      { path: "media/pic.png", name: "pic.png" },
      { path: "Cut.vid.tsx", name: "Cut.vid.tsx" },
      { path: "Sketch.draw.tsx", name: "Sketch.draw.tsx" },
      { path: "Edit.assets/old.mp4", name: "old.mp4" },
      { path: "media/used.mp4", name: "used.mp4" },
    ],
    new Set(["media/used.mp4"]),
  );
  assert.deepEqual(offered.map((f) => f.name), ["Cut.vid.tsx", "a.mp4", "clip.wav", "pic.png", "Sketch.draw.tsx"]);
});
