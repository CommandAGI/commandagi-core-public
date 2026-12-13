// HONG KONG'S HEIGHTS FROM THE LANDS DEPARTMENT — the parts over the HKSAR measured by the Lands Department's Building
// dataset (`LANDSD_BUILDINGS_SOURCE`; docs/worlds-and-runs.md § buildings filled). A block is one solid of a building:
// a podium, and each tower on it as a block of its own, whose `BaseHeight` is often the podium's top. Heights are in
// metres above the Hong Kong Principal Datum, so a part's height is its top above the lowest base of the blocks it
// stands on (the stack's ground), never one block's `TopHeight − BaseHeight` alone (a tower's own would leave out the
// podium under it).
//
// Only the heights are taken: a part stands on the viewer's terrain as before, because the terrain's datum (Terrarium,
// mean sea level by its sources, to a few metres over Hong Kong) is not the Principal Datum's.
//
// Pure: overlap by samples (`overlapShare`), no network.

import { overlapShare } from "./building-fill.js";
import type { BuildingPart } from "./buildings.js";
import { LANDSD_BUILDINGS_SOURCE, landsdBuildingsBox } from "./ground-sources.js";
import type { TileCoord } from "./terrain.js";

/** One block of the Building dataset: its footprint [lat, lon] (not closed), its base and top (mPD) and its storeys. */
export interface LandsdBlock {
  id: number;
  type: string;
  baseMpd: number;
  topMpd: number;
  storeys: number | null;
  outline: Array<[number, number]>;
}

/** Whether a FeatureServer answer is a whole page of blocks: not an error, and not cut at the page's limit. */
export function isLandsdAnswer(answer: unknown): boolean {
  const a = answer as { type?: unknown; features?: unknown; exceededTransferLimit?: unknown; error?: unknown } | null;
  return !!a && a.type === "FeatureCollection" && Array.isArray(a.features) && !a.error && a.exceededTransferLimit !== true;
}

/**
 * The blocks of a FeatureServer answer with both heights (a block without them is counted, not drawn), each polygon of
 * a multipolygon a block of its own. Throws on an answer that `isLandsdAnswer` refuses.
 */
export function landsdBlocks(answer: unknown): { blocks: LandsdBlock[]; withoutHeights: number } {
  if (!isLandsdAnswer(answer)) throw new Error("not a whole Building answer (an error, or more than one page)");
  const blocks: LandsdBlock[] = [];
  let withoutHeights = 0;
  for (const f of (answer as { features: Array<{ geometry?: { type: string; coordinates: unknown }; properties?: Record<string, unknown> }> }).features) {
    const p = f.properties ?? {};
    const base = p.BaseHeight, top = p.TopHeight;
    if (typeof base !== "number" || typeof top !== "number" || !(top > base) || !f.geometry) {
      withoutHeights++;
      continue;
    }
    const polys = (f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.type === "MultiPolygon" ? f.geometry.coordinates : []) as number[][][][];
    for (const poly of polys) {
      const ring = poly[0]!.map(([lon, lat]) => [lat!, lon!] as [number, number]);
      if (ring.length > 1 && ring[0]![0] === ring.at(-1)![0] && ring[0]![1] === ring.at(-1)![1]) ring.pop();
      if (ring.length < 3) continue;
      blocks.push({ id: Number(p.BuildingID), type: String(p.BuildingBlockType ?? ""), baseMpd: base, topMpd: top, storeys: typeof p.Storeys === "number" ? p.Storeys : null, outline: ring });
    }
  }
  return { blocks, withoutHeights };
}

type Feature = { geometry?: { type: string; coordinates: unknown } | null; properties?: Record<string, unknown> };
type Ring = number[][];

const ringsOf = (g: NonNullable<Feature["geometry"]>): Ring[][] => (g.type === "Polygon" ? [g.coordinates as Ring[]] : g.type === "MultiPolygon" ? (g.coordinates as Ring[][]) : []);

function inRing(ring: Ring, x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!, [xj, yj] = ring[j]!;
    if (yi! > y !== yj! > y && x < ((xj! - xi!) * (y - yi!)) / (yj! - yi!) + xi!) inside = !inside;
  }
  return inside;
}

