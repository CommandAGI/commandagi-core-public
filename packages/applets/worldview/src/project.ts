/**
 * **THE PROJECTIONS — geographic fact → screen point, and back.**
 *
 * Two of them, written here rather than imported, and the reason is not pride: this package must
 * stay installable in a Cloudflare Worker, an eval Lambda and a browser alike, and both projections
 * are twenty lines of trigonometry apiece with a closed-form inverse. A dependency would buy
 * nothing and cost the property that `backend-svg.ts` is `deterministic: true` on every runtime.
 *
 * ```
 * geographic fact  ≠  GeoScene  ≠  Scene2D / SimSpec  ≠  renderer
 * ```
 *
 * `docs/architecture/platform/GEO_PARITY.md` §1.2 is the record of what happens when that first `≠` collapses: a
 * project where a named place cannot be read without the globe library loaded, and a track's history
 * is typed in the renderer's clock and the renderer's coordinate class. So the input here is always a
 * `GeoPoint` on the WGS84 datum and the output is always a plain `{ x, y }` in pixels — nothing in
 * this module is a domain type, and nothing in the domain is one of these.
 *
 * ## Refusal, not clamping
 *
 * {@link Projector.project} returns `null` for a point the projection cannot place — the far side of
 * the globe in an orthographic view. Clamping it to the limb would put Tokyo on the coast of Ireland
 * with no indication anything had happened. Every caller in this package treats `null` as a reported
 * drop.
 *
 * ## Zoom means one thing
 *
 * `geo-core/view.ts` fixes the convention: "an integer step doubles the scale, and level 0 fits the
 * world in one 256 px tile". Both projections here derive their scale from
 * {@link worldWidthPx} — `256 · 2^zoom` — so a zoom level means the same size on either, and a
 * surface can switch projection without the picture jumping.
 */
import { assertViewState, normalizeLon, type GeoPoint, type ViewState } from "@commandagi/geo-core";

/** A point in the output surface's pixel space. Not a domain type — see the module header. */
export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
}

/** The projections this package implements. */
export type ProjectionId = "equirectangular" | "orthographic";

export const PROJECTIONS: readonly ProjectionId[] = ["equirectangular", "orthographic"];

/** The width in pixels of the whole world at this zoom: the `256 · 2^zoom` convention, stated once. */
export function worldWidthPx(zoom: number): number {
  return 256 * Math.pow(2, zoom);
}

const DEG = Math.PI / 180;

/**
 * A projection bound to one view and one viewport.
 *
 * `project` and `invert` are inverses on the domain where `project` returns non-`null`, to within
 * floating-point error — `project.test.ts` asserts the round trip on both projections rather than
 * trusting the algebra.
 */
export interface Projector {
  readonly id: ProjectionId;
  readonly view: ViewState;
  readonly viewportPx: { readonly width: number; readonly height: number };
  /** `null` when this projection cannot place the point (the far hemisphere). Never clamped. */
  project(p: GeoPoint): ScreenPoint | null;
  /** `null` when the pixel is not on the map (outside the globe's disc). */
  invert(s: ScreenPoint): GeoPoint | null;
  /**
   * The globe's silhouette in pixels, when the projection has one. An orthographic view is a disc
   * and a surface wants to draw the ocean inside it; an equirectangular view is the whole rectangle.
   */
  readonly outline:
    | { readonly kind: "disc"; readonly cx: number; readonly cy: number; readonly r: number }
    | { readonly kind: "rect"; readonly x: number; readonly y: number; readonly width: number; readonly height: number };
}

/**
 * Build a projector.
 *
 * `bearingDeg` and `pitchDeg` are NOT honoured by either projection and that is stated rather than
 * silently ignored: a rotated or pitched equirectangular map is a different projection, and an
 * orthographic globe with a pitch is a perspective camera. {@link projectorDegradations} returns the
 * degradation a backend must report when a view asks for either — the same discipline
 * `backendDegradations` applies to symbology.
 */
export function makeProjector(
  id: ProjectionId,
  view: ViewState,
  viewportPx: { readonly width: number; readonly height: number },
): Projector {
  assertViewState(view);
  if (!(viewportPx.width > 0) || !(viewportPx.height > 0)) {
    throw new Error("makeProjector: viewport must have positive width and height");
  }
  return id === "orthographic"
    ? orthographic(view, viewportPx)
    : equirectangular(view, viewportPx);
}

