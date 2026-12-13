// app-worldview — the applet's public surface.
//
// The ENGINE is here and is portable: no React, no `next`, no `@/` web internals, transitively. Its UI
// mounts through the route tree. `make check-app-layout` enforces both halves.
//
// The four halves of this package, and the seam between each:
//
//   sources.ts     WHICH providers exist, what their terms are, and which of them this platform
//                  refuses to fetch — the refusals are declared, not omitted (see its header).
//   adapters.ts    one upstream payload → `GeoObservation`s. Pure; the poller supplies the digest.
//   project.ts     geographic fact → screen point. Two projections, both with a closed-form inverse.
//   backend-svg.ts a `GeoRenderBackend` — geo-core names no renderer, and this is one implementation.
//   snapshot.ts    the assembly, and the module that makes the surface unable to hide a gap.
//
//   replay.ts      one recorded frame → what the surface consumes, and the trails and follow that
//                  fall out of a recorded stream and out of nothing else.
//   economy.ts     the economic layers: PROJECTIONS of platform data over the ordinary read paths.
//                  No store, no table, no id space of its own.
//
// The I/O half is NOT here: `deployments/platform/cloudflare/api-worker/src/data/geo-worldview.ts` does the fetching and the DB reads,
// because a package that fetched could only be tested against the live internet.
export { APP } from "./app";
export {
  selectCohort,
  contactInFootprint,
  viewBounds,
  type Contact,
  type Cohort,
  type CohortLimits,
} from "./cohort";

export {
  ACTIVITY_PIN_UNCERTAINTY_M,
  COMPUTE_REGION_GAZETTEER,
  ORDER_PIN_UNCERTAINTY_M,
  ECONOMY_ENTITY_KINDS,
  PLATFORM_LICENCE,
  PLATFORM_READ_PATHS,
  PLATFORM_READERS,
  geoPointOfLatLng,
  noOpenReasonFor,
  openTargetsFor,
  platformReaderFor,
  type ActivityRow,
  type ComputeRegionRow,
  type DemandRow,
  type EconomicOpen,
  type EconomicSurface,
  type FleetRow,
  type FulfilmentRow,
  type NoOpenReason,
  type PlatformReadAt,
  type PlatformReadContext,
  type PlatformReader,
  type PlatformReaderId,
  type SupplierRow,
  type SupplyRow,
} from "./economy";

export {
  MAX_REPORTED_WARNINGS,
  feedOfFrame,
  followCenter,
  followedView,
  historyBefore,
  replayFeeds,
  replayLatest,
  trailFor,
  trailsFrom,
  warningDegradations,
  type TrailPolicy,
  type TrailSet,
} from "./replay";

export {
  WORLDVIEW_SOURCES,
  WORLDVIEW_STREAM_ROOT,
  WEATHER_ANCHORS,
  weatherPointsFor,
  ADSB_LOL_MAX_RADIUS_NM,
  USGS_EPICENTRE_UNCERTAINTY_FLOOR_M,
  METAR_STATION_UNCERTAINTY_FLOOR_M,
  NOAA_METAR_LICENCE,
  fetchableSources,
  upstreamRequestFor,
  worldviewSource,
  type WorldviewLayerId,
  type WorldviewSourceEntry,
  type UpstreamRequest,
  type WorldviewFeed,
  type WeatherPoint,
} from "./sources";

export {
  WORLDVIEW_ADAPTERS,
  ADSB_POSITION_TTL_MS,
  ADSB_UNKNOWN_CONTAINMENT_M,
  USGS_FEED_WINDOW_MS,
  AIS_POSITION_TTL_MS,
  AIS_POSITION_UNCERTAINTY_FLOOR_M,
  TLE_DRAWN_FOR_MS,
  TLE_EPOCH_UNCERTAINTY_FLOOR_M,
  adapterFor,
  aisColumns,
  aisRowObservation,
  normalizeAdsbLolAircraft,
  normalizeCelestrakTle,
  normalizeFirmsFires,
  normalizeMarineCadastreAis,
  normalizeNoaaMetarWeather,
  pressureAtHeightHpa,
  relativeHumidityPercent,
  normalizeUsgsEarthquakes,
  type ArchiveSlice,
  type NormalizeContext,
  type NormalizedFrames,
  type UpstreamBodyKind,
  type WorldviewAdapter,
} from "./adapters";

export {
  PROJECTIONS,
  makeProjector,
  pathData,
  projectRing,
  projectorDegradations,
  worldWidthPx,
  type ProjectedRing,
  type ProjectionId,
  type Projector,
  type ScreenPoint,
} from "./project";

export {
  SVG_BACKEND_CAPABILITIES,
  SVG_BACKEND_ID,
  SvgGeoRenderBackend,
  composeSvg,
  renderSvgFrame,
  type SvgBackendInput,
  type SvgFrame,
} from "./backend-svg";

export {
  DEFAULT_LAYERS,
  WORLDVIEW_POLICIES,
  WORLDVIEW_TRAIL_POLICIES,
  trailPolicyFor,
  allLayers,
  buildWorldviewSnapshot,
  coverageOf,
  sourceForLayer,
  type CoverageReason,
  type CoverageStatement,
  type LayerStatus,
  type SourceFeed,
  type WorldviewRequestInput,
  type WorldviewSnapshot,
} from "./snapshot";

export { ROUTED_SURFACES, pathForOpen } from "./routes";
