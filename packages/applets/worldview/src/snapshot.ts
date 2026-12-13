/**
 * **THE SNAPSHOT — every source's frames and health in, one honest picture out. Pure.**
 *
 * ## The thing this module exists to prevent
 *
 * > *An empty globe that claims to show the world is worse than a page that says it cannot.*
 *
 * The failure is specific: a surface fetches four feeds, three of them fail for three different
 * reasons — no key, licence never read, upstream 502 — and it draws the fourth on a beautiful globe.
 * Nothing about that picture distinguishes "there are no fires in California" from "nobody set
 * `FIRMS_MAP_KEY`". `geo-core` already models the difference (`assessSource` → eight states,
 * `mayServe` and `mustDisplay` independent, `ingestReport` partitioning every source into `serving`
 * and `withheld`); this module's whole job is to make the surface *unable* to lose it. So:
 *
 * - a layer's marks are drawn **iff** its source report says `mayServe`, and the report travels
 *   beside the marks in {@link LayerStatus};
 * - `mustDisplay` is carried per layer AND aggregated, so a chip cannot be dropped while the cached
 *   data behind it is still on screen — `serving-stale` is exactly that case;
 * - the sources this platform REFUSES to fetch appear in the output with the reason, because a layer
 *   missing for a licence and a layer missing because nobody built it look identical otherwise;
 * - {@link WorldviewSnapshot.coverage} states in words what the picture is not showing, assembled
 *   from the reports rather than written by hand.
 *
 * ## Pure, and `now` is a parameter
 *
 * No `fetch`, no `Date.now()`, no `Math.random()` — the same constraint `geo-core` holds itself to,
 * for the same reason: a snapshot that read the clock could not be replayed, and "what did the map
 * claim about its sources last Tuesday" is exactly the question a situational surface has to be able
 * to answer. The cohort's seed is an argument too, so two viewers of the same instant see the same
 * picture.
 */
import {
  assessSource,
  collectAttribution,
  freshnessOf,
  ingestAdmitsLive,
  ingestFreshness,
  ingestReport,
  observationFreshness,
  planRender,
  type GeoObservation,
  type GeoTrack,
  type IngestReport,
  type LinearRing,
  type RenderFeature,
  type RenderPolicy,
  type RenderReport,
  type RenderRequest,
  type SourceDegradation,
  type SourceReport,
  type SourceRuntime,
  type ViewState,
} from "@commandagi/geo-core";
import { selectCohort, type Contact } from "./cohort.js";
import { trailsFrom, type TrailPolicy } from "./replay.js";
import { SvgGeoRenderBackend, composeSvg } from "./backend-svg.js";
import type { ProjectionId } from "./project.js";
import {
  WORLDVIEW_SOURCES,
  worldviewSource,
  type WorldviewLayerId,
  type WorldviewSourceEntry,
} from "./sources.js";

// ─── policies ────────────────────────────────────────────────────────────────

/**
 * ONE RENDER POLICY PER LAYER, and the differences between them are the argument for having any.
 *
 * Earthquakes get `uncertainty: "ring"` because a 5 km declared floor around an epicentre is a
 * material part of the claim. Aircraft get `staleness: "badge"` because a stale aircraft is the one
 * dangerous mark on the map — at 250 m/s a two-minute-old dot is 30 km from the aeroplane, and
 * hiding it would silently delete an aircraft that is really there. Weather is `grade: "badge"`
 * throughout because every value in it is a model nowcast, and a surface that draws a model output
 * identically to a measurement has asserted more than its source did.
 *
 * `maxFeatures` differs per layer for the same reason it exists at all: 800 aircraft is a legible
 * picture of an air corridor and 800 weather anchors would be 800 marks over 34 places.
 */
