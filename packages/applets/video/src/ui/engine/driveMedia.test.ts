/**
 * How the program monitor drives a playing media element (`driveMedia`), at the browser's edge: a fake element that
 * takes 400 ms to seek, as a 1080p file does on a loaded computer. A seek while one is under way starts it again, so
 * the player re-seeked every frame and drew nothing (2026-11-03, Exocortex.vid.tsx black while playing).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { driveMedia } from "./playbackEngine";

/** A media element whose seeks take `seekMs` of the clock the test passes in, and that plays at 1× while not seeking. */
function slowElement(seekMs: number) {
  let at = 0;
  let seekDone = -1;
  let clock = 0;
  const seeks: number[] = [];
  const el = {
    paused: true,
    playbackRate: 1,
    get seeking() {
      return clock < seekDone;
    },
    get readyState() {
      return clock < seekDone ? 1 : 4;
    },
    get currentTime() {
      return at;
    },
    set currentTime(t: number) {
      at = t;
      seekDone = clock + seekMs;
      seeks.push(t);
    },
    play() {
      el.paused = false;
      return Promise.resolve();
    },
    pause() {
      el.paused = true;
    },
  };
  return {
    el: el as unknown as HTMLMediaElement,
    seeks,
    /** Advance the clock by `ms`; a playing element that is not seeking moves on. */
    advance(ms: number) {
      const before = clock;
      clock += ms;
      if (!el.paused) at += Math.max(0, clock - Math.max(before, seekDone)) / 1000;
    },
    now: () => clock,
  };
}

test("a playing element is not sent another seek while one is under way, and the next seek aims ahead by the last one's time", () => {
  const m = slowElement(400);
  const fps = 24;
  // Play from 3 s, one frame every 16 ms, for 4 s of wall time.
  for (let ms = 0; ms <= 4000; ms += 16) {
    driveMedia(m.el, 3 + ms / 1000, { play: true, rate: 1, fps, now: m.now() });
    m.advance(16);
  }
  // The start seek, then at most one correction (the start seek's 400 ms drift), aimed ahead: never one per frame.
  assert.ok(m.seeks.length <= 2, `seeks: ${m.seeks.map((s) => s.toFixed(2)).join(", ")}`);
  if (m.seeks.length === 2) assert.ok(m.seeks[1]! >= 3.4 + 0.39, `the correction aims where the playhead will be when it lands: ${m.seeks[1]}`);
  // And the element plays the frames the playhead shows, within the resync tolerance.
  assert.ok(Math.abs(m.el.currentTime - 7) <= 0.25, `in step at the end: ${m.el.currentTime}`);
});

test("an element parked on its clip's first frame plays from there without a seek", () => {
  const m = slowElement(400);
  // Parked (a clip about to start): a paused seek to its first frame.
  driveMedia(m.el, 0, { play: false, rate: 1, fps: 24, now: m.now() });
  m.advance(500);
  const parked = m.seeks.length;
  driveMedia(m.el, 0.01, { play: true, rate: 1, fps: 24, now: m.now() });
  assert.equal(m.seeks.length, parked, "the cut plays the parked frame");
  assert.equal(m.el.paused, false);
});
