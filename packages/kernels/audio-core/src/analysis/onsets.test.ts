import { test } from "node:test";
import assert from "node:assert/strict";
import { prng } from "../registry";
import { onsets, type OnsetMethod } from "./onsets";
import { add, matchTimes, noise, pcmOf, silence, tone } from "./signals";

/** The synthetic onset set: drum-like bursts, a melody of plucked tones, held tones with slow attacks over a
 *  drone, and the three mixed. Times are irregular (seeded), 0.12 s apart at least. */
export function onsetSet(): { name: string; x: Float32Array; times: number[]; kinds: ("percussive" | "pitched")[] }[] {
  const random = prng(11);
  const times = (count: number, gap: number) => {
    const out: number[] = [];
    for (let t = 0.3, i = 0; i < count; i++, t += gap * (0.6 + 1.2 * random())) out.push(t);
    return out;
  };
  const drums = times(40, 0.25);
  const xDrums = silence(drums.at(-1)! + 1);
  drums.forEach((t, i) => add(xDrums, noise(0.15, i + 1, { decayDb: 300 + 400 * random(), gain: 0.1 + 0.3 * random() }), t));
  const plucks = times(40, 0.3);
  const xPlucks = silence(plucks.at(-1)! + 1.5);
  plucks.forEach((t) => add(xPlucks, tone({ pitch: 48 + Math.floor(random() * 30), dur: 0.8, decayDb: 30, attack: 0.004, gain: 0.1 + 0.2 * random() }), t));
  const held = times(30, 0.5);
  const xHeld = silence(held.at(-1)! + 1.5);
  add(xHeld, tone({ pitch: 36, dur: held.at(-1)! + 1, gain: 0.1 }), 0.05);
  held.forEach((t, i) => add(xHeld, tone({ pitch: 55 + ((i * 7) % 24), dur: 0.45, attack: 0.02, gain: 0.15 }), t));
  const both = silence(Math.max(xDrums.length, xPlucks.length) / 44100);
  add(both, xDrums, 0);
  add(both, xPlucks, 0.07);
  const bothTimes = [...drums.map((t) => [t, "percussive"] as const), ...plucks.map((t) => [t + 0.07, "pitched"] as const)].sort((a, b) => a[0] - b[0]);
  // Two onsets nearer than the picker's gap are one event to it and to a listener.
  const merged = bothTimes.filter((e, i) => i === 0 || e[0] - bothTimes[i - 1]![0] > 0.05);
  return [
    { name: "drums", x: xDrums, times: drums, kinds: drums.map(() => "percussive") },
    { name: "plucks", x: xPlucks, times: plucks, kinds: plucks.map(() => "pitched") },
    { name: "held", x: xHeld, times: held, kinds: held.map(() => "pitched") },
    { name: "mixed", x: both, times: merged.map((e) => e[0]), kinds: merged.map((e) => e[1]) },
  ];
}

test("onsets: each detector's F-measure on the synthetic set (within 30 ms), and the percussive or pitched guess", () => {
  const set = onsetSet();
  const table: Record<string, string> = {};
  for (const method of ["flux", "hfc", "complex"] as OnsetMethod[]) {
    let hits = 0, found = 0, truth = 0, error = 0;
    for (const item of set) {
      const got = onsets(pcmOf(item.x), { method });
      const m = matchTimes(got.map((o) => o.t), item.times, 0.03);
      hits += Math.round(m.recall * item.times.length);
      found += got.length;
      truth += item.times.length;
      error += m.meanError * Math.round(m.recall * item.times.length);
      table[`${method} ${item.name}`] = `P ${m.precision.toFixed(3)} R ${m.recall.toFixed(3)} F ${m.f.toFixed(3)} err ${(m.meanError * 1000).toFixed(1)} ms`;
    }
    const p = hits / found, r = hits / truth, f = (2 * p * r) / (p + r);
    table[`${method} all`] = `P ${p.toFixed(3)} R ${r.toFixed(3)} F ${f.toFixed(3)} err ${((error / hits) * 1000).toFixed(1)} ms`;
    if (method === "flux") assert.ok(f > 0.95, `flux F ${f}`);
    else assert.ok(f > 0.8, `${method} F ${f}`);
  }
  console.log(table);
  let right = 0, total = 0;
  for (const item of set.slice(0, 3)) {
    const got = onsets(pcmOf(item.x));
    for (const o of got) {
      const i = item.times.findIndex((t) => Math.abs(t - o.t) < 0.03);
      if (i < 0) continue;
      total++;
      if (o.kind === item.kinds[i]) right++;
    }
  }
  console.log({ kindAccuracy: right / total });
  assert.ok(right / total > 0.95);
});

test("onsets: silence and a steady tone have none after the start", () => {
  assert.equal(onsets(pcmOf(silence(2))).length, 0);
  const steady = onsets(pcmOf(tone({ pitch: 60, dur: 3, vibrato: { rate: 5.5, cents: 40 } })));
  assert.ok(steady.every((o) => o.t < 0.05), JSON.stringify(steady));
});
