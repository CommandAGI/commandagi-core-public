/**
 * Adapter tests, over REAL captured payloads (`./fixtures/`), with no network.
 *
 * The bar these are written to (`docs/operations/ENGINEERING_LESSONS.md`): *a test written from current
 * output locks the bug in*. So the assertions are against things that are not this code — the
 * provider's own published field semantics (`rc` is a radius of containment in metres; `acq_time` is
 * `HHMM` with the leading zero dropped), `geo-core`'s own validator (`parseGeoObservation`), and the
 * licence text quoted in `GEO_PARITY.md` §3.
 *
 * Every load-bearing claim carries a MUST-FAIL CONTROL — an input that would pass if the mechanism
 * were absent, asserted to behave differently. The one the brief names explicitly is
 * `stale ≠ absent`, and it is in `snapshot.test.ts` where the whole surface can be checked; the
 * per-adapter ones are marked `control:` in their names.
 */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { assessSource, freshnessOf, parseGeoObservation, sourceReportIsCoherent } from "@commandagi/geo-core";
import {
  ADSB_POSITION_TTL_MS,
  ADSB_UNKNOWN_CONTAINMENT_M,
  USGS_FEED_WINDOW_MS,
  adapterFor,
  normalizeAdsbLolAircraft,
  normalizeCelestrakTle,
  normalizeFirmsFires,
  normalizeMarineCadastreAis,
  normalizeNoaaMetarWeather,
  normalizeUsgsEarthquakes,
} from "./adapters.js";
import {
  METAR_STATION_UNCERTAINTY_FLOOR_M,
  USGS_EPICENTRE_UNCERTAINTY_FLOOR_M,
  WEATHER_ANCHORS,
  weatherPointsFor,
  WORLDVIEW_SOURCES,
  fetchableSources,
  worldviewSource,
} from "./sources.js";
import { platformReaderFor } from "./economy.js";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

const CTX = { receivedAt: 1_788_130_400_000, rawDigest: "sha256:test-fixture" };

// ─── USGS ────────────────────────────────────────────────────────────────────

test("usgs: the fixture normalizes, and every observation satisfies geo-core's own parser", () => {
  const out = normalizeUsgsEarthquakes(fixture("usgs-all-hour.json"), CTX);
  assert.equal(out.observations.length, 3);
  // Cross-checked against the substrate's validator rather than against this adapter's own idea of a
  // valid record: `parseGeoObservation` is what a consumer reading these frames off a `.jsonl` tail
  // will run, and it requires the licence, the digest and the normalization version.
  for (const o of out.observations) parseGeoObservation(o);
});

test("usgs: generatedAt is the FEED's stamp, not the newest event", () => {
  const raw = fixture("usgs-all-hour.json") as { metadata: { generated: number }; features: { properties: { time: number } }[] };
  const out = normalizeUsgsEarthquakes(raw, CTX);
  assert.equal(out.generatedAt, raw.metadata.generated);
  const newestEvent = Math.max(...raw.features.map((f) => f.properties.time));
  // They differ, which is the point: a poller recording the newest EVENT as `lastObservedAt` grades a
  // healthy reader over a quiet hour as stale. `sourceHealth`'s docstring is the argument.
  assert.notEqual(out.generatedAt, newestEvent);
  assert.ok(out.generatedAt! > newestEvent);
});

test("usgs: an event expires when it leaves the one-hour feed, not on the source TTL", () => {
  const out = normalizeUsgsEarthquakes(fixture("usgs-all-hour.json"), CTX);
  const o = out.observations[0]!;
  assert.equal(o.expiresAt, o.occurredAt + USGS_FEED_WINDOW_MS);
  const src = worldviewSource("usgs-earthquakes")!.source;
  // The observation's own expiry WINS over the source default (geo-core/source.ts), and the two
  // disagree here on purpose: the source TTL is 10 minutes and a 40-minute-old quake is still in the
  // feed and still worth drawing.
  assert.equal(src.defaultTtlMs, 10 * 60_000);
  const fortyMinLater = o.occurredAt + 40 * 60_000;
  assert.equal(freshnessOf(o, fortyMinLater, src.defaultTtlMs), "fresh");
  assert.equal(freshnessOf(o, o.occurredAt + 61 * 60_000, src.defaultTtlMs), "stale");
});

