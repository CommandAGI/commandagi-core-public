/**
 * **THE RENDERER — a `GeoRenderBackend`, and nothing above it knows it exists.**
 *
 * `@commandagi/geo-core`'s `render.ts` declares what a render is asked for (`RenderRequest`,
 * `RenderPolicy`), what should be drawn (`planRender` → `RenderPlan`), and what a backend must
 * promise (`GeoRenderBackend`, `RenderCapabilities`, `RenderReport`). It names no renderer. This
 * module is one implementation of that contract, and swapping it for another must be invisible to
 * every domain type — that is the entire content of `GEO_PARITY.md` §1.2.
 *
 * ## Why an SVG backend, and not Cesium or MapLibre
 *
 * The choice was made on LICENCE first and only then on engineering, because on a geospatial surface
 * the licence is the binding constraint:
 *
 * - **Cesium Ion** — ⛔. §2.2 of its terms: "This license does not permit you to include ion in your
 *   own solution that you make commercially available to other organizations." CesiumJS *the
 *   library* is Apache-2.0 and would be fine; a default `Viewer` reaches for Ion terrain and imagery,
 *   which is why `GEO_PARITY.md` §4 singles it out as "the only one you adopt by *not deciding*".
 * - **Google Photorealistic 3D Tiles** — ⛔ for us specifically. Live display with attribution is
 *   permitted; the prohibited-use list names "Image analysis", "Machine interpretation", "Object
 *   detection or identification", "Geodata extraction or resale", "Offline uses". Every one of those
 *   is a thing this platform exists to do.
 * - **The public OSM tile server, Nominatim, the OSRM demo** — ⛔. Bulk fetching and offline use are
 *   prohibited and commercial services are told access may be withdrawn at any time.
 * - **TomTom traffic tiles** — ⛔. Caching "for the purpose of scaling results to serve multiple
 *   clients or users" is the named prohibition, and a worker-side cache serving many viewers is the
 *   only architecture this surface has.
 * - **MapLibre GL JS** — BSD-3-Clause and entirely usable as a library, but it renders TILES, and
 *   after the four rows above there is no tile source this platform may lawfully serve. Adopting it
 *   would buy a renderer with nothing to draw.
 *
 * What IS cleared is **Natural Earth**: public domain, no attribution required, no tile server in
 * the path, already vendored in this repo through `world-atlas` and already the basemap under
 * `packages/applets/geoeconomics`. A vector basemap over public-domain polygons has no terms to breach,
 * so this backend takes land rings as an INPUT ({@link SvgBackendInput.land}) and draws them with
 * two projections written in `./project.ts`.
 *
 * Three engineering consequences fall out of that choice and are worth stating, because they are the
 * reasons not to revisit it casually:
 *
 * 1. **Zero dependencies.** This package can be imported by a Worker, an eval Lambda and a browser
 *    with no bundler configuration and no WASM, and it costs the `deployments/platform/cloudflare/web-app-worker` worker — which has a hard
 *    10 MiB gzip ceiling — essentially nothing.
 * 2. **`deterministic: true`.** The same inputs produce the same bytes on every runtime, so a
 *    headless render in CI and the browser's picture are the same artefact and can be diffed. A GPU
 *    backend cannot promise that.
 * 3. **Every degradation is nameable.** The limb of an orthographic globe, a bearing this projection
 *    does not apply, a symbology the backend has no primitive for — each becomes a
 *    `RenderDegradation` in the report rather than a quietly different picture.
 *
 * ## What this backend deliberately does not do
 *
 * It does not choose colours. Marks carry `class` and `data-` attributes and no `fill`/`stroke`
 * whatsoever, so the surface styles them from `packages/appkit/ui`'s tokens and `--accent` — the design
 * language's rule that non-status colour never appears in a component. A headless consumer supplies
 * its own stylesheet. A renderer that hardcoded a palette would be a second design system.
 */
