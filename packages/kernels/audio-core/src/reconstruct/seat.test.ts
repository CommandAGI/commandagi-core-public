// The room and a part's place are read from the part's own sound (seat.ts): a part played broad and far in a room,
// and the same part played narrow and near, are each seated where they were played.
import assert from "node:assert/strict";
import { test } from "node:test";
import { preset } from "../instruments/index";
import "../effects/index";
import type { NoteEvent, Part, Pcm, Performance, Placement } from "../performance";
import { render } from "../render";
import { seat, widthDistance, widthOf } from "./seat";

const SR = 44100;
const notes: NoteEvent[] = [60, 64, 67, 72, 67, 64, 60, 55, 60, 64, 67, 72].map((pitch, i) => ({ t: 0.2 + i * 0.5, dur: 0.3, pitch, vel: 0.5 + 0.04 * (i % 5) }));
const part: Part = { id: "keys", instrument: { ...preset("grandPiano"), spread: 0 }, notes };
const room = { size: [7, 9, 3.5] as const, rt60: { low: 0.8, mid: 0.7, high: 0.45 } };
const played = (place: Placement | undefined): Pcm => {
  const performance: Performance = { duration: 7, seed: 1, parts: [{ ...part, ...(place ? { place } : {}) }], ...(place ? { room } : {}) };
  const out = render(performance, { sampleRate: SR, to: 7 });
  return { sampleRate: SR, channels: [out.channels[0]!, out.channels[1]!] };
};

test("a part's width and distance are read from its own sound", () => {
  const far = played({ azimuth: 0, distance: 5.6, width: 120 });
  const near = played({ azimuth: 0, distance: 0.7 });
  const performance: Performance = { duration: 7, seed: 1, parts: [part] };
  const seatFar = seat(performance, [{ part, own: far }], far, undefined).space;
  const seatNear = seat(performance, [{ part, own: near }], near, undefined).space;
  assert.ok(seatFar && seatNear, "a room is read in both");
  const a = seatFar.seats.keys!, b = seatNear.seats.keys!;
  assert.ok((a.place.width ?? 0) >= 90 && a.place.distance >= 2.8, JSON.stringify(a));
  assert.ok((b.place.width ?? 0) <= 40 && b.place.distance <= 1, JSON.stringify(b));
  // The seated part is as broad as its own sound, to half an octave of the side's share.
  assert.ok(a.read.width < 0.5 && b.read.width < 0.5, JSON.stringify([a.read, b.read]));
  // With no room at all, both are far from their own sounds.
  assert.ok(seatFar.tried[0]!.parts > 2 && seatNear.tried[0]!.parts > 2, JSON.stringify([seatFar.tried, seatNear.tried]));
});

test("a longer room must gain more on the song, and a hall is kept only where the recording's tail shows it", () => {
  const near = played({ azimuth: 0, distance: 0.7 });
  const performance: Performance = { duration: 7, seed: 1, parts: [part] };
  // The caller's judge, by the room's decay time: no room 1, the booths 0.95, the room of 0.6 s as given, the halls 0.5.
  const judged = (room: number, measured?: { low: number; mid: number; high: number }) =>
    seat(performance, [{ part, own: near }], near, undefined, (space) => (space ? ({ 0.3: 0.95, 0.6: room, 1.1: 0.5, 1.9: 0.5, 1.4: 0.6 }[space.room.rt60.mid] ?? 1) : 1), measured);
  // 0.1 for each octave of decay over 0.3 s: the room of 0.6 s must be nearer than the booth by 0.1.
  const little = judged(0.9), much = judged(0.8);
  assert.equal(little.space?.room.rt60.mid, 0.3);
  assert.equal(much.space?.room.rt60.mid, 0.6);
  // The halls are far nearer by this judge, and are not kept: the recording shows no decay time. What was tried
  // says so, and says the judge's own figure for the room of 0.6 s, without the margin.
  assert.deepEqual(little.tried.filter((t) => t.refused).map((t) => t.rt60), [1.1, 1.9]);
  assert.equal(little.tried.find((t) => t.rt60 === 0.6)?.song, 0.9);
  // A decay time measured in the recording's own tail is a room to keep, and pays no margin.
  assert.equal(judged(0.9, { low: 1.7, mid: 1.4, high: 0.9 }).space?.room.rt60.mid, 1.4);
});

test("a sound of one channel has no width, and two alike channels are narrow", () => {
  const mono = played(undefined);
  assert.equal(widthOf({ sampleRate: SR, channels: [mono.channels[0]!] }).ratio, 0);
  assert.ok(widthOf(mono).ratio < 0.02, String(widthOf(mono).ratio));
  const broad = played({ azimuth: 0, distance: 2.8, width: 120 });
  assert.ok(widthOf(broad).ratio > 0.3, String(widthOf(broad).ratio));
  assert.ok(widthDistance(widthOf(broad), widthOf(mono)) > 2);
  assert.equal(widthDistance(widthOf(broad), widthOf(broad)), 0);
});
