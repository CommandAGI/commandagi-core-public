// Tide: the predictions CO-OPS answers become the water's height at an instant. The values below are NOAA's own
// answers (api.tidesandcurrents.noaa.gov, fetched 2026-11-03), not made up; the checks are the interpolation's invariants.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { HKO_TIDE_CREDIT, interpolateTide, loadTidePoints, nearestTideStation, parsePredictions, tideExtremes, tideLevel, tidePredictionsUrl, tideRequestsFor, TIDE_STATIONS } from "./tide.js";
import { waterLevel } from "./water.js";

// Station 9414290, 2017-01-16 (GMT), metres above NAVD88 as CO-OPS answered with datum=NAVD (MLLW = NAVD - 0.018 here).
const SF_NAVD = { predictions: [
  { t: "2017-01-16 00:54", v: "0.562" }, { t: "2017-01-16 01:00", v: "0.516" }, { t: "2017-01-16 01:06", v: "0.472" },
  { t: "2017-01-16 01:12", v: "0.428" }, { t: "2017-01-16 01:18", v: "0.386" }, { t: "2017-01-16 01:24", v: "0.345" },
] };
// Sausalito 9414806 is a subordinate station: highs and lows only, in metres above MLLW (2026-10-15 GMT).
const SAUSALITO_HILO = { predictions: [
  { t: "2026-10-15 03:59", v: "0.034", type: "L" }, { t: "2026-10-15 11:31", v: "1.283", type: "H" },
  { t: "2026-10-15 15:43", v: "1.054", type: "L" }, { t: "2026-10-15 21:34", v: "1.62", type: "H" },
] };

test("a regular series: the values at its samples, and between them a value between the neighbours", () => {
  const pts = parsePredictions(SF_NAVD);
  const t0 = Date.UTC(2017, 0, 16, 1, 0);
  assert.equal(interpolateTide(pts, t0), 0.516);
  const mid = interpolateTide(pts, t0 + 3 * 60_000)!;
  assert.ok(mid < 0.516 && mid > 0.472, `${mid}`);
  assert.ok(Math.abs(mid - 0.494) < 0.002, `${mid} against the neighbours' mean 0.494`);
  assert.equal(interpolateTide(pts, t0 - 3_600_000), null, "outside the series there is no value");
});

test("a subordinate station: the half-cosine between its highs and lows, exact at each and the mean at the middle", () => {
  const pts = parsePredictions(SAUSALITO_HILO);
  assert.equal(interpolateTide(pts, pts[1]!.t), 1.283);
  const mid = interpolateTide(pts, (pts[0]!.t + pts[1]!.t) / 2)!;
  assert.ok(Math.abs(mid - (0.034 + 1.283) / 2) < 1e-9);
  // Monotone between a low and the next high.
  let prev = -Infinity;
  for (let t = pts[0]!.t; t <= pts[1]!.t; t += 600_000) {
    const v = interpolateTide(pts, t)!;
    assert.ok(v >= prev);
    prev = v;
  }
});

test("the level is the prediction on NAVD88: MLLW plus the station's offset, with the provenance named", () => {
  const near = nearestTideStation(37.8467, -122.477)!;
  assert.equal(near.station.id, "9414806", "Sausalito's own station is the nearest to Sausalito");
  const pts = parsePredictions(SAUSALITO_HILO);
  const lvl = tideLevel(near.station, near.distanceM, pts, pts[1]!.t)!;
  assert.ok(Math.abs(lvl.heightM - (1.283 + 0.052)) < 1e-9);
  assert.equal(lvl.provenance.kind, "observed");
  assert.equal(lvl.provenance.licence, "public-domain");
  assert.match(lvl.provenance.method!, /predicted/);
  const viaWater = waterLevel(37.8467, -122.477, { points: pts, instantMs: pts[1]!.t });
  assert.equal(viaWater.heightM, lvl.heightM);
  assert.equal(waterLevel(37.8467, -122.477).heightM, 0.987, "without an instant: the station's mean sea level");
});

test("a request names the station, MLLW, GMT and the interval its kind answers", () => {
  const sf = TIDE_STATIONS.find((s) => s.id === "9414290")!, sa = TIDE_STATIONS.find((s) => s.id === "9414806")!;
  const at = Date.UTC(2017, 0, 16, 1, 3);
  const u = new URL(tidePredictionsUrl(sf, at));
  assert.equal(u.searchParams.get("begin_date"), "20170115");
  assert.equal(u.searchParams.get("end_date"), "20170117");
  assert.equal(u.searchParams.get("interval"), "6");
  assert.equal(u.searchParams.get("datum"), "MLLW");
  assert.equal(new URL(tidePredictionsUrl(sa, at)).searchParams.get("interval"), "hilo");
});

