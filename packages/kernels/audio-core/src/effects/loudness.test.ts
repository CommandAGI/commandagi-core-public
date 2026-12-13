// The meter against EBU's own test signals (stereo 1 kHz sines). Tech 3341: a −23 dBFS sine reads −23.0 LUFS
// momentary, short-term and integrated within ±0.1 LU (case 1), −33 reads −33.0 (case 2), and the gates drop quiet
// passages (cases 3, 4 and 5). Tech 3342: the loudness range of stepped levels is the step, within ±1 LU (cases 1
// to 4). True peak is checked on an inter-sample peak: a full-scale 12 kHz sine at 45° whose samples are all
// −3 dBFS reads 0 dBTP.
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/effects/loudness.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { LoudnessMeter, measureLoudness } from "./loudness";

const RATE = 48000;
const BLOCK = RATE / 10;

/** Feed `seconds` of a stereo 1 kHz sine at `dbfs` peak, in 100 ms blocks, keeping the phase across calls. */
function sine(meter: LoudnessMeter, dbfs: number, seconds: number, phase = { n: 0 }) {
  const amp = Math.pow(10, dbfs / 20);
  for (let b = 0; b < Math.round(seconds * 10); b++) {
    const x = new Float32Array(BLOCK);
    for (let i = 0; i < BLOCK; i++) x[i] = amp * Math.sin((2 * Math.PI * 1000 * phase.n++) / RATE);
    meter.push([x, x]);
  }
}

/** A stereo 1 kHz sine that steps through `[dbfs, seconds]` spans, as one recording. */
function steps(spans: readonly (readonly [number, number])[]) {
  const total = Math.round(spans.reduce((a, [, s]) => a + s, 0) * RATE);
  const x = new Float32Array(total);
  let n = 0;
  for (const [dbfs, seconds] of spans) {
    const amp = Math.pow(10, dbfs / 20);
    for (let i = 0; i < Math.round(seconds * RATE); i++, n++) x[n] = amp * Math.sin((2 * Math.PI * 1000 * n) / RATE);
  }
  return { sampleRate: RATE, channels: [x, x] };
}

const near = (v: number, want: number, what: string, within = 0.1) =>
  assert.ok(Math.abs(v - want) <= within, `${what}: ${v.toFixed(2)}, not ${want} ±${within}`);

test("a −23 dBFS stereo sine reads −23.0 LUFS momentary, short-term and integrated (Tech 3341 case 1)", () => {
  const m = new LoudnessMeter(RATE);
  sine(m, -23, 20);
  const r = m.reading();
  near(r.momentary, -23, "momentary");
  near(r.shortTerm, -23, "short-term");
  near(r.integrated, -23, "integrated");
});

test("true peak oversamples, so an inter-sample peak above the sample peak is read (BS.1770-4 annex 2)", () => {
  // A full-scale 12 kHz sine at 45° is sampled at 48 kHz at ±0.7071 of its peak: the samples say −3.01 dBFS, the
  // peaks between them reach 0 dBTP.
  const m = new LoudnessMeter(RATE);
  const fade = RATE / 100; // 10 ms in, so the start of the signal is not a step the interpolator rings on
  for (let b = 0; b < 2 * 10; b++) {
    const x = new Float32Array(BLOCK);
    for (let i = 0; i < BLOCK; i++) {
      const n = b * BLOCK + i;
      x[i] = Math.min(1, n / fade) * Math.sin((2 * Math.PI * 12000 * n) / RATE + Math.PI / 4);
    }
    m.push([x, x]);
  }
  const tp = m.reading().truePeak;
  assert.ok(tp > -0.5, `true peak ${tp.toFixed(2)} dBTP should find the 0 dBTP between the −3 dBFS samples`);
  assert.ok(tp <= 0.25, `true peak ${tp.toFixed(2)} dBTP overshoots`);
  // A −23 dBFS sine's true peak is its sample peak, within a tenth of a dB.
  const sineMeter = new LoudnessMeter(RATE);
  sine(sineMeter, -23, 20);
  near(sineMeter.reading().truePeak, -23, "true peak of a −23 dBFS sine");
});

test("the true peak is never under the sample peak: one full-scale sample reads 0 dBTP", () => {
  const x = new Float32Array(RATE);
  x[20000] = 1;
  near(measureLoudness({ sampleRate: RATE, channels: [x, x] }).truePeakDb, 0, "true peak of a click", 0.001);
  // The last samples of a file count too, though they do not fill a 100 ms block.
  const end = new Float32Array(RATE + 100);
  end[RATE + 99] = 0.5;
  near(measureLoudness({ sampleRate: RATE, channels: [end] }).truePeakDb, -6.02, "true peak at the file's end", 0.01);
});

test("the integrated reading gates out quiet passages (Tech 3341 case 3); silence reads −∞ until a block is loud", () => {
  const m = new LoudnessMeter(RATE);
  assert.equal(m.reading().integrated, -Infinity);
  const phase = { n: 0 };
  sine(m, -36, 10, phase);
  sine(m, -23, 60, phase);
  sine(m, -36, 10, phase);
  near(m.reading().integrated, -23, "integrated");
  near(m.reading().momentary, -36, "momentary");
  m.reset();
  m.push([new Float32Array(BLOCK), new Float32Array(BLOCK)]);
  assert.equal(m.reading().momentary, -Infinity);
});

test("Tech 3341 cases 2, 4 and 5 on a whole recording: −33.0, and −23.0 past both gates", () => {
  near(measureLoudness(steps([[-33, 20]])).lufs, -33, "case 2");
  near(measureLoudness(steps([[-72, 10], [-36, 10], [-23, 60], [-36, 10], [-72, 10]])).lufs, -23, "case 4");
  near(measureLoudness(steps([[-26, 20], [-20, 20.1], [-26, 20]])).lufs, -23, "case 5");
});

test("the loudness range of stepped levels is the step (Tech 3342 cases 1 to 4, ±1 LU)", () => {
  near(measureLoudness(steps([[-20, 20], [-30, 20]])).lra, 10, "case 1", 1);
  near(measureLoudness(steps([[-20, 20], [-15, 20]])).lra, 5, "case 2", 1);
  near(measureLoudness(steps([[-40, 20], [-20, 20]])).lra, 20, "case 3", 1);
  near(measureLoudness(steps([[-50, 20], [-35, 20], [-20, 20], [-35, 20], [-50, 20]])).lra, 15, "case 4", 1);
});

test("a whole recording gives its loudness over time: one momentary and one short-term value per 100 ms", () => {
  const l = measureLoudness(steps([[-23, 5]]));
  assert.equal(l.momentary.length, 50 - 3);
  assert.equal(l.shortTerm.length, 50 - 29);
  near(l.momentary[20]!, -23, "momentary at 2.3 s");
  near(l.shortTerm[10]!, -23, "short-term at 3.9 s");
  const silent = measureLoudness({ sampleRate: RATE, channels: [new Float32Array(RATE), new Float32Array(RATE)] });
  assert.deepEqual([silent.lufs, silent.truePeakDb, silent.lra], [-Infinity, -Infinity, 0]);
});
