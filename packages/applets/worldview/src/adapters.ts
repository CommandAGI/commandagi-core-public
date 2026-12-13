/**
 * **THE NORMALIZERS — one upstream payload in, `GeoObservation`s out. No I/O, no clock, no fetch.**
 *
 * Every provider in `./sources.ts` has exactly one function here, and it is the only place that
 * knows what that provider's JSON or CSV looks like. Three properties are load-bearing:
 *
 * **1. Pure, so it is testable against a captured payload.** A normalizer that fetches can only be
 * tested against the live internet, which means it is tested by whoever is on call. Each function
 * here takes the decoded body and a {@link NormalizeContext} — the receive time and the digest of
 * the bytes as received — and returns frames. `adapters.test.ts` runs them over real captured
 * responses with no network.
 *
 * **2. The digest is the CALLER's, of the raw bytes.** `ObservationProvenance.rawDigest` is
 * required, and it has to cover what actually arrived, not a re-serialization of a parsed object. So
 * the poller hashes the response body and passes it in; this module never computes one. (That also
 * keeps the package free of a hash implementation it would otherwise have to hand-roll, since it has
 * zero dependencies and no WebCrypto guarantee.)
 *
 * **3. Uncertainty is never invented quietly.** `PositionUncertainty.horizontalM` is required
 * whenever there is a position — deliberately, per `geo-core/observation.ts`, so the sources that
 * bothered and the sources that matter are not different shapes. Where a provider publishes a real
 * number this uses it (adsb.lol's `rc`, the radius of containment, in metres). Where one does not,
 * the value comes from a named exported constant whose doc says it is a declared floor and not a
 * measurement — {@link USGS_EPICENTRE_UNCERTAINTY_FLOOR_M},
 * {@link METAR_STATION_UNCERTAINTY_FLOOR_M}. A grep for either constant finds every place the
 * platform is guessing.
 *
 * ## Warnings are frames too
 *
 * A normalizer returns `warnings` alongside its observations, and the poller turns them into
 * `SourceDegradation`s. A record the upstream sent that this adapter could not use is exactly the
 * thing that silently disappears otherwise — the map draws 27 of 28 aircraft and nothing anywhere
 * says which one is missing or why.
 */
import {
  greatCircleDistanceM,
  isGeoPoint,
  type GeoObservation,
  type GeoPoint,
  type ObservedValue,
  type SourceLicence,
} from "@commandagi/geo-core";
import { ecefToGeodetic } from "@commandagi/geo-core/geodesy";
import { parseTle, satelliteEcefAt, sgp4 } from "@commandagi/geo-core/sgp4";
import {
  METAR_STATION_UNCERTAINTY_FLOOR_M,
  USGS_EPICENTRE_UNCERTAINTY_FLOOR_M,
  WEATHER_ANCHORS,
  type WeatherPoint,
  worldviewSource,
} from "./sources.js";

/** What a normalizer is told about the delivery, as opposed to about the data. */
export interface NormalizeContext {
  /** When the bytes arrived here. Distinct from the upstream's own timestamps, always. */
  readonly receivedAt: number;
  /** Digest of the raw response body as received. The caller computes it; see the module header. */
  readonly rawDigest: string;
  /**
   * THE SAMPLE POINTS THE REQUEST ASKED FOR, for a source that answers for a set of points.
   *
   * Only the weather source uses it today, and it is here rather than baked into the normalizer
   * because a caller can add points (`UpstreamRequest.extraPoints`): the normalizer must label the
   * reports with the set the request was built from, or an added point is never labelled.
   *
   * Absent means "the default set", so an existing caller is unchanged.
   */
  readonly points?: readonly WeatherPoint[];
}

/** What a normalizer produces. */
export interface NormalizedFrames {
  readonly observations: readonly GeoObservation[];
  /**
   * The upstream's own "this is the state of the world as of" timestamp, when it publishes one.
   *
   * This — not the newest observation — is what a poller records as `lastObservedAt`, and the
   * distinction is the whole of `sourceHealth`'s docstring: a feed that regenerated ten seconds ago
   * and reported no earthquakes is a healthy reader over a quiet hour, while a feed whose newest
   * event is nine hours old may be either. Absent when the provider publishes no such stamp, and the
   * poller then falls back to `receivedAt` and says so.
   */
  readonly generatedAt?: number;
  /** Records the upstream sent that this adapter could not use, each naming what and why. */
  readonly warnings: readonly string[];
}

/** The window the USGS `all_hour` summary feed covers. An event older than this has left the feed. */
export const USGS_FEED_WINDOW_MS = 60 * 60 * 1000;

/**
 * How long an ADS-B position stays worth drawing. `seen_pos` seconds are ADDED to this, so an
 * aircraft whose last position fix was 90 s ago expires 90 s sooner than one fixed this second.
 */
export const ADSB_POSITION_TTL_MS = 2 * 60 * 1000;

// ─── helpers ─────────────────────────────────────────────────────────────────

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function str(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t.length > 0 ? t : undefined;
}

