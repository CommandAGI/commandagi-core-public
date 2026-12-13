/**
 * THE BOUNDED, DETERMINISTIC CONTACT COHORT — what a live worldview actually draws.
 *
 * A situational surface has more contacts than it can ever render: flights, vessels, satellites,
 * cameras, robots. The naive shape is "collect them all, sort by importance, take the top N", and it
 * is wrong twice over. It allocates a rich object per candidate before deciding it does not want most
 * of them, and it makes the picture depend on how many happened to be in the feed — so the same world
 * at the same instant draws differently under load, which is the one property a situational display
 * must not have.
 *
 * This selects a bounded cohort in ONE pass with NO sort of the full population, and the selection is
 * a pure function of the contacts, the view and a seed. Same inputs, same cohort, on every machine and
 * at every population size. `GEO_PARITY.md` row 17 is the argument; `packages/domain/sim-core` publishes
 * determinism per kernel for the same reason.
 *
 * ## What it is NOT
 *
 * Not a renderer, and it names no renderer type — that boundary is `GEO_PARITY.md` §1.2, the record of
 * what happens when a globe library's types leak into a domain. A cohort is a set of `GeoEntityRef`s
 * and their positions; what a viewer does with them is the viewer's business.
 *
 * Not a spatial index either. It is linear in the candidate set on purpose: a worldview refreshes on a
 * feed tick over tens of thousands of contacts, and a tree that must be rebuilt every tick costs more
 * than the scan it replaces. If the population outgrows that, the index goes BEHIND this signature.
 */
import {
  approximateViewBounds,
  bboxCrossesAntimeridian,
  footprintContains,
  metresPerPixel,
  WGS84_MEAN_RADIUS_M,
  type BoundingBox,
  type GeoEntityRef,
  type GeoPoint,
  type ViewState,
} from "@commandagi/geo-core";

/** The whole planet, for a view that covers more than one turn of longitude. */
const WHOLE_WORLD: BoundingBox = { west: -180, east: 180, south: -90, north: 90 };

/**
 * The bounds a cohort tests against — `approximateViewBounds`, WIDENED when the view covers more
 * than one turn of longitude.
 *
 * This exists because of a real defect at low zoom, found by a test rather than by reading:
 * `approximateViewBounds` normalizes its west and east edges independently, so a view whose true
 * longitudinal span exceeds 360° comes back INVERTED — at zoom 1 over the Greenwich meridian it
 * returns `{ west: 43.6, east: -43.6 }`, which `bboxCrossesAntimeridian` reads as an antimeridian
 * box and which therefore excludes every longitude between −43° and +43°. The whole-world view is
 * the one that shows nothing at all, which is the most misleading version of the bug.
 *
 * It is fixed HERE rather than in `geo-core` because that package belongs to another owner on this
 * track; the finding is reported for a fix at the source, and this widening becomes redundant the
 * day it lands rather than wrong.
 */
export function viewBounds(
  view: ViewState,
  viewportPx: { readonly width: number; readonly height: number },
): BoundingBox {
  // The span is derived from the parallel's own circumference on the published mean radius rather
  // than from a hand-written degree length: 111 320 m is a degree of LONGITUDE at the equator and
  // 110 574 m is a degree of LATITUDE, and `make check-geo-substrate` exists because this repo has
  // shipped that confusion twice. Here it would have been the right constant and the wrong habit.
  const parallelM = 2 * Math.PI * WGS84_MEAN_RADIUS_M * Math.max(Math.cos((view.center.lat * Math.PI) / 180), 1e-6);
  const spanDeg = (360 * metresPerPixel(view) * viewportPx.width) / parallelM;
  if (spanDeg >= 360) return WHOLE_WORLD;
  return approximateViewBounds(view, viewportPx);
}

