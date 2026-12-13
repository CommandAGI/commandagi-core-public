// The family model (recognise.ts) on real recordings it was never trained on: the University of Iowa's single
// instruments and two performances (fixtures/recordings, whose README gives each file's source and licence). Each
// file is read as the reconstruction reads it (`reconstruct`'s parts), and the part with the most notes must be
// recognised as its instrument's family, and as played or as synthesized as it is. The files the model misses are
// listed in docs/music.md § the family of a part, with the chances it gave.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeWav } from "../wav";
import { hear, reconstruct } from "./index";
import { recognisePart, type Sample } from "./match";
import { SYNTH } from "./recognise";

const FILES: Record<string, string> = {
  "iowa-trumpet-c4-d4": "brass",
  "iowa-marimba-c4-g4": "mallets",
  "iowa-piano-arpeggio-chord": "keys",
  "ishizaka-goldberg-aria": "keys",
};

for (const [name, family] of Object.entries(FILES)) {
  test(`${name}: recognised as ${family}, and as no synthesizer`, () => {
    const pcm = decodeWav(new Uint8Array(readFileSync(new URL(`../../fixtures/recordings/${name}.wav`, import.meta.url))));
    const r = reconstruct(pcm, { residual: "none" });
    const heard = hear(pcm);
    const all = r.working.groups.flatMap((g) => g.notes);
    const part = r.working.groups.filter((g) => !g.fixed).sort((a, b) => b.notes.length - a.notes.length)[0]!;
    const samples: Sample[] = part.notes.map((note) => ({ note, event: { t: note.t, dur: note.dur, pitch: note.pitch, vel: 0.8 } }));
    const got = recognisePart(heard, samples, all);
    const said = got.slice(0, 3).map((x) => `${x.family} ${x.p.toFixed(2)}`).join(", ");
    console.log(name, said);
    assert.equal(got[0]!.family, family, `${name}: ${said}`);
    assert.ok(got.filter((x) => SYNTH.has(x.family)).reduce((s, x) => s + x.p, 0) < 0.5, `${name}: heard as a synthesizer (${said})`);
  });
}