import {
  assertRenderGeometry,
  backendDegradations,
  bboxAround,
  type GeoPoint,
  type GeoRenderBackend,
  type LinearRing,
  type RenderCapabilities,
  type RenderDegradation,
  type RenderDrop,
  type RenderFeature,
  type RenderGeometry,
  type RenderPlan,
  type RenderReport,
  type RenderRequest,
  type ViewState,
} from "@commandagi/geo-core";
import {
  makeProjector,
  pathData,
  projectRing,
  projectorDegradations,
  r1,
  type ProjectionId,
  type Projector,
} from "./project.js";

export const SVG_BACKEND_ID = "worldview-svg/1";

/**
 * WHAT THIS BACKEND CAN DO. Declared, so `backendDegradations` can turn a policy it cannot honour
 * into a reported degradation BEFORE the frame instead of a silently different picture after it.
 *
 * `grade: ["hidden", "badge"]` and not `"hatch"` is a real limit, honestly declared: a hatch fill
 * needs an SVG `<pattern>` per grade and this backend has no fills. A policy asking for it gets
 * `grade-treatment-unsupported` in the report and the features are drawn with a badge instead.
 */
export const SVG_BACKEND_CAPABILITIES: RenderCapabilities = {
  marks: ["symbol", "marker"],
  // POINTS AND PATHS, declared rather than assumed. `path` arrived with trails (a recorded track is
  // a polyline, and `projectRing` already splits one at the antimeridian and breaks it at the limb),
  // and it is drawn with the same `d` builder the coastlines use. A `region` still has nowhere to go:
  // this backend has no fills, `backendDegradations` says so before the frame, and `render` drops
  // each such feature with `kind: "geometry"`. Drawing a region's centroid as a dot instead would be
  // a claim the policy never made.
  geometry: ["point", "path"],
  uncertainty: ["hidden", "ring"],
  staleness: ["hidden", "dim", "badge"],
  grade: ["hidden", "badge"],
  deterministic: true,
  // Not a hardware limit — a legibility one. Beyond a few thousand marks an SVG document stops being
  // a picture a person can read and starts being a scroll of DOM, and `planRender` should have
  // dropped down to a clustered or aggregated policy long before here. Exceeding it is REPORTED.
  maxFeatures: 4000,
  // Equirectangular splits at 180° and an orthographic globe has no seam, so both handle it —
  // `projectRing` reports each split rather than drawing a line across the map.
  antimeridian: true,
};

/**
 * Everything this backend needs that a `RenderRequest` does not carry.
 *
 * **There is no `placements` array here any more, and its absence is the point.** Until 2026-08-30
 * `geo-core`'s `RenderFeature` carried provenance, grade, freshness and uncertainty and no position,
 * so this backend kept a `FeaturePlacement` side-table keyed by `featureId`, looked every feature up
 * in it, and reported a `budget` drop with `limit: 0` for the ones it missed. Three faults in one
 * workaround: a second place a feature's identity lived, a drop reason that named the wrong cause,
 * and a domain type that could not answer the only question a renderer asks it. `RenderFeature.geometry`
 * is required now, so a feature in the plan cannot fail to have somewhere to go.
 */
export interface SvgBackendInput {
  readonly projection: ProjectionId;
  readonly view: ViewState;
  readonly viewportPx: { readonly width: number; readonly height: number };
  /**
   * Basemap rings. **Natural Earth or another public-domain source** — this backend draws whatever
   * it is handed and the licence obligation belongs to whoever supplies it, which is why the
   * attribution comes in on the `RenderRequest` and goes out on the `RenderReport` unchanged.
   * Empty is legitimate and produces a graticule with no coastlines, which is honest about being a
   * grid rather than pretending to be a map.
   */
  readonly land: readonly LinearRing[];
  /**
   * WHICH LAYER this pass draws — it becomes `data-layer`, which is what the surface styles and
   * filters on.
   *
   * One value per pass, not one per feature, and that is a correction as well as a simplification:
   * a `RenderRequest` carries exactly ONE `RenderPolicy`, so a pass IS a layer by construction, and
   * the old per-feature `layerId` could disagree with the policy the features were planned under
   * with nothing to notice. Absent means the pass draws basemap only.
   */
  readonly layerId?: string;
  /** Graticule spacing in degrees. `0` draws none. */
  readonly graticuleDeg?: number;
  /**
   * Draw the globe outline, graticule and coastlines. Default `true`.
   *
   * A worldview shows several layers and **each layer has its own `RenderPolicy`** — an earthquake's
   * uncertainty is a ring and an aircraft's staleness is a badge and a weather anchor's grade is one,
   * and `RenderRequest` carries exactly one policy because a policy that meant different things for
   * different features would report drops nobody could attribute. So a multi-layer frame is several
   * passes, each with its own request, its own plan and its own honest `RenderReport`; the first pass
   * draws the basemap, the rest set this `false`, and {@link composeSvg} puts them in one document.
   */
  readonly drawBasemap?: boolean;
}