function observed(value: number | string | boolean | null, unit?: string): ObservedValue {
  return unit === undefined ? { value, grade: "observed" } : { value, unit, grade: "observed" };
}

function estimated(value: number | string | boolean | null, unit?: string): ObservedValue {
  return unit === undefined ? { value, grade: "estimated" } : { value, unit, grade: "estimated" };
}

/**
 * The licence + venue + normalization version for one registry id, or THROW.
 *
 * A normalizer that cannot find its own registry entry must not fall back to a bare licence: an
 * observation whose terms are a placeholder is the exact failure `SourceLicence` being required
 * exists to prevent, and it would travel to every consumer downstream.
 */
function provenanceBaseFor(sourceId: string): {
  sourceId: string;
  venue: string;
  normalizationVersion: string;
  licence: SourceLicence;
} {
  const entry = worldviewSource(sourceId);
  if (!entry) {
    throw new Error(
      `worldview adapters: no registry entry for source ${JSON.stringify(sourceId)} — an observation ` +
        `cannot be normalized without the licence and normalizationVersion its registry row carries`,
    );
  }
  return {
    sourceId: entry.source.id,
    venue: entry.source.venue,
    normalizationVersion: entry.source.normalizationVersion,
    licence: entry.source.licence,
  };
}

// ─── USGS earthquakes ────────────────────────────────────────────────────────

/**
 * `earthquake.usgs.gov/…/summary/all_hour.geojson` → observations.
 *
 * Each feature becomes one observation of an `area` entity keyed by the USGS event id. `expiresAt`
 * is the event time plus the feed's one-hour window rather than a TTL from the source, because an
 * earthquake does not stop having happened — what expires is its membership of "the past hour", and
 * an observation's own `expiresAt` takes precedence over the source's default (`geo-core/source.ts`).
 *
 * `properties.status` is carried verbatim: `automatic` solutions are revised and occasionally
 * withdrawn, and a display that cannot distinguish a reviewed epicentre from an unreviewed one is
 * asserting more than USGS did.
 */
export function normalizeUsgsEarthquakes(body: unknown, ctx: NormalizeContext): NormalizedFrames {
  const base = provenanceBaseFor("usgs-earthquakes");
  const warnings: string[] = [];
  const observations: GeoObservation[] = [];

  const root = body as { metadata?: { generated?: unknown }; features?: unknown } | null;
  if (!root || typeof root !== "object" || !Array.isArray(root.features)) {
    throw new Error("normalizeUsgsEarthquakes: body has no `features` array — this is not a USGS summary feed");
  }
  const generatedAt = num(root.metadata?.generated);

  for (const raw of root.features as unknown[]) {
    const f = raw as {
      id?: unknown;
      properties?: Record<string, unknown>;
      geometry?: { coordinates?: unknown };
    };
    const id = str(f.id);
    const props = (f.properties ?? {}) as Record<string, unknown>;
    const coords = f.geometry?.coordinates;
    const time = num(props.time);
    if (!id || !Array.isArray(coords) || time === undefined) {
      warnings.push(`dropped a feature with id=${JSON.stringify(f.id)}: missing id, time or geometry`);
      continue;
    }
    const point: GeoPoint = { lat: Number(coords[1]), lon: Number(coords[0]) };
    if (!isGeoPoint(point)) {
      warnings.push(`dropped ${id}: coordinates ${JSON.stringify(coords)} are not a WGS84 point`);
      continue;
    }
    const depthKm = num(coords[2]);
    const attributes: Record<string, ObservedValue> = {};
    const mag = num(props.mag);
    if (mag !== undefined) attributes.magnitude = observed(mag, str(props.magType) ?? "M");
    if (depthKm !== undefined) attributes.depthKm = observed(depthKm, "km");
    const place = str(props.place);
    if (place) attributes.place = observed(place);
    const status = str(props.status);
    if (status) attributes.status = observed(status);
    const felt = num(props.felt);
    if (felt !== undefined) attributes.feltReports = observed(felt, "reports");
    const sig = num(props.sig);
    if (sig !== undefined) attributes.significance = observed(sig);
    if (props.tsunami === 1) attributes.tsunamiFlag = observed(true);

    observations.push({
      observationId: `usgs-earthquakes:${id}:${time}`,
      entity: { kind: "area", id: `usgs:${id}` },
      occurredAt: time,
      receivedAt: ctx.receivedAt,
      expiresAt: time + USGS_FEED_WINDOW_MS,
      position: {
        point,
        uncertainty:
          depthKm === undefined
            ? { horizontalM: USGS_EPICENTRE_UNCERTAINTY_FLOOR_M }
            : // The depth ERROR is not published in the summary feed either; the depth itself is an
              // attribute, and the vertical uncertainty deliberately reuses the same declared floor
              // rather than a second invented number.
              { horizontalM: USGS_EPICENTRE_UNCERTAINTY_FLOOR_M, verticalM: USGS_EPICENTRE_UNCERTAINTY_FLOOR_M },
      },
      attributes,
      grade: "observed",
      provenance: {
        ...base,
        externalId: id,
        ...(num(props.updated) !== undefined ? { sourceTime: num(props.updated)! } : {}),
        rawDigest: ctx.rawDigest,
      },
    });
  }
  return generatedAt === undefined
    ? { observations, warnings }
    : { observations, generatedAt, warnings };
}