test("control: the USGS epicentre uncertainty is the DECLARED floor, because the feed publishes none", () => {
  const raw = fixture("usgs-all-hour.json") as { features: { properties: Record<string, unknown> }[] };
  // The premise first — if USGS ever adds `horizontalError` to the summary feed this test fails and
  // the adapter should start reading it instead of standing on a constant.
  for (const f of raw.features) {
    assert.equal(f.properties.horizontalError, undefined, "summary feed gained a horizontalError — read it");
  }
  const out = normalizeUsgsEarthquakes(raw, CTX);
  for (const o of out.observations) {
    assert.equal(o.position!.uncertainty.horizontalM, USGS_EPICENTRE_UNCERTAINTY_FLOOR_M);
  }
});

test("usgs: a feature with no geometry is DROPPED WITH A WARNING, never silently", () => {
  const out = normalizeUsgsEarthquakes(
    { metadata: { generated: 1 }, features: [{ id: "broken", properties: { time: 1 } }] },
    CTX,
  );
  assert.equal(out.observations.length, 0);
  assert.equal(out.warnings.length, 1);
  assert.match(out.warnings[0]!, /broken/);
});

// ─── NASA FIRMS ──────────────────────────────────────────────────────────────

// Column list per the FIRMS VIIRS S-NPP NRT area-CSV product. `acq_time` is HHMM with the leading
// zero DROPPED, which is the single most common way this feed is mis-parsed.
const FIRMS_CSV =
  "latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_ti5,frp,daynight\n" +
  "-9.12345,-56.7,330.1,0.42,0.38,2026-08-30,45,N,VIIRS,n,2.0NRT,290.2,3.4,N\n" +
  "34.5,-118.25,360.9,0.55,0.5,2026-08-30,2115,N,VIIRS,h,2.0NRT,300.1,42.7,N\n";

test("control: FIRMS acq_time 45 is 00:45 UTC, not 45:00 and not 04:50", () => {
  const out = normalizeFirmsFires(FIRMS_CSV, CTX);
  assert.equal(out.observations.length, 2);
  const first = new Date(out.observations[0]!.occurredAt);
  assert.equal(first.getUTCHours(), 0);
  assert.equal(first.getUTCMinutes(), 45);
  // The must-fail half: a parser that read the field as hours would land at 45:00, which `Date.parse`
  // rolls forward almost two days. Assert the distance explicitly so the control cannot rot into a
  // restatement of the line above.
  const naive = Date.parse("2026-08-30T45:00:00Z");
  assert.ok(Number.isNaN(naive) || naive !== out.observations[0]!.occurredAt);
  const second = new Date(out.observations[1]!.occurredAt);
  assert.equal(second.getUTCHours(), 21);
  assert.equal(second.getUTCMinutes(), 15);
});

test("firms: the pixel footprint IS the uncertainty, taken from the scan column", () => {
  const out = normalizeFirmsFires(FIRMS_CSV, CTX);
  // scan = 0.42 km along-scan → half of it, in metres.
  assert.equal(out.observations[0]!.position!.uncertainty.horizontalM, 210);
  assert.equal(out.observations[1]!.position!.uncertainty.horizontalM, 275);
});

test("firms: confidence is carried VERBATIM as the source spells it", () => {
  const out = normalizeFirmsFires(FIRMS_CSV, CTX);
  assert.equal(out.observations[0]!.attributes!.confidence!.value, "n");
  assert.equal(out.observations[1]!.attributes!.confidence!.value, "h");
});

test("firms: a header without the four required columns THROWS rather than emitting nothing", () => {
  // Emitting zero observations would read downstream as "no fires", which is the exact conflation the
  // whole availability model exists to prevent.
  assert.throws(() => normalizeFirmsFires("a,b,c\n1,2,3\n", CTX), /latitude\/longitude\/acq_date\/acq_time/);
});

// ─── adsb.lol ────────────────────────────────────────────────────────────────

test("adsb: the fixture normalizes and satisfies geo-core's parser", () => {
  const out = normalizeAdsbLolAircraft(fixture("adsblol-point.json"), CTX);
  assert.ok(out.observations.length >= 1);
  for (const o of out.observations) parseGeoObservation(o);
});

test("adsb: rc is the aircraft's own radius of containment, in metres, and goes in unchanged", () => {
  const raw = fixture("adsblol-point.json") as { ac: { hex: string; rc?: number }[] };
  const withRc = raw.ac.find((a) => typeof a.rc === "number");
  assert.ok(withRc, "fixture must contain at least one aircraft broadcasting rc");
  const out = normalizeAdsbLolAircraft(raw, CTX);
  const o = out.observations.find((x) => x.provenance.externalId === withRc!.hex)!;
  assert.equal(o.position!.uncertainty.horizontalM, withRc!.rc);
  // The control: this is the ONE layer whose uncertainty is a measurement, so it must not equal the
  // declared fallback that the other cases use.
  assert.notEqual(o.position!.uncertainty.horizontalM, ADSB_UNKNOWN_CONTAINMENT_M);
});

