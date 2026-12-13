/**
 * The sun the viewer draws follows the time being drawn. The anchor is JPL Horizons (an ephemeris, not our code):
 * the Sun's topocentric azimuth and elevation, airless, fetched 2026-11-07 for the observers and instants below.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { solarPositionForGeoreference } from "@commandagi/3d-core/solar";
import { sunInstant } from "./sunInstant";

const geo = (latDeg: number, lonDeg: number) => ({ datum: "WGS84", frame: "ENU", origin: { latDeg, lonDeg, heightM: 0 } }) as Parameters<typeof solarPositionForGeoreference>[0];
const NOW = Date.UTC(2026, 10, 7, 4, 0, 0);

test("a replay at 2025-06-11 19:10 UTC is lit by that moment's sun, not now's", () => {
  const golden = geo(37.82, -122.49);
  const replay = sunInstant({ replayMs: Date.UTC(2025, 5, 11, 19, 10), documentInstantUtc: null, nowMs: NOW });
  assert.equal(replay.from, "replay");
  const day = solarPositionForGeoreference(golden, replay.at);
  assert.ok(Math.abs(day.elevationDeg - 70.5299) < 0.5, `Horizons 70.530°, ours ${day.elevationDeg}°`);
  assert.ok(Math.abs(day.azimuthDeg - 134.685) < 0.5, `Horizons az 134.685°, ours ${day.azimuthDeg}°`);
  // The same place at the clock (04:00 UTC is 21:00 the evening before there): night. This was the black render.
  const clock = sunInstant({ replayMs: null, documentInstantUtc: null, nowMs: NOW });
  assert.equal(clock.from, "clock");
  const night = solarPositionForGeoreference(golden, clock.at);
  assert.ok(Math.abs(night.elevationDeg - -34.6846) < 0.5, `Horizons -34.685°, ours ${night.elevationDeg}°`);
});

test("a live view at Hong Kong, 2026-11-07 04:00 and 07:00 UTC, matches the ephemeris within 0.5°", () => {
  const hk = geo(22.3, 114.17);
  for (const [hour, elevation] of [[4, 51.3975], [7, 32.6996]] as const) {
    const s = solarPositionForGeoreference(hk, sunInstant({ replayMs: null, documentInstantUtc: null, nowMs: Date.UTC(2026, 10, 7, hour) }).at);
    assert.ok(Math.abs(s.elevationDeg - elevation) < 0.5, `${hour}:00 UTC Horizons ${elevation}°, ours ${s.elevationDeg}°`);
  }
});

test("the order is replay, then the document's instant, then the clock; a bad instant falls through", () => {
  const doc = "2026-06-21T12:00:00Z";
  assert.equal(sunInstant({ replayMs: 5, documentInstantUtc: doc, nowMs: NOW }).from, "replay");
  assert.equal(sunInstant({ replayMs: null, documentInstantUtc: doc, nowMs: NOW }).at.toISOString(), "2026-06-21T12:00:00.000Z");
  assert.equal(sunInstant({ replayMs: null, documentInstantUtc: "not a time", nowMs: NOW }).from, "clock");
});