/** What this projection cannot honour about this view. Empty means the picture means what it says. */
export function projectorDegradations(view: ViewState): { code: string; detail: string }[] {
  const out: { code: string; detail: string }[] = [];
  if (view.bearingDeg !== 0) {
    out.push({
      code: "bearing-not-applied",
      detail: `view asks for bearing ${view.bearingDeg}°; this backend draws north-up only`,
    });
  }
  if (view.pitchDeg !== 0) {
    out.push({
      code: "pitch-not-applied",
      detail: `view asks for pitch ${view.pitchDeg}°; this backend draws a plan view only`,
    });
  }
  return out;
}

// ─── equirectangular ─────────────────────────────────────────────────────────

/**
 * Plate carrée about the view centre. Linear in both axes, which is why it is the honest default for
 * a whole-world situational picture: nothing is exaggerated toward the poles, so a viewer comparing
 * the area of two fire clusters at different latitudes is not being misled by the projection.
 */
function equirectangular(
  view: ViewState,
  viewportPx: { readonly width: number; readonly height: number },
): Projector {
  const pxPerDeg = worldWidthPx(view.zoom) / 360;
  const cx = viewportPx.width / 2;
  const cy = viewportPx.height / 2;
  const lon0 = normalizeLon(view.center.lon);
  return {
    id: "equirectangular",
    view,
    viewportPx,
    outline: { kind: "rect", x: 0, y: 0, width: viewportPx.width, height: viewportPx.height },
    project(p) {
      // The shortest way round: a point at 179°E seen from a view centred on 179°W is 2° away, not
      // 358°. Getting this wrong draws a coastline straight across the map.
      const dLon = normalizeLon(p.lon - lon0);
      return { x: cx + dLon * pxPerDeg, y: cy - (p.lat - view.center.lat) * pxPerDeg };
    },
    invert(s) {
      const lat = view.center.lat - (s.y - cy) / pxPerDeg;
      if (lat < -90 || lat > 90) return null;
      return { lat, lon: normalizeLon(lon0 + (s.x - cx) / pxPerDeg) };
    },
  };
}

// ─── orthographic ────────────────────────────────────────────────────────────

/**
 * The view from infinitely far away, centred on the view's centre — a globe.
 *
 * Standard spherical orthographic (Snyder, *Map Projections: A Working Manual*, §20). The sphere is
 * used rather than the ellipsoid deliberately: at a globe's on-screen size the flattening is under
 * one pixel, and `geo-core/wgs84.ts` already publishes `SPHERICAL_DISTANCE_RELATIVE_ERROR` for the
 * same trade in distance.
 */
function orthographic(
  view: ViewState,
  viewportPx: { readonly width: number; readonly height: number },
): Projector {
  const r = worldWidthPx(view.zoom) / (2 * Math.PI);
  const cx = viewportPx.width / 2;
  const cy = viewportPx.height / 2;
  const phi0 = view.center.lat * DEG;
  const lam0 = normalizeLon(view.center.lon) * DEG;
  const sinPhi0 = Math.sin(phi0);
  const cosPhi0 = Math.cos(phi0);
  return {
    id: "orthographic",
    view,
    viewportPx,
    outline: { kind: "disc", cx, cy, r },
    project(p) {
      const phi = p.lat * DEG;
      const dLam = normalizeLon(p.lon - view.center.lon) * DEG;
      const cosC = sinPhi0 * Math.sin(phi) + cosPhi0 * Math.cos(phi) * Math.cos(dLam);
      // cos(c) < 0 is the far hemisphere. Refused, never clamped — see the module header.
      if (cosC < 0) return null;
      const x = r * Math.cos(phi) * Math.sin(dLam);
      const y = r * (cosPhi0 * Math.sin(phi) - sinPhi0 * Math.cos(phi) * Math.cos(dLam));
      return { x: cx + x, y: cy - y };
    },
    invert(s) {
      const x = s.x - cx;
      const y = cy - s.y;
      const rho = Math.hypot(x, y);
      if (rho > r) return null;
      if (rho === 0) return { lat: view.center.lat, lon: normalizeLon(view.center.lon) };
      const c = Math.asin(Math.min(1, rho / r));
      const sinC = Math.sin(c);
      const cosC = Math.cos(c);
      const lat = Math.asin(cosC * sinPhi0 + (y * sinC * cosPhi0) / rho) / DEG;
      const lon =
        (lam0 + Math.atan2(x * sinC, rho * cosPhi0 * cosC - y * sinPhi0 * sinC)) / DEG;
      return { lat, lon: normalizeLon(lon) };
    },
  };
}