// ─── NASA FIRMS fires ────────────────────────────────────────────────────────

/**
 * FIRMS' area CSV → observations.
 *
 * The response is CSV with a header row, and the columns differ between the MODIS and VIIRS
 * products, so the header is read rather than assumed. `acq_date` + `acq_time` are UTC and
 * `acq_time` is `HHMM` with the leading zero dropped (`45` means 00:45), which is the single most
 * common way this feed is mis-parsed.
 *
 * A FIRMS row is a THERMAL ANOMALY, so the grade is `observed` for the radiometry and the record
 * says nothing about fire: `confidence` is carried verbatim as the source spells it (`l`/`n`/`h` for
 * VIIRS, 0–100 for MODIS) rather than collapsed into a number this adapter would have to invent a
 * scale for.
 */
export function normalizeFirmsFires(csv: string, ctx: NormalizeContext): NormalizedFrames {
  const base = provenanceBaseFor("nasa-firms-fires");
  const warnings: string[] = [];
  const observations: GeoObservation[] = [];

  const lines = csv.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) throw new Error("normalizeFirmsFires: empty body");
  const header = lines[0]!.split(",").map((h) => h.trim().toLowerCase());
  const col = (name: string): number => header.indexOf(name);
  const iLat = col("latitude");
  const iLon = col("longitude");
  const iDate = col("acq_date");
  const iTime = col("acq_time");
  if (iLat < 0 || iLon < 0 || iDate < 0 || iTime < 0) {
    throw new Error(
      `normalizeFirmsFires: header is missing one of latitude/longitude/acq_date/acq_time — got ${header.join(",")}`,
    );
  }
  const iBright = col("bright_ti4") >= 0 ? col("bright_ti4") : col("brightness");
  const iFrp = col("frp");
  const iConf = col("confidence");
  const iDayNight = col("daynight");
  const iSat = col("satellite");
  const iScan = col("scan");

  for (let n = 1; n < lines.length; n++) {
    const cells = lines[n]!.split(",");
    const lat = Number(cells[iLat]);
    const lon = Number(cells[iLon]);
    const point: GeoPoint = { lat, lon };
    if (!isGeoPoint(point)) {
      warnings.push(`row ${n}: dropped, coordinates ${cells[iLat]},${cells[iLon]} are not a WGS84 point`);
      continue;
    }
    const date = (cells[iDate] ?? "").trim();
    const hhmm = (cells[iTime] ?? "").trim().padStart(4, "0");
    const occurredAt = Date.parse(`${date}T${hhmm.slice(0, 2)}:${hhmm.slice(2, 4)}:00Z`);
    if (!Number.isFinite(occurredAt)) {
      warnings.push(`row ${n}: dropped, acq_date/acq_time ${date} ${hhmm} did not parse as a UTC instant`);
      continue;
    }
    const attributes: Record<string, ObservedValue> = {};
    if (iBright >= 0 && Number.isFinite(Number(cells[iBright]))) {
      attributes.brightnessK = observed(Number(cells[iBright]), "K");
    }
    if (iFrp >= 0 && Number.isFinite(Number(cells[iFrp]))) {
      attributes.firePowerMW = observed(Number(cells[iFrp]), "MW");
    }
    if (iConf >= 0 && (cells[iConf] ?? "").trim()) attributes.confidence = observed(cells[iConf]!.trim());
    if (iDayNight >= 0 && (cells[iDayNight] ?? "").trim()) attributes.dayNight = observed(cells[iDayNight]!.trim());
    if (iSat >= 0 && (cells[iSat] ?? "").trim()) attributes.satellite = observed(cells[iSat]!.trim());

    // The scan/track footprint IS the horizontal uncertainty for a gridded detection: the anomaly is
    // somewhere in the pixel and the product does not say where. `scan` is the along-scan pixel size
    // in kilometres; half of it is the 1-sigma-equivalent radius this uses. VIIRS' 375 m nominal is
    // the floor when the column is absent.
    const scanKm = iScan >= 0 ? Number(cells[iScan]) : NaN;
    const horizontalM = Number.isFinite(scanKm) && scanKm > 0 ? (scanKm * 1000) / 2 : 375 / 2;

    observations.push({
      observationId: `nasa-firms-fires:${point.lat.toFixed(5)},${point.lon.toFixed(5)}:${occurredAt}`,
      entity: { kind: "area", id: `firms:${point.lat.toFixed(4)},${point.lon.toFixed(4)}` },
      occurredAt,
      receivedAt: ctx.receivedAt,
      position: { point, uncertainty: { horizontalM } },
      attributes,
      grade: "observed",
      provenance: { ...base, rawDigest: ctx.rawDigest },
    });
  }
  // FIRMS publishes no generation stamp on the CSV, so there is no `generatedAt` to report and the
  // poller must fall back to the receive time — which it announces rather than passing off as the
  // upstream's own.
  return { observations, warnings };
}