test("control: an aircraft with no rc gets the fallback AND a warning — the guess is never silent", () => {
  const out = normalizeAdsbLolAircraft(
    { now: 1_788_130_400_000, ac: [{ hex: "abc123", lat: 1, lon: 2, seen_pos: 0 }] },
    CTX,
  );
  assert.equal(out.observations[0]!.position!.uncertainty.horizontalM, ADSB_UNKNOWN_CONTAINMENT_M);
  assert.ok(out.warnings.some((w) => w.includes("abc123") && /containment/.test(w)));
});

test("control: seen_pos backdates the fix — the fetch time is NOT the fix time", () => {
  const now = 1_788_130_400_000;
  const out = normalizeAdsbLolAircraft(
    { now, ac: [{ hex: "aa", lat: 1, lon: 2, rc: 186, seen_pos: 90 }] },
    CTX,
  );
  const o = out.observations[0]!;
  assert.equal(o.occurredAt, now - 90_000);
  assert.notEqual(o.occurredAt, now);
  assert.equal(o.expiresAt, o.occurredAt + ADSB_POSITION_TTL_MS);
  // …and the consequence the backdating exists for: with a 2-minute TTL this fix is already within
  // 30 s of stale, where reporting the fetch time would have called it brand new.
  assert.equal(freshnessOf(o, now, worldviewSource("adsblol-aircraft")!.source.defaultTtlMs), "fresh");
  assert.equal(freshnessOf(o, now + 31_000, worldviewSource("adsblol-aircraft")!.source.defaultTtlMs), "stale");
});

test("adsb: alt_baro 'ground' becomes onGround and never a height on the position", () => {
  const out = normalizeAdsbLolAircraft(
    { now: 1, ac: [{ hex: "aa", lat: 1, lon: 2, rc: 100, alt_baro: "ground" }] },
    CTX,
  );
  const o = out.observations[0]!;
  assert.equal(o.attributes!.onGround!.value, true);
  assert.equal(o.attributes!.pressureAltitudeFt, undefined);
  // A pressure altitude is not an ellipsoidal height; mixing the two vertical frames is the same
  // defect as `GEO_PARITY.md` §1.2 one level down, so the position carries no height at all.
  assert.deepEqual(Object.keys(o.position!.point).sort(), ["lat", "lon"]);
});

test("adsb: an aircraft heard with no position is reported, not silently absent", () => {
  const out = normalizeAdsbLolAircraft({ now: 1, ac: [{ hex: "nopos" }] }, CTX);
  assert.equal(out.observations.length, 0);
  assert.ok(out.warnings.some((w) => w.includes("nopos")));
});

// ─── NOAA METAR ──────────────────────────────────────────────────────────────
//
// The fixture is aviationweather.gov's answer of 2026-11-13 23:25 UTC for the 34 anchors' stations and
// Gnoss Field (KDVO), byte for byte. The expected values are read off each report's own `rawOb` text,
// not off this adapter's output.

const METAR = "noaa-metar-2026-11-13.json";
const reportOf = (icao: string) =>
  (fixture(METAR) as { icaoId: string; rawOb: string }[]).find((m) => m.icaoId === icao)!;

test("metar: every anchor's station answered, and every observation satisfies geo-core's own parser", () => {
  const out = normalizeNoaaMetarWeather(fixture(METAR), CTX);
  assert.deepEqual(out.warnings, []);
  assert.equal(out.observations.length, WEATHER_ANCHORS.length);
  for (const o of out.observations) parseGeoObservation(o);
});

