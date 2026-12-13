/**
 * HOLDING TABS — the small bridges of uncut stock that keep a part from becoming a projectile.
 *
 * A profile cut goes all the way through. The moment the cutter closes the loop the part is loose in a
 * pocket the same size as itself, with a tool spinning at fifteen thousand rpm still in the slot, and
 * the part is thrown. On a router that is a broken cutter and a mark across the face; on anything
 * bigger it is a piece of aluminium leaving the table at speed.
 *
 * The fix is as old as the problem: leave a few short spans un-cut at partial depth, snap the part out
 * afterwards, sand the nubs. Every serious CAM package does it and this repo did not, which meant the
 * only safe way to run a contour was to say so in a comment and hope.
 *
 * This is the exact structural sibling of the laser's ordering rule (`OPERATION_ORDER` in
 * `@commandagi/app-lasers/materials`): both are about the moment a part stops being attached to the
 * stock, and in both cases the correct behaviour cannot be left to the caller because the caller only
 * finds out they were wrong afterwards.
 *
 * ## Placement is not "every N millimetres"
 *
 * The naive rule spaces tabs evenly along the perimeter, and it puts them wherever it lands — which is
 * routinely on a corner, on a short edge, or across a feature. A tab on a corner holds badly (it is
 * supported from one side), a tab shorter than the segment it sits on cannot exist, and a tab on a
 * curve is a nub on the visible profile of the part.
 *
 * So placement runs on the STRAIGHT, LONG segments first, spaced as evenly as those allow. It is a
 * different algorithm from even spacing and it produces a different answer, and the difference is
 * whether the part is held at four solid points or at two corners and a fillet.
 *
 * ## Depth, and why a tab is not a full-thickness bridge
 *
 * A tab is cut to a HEIGHT above the bottom of the stock — typically 0.5-1.5 mm — not left at full
 * thickness. Full thickness holds better and cannot be snapped out by hand, which means it has to be
 * sawn, which is where the part gets damaged. The height is the trade and it belongs to the operator.
 */

/** A closed outline in millimetres, first point joined to last implicitly. */
export type Polygon = readonly (readonly [number, number])[];

export interface TabSpec {
  /** How many tabs to place around the loop. */
  count: number;
  /** Length of each tab along the path, mm. */
  lengthMm: number;
  /**
   * How much stock is LEFT under the tab, mm — measured up from the bottom of the cut, not down from
   * the top. Stated this way because it is the dimension that decides whether a part snaps out by hand,
   * and it does not change when the stock does.
   */
  heightMm: number;
}

/** Where one tab sits on the loop. */
export interface Tab {
  /** Distance along the loop from its first point, mm, to the tab's midpoint. */
  atMm: number;
  /** Start and end distance along the loop, mm. */
  startMm: number;
  endMm: number;
  /** The segment index the tab's midpoint falls on. */
  segment: number;
  /** True when the tab sits wholly on one straight segment — the good case. */
  onStraight: boolean;
}

export interface TabPlan {
  tabs: Tab[];
  /** Total perimeter of the loop, mm. */
  perimeterMm: number;
  /** Things an operator would want said. Never fatal. */
  warnings: string[];
}

/**
 * A tab shorter than this cannot be relied on to hold — it is a nub, not a bridge, and it breaks while
 * the cutter is still in the slot, which is the failure the tabs were there to prevent.
 */
const MIN_TAB_LENGTH_MM = 1.5;
/** Above this a tab stops being snappable by hand and has to be sawn, which is where parts get damaged. */
const MAX_TAB_HEIGHT_MM = 3;
/** A segment shorter than a tab plus this margin at each end is not a candidate — a tab hard against a
 *  corner is supported from one side and holds badly. */
const CORNER_MARGIN_MM = 1;

/** Length of each segment of a closed loop, and the total. */
function segments(loop: Polygon): { lengths: number[]; total: number } {
  const lengths: number[] = [];
  let total = 0;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i]!;
    const b = loop[(i + 1) % loop.length]!;
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    lengths.push(d);
    total += d;
  }
  return { lengths, total };
}