test("an error answer throws with the API's message; extremes are found in a regular series", () => {
  assert.throws(() => parsePredictions({ error: { message: "No Predictions data was found." } }), /No Predictions data/);
  const wave = parsePredictions({ predictions: [0, 1, 2, 1, 0, -1, 0].map((v, i) => ({ t: `2026-10-15 0${i}:00`, v: String(v) })) });
  assert.deepEqual(tideExtremes(wave).map((p) => p.kind), ["H", "L"]);
});

test("past every station in range the surface is the datum's zero, and says so", () => {
  const far = waterLevel(40.7, -74.0);
  assert.equal(far.heightM, 0);
  assert.equal(far.provenance.kind, "synthetic");
});

// Golden: the sources' own answers, captured 2026-11-08, replayed with no network.
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const COOPS_SF = fixture("coops-9414290-predictions-2026-11-07-09-fetched-2026-11-08.json");
const HKO_QUB = fixture("hko-hhot-qub-2026-11-fetched-2026-11-08.json");

test("a captured NOAA answer gives the Golden Gate's tide at the hour, with its source and time", async () => {
  const asked: string[] = [];
  const at = Date.UTC(2026, 10, 8, 12, 0);
  const got = (await loadTidePoints(37.806, -122.466, at, async (url) => (asked.push(url), COOPS_SF)))!;
  assert.equal(got.source.source, "coops");
  assert.equal(got.source.stationId, "9414290");
  const u = new URL(asked[0]!);
  assert.equal(u.searchParams.get("station"), "9414290");
  assert.equal(u.searchParams.get("begin_date"), "20261107");
  assert.equal(u.searchParams.get("end_date"), "20261109");
  const level = waterLevel(37.806, -122.466, { points: got.points, instantMs: at });
  // The answer's 12:00 GMT value, 0.692 m above MLLW, plus the station's MLLW above NAVD88.
  assert.ok(Math.abs(level.heightM - (0.692 + 0.018)) < 1e-9, `${level.heightM}`);
  assert.equal(level.provenance.attribution, "Tides: NOAA CO-OPS");
  assert.equal(level.provenance.date, "2026-11-08T12:00:00.000Z");
  assert.match(level.provenance.source, /9414290/);
});

test("a captured Hong Kong Observatory month gives Victoria Harbour's tide against mean sea level", async () => {
  const asked: string[] = [];
  // 01:00 Hong Kong Time on 8 November is 17:00 UTC on the 7th: the Observatory's first value of that row, 1.16 m above Chart Datum.
  const at = Date.UTC(2026, 10, 7, 17, 0);
  const got = (await loadTidePoints(22.2855, 114.1577, at, async (url) => (asked.push(url), HKO_QUB)))!;
  assert.equal(got.source.source, "hko");
  assert.equal(asked.length, 1, "one month covers the day before to the day after");
  assert.match(asked[0]!, /dataType=HHOT/);
  assert.match(asked[0]!, /station=QUB/);
  const level = waterLevel(22.2855, 114.1577, { points: got.points, instantMs: at });
  assert.ok(Math.abs(level.heightM - (1.16 - 1.45)) < 1e-9, `${level.heightM}`);
  assert.equal(level.provenance.attribution, HKO_TIDE_CREDIT);
  assert.match(level.provenance.method!, /predicted/);
  // Half an hour on, between the Observatory's 1.16 and 0.98: between them.
  const half = waterLevel(22.2855, 114.1577, { points: got.points, instantMs: at + 1_800_000 }).heightM + 1.45;
  assert.ok(half < 1.16 && half > 0.98, `${half}`);
  // Without predictions the harbour shows mean sea level, labelled so; a month's end asks two months.
  const msl = waterLevel(22.2855, 114.1577);
  assert.equal(msl.heightM, 0);
  assert.match(msl.provenance.method!, /mean sea level/);
  assert.equal(tideRequestsFor(22.2855, 114.1577, Date.UTC(2026, 10, 30, 20, 0))!.requests.length, 2);
});

test("a place with no station draws no tide: nothing is asked and nothing is invented", async () => {
  let asks = 0;
  assert.equal(await loadTidePoints(40.7, -74.0, Date.UTC(2026, 10, 8), async () => (asks++, {})), null);
  assert.equal(asks, 0);
  await assert.rejects(loadTidePoints(37.806, -122.466, Date.UTC(2026, 10, 8), async () => ({ error: { message: "down" } })), /down/);
});
