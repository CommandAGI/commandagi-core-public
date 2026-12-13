// The studio's operations that answer data, run as the studio runs them on a real song: each hands its answer over
// as a file beside the song, and answers what the command answers.
//
// Run:  cd packages/applets/music && node --import tsx --test src/result-files.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { encodeWav, type Pcm } from "@commandagi/audio-core";
import { runCodeSource } from "@commandagi/document/code/runner";
import type { OpGraph } from "@commandagi/document/graph";
import { MUSIC_OPERATIONS, type MusicOperationContext } from "./operations";
import type { MusicFile } from "./project";
import { writesResult } from "./result-files";
import { renderSong, soundOf } from "./sound";

const source = readFileSync(new URL("../../../../working/home+user-commandagi+examples/media/code/Lantern.mus.tsx", import.meta.url), "utf8");
const graph = runCodeSource({ path: "Lantern.mus.tsx", source, inputs: {} }).graph as OpGraph;
const op = (id: string) => writesResult(MUSIC_OPERATIONS.find((o) => o.id === id)!);
const text = (file: MusicFile) => new TextDecoder().decode(file.bytes);

test("describe, perform, analyze and compare in the studio write their answer beside the song; the other operations are untouched", async () => {
  const delivered: MusicFile[] = [];
  const sounds = new Map<string, Pcm>();
  const ctx: MusicOperationContext = {
    graph: () => graph,
    edit: () => assert.fail("a read-only operation edits nothing"),
    name: () => "Lantern",
    picture: () => assert.fail("no picture is asked"),
    deliver: (file) => (delivered.push(file), { name: file.name }),
    sound: async (path) => sounds.get(path) ?? soundOf(path, null),
  };

  const described = (await op("describe").run({}, ctx)) as { form: string; text: string };
  assert.equal(described.form, "A B A2 close", "the answer is the operation's own");
  assert.deepEqual([delivered[0]!.name, delivered[0]!.contentType], ["Lantern.description.txt", "text/plain"]);
  assert.equal(text(delivered[0]!), `${described.text}\n`);
  assert.match(text(delivered[0]!), /^Lantern: 16 bars, [\d.]+ s\. Form: A B A2 close/);

  const performed = (await op("perform").run({ full: false }, ctx)) as { parts: { id: string }[] };
  assert.deepEqual([delivered[1]!.name, delivered[1]!.contentType], ["Lantern.performance.json", "application/json"]);
  assert.deepEqual(JSON.parse(text(delivered[1]!)), JSON.parse(JSON.stringify(performed)));
  assert.deepEqual(performed.parts.map((p) => p.id), ["violin", "cello", "guitar"]);

  // The first four seconds of the song as a sound file beside it: its analysis, and its comparison with itself.
  const opening = (await renderSong(graph, { to: 4 }, ctx)).rendered;
  sounds.set("opening.wav", soundOf("opening.wav", encodeWav(opening, "float32")));
  const analyzed = (await op("analyze").run({ sound: "opening.wav", full: false }, ctx)) as { of: string; duration: number };
  assert.deepEqual([delivered[2]!.name, delivered[2]!.contentType], ["Lantern.analysis.json", "application/json"]);
  assert.deepEqual(JSON.parse(text(delivered[2]!)), JSON.parse(JSON.stringify(analyzed)));
  assert.ok(analyzed.of === "opening.wav" && Math.abs(analyzed.duration - 4) < 0.3, JSON.stringify([analyzed.of, analyzed.duration]));

  const compared = (await op("compare").run({ target: "opening.wav", attempt: "opening.wav", rows: 5 }, ctx)) as { distance: number };
  assert.deepEqual([delivered[3]!.name, delivered[3]!.contentType], ["Lantern.comparison.json", "application/json"]);
  assert.equal(JSON.parse(text(delivered[3]!)).distance, 0);
  assert.equal(compared.distance, 0);
  assert.equal(delivered.length, 4, "one file for each answer");

  // An operation that makes its own file, or edits the song, is the operation itself.
  for (const id of ["exportMidi", "renderPicture", "renderAudio", "separate", "reconstruct", "quantize", "transpose"]) {
    const plain = MUSIC_OPERATIONS.find((o) => o.id === id)!;
    assert.equal(writesResult(plain), plain, id);
  }
  // A refusal is the operation's, and nothing is written for it.
  await assert.rejects(async () => op("analyze").run({ sound: "none.wav", full: false }, ctx), /none\.wav does not exist beside the song/);
  assert.equal(delivered.length, 4);
});