/** One thing that might be drawn: where it is, and what it is. */
export interface Contact {
  readonly ref: GeoEntityRef;
  readonly at: GeoPoint;
  /**
   * The caller's own importance, any finite scale. It BREAKS TIES; it does not order the cohort.
   * A cohort ordered by priority would drop the long tail entirely and a viewer would never learn that
   * a class of contact exists — so priority buys a place in the reservoir, not a place in the picture.
   */
  readonly priority?: number;
}

export interface CohortLimits {
  /** The most contacts to carry. A hard ceiling, not a target. */
  readonly capacity: number;
  /**
   * Stable across ticks for the same surface. Two viewers with the same seed and the same feed see the
   * same cohort — which is what makes a shared situational picture shared.
   */
  readonly seed: string;
}

export interface Cohort {
  readonly selected: readonly Contact[];
  /** How many were inside the view. `selected.length` is `min(this, capacity)`. */
  readonly considered: number;
  /** Inside the view and not carried. Zero means the picture is complete, and a viewer may say so. */
  readonly dropped: number;
  /** The box actually tested, so a caller can show what was asked rather than guess. */
  readonly bounds: BoundingBox;
}

/** FNV-1a over the ref and the seed. Deterministic, cheap, and not a hash anyone should trust for more. */
function rank(seed: string, key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193);
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** Is this point inside the box? Handles the antimeridian, which is where naive bounds tests break. */
function insideBox(b: BoundingBox, p: GeoPoint): boolean {
  if (p.lat < b.south || p.lat > b.north) return false;
  return bboxCrossesAntimeridian(b)
    ? p.lon >= b.west || p.lon <= b.east
    : p.lon >= b.west && p.lon <= b.east;
}

/**
 * Select the cohort for one view.
 *
 * ONE PASS, NO SORT of the candidate set. A min-heap of `capacity` would be the textbook answer;
 * `capacity` here is a display budget in the hundreds, so a linear scan holding the current worst is
 * fewer operations and no allocation. The heap goes in when a measurement asks for it.
 */
export function selectCohort(
  contacts: Iterable<Contact>,
  view: ViewState,
  viewportPx: { readonly width: number; readonly height: number },
  limits: CohortLimits,
): Cohort {
  if (!Number.isInteger(limits.capacity) || limits.capacity < 0) {
    throw new Error(`selectCohort: capacity must be a non-negative integer, got ${limits.capacity}`);
  }
  const bounds = viewBounds(view, viewportPx);

  const kept: { c: Contact; r: number }[] = [];
  let considered = 0;
  let worst = -1;

  for (const c of contacts) {
    if (!insideBox(bounds, c.at)) continue;
    considered++;
    if (limits.capacity === 0) continue;
    // Priority raises a contact's standing without ordering the result: it shifts the rank band, so a
    // high-priority contact is far more likely to be carried and still lands wherever its hash puts it.
    const r = rank(limits.seed, keyOf(c)) - Math.trunc((c.priority ?? 0) * 0x1000);
    if (kept.length < limits.capacity) {
      kept.push({ c, r });
      if (kept.length === limits.capacity) worst = maxIndex(kept);
      continue;
    }
    if (r < kept[worst]!.r) {
      kept[worst] = { c, r };
      worst = maxIndex(kept);
    }
  }

  // Sorted by REF, not by rank: the cohort is a set, and a caller diffing two ticks wants a stable
  // order that does not shuffle because a hash moved.
  const selected = kept.map((k) => k.c).sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
  return { selected, considered, dropped: considered - selected.length, bounds };
}

function keyOf(c: Contact): string {
  return `${c.ref.kind}:${c.ref.id}`;
}

function maxIndex(kept: { r: number }[]): number {
  let i = 0;
  for (let j = 1; j < kept.length; j++) if (kept[j]!.r > kept[i]!.r) i = j;
  return i;
}

/** Is this contact inside a declared footprint — a camera's view cone, an alert area, a jurisdiction? */
export function contactInFootprint(c: Contact, f: Parameters<typeof footprintContains>[0]): boolean {
  return footprintContains(f, c.at);
}
