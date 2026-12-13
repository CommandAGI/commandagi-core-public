// Invariants of `perform`, each measured on the performance it returns: the time map is exact, a swing has the ratio
// asked, the timing variation has the size and the spectrum asked, marks and slurs and dynamics do what they say,
// and the seed decides everything random.
//
// Run:  cd packages/applets/music && node --import tsx --test src/compose/perform.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import type { NoteEvent } from "@commandagi/audio-core/performance";
import { blues } from "./fixtures/blues";
import { invention } from "./fixtures/invention";
import { quartet } from "./fixtures/quartet";
import { perform } from "./perform";
import { fft } from "./random";
import type { Rules } from "./rules";
import type { Player, Score, Section, VoiceItem } from "./score";

/** Every rule that moves a note off its written place or level is off: a test turns on the one it measures. */
const PLAIN: Rules = { phraseArch: 0, finalRitard: 0, timingVariation: 0, melodyLead: 0, metricalAccent: 0, highLoud: 0, melodicCharge: 0, durationContrast: 0 };
const PIANO: Player = { name: "piano", family: "keyboard" };
const VIOLIN: Player = { name: "violin", family: "strings" };

function score(sections: Section[], over: Partial<Score> = {}): Score {
  return { key: "C", meter: "4/4", tempo: 120, rules: PLAIN, players: [PIANO], sections, ...over };
}
const line = (player: string, ...content: (string | VoiceItem)[]) => ({ player, content: content.map((c): VoiceItem => (typeof c === "string" ? { type: "notes", line: c } : c)) });
const notesOf = (s: Score, part = 0): readonly NoteEvent[] => perform(s).parts[part]!.notes!;
const near = (actual: number, expected: number, tolerance: number, what: string) => assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual}, not ${expected} ± ${tolerance}`);

test("the duration follows the tempo map: steps, a straight ramp, the runner's ritardando, a fermata, a compound meter", () => {
  const bars = (n: number, more: Partial<Section> = {}): Section[] => [{ name: "A", bars: n, voices: [line("piano", "1:1")], ...more }];
  near(perform(score(bars(4))).duration, 8, 1e-9, "four bars of 4/4 at 120");
  near(perform(score(bars(4, { tempoChanges: [{ at: "3", to: 60 }] }))).duration, 4 + 8, 1e-9, "a step to 60 at bar 3");
  // Tempo falling in a straight line from 120 to 60 over 8 beats: the integral of 60 / (120 − 7.5 b) is 8 ln 2.
  near(perform(score(bars(4, { tempoChanges: [{ at: "3", to: 60, over: 8 }] }))).duration, 4 + 8 * Math.LN2, 1e-5, "a straight ramp");
  // The runner's curve: the cube of the tempo falls in a straight line. The integral is 36/7 seconds.
  near(perform(score(bars(4, { tempoChanges: [{ at: "3", to: 60, over: 8, shape: "ritardando" }] }))).duration, 4 + 36 / 7, 1e-5, "a ritardando");
  near(perform(score([{ name: "A", bars: 2, voices: [line("piano", "1:1 1:2-fermata 1:2")] }])).duration, 4 + 1, 1e-9, "a fermata holds its half note twice as long");
  near(perform(score(bars(4), { meter: "6/8", tempo: 60 })).duration, 8, 1e-9, "6/8 at 60 dotted quarters a minute");
  near(perform(score([{ name: "A", bars: 2, meter: "2+2+3/8", tempo: 210, voices: [line("piano", "1:8")] }])).duration, (14 * 60) / 210, 1e-9, "7/8 at 210 eighths a minute");
});

test("the final ritard and the phrase arch stretch time where they say, and leave the rest", () => {
  const eighths = "1:8 2 3 4 5 4 3 2 ";
  const piece = (rules: Rules) => score([{ name: "A", bars: 8, phrases: [{ bars: "1-4" }, { bars: "5-8" }], voices: [line("piano", eighths.repeat(8))] }], { rules: { ...PLAIN, ...rules } });
  const gaps = (s: Score) => notesOf(s).slice(1).map((n, i) => n.t - notesOf(s)[i]!.t);
  const ritard = gaps(piece({ finalRitard: 1 }));
  near(ritard[0]!, 0.25, 1e-9, "the first eighth is in tempo");
  assert.ok(ritard[62]! > 1.5 * 0.25, "the last eighth is much slower");
  for (let i = 52; i < 62; i++) assert.ok(ritard[i + 1]! >= ritard[i]! - 1e-9, "the ritard never speeds up");
  const arch = gaps(piece({ phraseArch: 1 }));
  assert.ok(arch[0]! > arch[15]! && arch[30]! > arch[15]!, "a phrase is slower at its ends than in its middle");
  near(perform(piece({ phraseArch: 1 })).duration, 16, 0.02, "the arch keeps the phrase's mean tempo");
});

test("a swing has the ratio asked, measured from the onsets; it narrows with tempo when declared; triplets stay", () => {
  const swung = (swing: number, tempo: number, narrows = false) => {
    const t = notesOf(score([{ name: "A", bars: 2, voices: [line("piano", "1:8 2 3 4 5 4 3 2 1 2 3 4 5 4 3 2")] }], { tempo, groove: { swing, narrows } })).map((n) => n.t);
    return [0, 2, 4, 6, 8, 10, 12].map((i) => (t[i + 1]! - t[i]!) / (t[i + 2]! - t[i + 1]!));
  };
  for (const ratio of swung(2, 120)) near(ratio, 2, 1e-9, "triplet swing");
  for (const ratio of swung(1.5, 96)) near(ratio, 1.5, 1e-9, "light swing");
  for (const ratio of swung(1, 120)) near(ratio, 1, 1e-9, "straight");
  for (const ratio of swung(2, 220, true)) near(ratio, 1.5, 1e-9, "a 2:1 swing at 220 is half way to even");
  for (const ratio of swung(2, 120, true)) near(ratio, 2, 1e-9, "at 120 it is the ratio declared");
  const triplets = notesOf(score([{ name: "A", bars: 1, voices: [line("piano", "1:8t 2 3 1:8t 2 3 1:2")] }], { groove: { swing: 2 } })).map((n) => n.t);
  for (let i = 0; i < 6; i++) near(triplets[i]!, i / 6, 1e-9, "a written triplet is not swung again");
  // A table of offsets: the second sixteenth of each beat is late by a tenth of a sixteenth.
  const table = notesOf(score([{ name: "A", bars: 1, voices: [line("piano", "1:16 2 3 4 5:4 5:2")] }], { groove: { offsets: [0, 0.1, 0, 0] } })).map((n) => n.t);
  near(table[1]! - table[0]!, 0.125 * 1.1, 1e-9, "an offset from the table");
  near(table[2]!, 0.25, 1e-9, "the next step is on the grid");
});

test("timing variation has the standard deviation asked and a 1/f spectrum, not white jitter", () => {
  const long = (timingVariation: number, seed = 5) =>
    score([{ name: "A", bars: 129, voices: [line("piano", { type: "rest", bars: 1 }, { type: "use", motif: "four", times: 128 })] }], { motifs: [{ name: "four", notes: "1:4 2 3 4" }], rules: { ...PLAIN, timingVariation }, seed });
  const exact = notesOf(long(0)).map((n) => n.t);
  const played = notesOf(long(10)).map((n) => n.t);
  assert.equal(played.length, 512);
  const deviation = played.map((t, i) => (t - exact[i]!) * 1000);
  const mean = deviation.reduce((a, b) => a + b, 0) / deviation.length;
  const sd = Math.sqrt(deviation.reduce((a, b) => a + (b - mean) ** 2, 0) / deviation.length);
  near(sd, 10, 1e-6, "standard deviation in ms");
  // The power spectrum falls as 1/f: the slope of log power against log frequency is −1 (white noise: 0).
  const re = Float64Array.from(deviation);
  const im = new Float64Array(512);
  fft(re, im);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let k = 1; k <= 200; k++) {
    xs.push(Math.log(k));
    ys.push(Math.log(re[k]! ** 2 + im[k]! ** 2));
  }
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  const slope = xs.reduce((s, x, i) => s + (x - mx) * (ys[i]! - my), 0) / xs.reduce((s, x) => s + (x - mx) ** 2, 0);
  near(slope, -1, 0.15, "spectral slope");
  // A late note is followed by a late note: the deviations of neighbours are correlated.
  const lag1 = deviation.slice(1).reduce((s, d, i) => s + (d - mean) * (deviation[i]! - mean), 0) / (deviation.length * sd * sd);
  assert.ok(lag1 > 0.4, `lag-1 autocorrelation ${lag1}`);
  // The notes stay in order whatever the deviation.
  const wild = notesOf(long(80)).map((n) => n.t);
  assert.ok(wild.slice(1).every((t, i) => t > wild[i]!));
});

test("the same score gives the same performance; another seed gives another", () => {
  for (const fixture of [invention, blues, quartet]) {
    const a = JSON.stringify(perform(fixture));
    assert.equal(JSON.stringify(perform(fixture)), a);
    assert.notEqual(JSON.stringify(perform({ ...fixture, seed: (fixture.seed ?? 0) + 1 })), a);
  }
});

test("in every fixture each part's notes are in time order, none has a length of zero or less, and all end near the piece", () => {
  for (const fixture of [invention, blues, quartet]) {
    const p = perform(fixture);
    assert.ok(p.duration > 30);
    for (const part of p.parts) {
      const notes = part.notes!;
      assert.ok(notes.every((n) => n.dur > 0 && n.t >= 0 && n.vel > 0 && n.vel <= 1), `${part.id}: a note with no length or no loudness`);
      assert.ok(notes.slice(1).every((n, i) => n.t >= notes[i]!.t), `${part.id}: notes out of order`);
      assert.ok(notes.every((n) => n.t < p.duration + 0.1), `${part.id}: a note starts after the end`);
    }
  }
  // A single line keeps the order it was written in: the saxophone's pitches are the score's, note for note.
  const saxophone = perform(blues).parts.find((part) => part.id === "saxophone")!.notes!;
  assert.deepEqual(saxophone.slice(0, 5).map((n) => Math.round(n.pitch)), [65, 68, 69, 72, 74]);
});

test("dynamics: a crescendo's velocities rise, a diminuendo's fall, an accent is louder, a ghost note softer", () => {
  const wholes = "1:1 ".repeat(8);
  const vel = (dynamics: string) => notesOf(score([{ name: "A", bars: 8, phrases: [{ bars: "1-8", dynamics }], voices: [line("piano", wholes)] }])).map((n) => n.vel);
  const rising = vel("p < f");
  assert.ok(rising.slice(1).every((v, i) => v > rising[i]!), `a crescendo: ${rising.map((v) => v.toFixed(2)).join(" ")}`);
  near(rising[0]!, 0.38, 1e-9, "piano");
  const arch = vel("pp < ff > pp");
  assert.ok(arch[4]! > arch[0]! && arch[4]! > arch[7]! && arch[1]! > arch[0]! && arch[7]! < arch[6]!);
  const steady = vel("mf");
  assert.ok(steady.every((v) => v === steady[0]));
  const marked = notesOf(score([{ name: "A", bars: 1, voices: [line("piano", "1:4 1:4-> 1:4-ghost 1:4-sf")] }])).map((n) => n.vel);
  assert.ok(marked[1]! > marked[0]! && marked[2]! < marked[0]! / 2 && marked[3]! > marked[1]!);
});

test("the dynamics rules: strong beats, high notes and notes far from the chord's root are louder, by their quantity", () => {
  const vel = (rules: Rules, notes: string, harmony?: string) => notesOf(score([{ name: "A", bars: 1, harmony, voices: [{ ...line("piano", notes), octave: 4 }] }], { rules: { ...PLAIN, ...rules } })).map((n) => n.vel);
  const metre = vel({ metricalAccent: 1 }, "1:8 1 1 1 1 1 1 1");
  assert.ok(metre[0]! > metre[4]! && metre[4]! > metre[2]! && metre[2]! > metre[1]!, "bar > half bar > beat > off-beat");
  const twice = vel({ metricalAccent: 2 }, "1:8 1 1 1 1 1 1 1");
  assert.ok(twice[0]! / twice[1]! > metre[0]! / metre[1]!, "twice the quantity, a wider contrast");
  const high = vel({ highLoud: 1 }, "1:4 1' 1 1'");
  near(high[1]! / high[0]!, 10 ** (3 / 30), 1e-9, "an octave higher is 3 dB louder");
  const charge = vel({ melodicCharge: 1 }, "1:4 5 3 #4", "I");
  assert.ok(charge[0]! < charge[1]! && charge[1]! < charge[2]! && charge[2]! < charge[3]!, "root < fifth < third < tritone");
});

test("articulation: staccato is short, tenuto is full, a repeated note is detached, a keyboard slur overlaps", () => {
  const notes = notesOf(score([{ name: "A", bars: 2, voices: [line("piano", "1:4 2:4-. 3:4-- 3:4 | 1:4( 2 3) 5")] }]));
  near(notes[0]!.dur, 0.5 * 0.88, 1e-9, "a plain quarter is held for the keyboard's share of it");
  near(notes[1]!.dur, 0.2, 1e-9, "a staccato quarter is half, and no longer than a fifth of a second");
  assert.equal(notes[1]!.articulation, "staccato");
  near(notes[2]!.dur, 0.5 - 0.035, 1e-9, "a tenuto note before the same pitch stops for the repetition");
  assert.equal(notes[2]!.articulation, "tenuto");
  near(notes[4]!.t + notes[4]!.dur, notes[5]!.t + 0.03, 1e-9, "a slurred note on a keyboard is held into the next");
  assert.equal(notes[5]!.articulation, undefined, "a keyboard has no bow to join notes with");
  const fast = notesOf(score([{ name: "A", bars: 1, voices: [line("piano", "1:16-. 2-. 3-. 4-. 5:2.")] }], { tempo: 60 }));
  near(fast[0]!.dur, 0.125, 1e-9, "a short staccato note is half its own length");
});

test("a slur on a bowed or blown instrument is one bow or one breath: one attack, the rest joined; phrases end with a breath", () => {
  const strings = notesOf(score([{ name: "A", bars: 2, voices: [line("violin", "1:4( 2 3 4) 5:4 5:4( 6 7)")] }], { players: [VIOLIN] }));
  assert.deepEqual(strings.map((n) => n.articulation), [undefined, "legato", "legato", "legato", undefined, undefined, "legato", "legato"]);
  for (const i of [0, 1, 2, 5, 6]) near(strings[i]!.t + strings[i]!.dur, strings[i + 1]!.t, 1e-9, "a slurred note lasts until the next one starts");
  assert.ok(strings[3]!.t + strings[3]!.dur < strings[4]!.t, "the bow changes after the slur");
  const flute: Player = { name: "flute", family: "woodwind" };
  const phrased = notesOf(score([{ name: "A", bars: 4, phrases: [{ bars: "1-2" }, { bars: "3-4" }], voices: [line("flute", "1:1 2:1 3:1 4:1")] }], { players: [flute] }));
  near(phrased[2]!.t - (phrased[1]!.t + phrased[1]!.dur), 0.25, 1e-9, "the breath between the phrases");
  assert.ok(phrased[1]!.t - (phrased[0]!.t + phrased[0]!.dur) < 0.25, "no breath inside a phrase");
  const bowed = notesOf(score([{ name: "A", bars: 4, phrases: [{ bars: "1-2" }, { bars: "3-4" }], voices: [line("violin", "1:1 2:1 3:1 4:1")] }], { players: [VIOLIN] }));
  near(bowed[2]!.t - (bowed[1]!.t + bowed[1]!.dur), 0.1, 1e-9, "a bow change takes a fifth of a breath: 0.05 s over the legato gap");
});

test("the curves inside a note: vibrato on long bowed notes only, after a delay; a swell; a slide into a slurred leap; a sharp leading tone", () => {
  const strings = notesOf(score([{ name: "A", bars: 3, voices: [line("violin", "1:1 2:16 3 4 5 5:2. | 1:2( 6:2)")] }], { players: [VIOLIN], rules: { ...PLAIN, portamento: 1 } }));
  const long = strings[0]!;
  assert.ok(long.pitchCurve && long.pitchCurve.length > 20);
  assert.equal(long.pitchCurve[0]![1], 0);
  assert.ok(long.pitchCurve[0]![0] >= 0.1, "the vibrato starts after the note does");
  const depth = Math.max(...long.pitchCurve.map((p) => Math.abs(p[1])));
  assert.ok(depth > 8 && depth < 40, `a vibrato of ${depth} cents`);
  // The rate: zero crossings of the curve, two a cycle.
  const crossings = long.pitchCurve.slice(1).filter((p, i) => p[1] * long.pitchCurve![i]![1] < 0).length;
  const rate = crossings / 2 / (long.dur - long.pitchCurve[0]![0]);
  assert.ok(rate > 4.5 && rate < 7.5, `a vibrato of ${rate} Hz`);
  assert.equal(strings[1]!.pitchCurve, undefined, "a sixteenth has no vibrato");
  assert.ok(long.ampCurve && long.ampCurve[1]![1] > long.ampCurve[0]![1] && long.ampCurve[1]![1] > long.ampCurve[2]![1], "a long note swells and falls");
  assert.ok(long.timbreCurve && long.timbreCurve.every((p) => p[1] >= 0 && p[1] <= 1));
  const slid = strings[strings.length - 1]!;
  assert.ok(slid.pitchCurve![0]![1] < -300, "a slurred sixth up starts under the note and slides to it");
  const piano = notesOf(score([{ name: "A", bars: 1, voices: [line("piano", "1:1")] }]))[0]!;
  assert.equal(piano.pitchCurve, undefined);
  assert.equal(piano.ampCurve, undefined);
  const leading = notesOf(score([{ name: "A", bars: 1, voices: [{ ...line("violin", "6:4 7 1' 7"), octave: 4 }] }], { players: [VIOLIN], rules: { ...PLAIN, leadingTone: 12 } }));
  assert.deepEqual(leading.map((n) => n.pitch), [69, 71.12, 72, 71], "the leading tone that rises to the tonic is 12 cents sharp");
});

test("the ensemble: the melody leads, a laid-back player is late, a keyboard pedals at each harmony, and a section is several players", () => {
  const duo = (rules: Rules, viola: Partial<Player> = {}) =>
    perform(
      score([{ name: "A", bars: 2, harmony: "I | V", voices: [{ ...line("violin", "5:1 5:1"), role: "melody" as const }, line("viola", "3:1 2:1"), line("piano", { type: "accompany", pattern: "block" })] }], {
        players: [VIOLIN, { name: "viola", family: "strings", ...viola }, PIANO],
        rules: { ...PLAIN, ...rules },
      }),
    );
  const led = duo({ melodyLead: 10 });
  near(led.parts[1]!.notes![1]!.t - led.parts[0]!.notes![1]!.t, 0.01, 1e-9, "the melody is 10 ms before the other voice");
  const late = duo({}, { rules: { layBack: 20 } });
  near(late.parts[1]!.notes![0]!.t, 0.02, 1e-9, "a player 20 ms behind the beat");
  const sustain = led.parts[2]!.controls!.sustain!;
  const lifts = sustain.filter((p, i) => i > 0 && p[1] === 0 && sustain[i - 1]![1] > 0).map((p) => p[0]);
  near(lifts[0]!, 2 + 0.02, 1e-9, "the pedal comes up at the change of harmony");
  assert.ok(sustain.some((p) => p[0] > 2.05 && p[0] < 2.2 && p[1] === 1), "and goes down again just after it");
  const top = led.parts[2]!.notes!.filter((n) => n.t < 1);
  assert.ok(top[top.length - 1]!.vel > top[0]!.vel, "the top note of a keyboard chord is the loudest");
  const section = duo({}, { desks: 4, place: { azimuth: 10, distance: 4, width: 20 } });
  const desks = section.parts.filter((p) => p.id.startsWith("viola."));
  assert.equal(desks.length, 4);
  [0, 10 - 10 / 3, 10 + 10 / 3, 20].forEach((azimuth, d) => near(desks[d]!.place!.azimuth, azimuth, 1e-9, "the desks are spread over the section's width"));
  assert.equal(new Set(desks.map((d) => d.notes![0]!.pitch)).size, 4, "each desk is tuned a little apart");
  assert.ok(desks.every((d) => Math.abs(d.notes![0]!.pitch - 64) <= 0.0601 && Math.abs(d.notes![0]!.t) <= 0.012));
  near(desks[0]!.gainDb!, -10 * Math.log10(4), 1e-9, "four desks together are as loud as the part");
});

test("drums: steps become hits, an accent is louder, a ghost softer, a flam two strokes, an open hat is marked, and the fill is the last bar", () => {
  const kit: Player = { name: "kit", family: "drums", instrument: { kind: "drums" } };
  const p = perform(score([{ name: "A", bars: 2, voices: [line("kit", { type: "drums", kit: { kick: "x...x...", snare: "..X..g.f", hat: "xxxxxxxo" }, fill: { snare: "xxxxxxxx" } })] }], { players: [kit] }));
  const hits = p.parts[0]!.notes!;
  const of = (pitch: number, from = 0, to = 2) => hits.filter((n) => n.pitch === pitch && n.t >= from - 1e-9 && n.t < to - 1e-9);
  assert.equal(of(36).length, 2);
  near(of(36)[1]!.t, 1, 1e-9, "the second kick is on beat 3");
  const snare = of(38);
  assert.equal(snare.length, 4, "an accent, a ghost, and the two strokes of a flam");
  assert.ok(snare[0]!.vel > snare[3]!.vel && snare[1]!.vel < snare[3]!.vel / 2);
  near(snare[3]!.t - snare[2]!.t, 0.03, 1e-9, "the grace stroke of a flam");
  assert.equal(of(46).length, 1);
  assert.equal(of(46)[0]!.params!.open, 1);
  const hat = of(42);
  assert.ok(hat[0]!.vel > hat[1]!.vel, "the hand is stronger on the beat than between");
  // The second bar is the fill: eight snare strokes that grow, and no pattern under them.
  const fill = of(38, 2, 4);
  assert.equal(fill.length, 8);
  assert.ok(fill[7]!.vel > fill[0]!.vel);
  assert.equal(of(36, 2, 4).length + of(42, 2, 4).length, 0);
});

test("a rule's quantity belongs to whoever sets it: the style, then the score, then the player; a family cannot do everything", () => {
  const held = (over: Partial<Score>, player: Player = PIANO) => notesOf(score([{ name: "A", bars: 1, voices: [line(player.name, "1:2 2:2")] }], { players: [player], ...over }))[0]!.dur;
  near(held({ rules: PLAIN }), 0.88, 1e-9, "the keyboard's own");
  near(held({ rules: PLAIN, style: "baroque" }), 0.78, 1e-9, "the style's");
  near(held({ rules: { ...PLAIN, legato: 0.6 }, style: "baroque" }), 0.6, 1e-9, "the score's");
  near(held({ rules: { ...PLAIN, legato: 0.6 } }, { ...PIANO, rules: { legato: 0.95 } }), 0.95, 1e-9, "the player's");
  // The romantic style asks for vibrato; a piano has none.
  assert.equal(notesOf(score([{ name: "A", bars: 1, voices: [line("piano", "1:1")] }], { style: "romantic" }))[0]!.pitchCurve, undefined);
  assert.throws(() => perform(score([{ name: "A", bars: 1 }], { style: "polka" })), /no style is named "polka"/);
});