/** Whether a segment meets the box [w, s, e, n] (both ends outside it, crossing its sides). */
function segmentMeetsBox(a: number[], b: number[], w: number, s: number, e: number, n: number): boolean {
  let t0 = 0, t1 = 1;
  const dx = b[0]! - a[0]!, dy = b[1]! - a[1]!;
  for (const [p, q] of [[-dx, a[0]! - w], [dx, e - a[0]!], [-dy, a[1]! - s], [dy, n - a[1]!]] as const) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) t0 = Math.max(t0, r);
      else t1 = Math.min(t1, r);
      if (t0 > t1) return false;
    }
  }
  return true;
}

/** Whether a polygon (a GeoJSON Polygon or MultiPolygon: lon, lat) meets the box [west, south, east, north], as the FeatureServer's envelope query reads it. */
export function polygonMeetsBox(g: NonNullable<Feature["geometry"]>, [w, s, e, n]: readonly [number, number, number, number]): boolean {
  for (const poly of ringsOf(g)) {
    if (poly.some((ring) => ring.some(([x, y], i) => segmentMeetsBox(ring[i]!, ring[(i + 1) % ring.length]!, w, s, e, n) || (x! >= w && x! <= e && y! >= s && y! <= n)))) return true;
    // Neither an edge nor a vertex in the box: the box may lie wholly inside the polygon (outside every hole).
    if (poly[0] && inRing(poly[0], w, s) && !poly.slice(1).some((hole) => inRing(hole, w, s))) return true;
  }
  return false;
}

/**
 * One answer for a block of tiles, given back to its tiles: each tile's answer holds the blocks that meet that tile's
 * padded box (`landsdBuildingsBox`), in the answer's order, as the single-tile query would have answered. Throws on an
 * answer `isLandsdAnswer` refuses (an error, or a page cut at its limit: the caller asks for smaller blocks).
 */
export function splitLandsdBlock(answer: unknown, tiles: readonly TileCoord[]): Map<string, { type: "FeatureCollection"; features: unknown[] }> {
  if (!isLandsdAnswer(answer)) throw new Error("not a whole Building answer (an error, or more than one page)");
  const features = (answer as { features: Feature[] }).features;
  const out = new Map<string, { type: "FeatureCollection"; features: unknown[] }>();
  for (const t of tiles) {
    const box = landsdBuildingsBox(t);
    out.set(`${t.z}/${t.x}/${t.y}`, { type: "FeatureCollection", features: features.filter((f) => f.geometry && polygonMeetsBox(f.geometry, box)) });
  }
  return out;
}

/** The share of either footprint over the other at or above which a part and a block are matched (`landsdMatch`). */
export const MATCH_SHARE = 0.5;
/** A block within a part stands as a part of its own when its top is this much above the part's (m): a tower on its podium. */
export const TOWER_ABOVE_M = 3;

export interface LandsdMatch {
  /** The block whose top is the part's. */
  block: LandsdBlock;
  /** `same`: each covers half of the other or more; `piece`: the part lies in the block; `union`: blocks within the part cover half of it. */
  how: "same" | "piece" | "union";
  /** The stack's ground (mPD): the lowest base of the matched block and of the blocks the part lies in or holds. */
  groundMpd: number;
  /** The blocks within the part that stand above its top (towers on its podium). */
  above: LandsdBlock[];
}

type Shares = { block: LandsdBlock; inBlock: number; inPart: number };

/**
 * The match of one part: of the blocks it meets, (1) the one whose footprint is the part's own, each covering
 * `MATCH_SHARE` of the other (the best by the smaller share), else (2) the block the part lies in (it covers
 * `MATCH_SHARE` of the part: the part is a piece of it), else (3) the largest-share block of those within the part
 * when they cover `MATCH_SHARE` of it together. None: no height from the Lands Department.
 */
export function landsdMatch(part: Pick<BuildingPart, "outline">, near: readonly LandsdBlock[]): LandsdMatch | null {
  return matchOf(sharesOf(part, near));
}

function sharesOf(part: Pick<BuildingPart, "outline">, near: readonly LandsdBlock[]): Shares[] {
  const shares: Shares[] = [];
  for (const block of near) {
    const inBlock = overlapShare(part.outline, block.outline);
    const inPart = overlapShare(block.outline, part.outline);
    if (inBlock > 0 || inPart > 0) shares.push({ block, inBlock, inPart });
  }
  return shares;
}

const isSame = (s: Shares) => s.inBlock >= MATCH_SHARE && s.inPart >= MATCH_SHARE;