test("metar: the values are the report's, in SI units, measured ones observed and derived ones estimated", () => {
  const out = normalizeNoaaMetarWeather(fixture(METAR), CTX);
  const sf = out.observations.find((o) => o.provenance.externalId === "san-francisco")!;
  // METAR KSFO 132256Z 28016KT 10SM FEW017 FEW045 SCT100 SCT150 16/11 A2961 RMK AO2 SLP026 T01560106
  assert.match(reportOf("KSFO").rawOb, /28016KT .* A2961 .* SLP026 T01560106/);
  const a = sf.attributes!;
  assert.deepEqual(a.temperatureC, { value: 15.6, unit: "°C", grade: "observed" });
  assert.deepEqual(a.windDirectionDeg, { value: 280, unit: "deg from", grade: "observed" });
  // 16 knots is 8.23 m/s (1 kt = 1852 m an hour).
  assert.deepEqual(a.windSpeedMs, { value: 8.2, unit: "m/s", grade: "observed" });
  // SLP026 is 1002.6 hPa; A2961 is 29.61 inHg, 1002.7 hPa (the upstream gives 1002.8).
  assert.equal(a.seaLevelPressureHpa!.value, 1002.6);
  assert.ok(Math.abs((a.altimeterHpa!.value as number) - 29.61 * 33.8639) < 0.2);
  // Scattered is 4 eighths: the most-covered layer of four.
  assert.deepEqual(a.cloudCoverPercent, { value: 50, unit: "%", grade: "estimated" });
  assert.equal(a.relativeHumidityPercent!.grade, "estimated");
  assert.equal(sf.grade, "observed");
  // The position is THE STATION, and the anchor's distance to it (about 18 km) is the uncertainty.
  assert.deepEqual(sf.position!.point, { lat: 37.6196, lon: -122.3656 });
  const d = sf.position!.uncertainty.horizontalM;
  assert.ok(d > 17_000 && d < 19_000, `San Francisco to SFO: ${d} m`);
});

test("control: a variable wind has a speed and NO direction, never a north wind", () => {
  // METAR DNMM 132300Z VRB02KT …
  assert.match(reportOf("DNMM").rawOb, / VRB02KT /);
  const lagos = normalizeNoaaMetarWeather(fixture(METAR), CTX).observations.find((o) => o.provenance.externalId === "lagos")!;
  assert.equal(lagos.attributes!.windDirectionDeg, undefined);
  assert.equal(lagos.attributes!.windSpeedMs!.value, 1);
});

test("metar: a clear sky is 0 % cover, and present weather is the report's letters", () => {
  const out = normalizeNoaaMetarWeather(fixture(METAR), CTX);
  const at = (id: string) => out.observations.find((o) => o.provenance.externalId === id)!.attributes!;
  // METAR EGLL 132250Z COR AUTO 28001KT 9999 NCD 00/M01 Q1020 NOSIG
  assert.equal(at("london").cloudCoverPercent!.value, 0);
  assert.equal(at("london").presentWeather, undefined);
  // METAR BIRK 132300Z 35020G31KT 8000 -SN BKN008 00/M01 Q1000
  assert.equal(at("reykjavik").presentWeather!.value, "-SN");
  assert.equal(at("reykjavik").cloudCoverPercent!.value, 87.5);
  assert.equal(at("reykjavik").windGustMs!.value, 15.9);
  assert.equal(at("reykjavik").wmoWeatherCode, undefined, "a METAR carries no WMO weather code");
});

test("control: a station that did not answer is named, and its anchor is NOT served from another station", () => {
  const body = (fixture(METAR) as { icaoId: string }[]).filter((m) => m.icaoId !== "EGLL");
  const out = normalizeNoaaMetarWeather(body, CTX);
  assert.equal(out.observations.length, WEATHER_ANCHORS.length - 1);
  assert.equal(out.observations.some((o) => o.provenance.externalId === "london"), false);
  assert.ok(out.warnings.some((w) => w.includes("london") && w.includes("EGLL")));
});

test("metar: the reports are matched by station id, not by their order in the answer", () => {
  const out = normalizeNoaaMetarWeather([...(fixture(METAR) as unknown[])].reverse(), CTX);
  const sf = out.observations.find((o) => o.provenance.externalId === "san-francisco")!;
  assert.equal(sf.attributes!.station!.value, "KSFO");
  assert.equal(sf.attributes!.temperatureC!.value, 15.6);
});

test("metar: the station-to-anchor floor applies when a station stands on its anchor", () => {
  const ksfo = reportOf("KSFO") as unknown as Record<string, unknown>;
  const on = { id: "sfo", name: "SFO", at: { lat: 37.6196, lon: -122.3656 }, station: "KSFO" };
  const out = normalizeNoaaMetarWeather([ksfo], { ...CTX, points: [on] });
  assert.equal(out.observations[0]!.position!.uncertainty.horizontalM, METAR_STATION_UNCERTAINTY_FLOOR_M);
});

// ─── the registry's refusals ─────────────────────────────────────────────────