export const WORLDVIEW_POLICIES: Readonly<Record<WorldviewLayerId, RenderPolicy>> = {
  earthquakes: {
    id: "worldview/earthquakes",
    lod: { minZoom: 0, maxZoom: 24, maxFeatures: 500, simplifyToleranceM: 0 },
    symbology: { mark: "symbol", valueAttribute: "magnitude", rampId: "accent-mono", opacity: 0.9 },
    uncertainty: "ring",
    staleness: "dim",
    grade: "badge",
  },
  fires: {
    id: "worldview/fires",
    lod: { minZoom: 0, maxZoom: 24, maxFeatures: 1500, simplifyToleranceM: 0 },
    symbology: {
      mark: "symbol",
      valueAttribute: "firePowerMW",
      rampId: "accent-mono",
      opacity: 0.85,
    },
    uncertainty: "hidden",
    staleness: "badge",
    grade: "badge",
  },
  aircraft: {
    id: "worldview/aircraft",
    lod: { minZoom: 0, maxZoom: 24, maxFeatures: 800, simplifyToleranceM: 0 },
    symbology: { mark: "marker", opacity: 0.95 },
    uncertainty: "ring",
    staleness: "badge",
    grade: "badge",
  },
  weather: {
    id: "worldview/weather",
    lod: { minZoom: 0, maxZoom: 24, maxFeatures: 64, simplifyToleranceM: 0 },
    symbology: {
      mark: "symbol",
      valueAttribute: "temperatureC",
      rampId: "accent-mono",
      opacity: 0.9,
    },
    uncertainty: "hidden",
    staleness: "badge",
    grade: "badge",
  },
  // The refused layers have policies so that adding a cleared provider later is a registry change
  // and not a render change — and so that a policy for a layer nobody can draw is visibly present
  // rather than a hole somebody fills in with a default.
  ships: {
    id: "worldview/ships",
    lod: { minZoom: 0, maxZoom: 24, maxFeatures: 2000, simplifyToleranceM: 0 },
    symbology: { mark: "marker", opacity: 0.95 },
    uncertainty: "ring",
    staleness: "badge",
    grade: "badge",
  },
  // The archive's vessels: a replay of a recorded day, drawn as the live layer would draw them.
  "ships-archive": {
    id: "worldview/ships-archive",
    lod: { minZoom: 0, maxZoom: 24, maxFeatures: 2000, simplifyToleranceM: 0 },
    symbology: { mark: "marker", opacity: 0.95 },
    uncertainty: "ring",
    staleness: "badge",
    grade: "badge",
  },
  satellites: {
    id: "worldview/satellites",
    lod: { minZoom: 0, maxZoom: 24, maxFeatures: 400, simplifyToleranceM: 0 },
    symbology: { mark: "marker", opacity: 0.9 },
    uncertainty: "hidden",
    staleness: "badge",
    grade: "badge",
  },
  traffic: {
    id: "worldview/traffic",
    lod: { minZoom: 6, maxZoom: 24, maxFeatures: 2000, simplifyToleranceM: 50 },
    symbology: { mark: "marker", opacity: 0.9 },
    uncertainty: "hidden",
    staleness: "badge",
    grade: "badge",
  },
  cables: {
    id: "worldview/cables",
    lod: { minZoom: 0, maxZoom: 24, maxFeatures: 600, simplifyToleranceM: 2000 },
    symbology: { mark: "marker", opacity: 0.8 },
    uncertainty: "hidden",
    staleness: "hidden",
    grade: "badge",
  },
  "flights-opensky": {
    id: "worldview/flights-opensky",
    lod: { minZoom: 0, maxZoom: 24, maxFeatures: 800, simplifyToleranceM: 0 },
    symbology: { mark: "marker", opacity: 0.95 },
    uncertainty: "ring",
    staleness: "badge",
    grade: "badge",
  },
  // The economic layers. `uncertainty: "ring"` on three of them is not decoration: a thread pin, an
  // order's declared radius and a robot's reported accuracy are each a claim about how well the
  // position is known, and drawing all three as identical dots would erase the difference between a
  // surveyed fix and a place somebody typed.
  activity: {
    id: "worldview/activity",
    lod: { minZoom: 0, maxZoom: 24, maxFeatures: 600, simplifyToleranceM: 0 },
    symbology: { mark: "marker", opacity: 0.9 },
    uncertainty: "ring",
    staleness: "dim",
    grade: "badge",
  },
  demand: {
    id: "worldview/demand",
    lod: { minZoom: 0, maxZoom: 24, maxFeatures: 600, simplifyToleranceM: 0 },
    // NO NUMERIC VALUE CHANNEL, and that is a consequence of the price becoming EXACT. These marks
    // used to size themselves by `priceMinor`, a whole-credit integer off the `orders` mirror; the
    // rows now carry the tape's own decimal STRING, and `valueOf` reads numbers only. Leaving
    // `valueAttribute: "priceMinor"` here would have been a policy naming a key no observation
    // carries — a dead reference that renders identically to this one and says something false.
    symbology: { mark: "symbol", rampId: "accent-mono", opacity: 0.9 },
    uncertainty: "ring",
    staleness: "badge",
    grade: "badge",
  },
  fleet: {
    id: "worldview/fleet",
    lod: { minZoom: 0, maxZoom: 24, maxFeatures: 400, simplifyToleranceM: 0 },
    symbology: { mark: "marker", opacity: 1 },
    uncertainty: "ring",
    staleness: "badge",
    grade: "badge",
  },
  supply: {
    id: "worldview/supply",
    lod: { minZoom: 0, maxZoom: 24, maxFeatures: 600, simplifyToleranceM: 0 },
    // NO NUMERIC VALUE CHANNEL, and that is a consequence of the price becoming EXACT. These marks
    // used to size themselves by `priceMinor`, a whole-credit integer off the `orders` mirror; the
    // rows now carry the tape's own decimal STRING, and `valueOf` reads numbers only. Leaving
    // `valueAttribute: "priceMinor"` here would have been a policy naming a key no observation
    // carries — a dead reference that renders identically to this one and says something false.
    symbology: { mark: "symbol", rampId: "accent-mono", opacity: 0.9 },
    uncertainty: "ring",
    staleness: "badge",
    grade: "badge",
  },
  suppliers: {
    id: "worldview/suppliers",
    lod: { minZoom: 0, maxZoom: 24, maxFeatures: 400, simplifyToleranceM: 0 },
    symbology: { mark: "marker", opacity: 1 },
    // The ring is the pin's reported ACCURACY. The supplier's declared serve radius is a market term
    // and is deliberately NOT drawn as this ring — one circle cannot mean two things.
    uncertainty: "ring",
    staleness: "badge",
    grade: "badge",
  },
  fulfilment: {
    id: "worldview/fulfilment",
    lod: { minZoom: 0, maxZoom: 24, maxFeatures: 600, simplifyToleranceM: 0 },
    // NO NUMERIC VALUE CHANNEL, for the reason `demand` and `supply` above give: the fill's price
    // is now the tape's own exact decimal STRING and `valueOf` reads numbers only, so
    // `valueAttribute: "priceMinor"` named a key no observation carries.
    symbology: { mark: "symbol", rampId: "accent-mono", opacity: 0.85 },
    uncertainty: "ring",
    // A fill does not go stale — it happened. `hidden` is a claim about the object, not a display
    // preference: dimming a completed trade would suggest it had become less true.
    staleness: "hidden",
    grade: "badge",
  },
  compute: {
    id: "worldview/compute",
    lod: { minZoom: 0, maxZoom: 24, maxFeatures: 64, simplifyToleranceM: 0 },
    symbology: { mark: "symbol", valueAttribute: "active", rampId: "accent-mono", opacity: 0.9 },
    // The 60 km extent is the CLAIM — a cloud region is a metropolitan area — so it is drawn.
    uncertainty: "ring",
    staleness: "hidden",
    grade: "badge",
  },
};

