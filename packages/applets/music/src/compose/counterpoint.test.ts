// The counterpoint checker finds each planted fault by its rule code and passes a first-species example of Fux. The
// writer's lines, in every species, pass the checker and come from the seed.
//
// Run:  cd packages/applets/music && node --import tsx --test src/compose/counterpoint.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { type LineNote, type RuleCode, checkCounterpoint, writeCounterpoint } from "./counterpoint";
import { parseKey } from "./theory";

const WHOLE = 4;
const line = (pitches: number[], dur = WHOLE): LineNote[] => pitches.map((pitch, i) => ({ start: i * dur, dur, pitch }));
const onBar = (beat: number) => beat % WHOLE === 0;
const rules = (upper: LineNote[], lower: LineNote[]) => checkCounterpoint([{ name: "upper", notes: upper }, { name: "lower", notes: lower }], onBar).map((f) => f.rule);
const finds = (rule: RuleCode, upper: LineNote[], lower: LineNote[]) => assert.ok(rules(upper, lower).includes(rule), `${rule} not found in [${rules(upper, lower).join(", ")}]`);

// Fux, Gradus ad Parnassum, first species: the cantus firmus in the Dorian mode with the counterpoint above it.
const CANTUS = line([62, 65, 64, 62, 67, 65, 69, 67, 65, 64, 62]);
const FUX_ABOVE = line([69, 69, 67, 69, 71, 72, 72, 71, 74, 73, 74]);

test("Fux's first-species counterpoint above the Dorian cantus has no fault", () => {
  assert.deepEqual(checkCounterpoint([{ name: "counterpoint", notes: FUX_ABOVE }, { name: "cantus", notes: CANTUS }], onBar), []);
});

test("each planted fault is found by its code", () => {
  finds("parallel-fifths", line([67, 69]), line([60, 62]));
  finds("parallel-octaves", line([72, 74]), line([60, 62]));
  finds("hidden-fifths", line([64, 72]), line([60, 65]));
  finds("hidden-octaves", line([67, 74]), line([60, 62]));
  finds("voice-crossing", line([72, 59, 72]), line([60, 60, 60]));
  finds("voice-overlap", line([67, 72]), line([60, 69]));
  finds("dissonance-unprepared", line([64, 62]), line([60, 60]));
  finds("simultaneous-leaps", line([64, 72]), line([60, 69]));
  // A suspension (the C is held over the bar line against D) that leaps up and does not fall by step.
  const suspended: LineNote[] = [{ start: 0, dur: 2, pitch: 76 }, { start: 2, dur: 4, pitch: 72 }, { start: 6, dur: 2, pitch: 77 }];
  finds("dissonance-unresolved", suspended, line([60, 62]));
  // The same suspension falling to B is the 7–6 suspension, and has no fault.
  const resolved: LineNote[] = [{ start: 0, dur: 2, pitch: 76 }, { start: 2, dur: 4, pitch: 72 }, { start: 6, dur: 2, pitch: 71 }];
  assert.deepEqual(rules(resolved, line([60, 62])), []);
  // A passing note on a weak beat has no fault; the same dissonance reached by leap has.
  assert.deepEqual(rules(line([64, 62, 60, 64], 2), line([60, 57])), []);
  finds("dissonance-unprepared", line([67, 62, 60, 64], 2), line([60, 57]));
});

test("faults of one line: an unrecovered leap, a tritone leapt or outlined, a note out of range", () => {
  const one = (pitches: number[], range?: [number, number]) => checkCounterpoint([{ name: "line", notes: line(pitches), range }], onBar).map((f) => f.rule);
  assert.deepEqual(one([60, 69, 71, 72]), ["leap-unrecovered"]);
  assert.deepEqual(one([60, 69, 67, 65]), []);
  assert.deepEqual(one([65, 71]), ["tritone-outline"]);
  assert.deepEqual(one([65, 67, 69, 71, 69]), ["tritone-outline"]);
  assert.deepEqual(one([60, 62, 64], [61, 72]), ["range"]);
});

test("the writer's line in each species passes the checker, above and below, and comes from the seed", () => {
  const key = parseKey("D dorian");
  for (const species of [1, 2, 3, 4, 5] as const) {
    for (const above of [true, false]) {
      const range: [number, number] = above ? [62, 81] : [43, 62];
      const written = writeCounterpoint(CANTUS, { key, species, above, range, seed: 7 });
      const voices = above ? [{ name: "new", notes: written, range }, { name: "cantus", notes: CANTUS }] : [{ name: "cantus", notes: CANTUS }, { name: "new", notes: written, range }];
      const found = checkCounterpoint(voices, onBar);
      assert.deepEqual(found, [], `species ${species} ${above ? "above" : "below"}: ${written.map((n) => n.pitch).join(" ")}`);
      assert.equal(written[0]!.start, 0);
      assert.equal(written.reduce((sum, n) => sum + n.dur, 0), CANTUS.length * WHOLE);
      assert.deepEqual(writeCounterpoint(CANTUS, { key, species, above, range, seed: 7 }), written);
      if (species === 1) assert.equal(written.length, 11);
      if (species === 2) assert.equal(written.length, 21);
      if (species === 3) assert.equal(written.length, 41);
      if (species === 4) assert.ok(written.some((n) => n.dur === WHOLE && n.start % WHOLE === 2), "fourth species ties notes over the bar line");
    }
  }
  const a = writeCounterpoint(CANTUS, { key, species: 3, range: [62, 81], seed: 1 });
  const b = writeCounterpoint(CANTUS, { key, species: 3, range: [62, 81], seed: 2 });
  assert.notDeepEqual(a, b);
});