// ─── adsb.lol aircraft ───────────────────────────────────────────────────────

/**
 * adsb.lol `/v2/lat/{lat}/lon/{lon}/dist/{nm}` → observations.
 *
 * The one field worth naming: **`rc` is the Radius of Containment in metres**, the aircraft's own
 * broadcast statement of how well it knows where it is. It goes straight into
 * `PositionUncertainty.horizontalM`, which makes this the only layer in this pass whose uncertainty
 * ring is a measurement rather than a declared floor. An aircraft that broadcasts no `rc` gets
 * {@link ADSB_UNKNOWN_CONTAINMENT_M} and a warning naming the hex, so the two cases never merge.
 *
 * `seen_pos` is seconds since the last positional message and is subtracted from `receivedAt` to get
 * `occurredAt`: reporting the fetch time as the fix time would make a 90-second-old position look
 * current, which on a 250 m/s aircraft is a 22 km lie.
 *
 * `alt_baro` is `"ground"` for a parked aircraft and a number of feet otherwise. It is NOT put in the
 * position's height, because it is a pressure altitude referenced to 1013.25 hPa and the position's
 * height datum would be the ellipsoid — two different vertical frames, and silently mixing them is
 * `GEO_PARITY.md` §1.2's whole complaint one level down. `alt_geom` (the GNSS height) and the vertical
 * rate are attributes beside it, for the same reason.
 */
export const ADSB_UNKNOWN_CONTAINMENT_M = 10_000;

export function normalizeAdsbLolAircraft(body: unknown, ctx: NormalizeContext): NormalizedFrames {
  const base = provenanceBaseFor("adsblol-aircraft");
  const warnings: string[] = [];
  const observations: GeoObservation[] = [];

  const root = body as { ac?: unknown; now?: unknown } | null;
  if (!root || typeof root !== "object" || !Array.isArray(root.ac)) {
    throw new Error("normalizeAdsbLolAircraft: body has no `ac` array — this is not an adsb.lol v2 response");
  }
  const generatedAt = num(root.now);

  for (const raw of root.ac as unknown[]) {
    const a = raw as Record<string, unknown>;
    const hex = str(a.hex);
    const lat = num(a.lat);
    const lon = num(a.lon);
    if (!hex) {
      warnings.push("dropped an aircraft with no ICAO24 hex");
      continue;
    }
    if (lat === undefined || lon === undefined) {
      // Common and not an error: an aircraft heard on Mode S with no position message yet.
      warnings.push(`${hex}: heard but reported no position`);
      continue;
    }
    const point: GeoPoint = { lat, lon };
    if (!isGeoPoint(point)) {
      warnings.push(`${hex}: dropped, ${lat},${lon} is not a WGS84 point`);
      continue;
    }
    const seenPosS = num(a.seen_pos) ?? 0;
    const occurredAt = Math.round((generatedAt ?? ctx.receivedAt) - seenPosS * 1000);
    const rc = num(a.rc);
    if (rc === undefined) warnings.push(`${hex}: broadcast no radius of containment; using the declared fallback`);

    const attributes: Record<string, ObservedValue> = {};
    const callsign = str(a.flight);
    if (callsign) attributes.callsign = observed(callsign);
    const reg = str(a.r);
    if (reg) attributes.registration = observed(reg);
    const type = str(a.t);
    if (type) attributes.aircraftType = observed(type);
    const gs = num(a.gs);
    if (gs !== undefined) attributes.groundSpeedKt = observed(gs, "kt");
    const track = num(a.track);
    if (track !== undefined) attributes.trackDeg = observed(track, "deg");
    const alt = a.alt_baro;
    if (typeof alt === "number") attributes.pressureAltitudeFt = observed(alt, "ft");
    else if (alt === "ground") attributes.onGround = observed(true);
    // `alt_geom` is the GNSS height the aircraft broadcasts; the Matrix draws by it before the pressure altitude.
    const altGeom = num(a.alt_geom);
    if (altGeom !== undefined) attributes.geometricAltitudeFt = observed(altGeom, "ft");
    const rate = num(a.geom_rate) ?? num(a.baro_rate);
    if (rate !== undefined) attributes.verticalRateFpm = observed(rate, "ft/min");
    const squawk = str(a.squawk);
    if (squawk) attributes.squawk = observed(squawk);
    const emergency = str(a.emergency);
    if (emergency && emergency !== "none") attributes.emergency = observed(emergency);

    observations.push({
      observationId: `adsblol-aircraft:${hex}:${occurredAt}`,
      entity: { kind: "aircraft", id: `icao24:${hex}` },
      occurredAt,
      receivedAt: ctx.receivedAt,
      expiresAt: occurredAt + ADSB_POSITION_TTL_MS,
      position: { point, uncertainty: { horizontalM: rc ?? ADSB_UNKNOWN_CONTAINMENT_M } },
      attributes,
      grade: "observed",
      provenance: { ...base, externalId: hex, rawDigest: ctx.rawDigest },
    });
  }
  return generatedAt === undefined
    ? { observations, warnings }
    : { observations, generatedAt, warnings };
}

