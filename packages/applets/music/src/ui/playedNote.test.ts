// A note played in from a MIDI keyboard is HEARD at the velocity it was played, not at one fixed velocity, for as
// long as its key is held, and the take it writes holds that same velocity (docs/creative-apps.md § music). The
// sound itself is the engine's (engine/KernelEngine.test.ts hears a held key at two velocities); this holds the rule
// that joins the ear and the take.
// Run: cd packages/applets/music && node --import tsx --test src/ui/playedNote.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { playNote, type HeldNote } from "./playedNote";

function deps({ playhead = 4, taking = true }: { playhead?: number; taking?: boolean } = {}) {
  const clock = { beat: playhead };
  const heard: { pitch: number; velocity: number }[] = [];
  const released: number[] = [];
  const written: { pitch: number; from: number; to: number; velocity: number }[] = [];
  return {
    clock,
    heard,
    released,
    written,
    dep: {
      audition: (pitch: number, velocity: number) => {
        heard.push({ pitch, velocity });
        return () => released.push(pitch);
      },
      record: (pitch: number, from: number, to: number, velocity: number) => written.push({ pitch, from, to, velocity }),
      playhead: () => clock.beat,
      taking: () => taking,
      held: new Map<number, HeldNote>(),
    },
  };
}

test("a played note is heard at the velocity it was played", () => {
  const { heard, dep } = deps();
  playNote(dep, { pitch: 60, velocity: 0.2, on: true });
  playNote(dep, { pitch: 64, velocity: 1, on: true });
  assert.deepEqual(heard, [
    { pitch: 60, velocity: 0.2 },
    { pitch: 64, velocity: 1 },
  ]);
});

test("a note sounds until its key is let go: the note-off lets that note go and no other", () => {
  const { released, dep } = deps({ taking: false });
  playNote(dep, { pitch: 60, velocity: 0.5, on: true });
  playNote(dep, { pitch: 64, velocity: 0.5, on: true });
  assert.deepEqual(released, [], "both are held");
  playNote(dep, { pitch: 60, velocity: 0, on: false });
  assert.deepEqual(released, [60]);
  // A key that comes down again with no note-off between lets its first sound go.
  playNote(dep, { pitch: 64, velocity: 0.7, on: true });
  assert.deepEqual(released, [60, 64]);
  playNote(dep, { pitch: 64, velocity: 0, on: false });
  assert.deepEqual(released, [60, 64, 64]);
});

test("the take holds the velocity it was played at, over the beats it was held", () => {
  const { clock, written, dep } = deps({ playhead: 4 });
  playNote(dep, { pitch: 60, velocity: 0.35, on: true });
  clock.beat = 6.5;
  playNote(dep, { pitch: 60, velocity: 0.35, on: false });
  assert.deepEqual(written, [{ pitch: 60, from: 4, to: 6.5, velocity: 0.35 }]);
});

test("no take is written when Record is off, and a note-off that was never held writes nothing", () => {
  const off = deps({ taking: false });
  playNote(off.dep, { pitch: 60, velocity: 0.8, on: true });
  playNote(off.dep, { pitch: 60, velocity: 0.8, on: false });
  assert.deepEqual(off.written, []);
  const stray = deps();
  playNote(stray.dep, { pitch: 67, velocity: 0, on: false });
  assert.deepEqual(stray.written, []);
  assert.deepEqual(stray.released, []);
});