/**
 * WHICH LAYERS HAVE A TRAIL, and what a break in one means — declared per layer, absent by default.
 *
 * A trail is only meaningful for an entity that PERSISTS and MOVES, so this table has one row today.
 * An earthquake does not move (a second event at the same place is a second earthquake), a fire
 * detection is a pixel that was hot on one overpass, and a weather anchor is a fixed sample point;
 * drawing a line between two of any of those would invent a journey nobody made. Absence from this
 * table is therefore a claim, not an omission.
 *
 * `gapThresholdMs` is a property of the SOURCE and not of the display: adsb.lol is polled every ten
 * seconds, so two minutes of silence means the aircraft left receiver coverage rather than that it
 * flew in a straight line. `GeoTrack.gaps` records each one so a renderer can break the line instead
 * of drawing through a coverage hole — which is the specific lie a trail is most likely to tell.
 */
export const WORLDVIEW_TRAIL_POLICIES: Readonly<Partial<Record<WorldviewLayerId, TrailPolicy>>> = {
  aircraft: { gapThresholdMs: 120_000, minPoints: 2, maxTrails: 200 },
  // AN EMBODIMENT PERSISTS AND MOVES, which is the criterion above, so it earns a trail on the same
  // rule the aircraft layer does — and it did not have one, which was a hole rather than a decision.
  // The gap threshold is the SOURCE's, exactly as aircraft's is: the fleet source declares a 15 s
  // expected period and a 2 min TTL, so five minutes of silence means the machine stopped reporting
  // rather than that it drove in a straight line. `maxTrails` is small because a fleet is small; an
  // account with more embodiments than this has a fleet view, not a map.
  fleet: { gapThresholdMs: 300_000, minPoints: 2, maxTrails: 50 },
  // A supplier is a person or a vehicle and moves for the same reason. The threshold is longer
  // because a presence row is rewritten on a heartbeat rather than on a fix, so a quiet ten minutes
  // is ordinary rather than evidence of a coverage hole.
  suppliers: { gapThresholdMs: 600_000, minPoints: 2, maxTrails: 100 },
};

/**
 * The render policy a TRAIL pass runs under, derived from the layer's own.
 *
 * Derived rather than declared so a layer cannot acquire a trail whose symbology has drifted from its
 * marks. Two overrides, and both are refusals rather than choices: `uncertainty: "hidden"` because a
 * track's uncertainty is per-vertex and one ring at the head would be read as the whole track's
 * (`backend-svg.ts` reports the omission when a policy asks anyway), and `mark: "marker"` because a
 * value-scaled symbol is meaningless for a line.
 */
export function trailPolicyFor(layerId: WorldviewLayerId): RenderPolicy {
  const base = policyFor(layerId);
  return {
    ...base,
    id: `${base.id}/trail`,
    lod: { ...base.lod, maxFeatures: WORLDVIEW_TRAIL_POLICIES[layerId]?.maxTrails ?? base.lod.maxFeatures },
    symbology: { ...base.symbology, mark: "marker" },
    uncertainty: "hidden",
  };
}