// ─── NOAA METAR weather ──────────────────────────────────────────────────────

/** Knots to metres per second (1 kt = 1852 m per hour, exactly). */
const KT_TO_MS = 1852 / 3600;

/** How long a METAR stands for its station: a routine report is at most an hour old when the next comes. */
const METAR_VALID_MS = 60 * 60 * 1000;

/**
 * A METAR sky cover as eighths of the sky (oktas). The amounts are NCEI's own for these words in the
 * Integrated Surface Database (FEW 2, SCT 4, BKN 7, OVC 8), so a live report and an archived one give
 * one number for one sky. OVX (sky obscured, a vertical visibility) is 8. The clear words are 0.
 */
const METAR_COVER_OKTAS: Readonly<Record<string, number>> = {
  SKC: 0, CLR: 0, NSC: 0, NCD: 0, CAVOK: 0, FEW: 2, SCT: 4, BKN: 7, OVC: 8, OVX: 8,
};

/** The pressure at `heightM` that an altimeter setting `qnhHpa` gives, by the standard atmosphere that defines it. */
export function pressureAtHeightHpa(qnhHpa: number, heightM: number): number {
  return qnhHpa * Math.pow(1 - 2.25577e-5 * heightM, 5.25588);
}

/** Relative humidity, %, from temperature and dew point (°C): the Magnus form, Alduchov and Eskridge (1996). */
export function relativeHumidityPercent(tempC: number, dewPointC: number): number {
  const e = (t: number) => Math.exp((17.625 * t) / (243.04 + t));
  return Math.min(100, (100 * e(dewPointC)) / e(tempC));
}

const round1 = (x: number) => Math.round(x * 10) / 10;

/**
 * aviationweather.gov's `/api/data/metar?ids=…&format=json` → one observation for each sample point.
 *
 * The answer is an ARRAY of station reports in the upstream's own order, so each point takes the
 * newest report of ITS station (`WeatherPoint.station`), matched by id, never by index. A point whose
 * station did not answer is named in a warning, never served from another station.
 *
 * **Measured values are `observed`; derived ones `estimated`.** Temperature, dew point, wind, the
 * altimeter setting and the sea-level pressure are the station's measurements. Relative humidity (from
 * the dew point), the surface pressure (the altimeter setting carried to the point's height, or the
 * station's) and the cloud cover in per cent (the most-covered layer, in eighths) are derived. The
 * position is THE STATION, and the distance from the point to it is the horizontal uncertainty,
 * floored at {@link METAR_STATION_UNCERTAINTY_FLOOR_M}.
 *
 * A METAR has no WMO weather code. Its present weather is letters (`-RA`, `HZ`), carried as
 * `presentWeather` as they are.
 */
