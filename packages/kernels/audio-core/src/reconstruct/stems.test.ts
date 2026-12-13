// A reconstruction given the recording's stems (index.ts `Stems`): the band of reference.ts (an electric bass, an
// electric piano, a marimba and a kit in a room), each stem rendered alone, so the stems are true. Read in the mix
// it is one note part (docs/music.md § reconstruction); read in its stems the bass is a part of its own, the other
// instruments are parts beside it, the drums are read in the drum stem, and a part's instrument is tuned against
// its own sound across its notes (refine.ts `ownSound`).
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/reconstruct/stems.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Pcm } from "../performance";
import { render } from "../render";
import { reconstruct, refine, type Stems } from "./index";
import { matchNotes, record, referenceCase, truthOf } from "./reference";

const c = referenceCase("band");
const pcm = record(c);
const stem = (ids: string[]): Pcm => {
  const out = render({ ...c.performance, parts: c.performance.parts.filter((p) => ids.includes(p.id)) }, { sampleRate: pcm.sampleRate, to: c.performance.duration + 0.9 });
  return { sampleRate: out.sampleRate, channels: out.channels.map((x) => x.subarray(0, pcm.channels[0]!.length)) };
};
const stems: Stems = { drums: stem(["kit"]), bass: stem(["bass"]), other: stem(["keys", "bars"]) };

test("band, read in its stems: the bass is a part of its own and the others are parts beside it; refine tunes a part against its own sound", () => {
  const first = reconstruct(pcm, { stems, instruments: "presets" });
  const parts = first.report.parts.filter((p) => p.family !== "drums" && p.family !== "drum machine" && p.notes > 0);
  console.log(JSON.stringify(first.report.parts.map((p) => `${p.id}[${p.stem ?? "-"}]:${p.kind}:${p.notes}`)));
  const truth = truthOf(c);
  const bass = first.score.find((p) => p.id === "bass");
  assert.ok(bass, `a part read in the bass stem: ${parts.map((p) => p.id).join(", ")}`);
  const onBass = matchNotes(bass.notes, truth.filter((n) => n.part === "bass"), c.tolerance);
  assert.ok(onBass.recall >= 0.8 && onBass.precision >= 0.8, `the bass part is the bass: recall ${onBass.recall}, precision ${onBass.precision}`);
  assert.ok(parts.some((p) => p.stem === "other"), "a part read in the other stem");
  assert.ok(parts.length >= 2, `${parts.length} note parts`);
  assert.ok(first.report.parts.some((p) => p.name === "drums"), "the drums are read in the drum stem");

  const refined = refine(first, pcm, { maxPasses: 0 });
  const inPart = refined.report.parts.flatMap((p) => (p.instrument?.inPart ? [{ id: p.id, ...p.instrument.inPart }] : []));
  console.log(JSON.stringify(inPart));
  assert.ok(inPart.some((t) => t.after < t.before), `a part's instrument came nearer to its own sound: ${JSON.stringify(inPart)}`);
  for (const t of inPart) assert.ok(t.from.includes("stem"), `${t.id} was tuned against its stem, not ${t.from}`);
});