// ─── polylines ───────────────────────────────────────────────────────────────

/** What {@link projectRing} could not do faithfully, so a backend can report it rather than hide it. */
export interface RingProjectionNote {
  /** `limb-clip` — the ring left the visible hemisphere; `antimeridian-split` — it crossed the seam. */
  readonly code: "limb-clip" | "antimeridian-split";
  readonly detail: string;
}

/** A ring, projected: zero or more screen-space subpaths, plus what had to be given up. */
export interface ProjectedRing {
  readonly subpaths: readonly (readonly ScreenPoint[])[];
  readonly notes: readonly RingProjectionNote[];
}

/**
 * Project a closed ring of geographic points into screen subpaths.
 *
 * Two things break a ring, and each one BREAKS THE PATH rather than being papered over:
 *
 * **The limb.** In an orthographic view a coastline that runs over the horizon has no screen
 * position for part of its length. This ends the subpath at the last visible vertex and starts a new
 * one at the next, which draws the coast up to the edge of the globe and stops. It does NOT insert
 * the great-circle arc along the limb that a full clip would, so a filled polygon spanning the
 * horizon is left open — reported as `limb-clip`, and `backend-svg.ts` turns that into a
 * `RenderDegradation`. That is the honest version of a well-known hard case: the alternative is to
 * close the polygon on a straight chord and paint ocean as land.
 *
 * **The antimeridian.** In an equirectangular view a segment whose endpoints differ by more than
 * 180° of longitude is the short way round the back, not a line across the whole map. Split, and
 * reported as `antimeridian-split`.
 */
export function projectRing(proj: Projector, ring: readonly GeoPoint[]): ProjectedRing {
  const subpaths: ScreenPoint[][] = [];
  const notes: RingProjectionNote[] = [];
  let current: ScreenPoint[] = [];
  let limbBreaks = 0;
  let seamBreaks = 0;
  let prev: GeoPoint | null = null;

  const flush = (): void => {
    if (current.length >= 2) subpaths.push(current);
    current = [];
  };

  for (const p of ring) {
    // The seam test is on the RAW difference between normalized longitudes, not on the normalized
    // difference: 179 → -179 is a 2° step the short way (which is what `project` draws) and a -358°
    // step the long way (which is what an unsplit path would draw across the whole map). Only the raw
    // form can tell those apart — the normalized difference of a seam crossing is small, which is
    // exactly why a `Math.abs(normalizeLon(Δ)) > 179.5` test silently never fires.
    if (prev && proj.id === "equirectangular" && Math.abs(normalizeLon(p.lon) - normalizeLon(prev.lon)) > 180) {
      seamBreaks++;
      flush();
    }
    const s = proj.project(p);
    if (!s) {
      if (current.length > 0) limbBreaks++;
      flush();
      prev = p;
      continue;
    }
    current.push(s);
    prev = p;
  }
  flush();

  if (limbBreaks > 0) {
    notes.push({
      code: "limb-clip",
      detail: `${limbBreaks} span(s) of this ring crossed the horizon; the path is left open at the limb rather than closed on a chord`,
    });
  }
  if (seamBreaks > 0) {
    notes.push({
      code: "antimeridian-split",
      detail: `${seamBreaks} segment(s) crossed 180°; the ring was split rather than drawn across the map`,
    });
  }
  return { subpaths, notes };
}

/** Screen subpaths → one SVG `d`. Coordinates are rounded to a tenth of a pixel so output is stable. */
export function pathData(subpaths: readonly (readonly ScreenPoint[])[]): string {
  const parts: string[] = [];
  for (const sp of subpaths) {
    if (sp.length < 2) continue;
    const head = sp[0]!;
    let d = `M${r1(head.x)} ${r1(head.y)}`;
    for (let i = 1; i < sp.length; i++) d += `L${r1(sp[i]!.x)} ${r1(sp[i]!.y)}`;
    parts.push(d);
  }
  return parts.join("");
}

/** One decimal place. Enough for a pixel grid, and it is what makes two identical renders byte-identical. */
export function r1(n: number): number {
  return Math.round(n * 10) / 10;
}