/** A rendered frame: the markup, and the report that says what it is worth. */
export interface SvgFrame {
  readonly svg: string;
  readonly report: RenderReport;
}

/** Symbol radius in pixels for a feature with `value` v, over the plan's own value range. */
function symbolRadiusPx(v: number | undefined, min: number, max: number): number {
  if (v === undefined || !Number.isFinite(v)) return 3;
  if (!(max > min)) return 5;
  // Area-proportional, so a value twice as large looks twice as large rather than four times.
  const t = (v - min) / (max - min);
  return 2.5 + Math.sqrt(Math.max(0, t)) * 9.5;
}

/**
 * The pixel radius of a 1σ uncertainty of `metres` at `at`, measured rather than derived.
 *
 * Projects a second point one uncertainty-radius due north and takes the screen distance. That works
 * for any projection this module might grow, needs no per-projection scale factor, and — the reason
 * it is done this way — is correct near an orthographic limb, where the same ground distance is a
 * fraction of the pixels it is at the centre of the disc. `null` when the offset point falls off the
 * projection, which the caller reports rather than drawing a ring of guessed size.
 */
function uncertaintyRadiusPx(proj: Projector, at: GeoPoint, metres: number): number | null {
  const here = proj.project(at);
  if (!here) return null;
  // The offset point comes from `bboxAround`, not from a hand-rolled `metres / 111_320`. Two reasons,
  // and the guard `make check-geo-substrate` caught the second: 111 320 m is a degree of LONGITUDE at
  // the equator and a degree of LATITUDE is 110 574 m, so the naive form draws every uncertainty ring
  // 0.67% small — invisible, unfalsifiable at the call site, and a confusion this repo has shipped
  // twice. `bboxAround`'s north edge is the conservative latitude offset for a metric radius, tested
  // in geo-core against the published length of a degree.
  const there = proj.project({ lat: bboxAround(at, metres).north, lon: at.lon });
  if (!there) return null;
  return Math.abs(Math.hypot(there.x - here.x, there.y - here.y));
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&quot;"));
}

/**
 * THE BACKEND.
 *
 * `render` conforms to `GeoRenderBackend` exactly — request and plan in, `RenderReport` out — and
 * the markup for the frame it just produced is on {@link SvgGeoRenderBackend.frame}. A backend that
 * returned markup from `render` would not satisfy the contract, and a contract satisfied only
 * approximately is not one.
 */
export class SvgGeoRenderBackend implements GeoRenderBackend {
  readonly id = SVG_BACKEND_ID;
  readonly capabilities = SVG_BACKEND_CAPABILITIES;

  #input: SvgBackendInput;
  #proj: Projector;
  #inner = "";

  constructor(input: SvgBackendInput) {
    this.#input = input;
    this.#proj = makeProjector(input.projection, input.view, input.viewportPx);
  }

  /** A standalone SVG document for the most recent {@link render}. Empty before the first one. */
  frame(): string {
    return this.#inner === ""
      ? ""
      : composeSvg(this.#input.viewportPx, this.#input.projection, [this.#inner]);
  }

  /**
   * The groups produced by the most recent {@link render}, WITHOUT the `<svg>` wrapper, so several
   * passes can be composed into one document by {@link composeSvg}. See `drawBasemap`.
   */
  innerMarkup(): string {
    return this.#inner;
  }

  /** The projector this backend is using — the surface needs it for hit-testing and for the legend. */
  projector(): Projector {
    return this.#proj;
  }

  /**
   * File one drawn feature's markup under its layer.
   *
   * A pass with features and no `layerId` is a programming error, not a default to invent: the
   * surface styles and filters on `data-layer`, so an anonymous bucket is a layer nobody can turn
   * off and nobody can style. Here rather than inline because it is now reached from two geometry
   * branches, and a second copy is a second chance to forget the check.
   */
  #push(byLayer: Map<string, string[]>, layerId: string | undefined, markup: string, n: number): void {
    if (layerId === undefined) {
      throw new Error(
        `SvgGeoRenderBackend: a pass drawing ${n} feature(s) declared no layerId; ` +
          `the surface filters on data-layer and cannot address an anonymous one`,
      );
    }
    const bucket = byLayer.get(layerId);
    if (bucket) bucket.push(markup);
    else byLayer.set(layerId, [markup]);
  }

