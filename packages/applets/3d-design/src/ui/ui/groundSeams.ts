/**
 * THE GROUND'S SEAMS: a colour gain for each drawn tile, so its photo meets its neighbours' without a step
 * (docs/worlds-and-runs.md § the photo a tile wears, "seams"). NAIP's mosaic changes flight along straight lines (a day,
 * a sun and a haze of its own each), and EOX's mosaic meets NAIP's at a tile's edge: each showed as a hard line.
 *
 *   - Two neighbours whose photos come from different flights (another source or another date) are matched on what both
 *     show: the land in the strip on each side of their shared edge (water is left out: its glint and its waves are not
 *     the flight's colour). Their gains move until the two strips agree.
 *   - Two neighbours of one flight keep one gain: what differs between them is the ground (a field beside a wood), not
 *     the photograph.
 *   - Every gain is pulled weakly toward 1, so a flight keeps its own colour where no neighbour of another flight speaks
 *     for a change, and no gain passes `MAX_GAIN` either way.
 *
 * The gain is drawn smooth: each tile corner takes the mean gain of the drawn tiles round that corner, and the shader
 * interpolates across the tile, so two tiles that meet at an edge have the same gain along it.
 *
 * Pure: tile keys and strip colours in, gains out.
 */

/** The four sides of a tile and their strips' colours. */
export type Side = "n" | "s" | "e" | "w";
export const SIDES: readonly Side[] = ["n", "s", "e", "w"];
const OPPOSITE: Record<Side, Side> = { n: "s", s: "n", e: "w", w: "e" };

/** A tile's photo, as the seams read it. */
export interface SeamTile {
  key: string;
  /** The flight its photo is of (source and date): tiles of one flight keep one gain. */
  flight: string;
  /** The mean linear RGB of the land in the strip along each side, with how many samples of land it holds. */
  strips: Partial<Record<Side, { rgb: [number, number, number]; land: number }>>;
}

/** A side's strip counts when it holds this many samples of land (of the 16 along it). */
export const MIN_LAND = 6;
export const MAX_GAIN = 1.6;
/** The pull of each gain toward 1, beside a neighbour's weight of 1. */
const PRIOR = 0.05;
/** One flight's neighbours keep one gain this firmly. */
const SAME_FLIGHT = 4;
const ITERATIONS = 40;

/** A tile's neighbour across each side, by key (or none: no drawn tile there). */
export type Neighbours = (key: string, side: Side) => string | undefined;

/** Each tile's gain (linear RGB multipliers) that brings its strips to its neighbours'. */
export function seamGains(tiles: readonly SeamTile[], across: Neighbours): Map<string, [number, number, number]> {
  const byKey = new Map(tiles.map((t) => [t.key, t]));
  type Link = { other: string; weight: number; delta: [number, number, number] };
  const links = new Map<string, Link[]>();
  for (const t of tiles) {
    const l: Link[] = [];
    for (const side of SIDES) {
      const k = across(t.key, side);
      const o = k === undefined ? undefined : byKey.get(k);
      if (!o || o.key === t.key) continue;
      if (o.flight === t.flight) {
        l.push({ other: o.key, weight: SAME_FLIGHT, delta: [0, 0, 0] });
        continue;
      }
      const a = t.strips[side], b = o.strips[OPPOSITE[side]];
      if (!a || !b || a.land < MIN_LAND || b.land < MIN_LAND) continue;
      // log(b) − log(a): what this tile's gain must add over the other's for the two strips to agree.
      const delta = [0, 1, 2].map((c) => Math.log(Math.max(1e-4, b.rgb[c]!)) - Math.log(Math.max(1e-4, a.rgb[c]!))) as [number, number, number];
      l.push({ other: o.key, weight: 1, delta });
    }
    links.set(t.key, l);
  }
  const g = new Map(tiles.map((t) => [t.key, [0, 0, 0] as [number, number, number]]));
  const cap = Math.log(MAX_GAIN);
  for (let it = 0; it < ITERATIONS; it++)
    for (const t of tiles) {
      const l = links.get(t.key)!;
      if (!l.length) continue;
      const mine = g.get(t.key)!;
      for (let c = 0; c < 3; c++) {
        let num = 0, den = PRIOR;
        for (const k of l) {
          num += k.weight * (g.get(k.other)![c]! + k.delta[c]!);
          den += k.weight;
        }
        mine[c] = Math.max(-cap, Math.min(cap, num / den));
      }
    }
  return new Map([...g].map(([k, v]) => [k, v.map(Math.exp) as [number, number, number]]));
}

/** The corners of a tile, in the order the shader reads them: south-west, south-east, north-west, north-east. */
export const CORNERS = ["sw", "se", "nw", "ne"] as const;
export type Corner = (typeof CORNERS)[number];

/**
 * Each corner's gain: the mean of the drawn tiles round it (`round(key, corner)` names them, the tile itself among them),
 * in the order of `CORNERS`.
 */
export function cornerGains(key: string, gains: ReadonlyMap<string, [number, number, number]>, round: (key: string, corner: Corner) => string[]): [number, number, number][] {
  return CORNERS.map((corner) => {
    const ks = [...new Set([key, ...round(key, corner)])].filter((k) => gains.has(k));
    if (!ks.length) return [1, 1, 1];
    const s = [0, 0, 0];
    for (const k of ks) for (let c = 0; c < 3; c++) s[c]! += Math.log(gains.get(k)![c]!);
    return s.map((v) => Math.exp(v / ks.length)) as [number, number, number];
  });
}