export function normalizeNoaaMetarWeather(body: unknown, ctx: NormalizeContext): NormalizedFrames {
  const base = provenanceBaseFor("noaa-metar-weather");
  const warnings: string[] = [];
  const observations: GeoObservation[] = [];
  if (!Array.isArray(body)) throw new Error("normalizeNoaaMetarWeather: body is not an array of station reports");
  const points = ctx.points ?? WEATHER_ANCHORS;

  // The newest report of each station: the upstream may send a routine report and a later special.
  type Metar = Record<string, unknown>;
  const byStation = new Map<string, Metar>();
  for (const m of body as Metar[]) {
    const id = str(m?.icaoId);
    const t = num(m?.obsTime);
    if (!id || t === undefined) continue;
    const had = byStation.get(id);
    if (!had || (num(had.obsTime) ?? 0) < t) byStation.set(id, m);
  }
  let newest: number | undefined;

  for (const point of points) {
    const r = byStation.get(point.station);
    if (!r) {
      warnings.push(`${point.id}: station ${point.station} sent no report; not served from another station`);
      continue;
    }
    const lat = num(r.lat);
    const lon = num(r.lon);
    const station: GeoPoint = { lat: lat ?? NaN, lon: lon ?? NaN };
    if (lat === undefined || lon === undefined || !isGeoPoint(station)) {
      warnings.push(`${point.id}: dropped, station ${point.station} has no WGS84 position`);
      continue;
    }
    const occurredAt = num(r.obsTime)! * 1000;
    newest = newest === undefined ? occurredAt : Math.max(newest, occurredAt);
    const stationElevationM = num(r.elev);

    const attributes: Record<string, ObservedValue> = {
      anchor: observed(point.name),
      station: observed(point.station),
    };
    const temp = num(r.temp);
    if (temp !== undefined) attributes.temperatureC = observed(temp, "°C");
    const dew = num(r.dewp);
    if (dew !== undefined) attributes.dewPointC = observed(dew, "°C");
    if (temp !== undefined && dew !== undefined)
      attributes.relativeHumidityPercent = estimated(round1(relativeHumidityPercent(temp, dew)), "%");
    const wspd = num(r.wspd);
    if (wspd !== undefined) attributes.windSpeedMs = observed(round1(wspd * KT_TO_MS), "m/s");
    // METEOROLOGICAL: the direction the wind comes FROM, clockwise from north. `VRB` (variable) is no
    // direction, so it is left out rather than read as 0, which would be a north wind.
    const wdir = num(r.wdir);
    if (wdir !== undefined) attributes.windDirectionDeg = observed(wdir, "deg from");
    const gust = num(r.wgst);
    if (gust !== undefined) attributes.windGustMs = observed(round1(gust * KT_TO_MS), "m/s");
    const altim = num(r.altim);
    if (altim !== undefined) {
      attributes.altimeterHpa = observed(altim, "hPa");
      // At the point's height when the caller gave one, else at the station's. Never the sea-level
      // pressure: they differ by 9 % at 780 m, and a world in sea-level air is 9 % too dense.
      const h = point.elevationM ?? stationElevationM;
      if (h !== undefined) attributes.surfacePressureHpa = estimated(round1(pressureAtHeightHpa(altim, h)), "hPa");
    }
    const slp = num(r.slp);
    if (slp !== undefined) attributes.seaLevelPressureHpa = observed(slp, "hPa");
    const layers = Array.isArray(r.clouds) ? (r.clouds as Metar[]) : [];
    const oktas = layers.map((l) => METAR_COVER_OKTAS[str(l?.cover) ?? ""]).filter((o): o is number => o !== undefined);
    const summary = METAR_COVER_OKTAS[str(r.cover) ?? ""];
    const cover = oktas.length ? Math.max(...oktas) : summary === 0 ? 0 : undefined;
    if (cover !== undefined) attributes.cloudCoverPercent = estimated(round1((cover / 8) * 100), "%");
    const wx = str(r.wxString);
    if (wx) attributes.presentWeather = observed(wx);
    if (stationElevationM !== undefined) attributes.stationElevationM = observed(stationElevationM, "m");

    observations.push({
      observationId: `noaa-metar-weather:${point.id}:${occurredAt}`,
      entity: { kind: "city", id: `worldview-anchor:${point.id}` },
      occurredAt,
      receivedAt: ctx.receivedAt,
      expiresAt: occurredAt + METAR_VALID_MS,
      position: {
        point: station,
        uncertainty: {
          horizontalM: Math.max(METAR_STATION_UNCERTAINTY_FLOOR_M, greatCircleDistanceM(point.at, station)),
        },
      },
      attributes,
      grade: "observed",
      provenance: { ...base, externalId: point.id, rawDigest: ctx.rawDigest },
    });
  }
  return newest === undefined
    ? { observations, warnings }
    : { observations, generatedAt: newest, warnings };
}

// ─── CelesTrak element sets ──────────────────────────────────────────────────

/**
 * Where SGP4 puts a satellite at its own epoch is a model's answer, not a measurement: a declared 1 km floor (a mean
 * element set is a few km from the operators' trajectory within a day: docs/research/matrix-sources.md § the ISS check).
 */
export const TLE_EPOCH_UNCERTAINTY_FLOOR_M = 1_000;
/** How long an element set is drawn: the satellite motion policy's stale bound (geo-core kinematics). */
export const TLE_DRAWN_FOR_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * CelesTrak `gp.php?GROUP=…&FORMAT=tle` (three-line element sets: a name line, then lines 1 and 2) → observations.
 *
 * Each element set is one observation of a `satellite` entity keyed by its catalogue number, at its EPOCH (when the
 * elements are true of the orbit, not when they were fetched). Its position is the sub-satellite point SGP4 gives at
 * that epoch, `estimated`, and the two lines travel verbatim as attributes: the viewer propagates them to every frame.
 * A set whose checksum fails, or whose orbit SGP4 or SDP4 refuses (diverged, decayed), is dropped with a warning.
 */