function matchOf(shares: Shares[]): LandsdMatch | null {
  if (!shares.length) return null;
  const best = (l: Shares[], by: (s: Shares) => number) => l.reduce((a, b) => (by(b) > by(a) ? b : a));
  const same = shares.filter(isSame);
  const within = shares.filter((s) => s.inPart >= MATCH_SHARE);
  let pick: Shares | null = null;
  let how: LandsdMatch["how"] = "same";
  if (same.length) pick = best(same, (s) => Math.min(s.inBlock, s.inPart));
  else if (shares.some((s) => s.inBlock >= MATCH_SHARE)) (pick = best(shares, (s) => s.inBlock)), (how = "piece");
  else if (within.length && within.reduce((a, s) => a + s.inBlock, 0) >= MATCH_SHARE) (pick = best(within, (s) => s.inBlock)), (how = "union");
  if (!pick) return null;
  const stack = shares.filter((s) => s === pick || s.inBlock >= MATCH_SHARE || s.inPart >= MATCH_SHARE);
  const groundMpd = Math.min(...stack.map((s) => s.block.baseMpd));
  const above = within.filter((s) => s !== pick && s.block.topMpd > pick!.block.topMpd + TOWER_ABOVE_M).map((s) => s.block);
  return { block: pick.block, how, groundMpd, above };
}

/** What the Lands Department gave a tile's parts, counted. */
export interface LandsdCounts {
  blocks: number;
  withoutHeights: number;
  /** Parts given a height, by match (`same`, `piece`, `union`). */
  matched: Record<string, number>;
  /** Of those, by the rule their height had before. */
  replaced: Record<string, number>;
  /** Parts a block met whose tagged height was kept (the match was not `same`). */
  tagKept: number;
  /** Towers within a part drawn as parts of their own. */
  towers: number;
  /** Parts that are pieces of a block and count their own levels, given their share of its height (`stepOf`): a stepped tower's setbacks. */
  stepped: number;
  /** Parts no block matched. */
  unmatched: number;
  /** Blocks that no part draws (not a match, not a tower), drawn as parts of their own: towers OSM and Overture lack. */
  only: number;
  /** Blocks left undrawn because the parts drawn already cover `ONLY_COVERED` of them. */
  covered: number;
  /** Undrawn blocks of a type that is no solid (`NOT_SOLID`), left out. */
  notSolid: number;
}

/**
 * The share of a block's footprint that the parts drawn cover at or above which the block is not drawn again. It is
 * `DUPLICATE_SHARE` (a test holds them equal; building-fill imports this file, so the value is written here), the rule `mergeOverture` holds Overture's footprints to against OSM's: a quarter covered is one
 * building mapped twice; less is the few metres by which two surveys of one street disagree.
 */
export const ONLY_COVERED = 0.25;

/**
 * Block types that are no solid: a canopy or covered walkway stands on posts, and a temporary structure (a hoarding, a
 * site shed) is gone in months. A solid box would show walls that are not there, so a block of these types is drawn
 * only when it is a part's match or a tower (as before), never on its own.
 */
export const NOT_SOLID: ReadonlySet<string> = new Set(["Open-sided Structure", "Temporary Structure"]);

const ruleKind = (p: BuildingPart) =>
  p.provenance.heightRule === "height tag" ? "tag" : p.provenance.heightRule.startsWith("building:levels") ? "levels" : p.provenance.heightRule.startsWith("an estimate") ? "estimate" : "default";

/**
 * Each part's height from its match (`landsdMatch`): its top above the stack's ground, its roof's rise kept on top of
 * the walls. A default, a levels-derived height and an estimate are replaced; a tagged height only by a `same` match
 * (the tag and the block measure the same footprint, and the block is the Lands Department's survey; a tag on a piece
 * of a block, as OSM's `building:part`s of a podium are, may be the piece's own). A LiDAR height, a bridge's deck and
 * support are left. A tower within a part, above its top, is added as a part of its own (`landsd/<BuildingID>`: the
 * block's footprint, standing on the part's ground from the block's base), unless it is some other part's match.
 * `towers` maps a part's id to the parts added over it. A block is the `same` match of one part at most, the one whose
 * smaller share is the largest: another part that also holds it (OSM's podium part round a tower part) is matched
 * without it, as it is drawn by that part.
 */