  render(request: RenderRequest, plan: RenderPlan): RenderReport {
    const degradations: RenderDegradation[] = [
      ...backendDegradations(this.capabilities, request),
      ...projectorDegradations(this.#input.view),
    ];
    // `planRender` already dropped for zoom, staleness, grade and the policy budget. What is left is
    // the drops only a backend can know about: geometry it was not given, and points this projection
    // cannot place.
    const dropped: RenderDrop[] = [...plan.dropped];
    const drawn: string[] = [];

    const values = plan.draw.map((f) => f.value).filter((v): v is number => typeof v === "number");
    const min = values.length ? Math.min(...values) : 0;
    const max = values.length ? Math.max(...values) : 0;

    const layerId = this.#input.layerId;
    const byLayer = new Map<string, string[]>();
    const unsupportedGeometry = new Map<RenderGeometry["kind"], number>();
    let offProjection = 0;
    let unmeasurableRings = 0;
    let uncertainPaths = 0;
    const pathNotes = new Map<string, number>();

    for (const f of plan.draw) {
      if (drawn.length >= this.capabilities.maxFeatures) {
        dropped.push({ kind: "budget", featureId: f.featureId, limit: this.capabilities.maxFeatures });
        continue;
      }
      // Loud at the boundary, exactly as `wgs84.ts` is: a NaN latitude reaches `project` as a
      // coordinate that produces no pixel, and a mark absent because it was never drawable looks
      // identical to a mark absent because the thing is not there.
      assertRenderGeometry(f.geometry, `feature ${f.featureId}`);
      if (f.geometry.kind === "region") {
        unsupportedGeometry.set(f.geometry.kind, (unsupportedGeometry.get(f.geometry.kind) ?? 0) + 1);
        dropped.push({ kind: "geometry", featureId: f.featureId, geometry: f.geometry.kind });
        continue;
      }
      if (f.geometry.kind === "path") {
        // A path goes through the SAME projector as a coastline, so it splits at the antimeridian and
        // breaks at the limb rather than being drawn straight across the map or across the globe. The
        // notes come back as degradations for the same reason the basemap's do: a line the projection
        // could not draw faithfully is still a line somebody will read a route off.
        const pr = projectRing(this.#proj, f.geometry.points);
        const d = pathData(pr.subpaths);
        if (d.length === 0) {
          offProjection++;
          dropped.push({
            kind: "projection",
            featureId: f.featureId,
            detail: `no span of this path is placeable on the ${this.#input.projection} projection from this view`,
          });
          continue;
        }
        for (const n of pr.notes) pathNotes.set(n.code, (pathNotes.get(n.code) ?? 0) + 1);
        // The policy asked for an uncertainty ring and a path's uncertainty is per-vertex, not one
        // radius. Omitted and SAID, rather than drawn at the head and read as the whole track's.
        if (request.policy.uncertainty === "ring" && f.uncertaintyM !== undefined) uncertainPaths++;
        const title = f.label ? `<title>${esc(f.label)}</title>` : "";
        const g =
          `<g class="wv-f wv-f-path" data-feature="${esc(f.featureId)}" data-entity="${esc(f.entityId)}" ` +
          `data-freshness="${esc(f.freshness)}" data-grade="${esc(f.grade)}">${title}` +
          `<path class="wv-trail" d="${d}"/></g>`;
        this.#push(byLayer, layerId, g, plan.draw.length);
        drawn.push(f.featureId);
        continue;
      }
      const at = f.geometry.at;
      const s = this.#proj.project(at);
      if (!s) {
        offProjection++;
        dropped.push({
          kind: "projection",
          featureId: f.featureId,
          detail: `off the ${this.#input.projection} projection from this view`,
        });
        continue;
      }

      const parts: string[] = [];
      if (request.policy.uncertainty === "ring" && f.uncertaintyM !== undefined) {
        const rPx = uncertaintyRadiusPx(this.#proj, at, f.uncertaintyM);
        if (rPx === null) unmeasurableRings++;
        else if (rPx >= 1.5) parts.push(`<circle class="wv-unc" cx="${r1(s.x)}" cy="${r1(s.y)}" r="${r1(rPx)}"/>`);
      }
      const rad =
        request.policy.symbology.mark === "symbol" ? symbolRadiusPx(f.value, min, max) : 3.5;
      parts.push(`<circle class="wv-mark" cx="${r1(s.x)}" cy="${r1(s.y)}" r="${r1(rad)}"/>`);
      if (request.policy.staleness === "badge" && f.freshness !== "fresh") {
        parts.push(`<circle class="wv-badge-stale" cx="${r1(s.x + rad)}" cy="${r1(s.y - rad)}" r="1.8"/>`);
      }
      if (request.policy.grade === "badge" && f.grade !== "observed") {
        parts.push(`<circle class="wv-badge-grade" cx="${r1(s.x - rad)}" cy="${r1(s.y - rad)}" r="1.8"/>`);
      }
      const title = f.label ? `<title>${esc(f.label)}</title>` : "";
      const g =
        `<g class="wv-f" data-feature="${esc(f.featureId)}" data-entity="${esc(f.entityId)}" ` +
        `data-freshness="${esc(f.freshness)}" data-grade="${esc(f.grade)}">${title}${parts.join("")}</g>`;
      this.#push(byLayer, layerId, g, plan.draw.length);
      drawn.push(f.featureId);
    }

    for (const [kind, n] of [...unsupportedGeometry].sort((a, b) => a[0].localeCompare(b[0]))) {
      degradations.push({
        code: "geometry-kind-undrawable",
        detail: `${n} feature(s) carry "${kind}" geometry and this backend draws points only, so they were dropped rather than reduced to a dot`,
      });
    }
    if (offProjection > 0) {
      degradations.push({
        code: "feature-off-projection",
        detail: `${offProjection} feature(s) are on the far side of the globe in this ${this.#input.projection} view`,
      });
    }
    if (unmeasurableRings > 0) {
      degradations.push({
        code: "uncertainty-ring-unmeasurable",
        detail: `${unmeasurableRings} uncertainty ring(s) reach past the projection's limb and were omitted rather than drawn at a guessed size`,
      });
    }
    if (uncertainPaths > 0) {
      degradations.push({
        code: "uncertainty-on-path-omitted",
        detail:
          `${uncertainPaths} path feature(s) declare an uncertainty and the policy asks for a ring; a track's ` +
          `uncertainty is per-vertex rather than one radius, so none was drawn — a single ring at the head would ` +
          `be read as the whole track's`,
      });
    }
    for (const [code, n] of [...pathNotes].sort((a, b) => a[0].localeCompare(b[0]))) {
      degradations.push({
        code,
        detail:
          code === "limb-clip"
            ? `${n} path feature(s) ran over the horizon and are drawn up to the limb rather than closed on a chord`
            : `${n} path feature(s) cross 180° and were split into separate subpaths rather than drawn across the map`,
      });
    }

    const basemap = this.#input.drawBasemap === false ? "" : this.#basemap(degradations);
    const layers = [...byLayer.entries()]
      // Sorted by layer id so two renders of the same inputs are byte-identical whatever order the
      // features arrived in. `deterministic: true` is a promise, not an aspiration.
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([id, marks]) => `<g class="wv-layer" data-layer="${esc(id)}">${marks.join("")}</g>`)
      .join("");

    this.#inner = basemap + layers;

    return {
      backend: this.id,
      deterministic: this.capabilities.deterministic,
      drawn: drawn.length,
      dropped,
      degradations,
      // Carried through UNCHANGED. A frame that shows licensed data and cannot say whose has been
      // produced in violation of its own inputs' terms — `render.ts` says so, and this is the line
      // that honours it.
      attribution: request.attribution,
    };
  }

  #basemap(degradations: RenderDegradation[]): string {
    const out: string[] = [];
    const o = this.#proj.outline;
    out.push(
      o.kind === "disc"
        ? `<circle class="wv-globe" cx="${r1(o.cx)}" cy="${r1(o.cy)}" r="${r1(o.r)}"/>`
        : `<rect class="wv-globe" x="${r1(o.x)}" y="${r1(o.y)}" width="${r1(o.width)}" height="${r1(o.height)}"/>`,
    );

    const step = this.#input.graticuleDeg ?? 30;
    if (step > 0) {
      const lines: string[] = [];
      for (let lat = -90 + step; lat < 90; lat += step) {
        const ring: GeoPoint[] = [];
        for (let lon = -180; lon <= 180; lon += 5) ring.push({ lat, lon });
        lines.push(pathData(projectRing(this.#proj, ring).subpaths));
      }
      for (let lon = -180; lon < 180; lon += step) {
        const ring: GeoPoint[] = [];
        for (let lat = -90; lat <= 90; lat += 5) ring.push({ lat, lon });
        lines.push(pathData(projectRing(this.#proj, ring).subpaths));
      }
      const d = lines.filter(Boolean).join("");
      if (d) out.push(`<path class="wv-graticule" d="${d}"/>`);
    }

    if (this.#input.land.length === 0) {
      degradations.push({
        code: "no-basemap-supplied",
        detail:
          "no land geometry was supplied, so this frame is a graticule and not a map — the surface " +
          "must not describe it as one",
      });
    } else {
      let limb = 0;
      let seam = 0;
      const ds: string[] = [];
      for (const ring of this.#input.land) {
        const pr = projectRing(this.#proj, ring);
        for (const n of pr.notes) {
          if (n.code === "limb-clip") limb++;
          else seam++;
        }
        const d = pathData(pr.subpaths);
        if (d) ds.push(d);
      }
      if (ds.length) out.push(`<path class="wv-land" d="${ds.join("")}"/>`);
      if (limb > 0) {
        degradations.push({
          code: "orthographic-limb-not-closed",
          detail: `${limb} coastline ring(s) cross the horizon; they are drawn up to the limb and left open rather than closed on a chord, which would paint ocean as land`,
        });
      }
      if (seam > 0) {
        degradations.push({
          code: "antimeridian-split",
          detail: `${seam} coastline ring(s) cross 180° and were split into separate subpaths`,
        });
      }
    }
    return `<g class="wv-basemap">${out.join("")}</g>`;
  }
}

/**
 * Wrap one or more passes' {@link SvgGeoRenderBackend.innerMarkup} in a single SVG document.
 *
 * The `aria-label` names the projection and the layer count rather than claiming the picture is
 * complete — a screen reader hearing "world map" about a frame that dropped 40,000 vessels has been
 * told the same lie the picture tells. What a frame is actually worth lives in its `RenderReport`s,
 * and `snapshot.ts` is what turns those into words on the page.
 */
export function composeSvg(
  viewportPx: { readonly width: number; readonly height: number },
  projection: ProjectionId,
  parts: readonly string[],
): string {
  const label = `${projection === "orthographic" ? "Globe" : "World map"}, ${projection} projection`;
  return (
    `<svg class="wv-svg" viewBox="0 0 ${r1(viewportPx.width)} ${r1(viewportPx.height)}" ` +
    `preserveAspectRatio="xMidYMid meet" role="img" aria-label="${esc(label)}">` +
    parts.join("") +
    `</svg>`
  );
}

/** Build the backend, render one frame, and hand back both halves. */
export function renderSvgFrame(
  input: SvgBackendInput,
  request: RenderRequest,
  plan: RenderPlan,
): SvgFrame {
  const backend = new SvgGeoRenderBackend(input);
  const report = backend.render(request, plan);
  return { svg: backend.frame(), report };
}

/** Re-exported so a consumer that only imports this module can still name what it is drawing. */
export type { RenderFeature };