test("control: every blocked source has NO url builder and NO adapter — the refusal is structural", () => {
  const refused = WORLDVIEW_SOURCES.filter((e) => e.readiness.clearance.state !== "cleared");
  // Assert the premise before the invariant, so a registry that quietly cleared everything cannot
  // make this test pass by having nothing to check.
  assert.equal(refused.length, 4, "expected four refused providers (AISStream, OpenSky, TomTom, cables)");
  for (const e of refused) {
    assert.equal(
      e.feed.kind === "http"
        ? e.feed.url({ center: { lat: 0, lon: 0 }, radiusKm: 100, key: "pretend-we-have-one" })
        : null,
      null,
      `${e.source.id} produced a URL despite an uncleared licence`,
    );
    assert.equal(adapterFor(e.source.id), undefined, `${e.source.id} has a normalizer it must not have`);
    assert.ok(!fetchableSources().some((f) => f.source.id === e.source.id));
  }
});

test("control: every cleared HTTP source DOES produce a url — the refusal is not vacuous", () => {
  const cleared = fetchableSources();
  const http = cleared.filter((e) => e.feed.kind === "http");
  // Assert the premise, so a registry that turned every source into a platform reader could not make
  // this pass by having nothing to check.
  assert.equal(http.length, 5, "expected five cleared HTTP providers (USGS, FIRMS, adsb.lol, NOAA METAR, CelesTrak)");
  for (const e of http) {
    const url = e.feed.kind === "http" ? e.feed.url({ center: { lat: 51.5, lon: -0.12 }, radiusKm: 250, key: "KEY" }) : null;
    assert.ok(url && url.startsWith("https://"), `${e.source.id} produced no URL`);
  }
  // And every cleared PLATFORM source names a reader that actually resolves — the same non-vacuity
  // check one layer over, because an unresolved reader would read downstream as an empty layer.
  const platform = cleared.filter((e) => e.feed.kind === "platform");
  assert.equal(
    platform.length,
    7,
    "expected seven cleared platform readers (activity, demand, fleet, compute, supply, suppliers, fulfilment)",
  );
  for (const e of platform) {
    assert.ok(e.feed.kind === "platform" && platformReaderFor(e.feed.readerId), `${e.source.id} names no resolvable reader`);
  }
});

test("control: NASA FIRMS builds no url without a key, and grades key-required rather than empty", () => {
  const firms = worldviewSource("nasa-firms-fires")!;
  const firmsUrl = firms.feed.kind === "http" ? firms.feed.url : () => null;
  assert.equal(firmsUrl({ center: { lat: 0, lon: 0 }, radiusKm: 100 }), null);
  assert.ok(firmsUrl({ center: { lat: 0, lon: 0 }, radiusKm: 100, key: "k" })!.includes("/k/"));

  const report = assessSource(
    firms.source,
    firms.readiness,
    { credentialPresent: false, lastObservedAt: 1_788_130_000_000 },
    1_788_130_001_000,
  );
  assert.equal(report.availability, "key-required");
  assert.equal(report.mayServe, false);
  assert.match(report.mustDisplay, /FIRMS_MAP_KEY/);
  assert.ok(sourceReportIsCoherent(report));
});

test("control: a licence outranks a healthy reader — TeleGeography blocks even with fresh data", () => {
  const cables = worldviewSource("telegeography-cables")!;
  const now = 1_788_130_000_000;
  const report = assessSource(cables.source, cables.readiness, { lastObservedAt: now - 1000 }, now);
  assert.equal(report.availability, "licence-blocked");
  assert.equal(report.mayServe, false);
  assert.equal(report.mayClaimLive, false);
  // The interesting half: the AGE is fine. Only the licence is not.
  assert.ok(report.ageMs! < 5000);
  assert.ok(sourceReportIsCoherent(report));
});

test("control: AISStream is licence-ABSENT — read, and the publisher grants nothing", () => {
  const ais = worldviewSource("aisstream-ships")!;
  const now = 1_788_130_000_000;
  const report = assessSource(ais.source, ais.readiness, {}, now);
  // Three states, three different facts, and this entry is in the one its own prose describes. It was
  // stored as `licence-unread` until 2026-08-30 — i.e. as though nobody had looked — while its detail
  // said in words "this is not 'we failed to find the page'". `blocked` would be wrong too: nobody
  // has forbidden anything, they have simply granted nothing.
  assert.equal(report.availability, "licence-absent");
  assert.notEqual(report.availability, "licence-blocked");
  assert.notEqual(report.availability, "licence-unread");
  assert.match(report.mustDisplay, /no licence published/i);
  // And the reading is attributable: a claim that somebody looked and found nothing is exactly as
  // unfalsifiable as a clearance with no name on it.
  assert.equal(ais.readiness.clearance.state, "no-terms-published");
  if (ais.readiness.clearance.state === "no-terms-published") {
    assert.ok(ais.readiness.clearance.readBy.length > 0);
    assert.ok(ais.readiness.clearance.readAt > 0);
  }
});