export function landsdHeights(
  parts: readonly BuildingPart[],
  blocks: readonly LandsdBlock[],
  withoutHeights = 0,
): { parts: BuildingPart[]; towers: Map<string, BuildingPart[]>; only: BuildingPart[]; counts: LandsdCounts } {
  const counts: LandsdCounts = { blocks: blocks.length, withoutHeights, matched: {}, replaced: {}, tagKept: 0, towers: 0, stepped: 0, unmatched: 0, only: 0, covered: 0, notSolid: 0 };
  const tally = (m: Record<string, number>, k: string) => (m[k] = (m[k] ?? 0) + 1);
  // A coarse index of the blocks, 0.001° cells (about 100 m).
  const index = new Map<string, LandsdBlock[]>();
  const cells = (ring: Array<[number, number]>, each: (k: string) => void) => {
    let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
    for (const [la, lo] of ring) (s = Math.min(s, la)), (n = Math.max(n, la)), (w = Math.min(w, lo)), (e = Math.max(e, lo));
    for (let a = Math.floor(s * 1000); a <= Math.floor(n * 1000); a++) for (let b = Math.floor(w * 1000); b <= Math.floor(e * 1000); b++) each(`${a},${b}`);
  };
  for (const b of blocks) cells(b.outline, (k) => (index.get(k) ?? index.set(k, []).get(k)!).push(b));
  const eligible = (p: BuildingPart) => !p.deck && !p.bridgeSupport && !(p.provenance.height === "observed" && p.provenance.heightRule !== "height tag");
  const shares = parts.map((p) => {
    if (!eligible(p)) return [];
    const near = new Set<LandsdBlock>();
    cells(p.outline, (k) => index.get(k)?.forEach((b) => near.add(b)));
    return sharesOf(p, [...near]);
  });
  const contest = shares.flatMap((l, i) => l.filter(isSame).map((s) => ({ i, s, score: Math.min(s.inBlock, s.inPart) }))).sort((a, b) => b.score - a.score);
  const holder = new Map<LandsdBlock, number>();
  const won = new Set<number>();
  for (const c of contest) if (!holder.has(c.s.block) && !won.has(c.i)) holder.set(c.s.block, c.i), won.add(c.i);
  const matches = shares.map((l, i) => matchOf(l.filter((s) => !isSame(s) || (holder.get(s.block) ?? i) === i)));
  const taken = new Set(matches.flatMap((m) => (m ? [m.block] : [])));
  // The most levels of the parts that are pieces of each block and count their own (`building:levels`): a stepped
  // tower's parts in one block, whose storeys the block's `Storeys` count, else its tallest piece's. The part whose
  // footprint is the block's (`same`) is one of them where the block holds such pieces: on Lockhart Road a part of 14
  // levels is block 1103127238's footprint, beside pieces of 18 and 20, and took the block's 22 storeys' top.
  const counting = (p: BuildingPart) => eligible(p) && ruleKind(p) === "levels" && !!p.levels;
  const pieceLevels = new Map<LandsdBlock, number>();
  parts.forEach((p, i) => {
    const m = matches[i];
    if (m?.how === "piece" && counting(p)) pieceLevels.set(m.block, Math.max(pieceLevels.get(m.block) ?? 0, p.levels!));
  });
  parts.forEach((p, i) => {
    const m = matches[i];
    if (m?.how === "same" && counting(p) && pieceLevels.has(m.block)) pieceLevels.set(m.block, Math.max(pieceLevels.get(m.block)!, p.levels!));
  });
  const added = new Set<LandsdBlock>();
  const towers = new Map<string, BuildingPart[]>();
  const out = parts.map((p, i) => {
    const m = matches[i];
    if (!eligible(p)) return p;
    if (!m) return counts.unmatched++, p;
    if (p.provenance.heightRule === "height tag" && m.how !== "same") return counts.tagKept++, p;
    tally(counts.matched, m.how);
    tally(counts.replaced, ruleKind(p));
    const top = cm(m.block.topMpd - m.groundMpd);
    const step = (m.how === "piece" || m.how === "same") && counting(p) && pieceLevels.has(m.block) ? stepOf(p, m.block, m.groundMpd, top, pieceLevels.get(m.block)!, m.how) : null;
    if (step) counts.stepped++;
    const next: BuildingPart = step
      ? { ...p, minHeightM: step.minM, wallHeightM: Math.max(step.minM + 0.5, cm(step.topM - p.roofHeightM)), provenance: { ...p.provenance, height: "derived", heightRule: step.rule, ...(step.baseRule ? { baseRule: step.baseRule } : {}) } }
      : {
      ...p,
      wallHeightM: Math.max(p.minHeightM + 0.5, cm(top - p.roofHeightM)),
      ...(p.levels === undefined && m.block.storeys ? { levels: m.block.storeys } : {}),
      provenance: { ...p.provenance, height: "observed", heightRule: `${heightRule(m.block, m.groundMpd, m.how)}${p.levels === undefined && m.block.storeys ? `; levels: its ${m.block.storeys} storeys` : ""}` },
    };
    const over = m.above.filter((b) => !taken.has(b) && !added.has(b));
    if (over.length) {
      over.forEach((b) => added.add(b));
      towers.set(p.id, over.map((b) => towerPart(b, m.groundMpd, p)));
      counts.towers += over.length;
    }
    return next;
  });
  const only = landsdOnly(out, blocks, new Set([...taken, ...added]), cells, counts, [...towers.values()].flat());
  return { parts: out, towers, only, counts };
}