/**
 * The layers a viewer sees on before touching anything.
 *
 * Everything this platform may lawfully draw for ANYONE — so the two account-scoped economic layers
 * (`demand`, `fleet`) are deliberately absent: turning them on by default would show every signed-out
 * visitor an ACCOUNT REQUIRED chip for a layer they never asked for, which is noise rather than
 * honesty. They are offered by `allLayers()` and a signed-in viewer switches them on. The invariant a
 * test holds is the sharper one: every cleared layer that is NOT a default is account-scoped, so a
 * layer can never be quietly dropped from the default set for some other reason.
 */
export const DEFAULT_LAYERS: readonly WorldviewLayerId[] = [
  "earthquakes",
  "fires",
  "aircraft",
  "weather",
  "satellites",
  "activity",
  "compute",
];

// ─── inputs ──────────────────────────────────────────────────────────────────

/** What one poller learned about one source. The I/O layer's entire contribution. */
export interface SourceFeed {
  readonly sourceId: string;
  readonly runtime: SourceRuntime;
  readonly observations: readonly GeoObservation[];
  /** Faults the poller itself saw — an adapter warning, a non-200, a body that would not parse. */
  readonly degradations?: readonly SourceDegradation[];
  /**
   * THE RECORDED WINDOW BEHIND this frame — every distinct observation the source's `.jsonl`
   * integral holds for the window the reader asked for, oldest first, deduplicated.
   *
   * Separate from `observations` on purpose: the current frame is what a layer's MARKS are and the
   * window is what its TRAILS are. Merging them would put a two-minute-old aircraft on the map as a
   * live contact, which is the one mark on a situational display that must never be ambiguous.
   *
   * Absent means the caller asked for no history, not that none was recorded — a surface says
   * "trails off", never "this aircraft has never moved".
   */
  readonly history?: readonly GeoObservation[];
}

export interface WorldviewRequestInput {
  readonly view: ViewState;
  readonly viewportPx: { readonly width: number; readonly height: number };
  readonly projection: ProjectionId;
  /** Which layers the viewer asked for. A layer with no feed still appears in the output, unserved. */
  readonly layers: readonly WorldviewLayerId[];
  /** Public-domain basemap rings. Empty is honest and produces a graticule; see `backend-svg.ts`. */
  readonly land: readonly LinearRing[];
  readonly feeds: readonly SourceFeed[];
  readonly now: number;
  /** Stable per surface, so two viewers of the same feed at the same instant see the same cohort. */
  readonly cohortSeed: string;
}

// ─── outputs ─────────────────────────────────────────────────────────────────

/** One layer's whole truth: what was drawn, what was not, and what the viewer must be told. */
export interface LayerStatus {
  readonly layerId: WorldviewLayerId;
  readonly sourceId: string;
  readonly title: string;
  /** What this source cannot tell you. Always present — `MatrixStream.limits`' rule. */
  readonly limits: string;
  readonly report: SourceReport;
  /** Present only for a layer that was actually rendered. */
  readonly render?: RenderReport;
  /** Marks on screen. */
  readonly drawn: number;
  /** Observations inside the view before the cohort budget. `drawn < considered` means marks are missing. */
  readonly considered: number;
  /** Inside the view and not carried by the cohort. */
  readonly droppedForBudget: number;
  /**
   * The trails drawn for this layer, and what the trail budget excluded.
   *
   * Absent when the layer declares no trail policy or the caller sent no history — which are
   * different facts and both are legible from the layer's row: a layer absent from
   * {@link WORLDVIEW_TRAIL_POLICIES} never has trails, one present with `trails: undefined` was sent
   * no window.
   */
  readonly trails?: {
    readonly drawn: number;
    readonly droppedForBudget: number;
    readonly report: RenderReport;
  };
  /** The env var an operator must push, when the state is `key-required`. */
  readonly credentialEnvVar?: string;
  /**
   * Why the licence blocks, when the state is `licence-blocked`, `licence-absent` or
   * `licence-unread`. Present for every non-`cleared` clearance, so a viewer is never shown a layer
   * that is missing for a licence reason without being shown the reason.
   */
  readonly clearanceDetail?: string;
  /** Why an account is needed, when the state is `account-required`. From the readiness declaration. */
  readonly accountScopeReason?: string;
}

/**
 * WHY THE PICTURE IS NOT COMPLETE — one typed reason, not a sentence.
 *
 * This used to be an English string built here, and that made a domain-neutral engine the author of
 * user-facing copy: `deployments/platform/cloudflare/web-app-worker` rendered it verbatim, so the honesty panel — the most important thing
 * on the page, because it is what says what the map is NOT showing — stayed English inside a Spanish
 * or Chinese page and there was no seam at which it could ever stop being English.
 *
 * A reason is now WHAT IS TRUE (a layer, a state, the numbers that decided it) and the surface says
 * it. That is the same boundary `.old/docs/product/I18N.md` §1b draws for a typed refusal, and the same
 * one this repo applies to `TransferRefusal` and to `RequiredGrant.reason`: the engine emits a code,
 * the web maps the code to a catalog key.
 *
 * The fields that STAY strings are the ones that are data rather than copy: `clearanceDetail` quotes
 * the licence clause, `lastError` is what the upstream said, `title` is the layer's declared name,
 * and `code`/`detail` on a render degradation come from `@commandagi/2d-core`' RenderReport. None
 * of those is ours to translate.
 */