test("no registry entry claims a state its own detail contradicts", () => {
  // The general form of the defect above, so the next entry cannot repeat it: a clearance whose prose
  // says the terms WERE read must not be stored in the state that means nobody read them.
  for (const e of WORLDVIEW_SOURCES) {
    const c = e.readiness.clearance;
    if (c.state !== "not-checked") continue;
    assert.ok(
      !/\bWAS read\b|\bwe read\b|\bnot 'we failed to find the page'\b/i.test(c.detail),
      `${e.source.id} is stored as not-checked but its detail says the terms were read — ` +
        `that is \`no-terms-published\` or \`cleared\`, not \`not-checked\``,
    );
  }
});

test("every registry entry carries a non-empty limits string", () => {
  // `MatrixStream.limits`' rule, and its reason: an empty one is a red flag.
  for (const e of WORLDVIEW_SOURCES) {
    assert.ok(e.limits.trim().length > 40, `${e.source.id} has no meaningful limits statement`);
    assert.ok(e.cadenceReason.trim().length > 20, `${e.source.id} has no cadence reason`);
  }
});

test("every registry entry addresses its source as a JSONL integral and latest JSON file", () => {
  for (const e of WORLDVIEW_SOURCES) {
    assert.ok(e.source.streams.integral.endsWith(".jsonl"));
    assert.ok(e.source.streams.tail.endsWith(".latest.json"));
    assert.equal(e.source.streams.tail, e.source.streams.integral.replace(/\.jsonl$/, ".latest.json"));
  }
});

test("control: a view-scoped source's URL actually moves with the view, and a global one's does not", () => {
  // `viewScoped` decides how a shared tail may be keyed, and a wrong value is silently dishonest —
  // London's aircraft served to a viewer over Tokyo look perfectly plausible. So the flag is checked
  // against the URL builder rather than trusted.
  const london = { center: { lat: 51.5, lon: -0.12 }, radiusKm: 200, key: "K" };
  const tokyo = { center: { lat: 35.68, lon: 139.65 }, radiusKm: 200, key: "K" };
  for (const e of WORLDVIEW_SOURCES) {
    if (e.feed.kind !== "http") continue; // a platform reader takes the view as an argument, not a URL
    const a = e.feed.url(london);
    const b = e.feed.url(tokyo);
    if (a === null || b === null) continue; // refused sources have no URL to compare
    assert.equal(
      a !== b,
      e.viewScoped,
      `${e.source.id} declares viewScoped=${e.viewScoped} but its URL ${a === b ? "does not move" : "moves"} with the view`,
    );
  }
});

// ─── THE READER-CONVERGENCE BRIDGE ───────────────────────────────────────────
//
// One upstream, one recorded frame, two consumers: the Matrix's air and this surface's weather layer.
// The Matrix's anchor is not one of WEATHER_ANCHORS (the nearest is San Francisco, 24 km away), so
// convergence needs the shared source to sample the caller's point too.

/** Mt Tamalpais — `PLATFORM_WEATHER_POINTS` in `deployments/platform/cloudflare/api-worker/src/data/geo-worldview.ts`. */
const MATRIX_POINT = {
  id: "matrix-anchor",
  name: "The Matrix",
  at: { lat: 37.9235, lon: -122.5965 },
  station: "KDVO",
  elevationM: 782.55,
};

test("weatherPointsFor is the ONE set both the URL and the normalizer derive, and an extra point is appended", () => {
  assert.equal(weatherPointsFor({}).length, WEATHER_ANCHORS.length);
  const combined = weatherPointsFor({ extraPoints: [MATRIX_POINT] });
  assert.equal(combined.length, WEATHER_ANCHORS.length + 1);
  assert.equal(combined[combined.length - 1]!.id, "matrix-anchor");
  assert.deepEqual(combined.slice(0, WEATHER_ANCHORS.length), [...WEATHER_ANCHORS]);
  // Idempotent on a duplicate id — a caller asking for a point that IS an anchor gets one point.
  const dup = weatherPointsFor({ extraPoints: [{ ...WEATHER_ANCHORS[0]!, name: "not London" }] });
  assert.equal(dup.length, WEATHER_ANCHORS.length);
  assert.equal(dup[0]!.name, WEATHER_ANCHORS[0]!.name, "an anchor must win over a caller's redefinition");
});