/**
 * The blocks no part draws, as parts of their own. A block is drawn when it is no part's match and no part's tower, and
 * the parts drawn (bridge decks left out: they pass over a block) cover less than `ONLY_COVERED` of its footprint, so
 * nothing is drawn twice. A block stands on the lowest base of the undrawn blocks it is one with (each covering half of
 * the other, or one lying in the other), as a tower stands on its podium; its heights are over that ground.
 */
function landsdOnly(
  parts: readonly BuildingPart[],
  blocks: readonly LandsdBlock[],
  drawn: ReadonlySet<LandsdBlock>,
  cells: (ring: Array<[number, number]>, each: (k: string) => void) => void,
  counts: LandsdCounts,
  towers: readonly BuildingPart[],
): BuildingPart[] {
  const partIndex = new Map<string, BuildingPart[]>();
  for (const p of [...parts, ...towers]) if (!p.deck) cells(p.outline, (k) => (partIndex.get(k) ?? partIndex.set(k, []).get(k)!).push(p));
  const free: LandsdBlock[] = [];
  for (const b of blocks) {
    if (drawn.has(b)) continue;
    if (NOT_SOLID.has(b.type)) {
      counts.notSolid++;
      continue;
    }
    const near = new Set<BuildingPart>();
    cells(b.outline, (k) => partIndex.get(k)?.forEach((p) => near.add(p)));
    let covered = 0;
    for (const p of near) covered += overlapShare(b.outline, p.outline);
    if (covered >= ONLY_COVERED) counts.covered++;
    else free.push(b);
  }
  counts.only = free.length;
  const used = new Set(parts.map((p) => p.id).concat(towers.map((t) => t.id)));
  const near = new Map<LandsdBlock, LandsdBlock[]>();
  const freeIndex = new Map<string, LandsdBlock[]>();
  for (const b of free) cells(b.outline, (k) => (freeIndex.get(k) ?? freeIndex.set(k, []).get(k)!).push(b));
  for (const b of free) {
    const set = new Set<LandsdBlock>();
    cells(b.outline, (k) => freeIndex.get(k)?.forEach((o) => set.add(o)));
    near.set(b, [...set]);
  }
  return free.map((b) => {
    const stack = (near.get(b) ?? []).filter((o) => o === b || overlapShare(b.outline, o.outline) >= MATCH_SHARE || overlapShare(o.outline, b.outline) >= MATCH_SHARE);
    const ground = Math.min(...stack.map((o) => o.baseMpd));
    let id = `landsd/${b.id}`;
    for (let k = 2; used.has(id); k++) id = `landsd/${b.id}#${k}`;
    used.add(id);
    return ownPart(b, id, ground);
  });
}