/** Which segment a distance along the loop falls on, and how far into it. */
function locate(lengths: number[], at: number): { segment: number; into: number } {
  let remaining = at;
  for (let i = 0; i < lengths.length; i++) {
    if (remaining <= lengths[i]!) return { segment: i, into: remaining };
    remaining -= lengths[i]!;
  }
  return { segment: lengths.length - 1, into: lengths[lengths.length - 1] ?? 0 };
}

/**
 * Place holding tabs around a closed profile.
 *
 * Prefers long straight segments — see the header on why that is a different algorithm from even
 * spacing and not a refinement of it. Falls back to even spacing when there are not enough usable
 * straights, and SAYS SO, because a tab on a curve is a nub on the visible profile and the operator
 * should know before they cut rather than after.
 */
export function planTabs(loop: Polygon, spec: TabSpec): TabPlan {
  if (loop.length < 3) throw new Error("tabs: a profile needs at least three points");
  if (!Number.isInteger(spec.count) || spec.count < 1) {
    throw new Error("tabs: count must be a whole number of tabs, at least one");
  }
  if (!(spec.lengthMm >= MIN_TAB_LENGTH_MM)) {
    throw new Error(
      `tabs: a ${spec.lengthMm} mm tab is under ${MIN_TAB_LENGTH_MM} mm — it will break while the cutter is still in the slot, which is the failure tabs exist to prevent`,
    );
  }
  if (!(spec.heightMm > 0)) throw new Error("tabs: height must be positive");

  const warnings: string[] = [];
  if (spec.heightMm > MAX_TAB_HEIGHT_MM) {
    warnings.push(
      `a ${spec.heightMm} mm tab will not snap out by hand — it has to be sawn or milled off, which is where the part usually gets damaged. Under ${MAX_TAB_HEIGHT_MM} mm is the usual range.`,
    );
  }

  const { lengths, total } = segments(loop);
  if (total <= 0) throw new Error("tabs: the profile has no length");

  const need = spec.lengthMm * spec.count;
  if (need > total * 0.5) {
    throw new Error(
      `tabs: ${spec.count} tabs of ${spec.lengthMm} mm is ${need.toFixed(1)} mm of a ${total.toFixed(1)} mm profile — more than half the loop would be uncut, which is not a part with tabs, it is a part still attached`,
    );
  }

  // Candidate segments: long enough to hold a tab clear of both corners. Cumulative start distance is
  // tracked so a chosen segment can be converted back to a distance along the loop.
  const minSegment = spec.lengthMm + 2 * CORNER_MARGIN_MM;
  const candidates: { index: number; startMm: number; lengthMm: number }[] = [];
  let cursor = 0;
  for (let i = 0; i < lengths.length; i++) {
    if (lengths[i]! >= minSegment)
      candidates.push({ index: i, startMm: cursor, lengthMm: lengths[i]! });
    cursor += lengths[i]!;
  }

  const tabs: Tab[] = [];
  if (candidates.length >= spec.count) {
    // Enough straights: take the LONGEST ones, then order them around the loop. Longest-first rather
    // than first-fit because the four longest edges of a rectangle-ish part are its four sides, which
    // is exactly where a person would put tabs by hand.
    const chosen = [...candidates]
      .sort((a, b) => b.lengthMm - a.lengthMm || a.index - b.index)
      .slice(0, spec.count)
      .sort((a, b) => a.startMm - b.startMm);
    for (const seg of chosen) {
      const mid = seg.startMm + seg.lengthMm / 2;
      tabs.push({
        atMm: mid,
        startMm: mid - spec.lengthMm / 2,
        endMm: mid + spec.lengthMm / 2,
        segment: seg.index,
        onStraight: true,
      });
    }
  } else {
    // Not enough usable straights — a rounded part, or a small one. Even spacing is the honest
    // fallback, and the warning is the point: a tab on a curve leaves a nub on the visible profile.
    warnings.push(
      `only ${candidates.length} of ${lengths.length} segments are long enough to hold a ${spec.lengthMm} mm tab clear of a corner, so the tabs are spaced evenly instead. Some will sit on curves and leave a nub on the finished edge — shorten the tabs or use fewer.`,
    );
    for (let k = 0; k < spec.count; k++) {
      const mid = (total * (k + 0.5)) / spec.count;
      const { segment } = locate(lengths, mid);
      tabs.push({
        atMm: mid,
        startMm: mid - spec.lengthMm / 2,
        endMm: mid + spec.lengthMm / 2,
        segment,
        onStraight: lengths[segment]! >= minSegment,
      });
    }
  }

  return { tabs, perimeterMm: total, warnings };
}