test("the converged weather URL is one request for every point's station, the caller's too", () => {
  const entry = worldviewSource("noaa-metar-weather")!;
  assert.equal(entry.feed.kind, "http");
  const url = entry.feed.kind === "http" ? entry.feed.url({ center: { lat: 0, lon: 0 }, radiusKm: 1, extraPoints: [MATRIX_POINT] })! : "";
  assert.match(url, /^https:\/\/aviationweather\.gov\/api\/data\/metar\?ids=/);
  assert.match(url, /format=json/);
  for (const p of WEATHER_ANCHORS) assert.ok(url.includes(p.station), `${p.station} is not requested`);
  assert.match(url, /KDVO/);
  // MUST-FAIL CONTROL: without `extraPoints` the URL is the anchors' stations alone.
  const plain = entry.feed.kind === "http" ? entry.feed.url({ center: { lat: 0, lon: 0 }, radiusKm: 1 })! : "";
  assert.doesNotMatch(plain, /KDVO/);
});

test("the caller's extra point is labelled as ITSELF, with the surface pressure at ITS height", () => {
  const points = [...WEATHER_ANCHORS, MATRIX_POINT];
  const out = normalizeNoaaMetarWeather(fixture(METAR), { ...CTX, points });
  assert.deepEqual(out.warnings, []);
  const matrix = out.observations.find((o) => o.provenance.externalId === "matrix-anchor");
  assert.ok(matrix, "the caller's point produced no observation");
  // METAR KDVO 132315Z AUTO 26006KT 10SM BKN032 BKN040 16/11 A2960 RMK AO2
  assert.match(reportOf("KDVO").rawOb, /26006KT .* 16\/11 A2960/);
  const a = matrix.attributes!;
  assert.equal(a.station!.value, "KDVO");
  assert.equal(a.temperatureC!.value, 16);
  assert.equal(a.windDirectionDeg!.value, 260);
  assert.equal(a.cloudCoverPercent!.value, 87.5);
  assert.equal(a.stationElevationM!.value, 1);
  // The relative humidity of 16 °C air with an 11 °C dew point: 72 % (the psychrometric table).
  assert.ok(Math.abs((a.relativeHumidityPercent!.value as number) - 72) < 1);
  // THE SURFACE PRESSURE AT THE ANCHOR'S HEIGHT, not Novato's. The hypsometric equation, with the
  // standard atmosphere's mean temperature over the 783 m column, gives the same 912.9 hPa from the
  // 1002.5 hPa altimeter setting; the sea-level pressure would put the world's air 9 % too dense.
  const qnh = a.altimeterHpa!.value as number;
  const meanK = 288.15 - (0.0065 * 782.55) / 2;
  const hypsometric = qnh * Math.exp((-9.80665 * 782.55) / (287.05 * meanK));
  assert.ok(Math.abs((a.surfacePressureHpa!.value as number) - hypsometric) < 0.2);
  assert.ok(qnh / (a.surfacePressureHpa!.value as number) > 1.09);
  // Gnoss Field is 24.5 km from the summit: that distance is on the record as the uncertainty.
  const d = matrix.position!.uncertainty.horizontalM;
  assert.ok(d > 24_000 && d < 25_000, `${d} m`);
});

test("the adapter's version names its upstream: a frame recorded under another normalizer is distinguishable", () => {
  assert.equal(worldviewSource("noaa-metar-weather")!.source.normalizationVersion, "noaa-metar/1");
  assert.equal(worldviewSource("noaa-metar-weather")!.source.licence.id, "public-domain-usgov");
});

// ─── CelesTrak element sets ──────────────────────────────────────────────────

const text = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