export type CoverageReason =
  | {
      readonly kind: "key-required";
      readonly layerId: WorldviewLayerId;
      readonly title: string;
      readonly credentialEnvVar?: string;
    }
  | {
      readonly kind: "licence-blocked";
      readonly layerId: WorldviewLayerId;
      readonly title: string;
      readonly clearanceDetail?: string;
    }
  | {
      readonly kind: "licence-absent";
      readonly layerId: WorldviewLayerId;
      readonly title: string;
      readonly clearanceDetail?: string;
    }
  | {
      readonly kind: "licence-unread";
      readonly layerId: WorldviewLayerId;
      readonly title: string;
      readonly clearanceDetail?: string;
    }
  | {
      readonly kind: "account-required";
      readonly layerId: WorldviewLayerId;
      readonly title: string;
      /** What the viewer must do, in the registry's own words. Data, not copy — see this type's doc. */
      readonly reason?: string;
    }
  | {
      readonly kind: "failing";
      readonly layerId: WorldviewLayerId;
      readonly title: string;
      readonly lastError?: string;
    }
  | {
      readonly kind: "serving-stale";
      readonly layerId: WorldviewLayerId;
      readonly title: string;
      readonly ageMinutes?: number;
    }
  | { readonly kind: "withdrawn"; readonly layerId: WorldviewLayerId; readonly title: string }
  | { readonly kind: "unknown"; readonly layerId: WorldviewLayerId; readonly title: string }
  | {
      readonly kind: "over-budget";
      readonly layerId: WorldviewLayerId;
      readonly title: string;
      readonly dropped: number;
      readonly considered: number;
      readonly budget: number;
    }
  /** A degradation about the FRAME (the basemap, the projection), reported by code alone. */
  | { readonly kind: "render-degraded"; readonly code: string; readonly detail: string }
  | {
      readonly kind: "trails-over-budget";
      readonly layerId: WorldviewLayerId;
      readonly title: string;
      readonly dropped: number;
      readonly drawn: number;
    }
  /** A degradation on a layer's TRAIL pass — named to the layer, because a track is a layer's. */
  | {
      readonly kind: "trail-degraded";
      readonly layerId: WorldviewLayerId;
      readonly title: string;
      readonly code: string;
      readonly detail: string;
    };

/** The reasons a surface is obliged to say out loud. Assembled, never hand-written. */
export interface CoverageStatement {
  /** True only when every requested layer is `live` and nothing was dropped for budget. */
  readonly complete: boolean;
  /** One entry per reason the picture is not complete, in severity order. */
  readonly reasons: readonly CoverageReason[];
}

export interface WorldviewSnapshot {
  readonly svg: string;
  readonly layers: readonly LayerStatus[];
  readonly ingest: IngestReport;
  /** The credit lines this frame is obliged to display, from the sources that actually contributed. */
  readonly attribution: readonly string[];
  readonly coverage: CoverageStatement;
  /** `fresh` · `stale` · `unknown` for the surface as a whole. */
  readonly freshness: ReturnType<typeof ingestFreshness>;
  /** Whether the surface may call itself live, and — when it may not — which sources say otherwise. */
  readonly live: { readonly ok: boolean; readonly reason: string };
}

// ─── the assembly ────────────────────────────────────────────────────────────

function policyFor(layerId: WorldviewLayerId): RenderPolicy {
  const p = WORLDVIEW_POLICIES[layerId];
  if (!p)
    throw new Error(`worldview: no render policy declared for layer ${JSON.stringify(layerId)}`);
  return p;
}