/** One move of a tabbed profile pass: cut at depth, or lifted over a tab. */
export interface TabbedMove {
  x: number;
  y: number;
  /** Z for this move, mm, relative to the same origin the caller's depths are in. */
  z: number;
  /** True while the tool is riding over a tab rather than cutting to depth. */
  overTab: boolean;
}

/**
 * Walk a profile at one depth, lifting over each tab.
 *
 * Emits a point at every vertex AND at every tab boundary, so the Z change happens exactly where the
 * tab starts and ends rather than at whichever vertex came next. A tab that begins mid-segment and is
 * only applied at the following corner is a tab of the wrong length in the wrong place, and it is the
 * bug this function exists to not have.
 *
 * `depthZ` is where the cut is; `tabTopZ` is `depthZ + tab height` — computed by the caller because only
 * the caller knows which pass this is, and a tab only exists on the pass that would otherwise break
 * through.
 */
export function tabbedPass(
  loop: Polygon,
  plan: TabPlan,
  depthZ: number,
  tabTopZ: number,
): TabbedMove[] {
  const { lengths } = segments(loop);
  const moves: TabbedMove[] = [];

  // Every distance at which something changes: a vertex, or a tab edge. Sorted, so one walk covers all
  // of them. Tabs are normalised into [0, perimeter) so one that straddles the loop's seam is two
  // intervals rather than a negative start nobody checks for.
  const perimeter = plan.perimeterMm;
  const spans: { from: number; to: number }[] = [];
  for (const tab of plan.tabs) {
    const from = ((tab.startMm % perimeter) + perimeter) % perimeter;
    const to = ((tab.endMm % perimeter) + perimeter) % perimeter;
    if (to >= from) spans.push({ from, to });
    else spans.push({ from, to: perimeter }, { from: 0, to });
  }
  const overTabAt = (d: number) => spans.some((s) => d >= s.from - 1e-9 && d <= s.to + 1e-9);

  const stops = new Set<number>([0]);
  let cursor = 0;
  for (const len of lengths) {
    cursor += len;
    stops.add(Math.min(cursor, perimeter));
  }
  for (const s of spans) {
    stops.add(s.from);
    stops.add(s.to);
  }
  const ordered = [...stops].sort((a, b) => a - b);

  const pointAt = (d: number): [number, number] => {
    const { segment, into } = locate(lengths, Math.min(d, perimeter));
    const a = loop[segment]!;
    const b = loop[(segment + 1) % loop.length]!;
    const len = lengths[segment]!;
    const t = len === 0 ? 0 : into / len;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };

  for (let i = 0; i < ordered.length; i++) {
    const d = ordered[i]!;
    const [x, y] = pointAt(d);
    // A stop is a BOUNDARY, so the Z that applies to the move ARRIVING at it is the state of the span
    // just before it — otherwise the lift happens one point late and the tab is cut through at its
    // leading edge.
    const before = i === 0 ? d : (ordered[i - 1]! + d) / 2;
    const over = i === 0 ? overTabAt(d) : overTabAt(before);
    moves.push({ x, y, z: over ? tabTopZ : depthZ, overTab: over });
  }
  return moves;
}

/**
 * How much of the profile is left uncut, mm — the number that says whether the part will actually hold.
 *
 * Exposed rather than computed inside, because "four 4 mm tabs on a 300 mm perimeter" is a fact an
 * operator judges and a UI shows, and a plan that quietly held a part by 1% of its outline should be
 * visible before the cut rather than inferred from the pieces afterwards.
 */
export function tabbedLengthMm(plan: TabPlan): number {
  return plan.tabs.reduce((sum, t) => sum + (t.endMm - t.startMm), 0);
}