export function normalizeCelestrakTle(text: string, ctx: NormalizeContext): NormalizedFrames {
  const base = provenanceBaseFor("celestrak-satellites");
  const warnings: string[] = [];
  const observations: GeoObservation[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.length > 0);
  if (lines.length > 0 && !lines.some((l) => l.startsWith("1 ")))
    throw new Error(`normalizeCelestrakTle: no element set in the answer: ${JSON.stringify(lines[0]!.slice(0, 120))}`);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]!.startsWith("1 ")) continue;
    const name = i > 0 && !/^[12] /.test(lines[i - 1]!) ? lines[i - 1]!.trim() : undefined;
    const l1 = lines[i]!, l2 = lines[i + 1];
    if (!l2?.startsWith("2 ")) {
      warnings.push(`${name ?? l1.slice(2, 7)}: line 1 has no line 2`);
      continue;
    }
    i++;
    let geo;
    let tle;
    try {
      tle = parseTle(l1, l2, name);
      geo = ecefToGeodetic(satelliteEcefAt(sgp4(tle), tle.epochMs));
    } catch (e) {
      warnings.push(`${name ?? l1.slice(2, 7)}: dropped, ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    const point: GeoPoint = { lat: geo.latDeg, lon: geo.lonDeg };
    const attributes: Record<string, ObservedValue> = {
      tleLine1: observed(l1),
      tleLine2: observed(l2),
      heightKm: estimated(Math.round(geo.heightM / 100) / 10, "km"),
    };
    if (name) attributes.name = observed(name);
    observations.push({
      observationId: `celestrak-satellites:${tle.catalogNumber}:${tle.epochMs}`,
      entity: { kind: "satellite", id: `norad:${tle.catalogNumber}` },
      occurredAt: tle.epochMs,
      receivedAt: ctx.receivedAt,
      expiresAt: tle.epochMs + TLE_DRAWN_FOR_MS,
      position: { point, uncertainty: { horizontalM: TLE_EPOCH_UNCERTAINTY_FLOOR_M } },
      attributes,
      grade: "estimated",
      provenance: { ...base, externalId: tle.catalogNumber, rawDigest: ctx.rawDigest },
    });
  }
  return { observations, warnings };
}

// ─── NOAA Marine Cadastre AIS (archive) ──────────────────────────────────────

/** AIS carries no accuracy in this archive: a declared floor (a Class A fix is GNSS, typically under 10 m). */
export const AIS_POSITION_UNCERTAINTY_FLOOR_M = 10;
/** How long an archived position stays worth drawing: the vessel motion policy's stale bound. */
export const AIS_POSITION_TTL_MS = 15 * 60 * 1000;

/** The archive's not-available values (ITU-R M.1371): SOG 102.3, COG 360, heading 511. */
const AIS_NOT_AVAILABLE = { sog: 102.3, cog: 360, heading: 511 } as const;

/** Which rows of a day to keep: a box and a time window (unix ms, `to` exclusive). Absent: every row. */
export interface ArchiveSlice {
  readonly south: number;
  readonly west: number;
  readonly north: number;
  readonly east: number;
  readonly from: number;
  readonly to: number;
}

/**
 * The header of a Marine Cadastre daily file (2025: `mmsi,base_date_time,longitude,latitude,sog,cog,heading,
 * vessel_name,imo,call_sign,vessel_type,status,length,width,draft,cargo,transceiver`), as column indices. Names are
 * matched without case or underscores, so 2024's `MMSI,BaseDateTime,LAT,LON,…` reads too.
 */
export function aisColumns(header: string): Record<string, number> {
  const names = header.split(",").map((h) => h.trim().toLowerCase().replace(/_/g, ""));
  const at = (...alts: string[]) => names.findIndex((n) => alts.includes(n));
  const cols = {
    mmsi: at("mmsi"), time: at("basedatetime"), lat: at("latitude", "lat"), lon: at("longitude", "lon"),
    sog: at("sog"), cog: at("cog"), heading: at("heading"), name: at("vesselname"), imo: at("imo"),
    callSign: at("callsign"), type: at("vesseltype"), status: at("status"), length: at("length"),
    width: at("width"), draft: at("draft"), transceiver: at("transceiver", "transceiverclass"),
  };
  for (const k of ["mmsi", "time", "lat", "lon"] as const)
    if (cols[k] < 0) throw new Error(`aisColumns: the header has no ${k} column: ${header.slice(0, 160)}`);
  return cols;
}

/**
 * One archive row (a CSV line of a daily file) → an observation, or null when it is outside the slice. The archive's
 * times are UTC. A row whose MMSI, time or position does not read is a warning, never a silent drop.
 */
export function aisRowObservation(
  line: string,
  cols: Record<string, number>,
  ctx: NormalizeContext,
  warnings: string[],
  slice?: ArchiveSlice,
): GeoObservation | null {
  const f = line.split(",");
  const n = (i: number | undefined) => {
    if (i === undefined || i < 0) return undefined;
    const s = f[i]?.trim();
    if (!s) return undefined;
    const v = Number(s);
    return Number.isFinite(v) ? v : undefined;
  };
  const text = (i: number | undefined) => (i === undefined || i < 0 ? undefined : str(f[i]));
  const lat = n(cols.lat), lon = n(cols.lon);
  const time = text(cols.time);
  const occurredAt = time ? Date.parse(`${time.replace(" ", "T")}Z`) : NaN;
  if (slice && Number.isFinite(occurredAt) && (occurredAt < slice.from || occurredAt >= slice.to)) return null;
  if (slice && lat !== undefined && lon !== undefined && (lat < slice.south || lat > slice.north || lon < slice.west || lon > slice.east))
    return null;
  const mmsi = text(cols.mmsi);
  if (!mmsi || !/^\d{9}$/.test(mmsi)) {
    warnings.push(`dropped a row with no nine-digit MMSI: ${line.slice(0, 80)}`);
    return null;
  }
  if (!Number.isFinite(occurredAt)) {
    warnings.push(`${mmsi}: dropped, ${JSON.stringify(time)} is not a time`);
    return null;
  }
  const point: GeoPoint = { lat: lat ?? NaN, lon: lon ?? NaN };
  if (!isGeoPoint(point)) {
    warnings.push(`${mmsi}: dropped, ${lat},${lon} is not a WGS84 point`);
    return null;
  }
  const attributes: Record<string, ObservedValue> = {};
  const sog = n(cols.sog), cog = n(cols.cog), heading = n(cols.heading);
  if (sog !== undefined && sog < AIS_NOT_AVAILABLE.sog) attributes.groundSpeedKt = observed(sog, "kt");
  if (cog !== undefined && cog < AIS_NOT_AVAILABLE.cog) attributes.trackDeg = observed(cog, "deg");
  if (heading !== undefined && heading < AIS_NOT_AVAILABLE.heading) attributes.headingDeg = observed(heading, "deg");
  const name = text(cols.name);
  if (name) attributes.vesselName = observed(name);
  const imo = text(cols.imo);
  if (imo) attributes.imo = observed(imo);
  const call = text(cols.callSign);
  if (call) attributes.callSign = observed(call);
  const type = n(cols.type);
  if (type !== undefined) attributes.vesselType = observed(type);
  const status = n(cols.status);
  if (status !== undefined) attributes.navigationalStatus = observed(status);
  const length = n(cols.length), width = n(cols.width), draft = n(cols.draft);
  if (length !== undefined) attributes.lengthM = observed(length, "m");
  if (width !== undefined) attributes.widthM = observed(width, "m");
  if (draft !== undefined) attributes.draftM = observed(draft, "m");
  const transceiver = text(cols.transceiver);
  if (transceiver) attributes.transceiverClass = observed(transceiver);
  return {
    observationId: `noaa-ais-archive:${mmsi}:${occurredAt}`,
    entity: { kind: "vessel", id: `mmsi:${mmsi}` },
    occurredAt,
    receivedAt: ctx.receivedAt,
    expiresAt: occurredAt + AIS_POSITION_TTL_MS,
    position: { point, uncertainty: { horizontalM: AIS_POSITION_UNCERTAINTY_FLOOR_M } },
    attributes,
    grade: "observed",
    provenance: { ...provenanceBaseFor("noaa-ais-archive"), externalId: mmsi, sourceTime: occurredAt, rawDigest: ctx.rawDigest },
  };
}

/**
 * A Marine Cadastre daily CSV (or a slice of one, header first) → observations of the rows inside `slice`.
 * `ctx.rawDigest` is the digest of the day's file as published, so every observation names the bytes it came from.
 */
export function normalizeMarineCadastreAis(csv: string, ctx: NormalizeContext, slice?: ArchiveSlice): NormalizedFrames {
  const lines = csv.split(/\r?\n/);
  const cols = aisColumns(lines[0] ?? "");
  const warnings: string[] = [];
  const observations: GeoObservation[] = [];
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const o = aisRowObservation(line, cols, ctx, warnings, slice);
    if (o) observations.push(o);
  }
  return { observations, warnings };
}

// ─── The registry of normalizers ─────────────────────────────────────────────

/** How a provider's body arrives: parsed JSON, or the raw text of a CSV. */
export type UpstreamBodyKind = "json" | "text";

/** One provider's decode: what shape its body is, and the function that normalizes it. */
export interface WorldviewAdapter {
  readonly sourceId: string;
  readonly bodyKind: UpstreamBodyKind;
  readonly normalize: (body: unknown, ctx: NormalizeContext) => NormalizedFrames;
}

/**
 * THE ADAPTERS, by source id. Only the cleared sources have one, and that is the enforcement:
 * `adapterFor` returns `undefined` for a blocked provider, so there is no code path from a blocked
 * registry row to a frame — the refusal does not depend on a caller remembering to check.
 */
export const WORLDVIEW_ADAPTERS: readonly WorldviewAdapter[] = [
  { sourceId: "usgs-earthquakes", bodyKind: "json", normalize: normalizeUsgsEarthquakes },
  {
    sourceId: "nasa-firms-fires",
    bodyKind: "text",
    normalize: (body, ctx) => normalizeFirmsFires(String(body), ctx),
  },
  { sourceId: "adsblol-aircraft", bodyKind: "json", normalize: normalizeAdsbLolAircraft },
  { sourceId: "noaa-metar-weather", bodyKind: "json", normalize: normalizeNoaaMetarWeather },
  {
    sourceId: "celestrak-satellites",
    bodyKind: "text",
    normalize: (body, ctx) => normalizeCelestrakTle(String(body), ctx),
  },
  // `noaa-ais-archive` has no poller adapter: its feed is an archive, read by the import with
  // `normalizeMarineCadastreAis` (scripts/workbench/matrix-ais-archive.mjs).
];

/** The adapter for a source id, or `undefined` when this platform does not ingest that source. */
export function adapterFor(sourceId: string): WorldviewAdapter | undefined {
  return WORLDVIEW_ADAPTERS.find((a) => a.sourceId === sourceId);
}