/** A block no OSM or Overture part draws, as a part: its footprint, its base and top over the stack's ground, flat; no tag, so no use, colour or material (the façade is the synthetic family `facadeStyle` draws for its id and height). */
function ownPart(b: LandsdBlock, id: string, groundMpd: number): BuildingPart {
  return {
    id,
    outline: b.outline,
    holes: [],
    minHeightM: Math.max(0, cm(b.baseMpd - groundMpd)),
    wallHeightM: cm(b.topMpd - groundMpd),
    roofHeightM: 0,
    roofShapeTagged: null,
    roofShape: "flat",
    roofDirectionDeg: null,
    roofAcross: false,
    colour: null,
    roofColour: null,
    material: null,
    use: null,
    ...(b.storeys ? { levels: b.storeys } : {}),
    provenance: {
      footprint: "observed",
      height: "observed",
      roof: "synthetic",
      heightRule: `${heightRule(b, groundMpd, "tower")}; in no OSM or Overture part`,
      footprintSource: `Lands Department Building ${b.id} (${b.type || "block"}), in no OSM or Overture part`,
      footprintLicence: LANDSD_BUILDINGS_SOURCE.licence,
      footprintCredit: LANDSD_BUILDINGS_SOURCE.attribution,
      roofRule: "the block's top: flat",
    },
  };
}

const cm = (m: number) => Math.round(m * 100) / 100;

/**
 * A part of a stepped tower in one block (a piece of it, or its footprint beside its pieces) that counts its own
 * levels: its share of the block's height, so each setback keeps its own top. A storey is the block's top over the
 * stack's ground divided by the block's `Storeys`, else by the most levels of its parts; the part's top is its levels'
 * storeys (never above the block's top), and a part that starts at a min level (not a `min_height`) starts at that
 * many. Null where the part has the block's storeys or more: it takes the block's top. Derived: a measurement and a tag.
 */
function stepOf(p: BuildingPart, b: LandsdBlock, groundMpd: number, topM: number, maxLevels: number, how: "same" | "piece"): { topM: number; minM: number; rule: string; baseRule: string | null } | null {
  const storeys = b.storeys ?? maxLevels;
  const levels = p.levels!;
  if (!(storeys > 0) || levels >= storeys) return null;
  const storeyM = topM / storeys;
  const counted = b.storeys ? `its ${b.storeys} storeys` : `the ${maxLevels} levels of its tallest part`;
  const fromLevel = !!p.minLevel && !p.provenance.baseRule?.startsWith("min_height");
  const minM = fromLevel ? cm(p.minLevel! * storeyM) : p.minHeightM;
  return {
    topM: cm(levels * storeyM),
    minM,
    rule: `${heightRule(b, groundMpd, how)}, a stepped tower's; a storey ${storeyM.toFixed(2)} m (${topM} m over ${counted}) × its building:levels ${levels}`,
    baseRule: fromLevel ? `its min level ${p.minLevel} × the block's storey ${storeyM.toFixed(2)} m` : null,
  };
}

function heightRule(b: LandsdBlock, groundMpd: number, how: LandsdMatch["how"] | "tower"): string {
  const match = how === "same" ? "its footprint" : how === "piece" ? "the block it lies in" : how === "union" ? "the largest block within it" : "the block itself";
  return `Lands Department Building ${b.id} (${b.type || "block"}, ${match}): top ${b.topMpd} mPD over the ground ${groundMpd} mPD`;
}

/** A tower on a part's podium, as a part: the block's footprint, its base and top over the stack's ground, flat. */
function towerPart(b: LandsdBlock, groundMpd: number, under: BuildingPart): BuildingPart {
  const credit = LANDSD_BUILDINGS_SOURCE.attribution;
  return {
    id: `landsd/${b.id}`,
    outline: b.outline,
    holes: [],
    minHeightM: Math.max(0, cm(b.baseMpd - groundMpd)),
    wallHeightM: cm(b.topMpd - groundMpd),
    roofHeightM: 0,
    roofShapeTagged: null,
    roofShape: "flat",
    roofDirectionDeg: null,
    roofAcross: false,
    colour: under.colour,
    roofColour: under.roofColour,
    material: under.material,
    use: under.use ?? null,
    stack: under.stack ?? under.id,
    ...(under.startYear ? { startYear: under.startYear } : {}),
    ...(b.storeys ? { levels: b.storeys } : {}),
    provenance: {
      footprint: "observed",
      height: "observed",
      roof: "synthetic",
      heightRule: `${heightRule(b, groundMpd, "tower")}; a tower over ${under.id}`,
      footprintSource: `Lands Department Building ${b.id} (${b.type || "block"}), over ${under.id}`,
      footprintLicence: LANDSD_BUILDINGS_SOURCE.licence,
      footprintCredit: credit,
      roofRule: "the block's top: flat",
    },
  };
}
