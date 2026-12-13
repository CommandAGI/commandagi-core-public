import { test } from "node:test";
import assert from "node:assert/strict";
import { structure } from "./structure";
import { add, pcmOf, silence, song, SR } from "./signals";

const A = [[36, 60, 64, 67], [33, 57, 60, 64], [41, 60, 65, 69], [43, 59, 62, 67]];
const B = [[39, 63, 67, 70], [44, 60, 63, 68], [46, 62, 65, 70], [37, 61, 65, 68]];
const DULL = [1, 0.4, 0.15, 0.05];
const BRIGHT = [1, 0.8, 0.6, 0.45, 0.35, 0.25, 0.2, 0.15, 0.1, 0.08];

function piece(parts: { bars: number[][]; amps: number[] }[], bpm = 120): { x: Float32Array; starts: number[] } {
  const made = parts.map((p, i) => song({ bpm, bars: [...p.bars, ...p.bars], amps: p.amps, lead: i === 0 ? 0.5 : 0 }));
  const x = silence(made.reduce((a, m) => a + m.duration - 0.5, 0) + 0.5);
  const starts: number[] = [];
  let at = 0;
  for (const [i, m] of made.entries()) {
    starts.push(at + (i === 0 ? 0.5 : 0));
    add(x, m.x, at);
    at += m.duration - 0.5;
  }
  return { x, starts };
}

test("structure: A B A is read as A B A, each boundary within a bar of where it is", () => {
  const { x, starts } = piece([{ bars: A, amps: DULL }, { bars: B, amps: DULL }, { bars: A, amps: DULL }]);
  const got = structure(pcmOf(x)).sections;
  assert.deepEqual(got.map((s) => s.label), ["A", "B", "A"], JSON.stringify(got));
  assert.ok(Math.abs(got[1]!.from - starts[1]!) <= 2.05 && Math.abs(got[2]!.from - starts[2]!) <= 2.05, JSON.stringify(got));
  got.forEach((s, i) => assert.ok(Math.abs(s.bars - 8) <= 1 && Math.abs(s.fromBar - (1 + 8 * i)) <= 1, JSON.stringify(s)));
  assert.equal(got[0]!.from, 0);
});

test("structure: the same harmony in a brighter sound is A′, and a piece of one section is one section", () => {
  const { x } = piece([{ bars: A, amps: DULL }, { bars: B, amps: DULL }, { bars: A, amps: BRIGHT }, { bars: B, amps: DULL }]);
  const got = structure(pcmOf(x)).sections;
  assert.deepEqual(got.map((s) => s.label), ["A", "B", "A′", "B"], JSON.stringify(got));
  assert.deepEqual(got.map((s) => s.fromBar), [1, 9, 17, 25]);
  const one = structure(pcmOf(song({ bpm: 120, bars: [...A, ...A, ...A, ...A], amps: DULL }).x)).sections;
  assert.deepEqual(one.map((s) => s.label), ["A"], JSON.stringify(one));
  assert.equal(structure({ sampleRate: SR, channels: [silence(1)] }).sections.length, 1);
});
