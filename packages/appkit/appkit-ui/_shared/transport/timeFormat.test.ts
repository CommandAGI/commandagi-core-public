import assert from "node:assert/strict";
import { test } from "node:test";

import {
  beatsFormat,
  pagesFormat,
  secondsFormat,
  timecodeFormat,
  type TimeFormat,
} from "./timeFormat";

// ── MUST FAIL CONTROL #2 ─────────────────────────────────────────────────────────────────────────
// A domain's unit formatting must not leak into another's. The whole reason the shared bar takes a
// TimeFormat instead of a `fps?: number` is that the alternative — one component branching on which
// editor mounted it — is exactly how a DAW ends up reading "3.20s" or an NLE reading "bar 4". This
// pins the boundary: for the SAME number on the wire, the four axes must all disagree, and each must
// match only its own shape.
test("a domain's unit formatting cannot leak into another's", () => {
  const formats: Record<string, TimeFormat> = {
    seconds: secondsFormat(),
    timecode: timecodeFormat({ fps: 30 }),
    beats: beatsFormat({ beatsPerBar: 4 }),
    pages: pagesFormat(),
  };

  // Every axis declares a DISTINCT unit id — two formats are never silently interchangeable.
  const units = Object.values(formats).map((f) => f.unit);
  assert.equal(new Set(units).size, units.length);
  for (const [name, f] of Object.entries(formats)) assert.equal(f.unit, name);

  // The same number renders four different ways — none of them the same string.
  const rendered = Object.values(formats).map((f) => f.format(9));
  assert.equal(
    new Set(rendered).size,
    4,
    `expected four distinct readouts, got ${rendered.join(" | ")}`,
  );

  // And each output matches ONLY its own shape. A cross-match here is the leak.
  const shapes: Record<string, RegExp> = {
    seconds: /^\d+\.\d{2}s$/,
    timecode: /^\d{2}:\d{2}:\d{2}:\d{2}$/,
    beats: /^\d{3}:\d{2}:\d{2}$/,
    pages: /^Page \d+$/,
  };
  for (const [name, f] of Object.entries(formats)) {
    for (const [shapeName, shape] of Object.entries(shapes)) {
      const out = f.format(9);
      if (name === shapeName) assert.match(out, shape, `${name} must read as ${shapeName}`);
      else assert.doesNotMatch(out, shape, `${name} leaked ${shapeName} formatting: ${out}`);
    }
  }

  // The STEP sizes are unit-owned too — a beat is not a frame is not a page.
  assert.equal(formats.timecode!.step, 1 / 30);
  assert.equal(formats.beats!.step, 1);
  assert.equal(formats.pages!.step, 1);
  assert.notEqual(formats.seconds!.step, formats.timecode!.step);
});

test("seconds reads as seconds, and its ruler drops the readout's trailing zeros", () => {
  const f = secondsFormat();
  assert.equal(f.format(2.5), "2.50s");
  assert.equal(f.format(-1), "0.00s", "a negative position reads as the start, not as minus");
  assert.equal(f.tick(1), "1s");
  assert.equal(f.tick(0.25), "0.25s");
  assert.equal(secondsFormat({ decimals: 1 }).format(2.55), "2.5s");
  assert.equal(f.quantum, 0, "seconds are continuous — no grid");
});

test("timecode counts frames at the project rate", () => {
  const f = timecodeFormat({ fps: 30 });
  assert.equal(f.format(0), "00:00:00:00");
  assert.equal(f.format(1.5), "00:00:01:15");
  assert.equal(f.format(3661.5), "01:01:01:15");
  assert.equal(f.step, 1 / 30, "one arrow press is one frame");
  assert.equal(f.quantum, 1 / 30);
  // A different project rate is a different axis: the same instant reads differently.
  assert.notEqual(timecodeFormat({ fps: 24 }).format(1.5), f.format(1.5));
  assert.equal(timecodeFormat({ fps: 24 }).format(1.5), "00:00:01:12");
  // Ruler labels stay narrow: no hours you do not have.
  assert.equal(f.tick(0.5), "0.5s");
  assert.equal(f.tick(90), "1:30");
});

test("beats count in bars and beats and never mention seconds", () => {
  const f = beatsFormat({ beatsPerBar: 4 });
  assert.equal(f.format(0), "001:01:01");
  assert.equal(f.format(9), "003:02:01", "beat 9 of 4/4 is bar 3, beat 2");
  assert.equal(f.format(9.5), "003:02:03", "half a beat is tick 3 of 4");
  assert.equal(f.total(32), "8 bars");
  assert.equal(f.total(4), "1 bar", "the singular is not '1 bars'");
  assert.equal(f.coarseStep, 4, "shift-arrow moves a whole bar");
  assert.doesNotMatch(f.format(9), /s$/, "a DAW readout must never carry a seconds suffix");
  // A different time signature re-bars the SAME beat position.
  assert.equal(beatsFormat({ beatsPerBar: 3 }).format(9), "004:01:01");
  assert.equal(f.tick(4), "2", "a bar line labels the bar");
  assert.equal(f.tick(5), "2.2", "an off-bar tick labels bar.beat");
});

test("pages are integral instants — there is no half a page", () => {
  const f = pagesFormat();
  assert.equal(f.format(0), "Page 1", "the axis is 0-based, the reader is not");
  assert.equal(f.format(2), "Page 3");
  assert.equal(f.total(11), "12 pages");
  assert.equal(f.total(0), "1 page");
  assert.equal(f.step, 1);
  assert.equal(f.coarseStep, 1);
  assert.equal(
    f.quantum,
    1,
    "the page axis quantises to whole pages — it cannot express a keyframe",
  );
  assert.equal(pagesFormat({ noun: "Slide" }).format(4), "Slide 5");
  assert.equal(pagesFormat({ noun: "Slide" }).total(4), "5 slides");
});