/** The numeric channel a layer's symbology drives its mark size from, when the observation has one. */
function valueOf(o: GeoObservation, policy: RenderPolicy): number | undefined {
  const key = policy.symbology.valueAttribute;
  if (!key) return undefined;
  const v = o.attributes?.[key]?.value;
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/** A short human label for a mark's `<title>` — the source's own words, never a generated sentence. */
function labelOf(o: GeoObservation): string | undefined {
  const a = o.attributes;
  if (!a) return undefined;
  for (const key of ["callsign", "registration", "place", "anchor"]) {
    const v = a[key]?.value;
    if (typeof v === "string" && v.length > 0) return v;
  }
  const mag = a.magnitude?.value;
  if (typeof mag === "number") return `M ${mag.toFixed(1)}`;
  const frp = a.firePowerMW?.value;
  if (typeof frp === "number") return `${frp.toFixed(0)} MW`;
  return undefined;
}

/**
 * BUILD THE SNAPSHOT.
 *
 * Order matters and is fixed:
 *
 * 1. assess every requested layer's source — including the ones with no feed and the ones that are
 *    blocked, so the output's layer list is the *requested* set and never the *working* set;
 * 2. render only the layers whose report says `mayServe`, one backend pass per layer so each keeps
 *    its own policy and its own `RenderReport`;
 * 3. compose one document;
 * 4. state the coverage from the reports, not from whether the picture looks full.
 */
export function buildWorldviewSnapshot(input: WorldviewRequestInput): WorldviewSnapshot {
  const feedBySource = new Map(input.feeds.map((f) => [f.sourceId, f]));
  const entries: WorldviewSourceEntry[] = input.layers.map((layerId) => {
    const entry = WORLDVIEW_SOURCES.find((e) => e.layerId === layerId);
    if (!entry)
      throw new Error(`worldview: no source declared for layer ${JSON.stringify(layerId)}`);
    return entry;
  });

  const statuses: LayerStatus[] = [];
  const reports: SourceReport[] = [];
  const parts: string[] = [];
  let drewBasemap = false;

  for (const entry of entries) {
    const feed = feedBySource.get(entry.source.id);
    // A layer with no feed is not an error and must not be silently omitted: `assessSource` grades
    // "nothing has ever arrived" as `unknown`, which is a state the surface shows, and a blocked
    // source has no feed by construction.
    const runtime: SourceRuntime = feed?.runtime ?? {};
    const report = assessSource(entry.source, entry.readiness, runtime, input.now);
    const extra = feed?.degradations ?? [];
    const withExtra: SourceReport =
      extra.length === 0 ? report : { ...report, degradations: [...report.degradations, ...extra] };
    reports.push(withExtra);

    const policy = policyFor(entry.layerId);
    const observations = report.mayServe ? (feed?.observations ?? []) : [];

    const contacts: Contact[] = [];
    const byFeature = new Map<string, GeoObservation>();
    for (const o of observations) {
      if (!o.position || !o.entity) continue;
      contacts.push({ ref: o.entity, at: o.position.point });
      byFeature.set(`${o.entity.kind}:${o.entity.id}`, o);
    }

    const cohort = selectCohort(contacts, input.view, input.viewportPx, {
      capacity: policy.lod.maxFeatures,
      seed: `${input.cohortSeed}:${entry.layerId}`,
    });

    const features: RenderFeature[] = [];
    for (const c of cohort.selected) {
      const featureId = `${c.ref.kind}:${c.ref.id}`;
      const o = byFeature.get(featureId);
      if (!o) continue;
      const value = valueOf(o, policy);
      const label = labelOf(o);
      features.push({
        featureId,
        entityId: c.ref.id,
        // WHERE IT IS, on the feature itself. `c.at` is the cohort's copy of `o.position.point`, and
        // it is the observation's own coordinate — a position is a function of observations
        // (`geo-core`'s rule 2), never a value this module derives.
        geometry: { kind: "point", at: c.at },
        ...(value !== undefined ? { value } : {}),
        grade: o.grade,
        freshness: freshnessOf(o, input.now, entry.source.defaultTtlMs),
        ...(o.position?.uncertainty.horizontalM !== undefined
          ? { uncertaintyM: o.position.uncertainty.horizontalM }
          : {}),
        ...(label !== undefined ? { label } : {}),
        lineage: [o.observationId],
      });
    }

    // ── TRAILS: the recorded window, replayed into one polyline per entity ──
    //
    // Built from the SAME observations everything else reads — `feed.history` is the source's own
    // `.jsonl` integral, deduplicated — so a trail costs no subscription, no per-entity poll and no
    // second store. That is the whole argument for building the stream substrate before the product
    // capability: follow and trails fall out of a recorded stream, and out of nothing else.
    const trailPolicy = WORLDVIEW_TRAIL_POLICIES[entry.layerId];
    const window = report.mayServe ? (feed?.history ?? []) : [];
    let trailSet: { trails: readonly GeoTrack[]; droppedForBudget: number } | undefined;
    if (trailPolicy && window.length > 0) {
      // The current frame is part of the path too: a trail that stopped at the previous poll would
      // always be one tick behind the mark it belongs to.
      const seen = new Set(window.map((o) => o.observationId));
      const all = [...window, ...observations.filter((o) => !seen.has(o.observationId))];
      trailSet = trailsFrom(all, trailPolicy);
    }

    let render: RenderReport | undefined;
    if (report.mayServe) {
      const request: RenderRequest = {
        policy,
        zoom: input.view.zoom,
        viewportPx: input.viewportPx,
        features,
        attribution: collectAttribution([entry.source]),
      };
      const backend = new SvgGeoRenderBackend({
        projection: input.projection,
        view: input.view,
        viewportPx: input.viewportPx,
        land: input.land,
        layerId: entry.layerId,
        drawBasemap: !drewBasemap,
      });
      render = backend.render(request, planRender(request));
      parts.push(backend.innerMarkup());
      drewBasemap = true;
    }

    let trails: LayerStatus["trails"];
    if (trailSet && trailSet.trails.length > 0) {
      // A SECOND PASS with its own policy rather than trail features smuggled into the mark pass: a
      // pass has one policy, and the uncertainty and symbology treatments genuinely differ. Its own
      // `RenderReport` is what lets a limb clip or an antimeridian split on a track be reported as a
      // fact about the track rather than blamed on the marks.
      const trailFeatures: RenderFeature[] = trailSet.trails.map((t) => {
        const last = t.points[t.points.length - 1]!;
        return {
          featureId: `trail:${t.entity.kind}:${t.entity.id}`,
          entityId: t.entity.id,
          geometry: { kind: "path", points: t.points.map((p) => p.point) },
          grade: last.grade,
          // The trail's freshness is its NEWEST point's — a track whose head is two minutes old is a
          // stale track however long its tail is. `observationFreshness` rather than `freshnessOf`
          // because a `TrackPoint` is not an observation and assembling a fake one to satisfy a
          // signature would be a second, wronger record of the same fact.
          freshness: observationFreshness({ occurredAt: last.at }, input.now, entry.source.defaultTtlMs),
          lineage: t.points.map((p) => p.observationId),
        };
      });
      const trailRequest: RenderRequest = {
        policy: trailPolicyFor(entry.layerId),
        zoom: input.view.zoom,
        viewportPx: input.viewportPx,
        features: trailFeatures,
        attribution: collectAttribution([entry.source]),
      };
      const trailBackend = new SvgGeoRenderBackend({
        projection: input.projection,
        view: input.view,
        viewportPx: input.viewportPx,
        land: input.land,
        layerId: entry.layerId,
        drawBasemap: !drewBasemap,
      });
      const trailReport = trailBackend.render(trailRequest, planRender(trailRequest));
      parts.push(trailBackend.innerMarkup());
      drewBasemap = true;
      trails = {
        drawn: trailReport.drawn,
        droppedForBudget: trailSet.droppedForBudget,
        report: trailReport,
      };
    }

    statuses.push({
      layerId: entry.layerId,
      sourceId: entry.source.id,
      title: entry.title,
      limits: entry.limits,
      report: withExtra,
      ...(render ? { render } : {}),
      drawn: render?.drawn ?? 0,
      considered: cohort.considered,
      droppedForBudget: cohort.dropped,
      ...(trails ? { trails } : {}),
      ...(entry.readiness.credential
        ? { credentialEnvVar: entry.readiness.credential.envVar }
        : {}),
      ...(entry.readiness.clearance.state !== "cleared"
        ? { clearanceDetail: entry.readiness.clearance.detail }
        : {}),
      ...(entry.readiness.accountScope
        ? { accountScopeReason: entry.readiness.accountScope.reason }
        : {}),
    });
  }

  // Every layer was withheld, so nothing drew the basemap. Draw it alone rather than emit an empty
  // document: a graticule with a "no source is serving" panel beside it is the honest picture, and an
  // empty `<svg>` would read as a loading state.
  if (!drewBasemap) {
    const bare = new SvgGeoRenderBackend({
      projection: input.projection,
      view: input.view,
      viewportPx: input.viewportPx,
      land: input.land,
    });
    const request: RenderRequest = {
      policy: policyFor(entries[0]?.layerId ?? "earthquakes"),
      zoom: input.view.zoom,
      viewportPx: input.viewportPx,
      features: [],
      attribution: [],
    };
    bare.render(request, planRender(request));
    parts.push(bare.innerMarkup());
  }

  const ingest = ingestReport(reports);
  return {
    svg: composeSvg(input.viewportPx, input.projection, parts),
    layers: statuses,
    ingest,
    attribution: ingest.attribution,
    coverage: coverageOf(statuses, ingest),
    freshness: ingestFreshness(ingest),
    live: ingestAdmitsLive(ingest),
  };
}

/**
 * TURN THE REPORTS INTO TYPED REASONS.
 *
 * Derived, never authored: a hand-written "some data may be unavailable" is a sentence that stays
 * true forever and therefore says nothing. Each entry here names a layer, its state, and the specific
 * remedy or reason — the env var to push, the clause that blocks, the count that was dropped. The
 * WORDS are the surface's ({@link CoverageReason}); what is true is this function's.
 *
 * `complete` is deliberately strict. A layer that is serving stale data inside its window is drawn
 * *and* makes the picture incomplete, because those two facts are independent and collapsing them is
 * exactly the `mayServe`/`mustDisplay` conflation `availability.ts` was written to stop.
 */
export function coverageOf(
  statuses: readonly LayerStatus[],
  ingest: IngestReport,
): CoverageStatement {
  const reasons: CoverageReason[] = [];
  for (const s of statuses) {
    const at = { layerId: s.layerId, title: s.title };
    switch (s.report.availability) {
      case "live":
        break;
      case "account-required":
        // A DISTINCT reason from `key-required`, and the remedy is the viewer's rather than the
        // operator's: signing in fixes this and pushing a secret does not. Collapsing the two would
        // tell a signed-out visitor to go and configure a server.
        reasons.push({
          kind: "account-required",
          ...at,
          ...(s.accountScopeReason === undefined ? {} : { reason: s.accountScopeReason }),
        });
        break;
      case "key-required":
        reasons.push({
          kind: "key-required",
          ...at,
          ...(s.credentialEnvVar === undefined ? {} : { credentialEnvVar: s.credentialEnvVar }),
        });
        break;
      case "licence-blocked":
        reasons.push({
          kind: "licence-blocked",
          ...at,
          ...(s.clearanceDetail === undefined ? {} : { clearanceDetail: s.clearanceDetail }),
        });
        break;
      case "licence-absent":
        // A DISTINCT reason from `licence-unread`, and the distinction is the whole point.
        // "Nobody has cleared the terms" tells a reader the remedy is ten minutes of reading; there
        // is nothing to read, and the only way out is the publisher answering in writing. Two codes,
        // so the surface cannot collapse them into one sentence by accident.
        reasons.push({
          kind: "licence-absent",
          ...at,
          ...(s.clearanceDetail === undefined ? {} : { clearanceDetail: s.clearanceDetail }),
        });
        break;
      case "licence-unread":
        reasons.push({
          kind: "licence-unread",
          ...at,
          ...(s.clearanceDetail === undefined ? {} : { clearanceDetail: s.clearanceDetail }),
        });
        break;
      case "failing":
        reasons.push({
          kind: "failing",
          ...at,
          ...(s.report.health.lastError === undefined
            ? {}
            : { lastError: s.report.health.lastError }),
        });
        break;
      case "serving-stale":
        reasons.push({
          kind: "serving-stale",
          ...at,
          ...(s.report.ageMs === undefined
            ? {}
            : { ageMinutes: Math.round(s.report.ageMs / 60000) }),
        });
        break;
      case "withdrawn":
        reasons.push({ kind: "withdrawn", ...at });
        break;
      case "unknown":
        reasons.push({ kind: "unknown", ...at });
        break;
      default: {
        // NOT defensive decoration. This switch is what turns a source report into what the page
        // says, and its previous form simply had no branch for a state it did not know — so a layer
        // in that state was withheld from the picture and named in NO reason, which is the
        // "indistinguishable from a cleared source" failure wearing its quietest costume. The `never`
        // binding means a new availability state does not COMPILE without somebody deciding what to
        // tell a viewer; the throw covers a value that reached here from outside the type.
        const unhandled: never = s.report.availability;
        throw new Error(
          `coverageOf: no reason for availability ${JSON.stringify(unhandled as string)} on layer ` +
            `${s.layerId} — a state with nothing to say about it is a gap the viewer cannot see`,
        );
      }
    }
    if (s.trails && s.trails.droppedForBudget > 0) {
      reasons.push({
        kind: "trails-over-budget",
        ...at,
        dropped: s.trails.droppedForBudget,
        drawn: s.trails.drawn,
      });
    }
    for (const d of s.trails?.report.degradations ?? []) {
      // A degradation on the TRAIL pass is about the tracks, not about the marks, and saying so is
      // the difference between "the aircraft are wrong" and "this track crosses the antimeridian".
      reasons.push({ kind: "trail-degraded", ...at, code: d.code, detail: d.detail });
    }
    if (s.droppedForBudget > 0) {
      reasons.push({
        kind: "over-budget",
        ...at,
        dropped: s.droppedForBudget,
        considered: s.considered,
        budget: WORLDVIEW_POLICIES[s.layerId].lod.maxFeatures,
      });
    }
    for (const d of s.render?.degradations ?? []) {
      // A render degradation about the basemap or the projection is about the FRAME, not the layer,
      // and only the first pass carries it. Naming the layer anyway would be misleading, so it is
      // reported by code alone.
      reasons.push({ kind: "render-degraded", code: d.code, detail: d.detail });
    }
  }
  return { complete: reasons.length === 0 && ingest.withheld.length === 0, reasons };
}

/** Every layer this platform declares, drawable or not — what a layer picker offers. */
export function allLayers(): { layerId: WorldviewLayerId; title: string; drawable: boolean }[] {
  return WORLDVIEW_SOURCES.map((e) => ({
    layerId: e.layerId,
    title: e.title,
    drawable: e.readiness.clearance.state === "cleared",
  }));
}

/** The registry entry backing one layer, or THROW — a layer with no source is a programming error. */
export function sourceForLayer(layerId: WorldviewLayerId): WorldviewSourceEntry {
  const e = WORLDVIEW_SOURCES.find((s) => s.layerId === layerId);
  if (!e) throw new Error(`worldview: no source declared for layer ${JSON.stringify(layerId)}`);
  return e;
}

export { worldviewSource };