test("celestrak: the stations group of 2026-11-06 is fifteen element sets, each an estimated sub-satellite point", () => {
  const out = normalizeCelestrakTle(text("celestrak-stations-2026-11-06.tle"), CTX);
  assert.deepEqual(out.warnings, []);
  assert.equal(out.observations.length, 15);
  for (const o of out.observations) parseGeoObservation(o);
  const iss = out.observations.find((o) => o.entity?.id === "norad:25544")!;
  assert.equal(iss.attributes?.name?.value, "ISS (ZARYA)");
  // The epoch the TLE states (day 309.85320381 of 2026), not the fetch.
  assert.equal(new Date(iss.occurredAt).toISOString(), "2026-11-05T20:28:36.809Z");
  assert.equal(iss.grade, "estimated");
  // The inclination (51.63°) bounds the latitude; the ISS flies at about 400 km.
  assert.ok(Math.abs(iss.position!.point.lat) <= 51.7);
  const h = iss.attributes!.heightKm!.value as number;
  assert.ok(h > 350 && h < 450, `${h} km`);
  assert.match(String(iss.attributes!.tleLine1!.value), /^1 25544U/);
  assert.equal(adapterFor("celestrak-satellites")?.bodyKind, "text");
});

test("control: a corrupted element set is dropped with a warning, and an answer with none is a failed read", () => {
  const good = text("celestrak-stations-2026-11-06.tle");
  const bad = good.replace("15.49194530593711", "15.49194530593712");
  const out = normalizeCelestrakTle(bad, CTX);
  assert.equal(out.observations.length, 14);
  assert.match(out.warnings.join("\n"), /ISS \(ZARYA\): dropped, .*checksum/);
  assert.throws(() => normalizeCelestrakTle("<html>Error 403</html>", CTX), /no element set/);
});

// ─── NOAA Marine Cadastre AIS ────────────────────────────────────────────────

const AIS_DAY = "marinecadastre-ais-2025-06-11-golden-gate.csv";

test("noaa-ais: the Golden Gate slice of 2025-06-11 19:00-19:20 UTC is 197 positions of 25 vessels, in UTC", () => {
  const out = normalizeMarineCadastreAis(text(AIS_DAY), CTX);
  assert.deepEqual(out.warnings, []);
  assert.equal(out.observations.length, 197);
  for (const o of out.observations) parseGeoObservation(o);
  assert.equal(new Set(out.observations.map((o) => o.entity!.id)).size, 25);
  // The file's first row: ENCORE, 368059360, at 19:00:16 UTC, -122.44502 37.80692, 0.0 kn, no course or heading.
  const first = out.observations[0]!;
  assert.equal(first.entity!.id, "mmsi:368059360");
  assert.equal(first.occurredAt, Date.UTC(2025, 5, 11, 19, 0, 16));
  assert.deepEqual(first.position!.point, { lat: 37.80692, lon: -122.44502 });
  assert.equal(first.attributes!.vesselName!.value, "ENCORE");
  assert.equal(first.attributes!.groundSpeedKt!.value, 0);
  assert.equal(first.attributes!.trackDeg, undefined, "an empty course is not a course of 0");
  assert.equal(first.provenance.licence.id, "public-domain-usgov");
  // Not a poller's source: an archive is recorded by its import.
  assert.equal(adapterFor("noaa-ais-archive"), undefined);
  assert.equal(worldviewSource("noaa-ais-archive")!.feed.kind, "archive");
});

test("control: the slice keeps only its box and window, and a not-available course (360) is no course", () => {
  const csv = text(AIS_DAY);
  const slice = { south: 37.8, west: -122.46, north: 37.82, east: -122.44, from: Date.UTC(2025, 5, 11, 19, 0), to: Date.UTC(2025, 5, 11, 19, 5) };
  const kept = normalizeMarineCadastreAis(csv, CTX, slice).observations;
  assert.ok(kept.length > 0 && kept.length < 197);
  for (const o of kept) {
    assert.ok(o.occurredAt >= slice.from && o.occurredAt < slice.to);
    assert.ok(o.position!.point.lat >= slice.south && o.position!.point.lat <= slice.north);
  }
  const [header] = csv.split("\n");
  const row = "366985270,2025-06-11 19:00:01,-122.47772,37.85608,102.3,360.0,511,HARBOR EMPEROR,,WCY6430,60,0,24,9,2.4,60,A";
  const o = normalizeMarineCadastreAis(`${header}\n${row}\n`, CTX).observations[0]!;
  assert.equal(o.attributes!.groundSpeedKt, undefined);
  assert.equal(o.attributes!.trackDeg, undefined);
  assert.equal(o.attributes!.headingDeg, undefined);
  const w = normalizeMarineCadastreAis(`${header}\n12345,2025-06-11 19:00:01,-122.4,37.8,,,,,,,,,,,,,\n`, CTX);
  assert.equal(w.observations.length, 0);
  assert.match(w.warnings[0]!, /nine-digit MMSI/);
});
