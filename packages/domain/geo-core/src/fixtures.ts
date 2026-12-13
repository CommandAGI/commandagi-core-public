/**
 * Test fixtures. Not exported from `index.ts` — this module exists so the twelve test files describe
 * ONE scenario (two AIS feeds and a statistical table over the Port of Rotterdam) rather than twelve
 * unrelated toy worlds that cannot be cross-checked against each other.
 *
 * It ships in `src/` rather than a `test/` directory because the package's `exports` map does not
 * name it, so it is unreachable from outside; `tsconfig.build.json` excludes only `*.test.ts`, so it
 * is type-checked with everything else and cannot rot.
 */

import type { GeoEntity } from "./entity.js";
import type { GeoObservation, ObservationProvenance, PositionUncertainty } from "./observation.js";
import type { GeoSource, SourceLicence } from "./source.js";
import { sourceStreamPaths } from "./source.js";

export const CC_BY: SourceLicence = {
  id: "CC-BY-4.0",
  url: "https://creativecommons.org/licenses/by/4.0/",
  attribution: "© Terrestrial AIS Cooperative, CC BY 4.0",
  requiresAttribution: true,
};

export const SAT_LICENCE: SourceLicence = {
  id: "commercial-eula",
  attribution: "Satellite AIS © Orbital Data Ltd",
  requiresAttribution: true,
};

export const PUBLIC_DOMAIN: SourceLicence = {
  id: "CC0-1.0",
  attribution: "Port authority open data",
  requiresAttribution: false,
};

/** Terrestrial AIS: frequent, ~10 m accurate, good for a minute. */
export const TERRESTRIAL: GeoSource = {
  id: "ais-terrestrial",
  label: "Terrestrial AIS",
  venue: "ais.example",
  kind: "ais",
  licence: CC_BY,
  streams: sourceStreamPaths("sources/ais-terrestrial", "positions"),
  normalizationVersion: "ais-adapter@3.1.0",
  authorization: "authorized",
  expectedPeriodMs: 10_000,
  defaultTtlMs: 60_000,
};

/** Satellite AIS: sparse, ~300 m accurate, good for ten minutes. */
export const SATELLITE: GeoSource = {
  id: "ais-satellite",
  label: "Satellite AIS",
  venue: "orbital.example",
  kind: "satellite",
  licence: SAT_LICENCE,
  streams: sourceStreamPaths("sources/ais-satellite", "positions"),
  normalizationVersion: "sat-ais-adapter@1.4.2",
  authorization: "authorized",
  expectedPeriodMs: 900_000,
  defaultTtlMs: 600_000,
};

/**
 * A source that declares NO TTL. Its observations grade `unknown` rather than fresh or stale, which
 * is the third-answer case several tests turn on.
 */
export const UNDECLARED: GeoSource = {
  id: "port-berths",
  label: "Port berth occupancy",
  venue: "port.example",
  kind: "statistical",
  licence: PUBLIC_DOMAIN,
  streams: sourceStreamPaths("sources/port-berths", "occupancy"),
  normalizationVersion: "berth-adapter@0.2.0",
  authorization: "public_data",
};

export const VESSEL: GeoEntity = {
  ref: { kind: "vessel", id: "imo-9321483" },
  label: "MV Example",
  aliases: [
    { sourceId: "ais-terrestrial", externalId: "mmsi-244660000", assertedBy: "operator:jf", assertedAt: 1 },
    { sourceId: "ais-satellite", externalId: "sat-77123", assertedBy: "operator:jf", assertedAt: 1 },
  ],
};

export const OTHER_VESSEL: GeoEntity = {
  ref: { kind: "vessel", id: "imo-9111111" },
  label: "MV Neighbour",
  aliases: [],
};

export const PORT: GeoEntity = {
  ref: { kind: "port", id: "NLRTM" },
  label: "Port of Rotterdam",
  aliases: [],
  footprint: { kind: "circle", center: { lat: 51.95, lon: 4.14 }, radiusM: 8_000 },
};

const TEN_M: PositionUncertainty = { horizontalM: 10 };

export function provenance(
  source: GeoSource,
  externalId: string,
  digest: string,
  extra: Partial<ObservationProvenance> = {},
): ObservationProvenance {
  return {
    sourceId: source.id,
    venue: source.venue,
    externalId,
    rawDigest: digest,
    normalizationVersion: source.normalizationVersion,
    licence: source.licence,
    ...extra,
  };
}

/** One positioned observation, with everything required and nothing invented. */
export function observation(opts: {
  id: string;
  source: GeoSource;
  externalId: string;
  at: number;
  lat: number;
  lon: number;
  uncertainty?: PositionUncertainty;
  entity?: GeoObservation["entity"];
  grade?: GeoObservation["grade"];
  attributes?: GeoObservation["attributes"];
  expiresAt?: number;
}): GeoObservation {
  return {
    observationId: opts.id,
    ...(opts.entity ? { entity: opts.entity } : {}),
    occurredAt: opts.at,
    receivedAt: opts.at + 250,
    ...(opts.expiresAt !== undefined ? { expiresAt: opts.expiresAt } : {}),
    position: {
      point: { lat: opts.lat, lon: opts.lon },
      uncertainty: opts.uncertainty ?? TEN_M,
    },
    ...(opts.attributes ? { attributes: opts.attributes } : {}),
    grade: opts.grade ?? "observed",
    provenance: provenance(opts.source, opts.externalId, `sha256:${opts.id}`),
  };
}
