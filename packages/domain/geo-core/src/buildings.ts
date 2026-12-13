// BUILDINGS FROM FOOTPRINTS — OpenStreetMap's buildings and building parts as solids with their real heights and roof
// shapes (the Simple 3D Buildings tagging: `height`, `min_height`, `building:levels`, `roof:shape`, `roof:height`,
// `roof:levels`, `roof:direction`, `roof:orientation`; a part's base from `min_height`, else `building:min_level` or
// `min_level`, each part its own solid on its building's ground), for the photoreal ground (docs/worlds-and-runs.md § the
// Matrix's photoreal ground). Overture's footprints fill what OSM has not mapped, and LiDAR measures the heights and
// roofs no tag gives (./building-fill.ts).
//
// Every value says where it came from. A height or roof that is tagged is OBSERVED (mapped by OSM contributors); one
// read from `building:levels` is DERIVED (3 m a level); one that is absent is SYNTHETIC (a default by building type) and
// is reported so. A roof shape this module cannot draw is drawn as a shape it can, and the part records both.
//
// A roof is the minimum of planes over the footprint: flat is one level plane, skillion one sloped plane, gabled two,
// half-hipped, hipped and pyramidal four, gambrel four and mansard eight (two pitches a side), and a dome, a cone or a
// round (barrel) roof the planes tangent to its curved surface, all laid on the footprint's minimum-area rectangle. A
// curved roof is concave from below, so the minimum of its tangent planes is that roof, faceted. Still approximated
// (drawn as the nearest shape, the tag kept): an onion as a dome (its bulb overhangs, so no minimum of planes draws
// it), a saltbox as a gable and a side_hipped roof as a hipped one (neither tag says where the ridge or the hip is).
// Tagged multipolygons with parts mapped as several ways are joined into rings first (`closedRings`). The footprint, with its
// courtyards cut out, is triangulated once; each triangle is cut into the regions where each plane is the lowest, and
// each region is laid on its plane, so every roof face is exactly planar and the walls (outside and round each
// courtyard) meet the roof at its eaves and gables.
//
// A roof the LiDAR fitted as several planes (./roof-planes.ts) is drawn from its faces instead: each face is its plane
// over the convex region where its score is the highest, and a wall stands up every step between two faces that do not
// meet. Pure: no DOM, no network.

import type { ProvenanceKind } from "./ground-sources.js";

export type Vec2 = [number, number];

/** A building or building part, in degrees, with its heights in metres above its ground. */
export interface BuildingPart {
  id: string;
  /** The outer ring, [lat, lon], not closed (the first point is not repeated). */
  outline: Array<[number, number]>;
  /** Inner rings (courtyards), [lat, lon], not closed: cut out of the roof, with walls round each. */
  holes: Array<Array<[number, number]>>;
  /** Where the solid starts above its ground (m): a bridge's or an overhang's underside. */
  minHeightM: number;
  /** The top of the walls above the ground (m): where the roof starts. */
  wallHeightM: number;
  roofHeightM: number;
  roofShapeTagged: string | null;
  roofShape: RoofShape;
  /** Degrees clockwise from north that the roof faces down (a skillion's fall); null: from the footprint's shape. */
  roofDirectionDeg: number | null;
  /** Whether a gabled or hipped ridge runs along the footprint's long side (OSM's default) or across it. */
  roofAcross: boolean;
  colour: string | null;
  roofColour: string | null;
  material: string | null;
  /** What the building is for (OSM `building:use`, else its `building` value, or Overture's class): its windows' rule at night. */
  use?: string | null;
  /** The storeys above ground (OSM `building:levels`, else the Lands Department's `Storeys`): the window grid's storey height. */
  levels?: number;
  /** The year it was built (OSM `start_date`, else `building:start_date`, else `construction_date`): its façade's age band. */
  startYear?: number;
  /** The levels under the part (OSM `building:min_level`, else `min_level`): where a stepped tower's part starts, in storeys. */
  minLevel?: number;
  /** OSM `shop` on the part: it holds a shop, so its ground storey is a shopfront (geo-core facade-style `shopfront`). */
  shop?: string;
  /**
   * The id of the building outline the part lies in (OSM's rule: a part's heights are over its building's ground), so
   * every part of one building stands on one ground. Unset on an outline and on a part in no outline.
   */
  stack?: string;
  /** A height another dataset estimates (Microsoft's ML heights, through Overture): neither a tag nor a measurement. */
  heightEstimate?: { m: number; source: string };
  /**
   * The roof as the planes its LiDAR returns lie on, where one shape does not draw it (a stepped, cross-gabled or
   * dormered roof): drawn in place of `roofShape`, which stays the shape the faces read as.
   */
  roofFaces?: RoofFaces;
  /** OSM's `bridge:support` (pier, pylon, abutment …): a part that holds a bridge's deck up. */
  bridgeSupport?: string;
  /** A bridge's deck (./bridges.ts), drawn as a part: its outline and how its width is known. */
  deck?: { kind: "area" | "band"; widthM: number | null; widthRule: string };
  /**
   * The ground the part stands on (m, the elevation's datum), where the LiDAR measured it: a deck's underside, a
   * support's ground. Else it stands on the lowest terrain under its outline (`standingGround`).
   */
  groundM?: number;
  /** The outlines of the mapped decks over it, [lat, lon]: the orthophoto there is the deck's, not its roof's (`roofUnderDecks`). */
  decksOver?: Array<Array<[number, number]>>;
  provenance: {
    footprint: ProvenanceKind;
    height: ProvenanceKind;
    roof: ProvenanceKind;
    heightRule: string;
    /** The dataset and record the footprint is from ("OpenStreetMap way/…", "Esri Community Maps …"). */
    footprintSource: string;
    /** The footprint's licence and the credit it asks for (OSM's, or its dataset's in Overture: `FOOTPRINT_CREDITS`). */
    footprintLicence: string;
    footprintCredit: string;
    /** How the roof's shape was chosen where no tag gives it: the LiDAR fit's rule, or the default. */
    roofRule?: string;
    /** Where a part that starts above its ground starts, and from which tag (`min_height`, or its min level × a storey). */
    baseRule?: string;
  };
}

export type RoofShape = "flat" | "skillion" | "gabled" | "half-hipped" | "hipped" | "pyramidal" | "gambrel" | "mansard" | "dome" | "cone" | "round";
/** Each `roof:shape` value to the shape drawn: itself where it is a `RoofShape`, else the nearest one. */
export const DRAWN: Readonly<Record<string, RoofShape>> = Object.freeze({
  flat: "flat",
  skillion: "skillion",
  lean_to: "skillion",
  gabled: "gabled",
  "half-hipped": "half-hipped",
  hipped: "hipped",
  side_hipped: "hipped",
  gambrel: "gambrel",
  mansard: "mansard",
  saltbox: "gabled",
  pyramidal: "pyramidal",
  dome: "dome",
  onion: "dome",
  round: "round",
  cone: "cone",
});

/** Metres a level, the Simple 3D Buildings convention. */
export const LEVEL_M = 3;

/** A length tag in metres ("12", "12 m", "40'", "40 ft", "12'6\""), or null for text that is not one. */
export function parseLength(v: string | undefined): number | null {
  if (!v) return null;
  const s = v.trim().replace(",", ".");
  let m = /^(-?\d+(?:\.\d+)?)\s*(m|metres?|meters?)?$/i.exec(s);
  if (m) return Number(m[1]);
  m = /^(\d+(?:\.\d+)?)\s*(?:'|ft|feet)\s*(?:(\d+(?:\.\d+)?)\s*(?:"|in))?$/i.exec(s);
  if (m) return Number(m[1]) * 0.3048 + (m[2] ? Number(m[2]) * 0.0254 : 0);
  return null;
}

/** The levels a building type has when nothing says: the synthetic default, named in `heightRule`. */
function defaultLevels(type: string | undefined): number {
  switch (type) {
    case "garage":
    case "garages":
    case "shed":
    case "carport":
    case "hut":
    case "kiosk":
    case "roof":
    case "service":
    case "toilets":
      return 1;
    case "apartments":
    case "commercial":
    case "office":
    case "hotel":
    case "retail":
      return 3;
    default:
      return 2;
  }
}

/** The tags of a part, its outline and its id, as Overpass's JSON gives an element. */
export interface OsmElement {
  type: "node" | "way" | "relation";
  id: number;
  lat?: number;
  lon?: number;
  nodes?: number[];
  members?: Array<{ type: string; ref: number; role: string }>;
  tags?: Record<string, string>;
}

/** One part's heights and roof from its tags, with where each value came from. */
export function partFromTags(
  id: string,
  outline: Array<[number, number]>,
  holes: Array<Array<[number, number]>>,
  tags: Record<string, string>,
): BuildingPart {
  const roofShapeTagged = tags["roof:shape"] ?? null;
  const roofShape: RoofShape = (roofShapeTagged && DRAWN[roofShapeTagged]) || "flat";
  const height = parseLength(tags.height);
  const levels = num(tags["building:levels"]);
  const roofLevels = num(tags["roof:levels"]);
  const tagRoofHeight = parseLength(tags["roof:height"]);
  // Where the part starts: `min_height`, else its levels skipped (`building:min_level`, the Simple 3D Buildings tag, else
  // `min_level`, which mappers also put on parts) at 3 m a level.
  const minLevelKey = num(tags["building:min_level"]) !== null ? "building:min_level" : num(tags.min_level) !== null ? "min_level" : null;
  const minLevel = minLevelKey ? num(tags[minLevelKey]) : null;
  const tagMin = parseLength(tags.min_height);
  const minHeight = tagMin ?? (minLevel ?? 0) * LEVEL_M;
  const baseRule = tagMin !== null && tagMin > 0 ? "min_height tag" : minLevel ? `${minLevelKey} ${minLevel} × ${LEVEL_M} m` : null;
  const sloped = roofShape !== "flat";
  // A sloped roof's rise: tagged, else its levels, else 3 m for a gable on a house (synthetic).
  const roofHeightM = sloped ? (tagRoofHeight ?? (roofLevels !== null ? roofLevels * LEVEL_M : LEVEL_M)) : 0;
  let wallTop: number;
  let heightKind: ProvenanceKind;
  let heightRule: string;
  if (height !== null) {
    wallTop = height - roofHeightM;
    heightKind = "observed";
    heightRule = "height tag";
  } else if (levels !== null && minLevel !== null && levels > 0 && levels <= minLevel) {
    // The Simple 3D Buildings rule counts `building:levels` from the ground, so a part's levels are never at or under
    // its min level; where they are, the mapper counted the part's own levels above its base.
    wallTop = (minLevel + levels) * LEVEL_M;
    heightKind = "derived";
    heightRule = `building:levels ${levels} at or under ${minLevelKey} ${minLevel}: read as the part's own, (${minLevel} + ${levels}) × ${LEVEL_M} m`;
  } else if (levels !== null) {
    wallTop = levels * LEVEL_M;
    heightKind = "derived";
    heightRule = `building:levels × ${LEVEL_M} m`;
  } else {
    const n = defaultLevels(tags.building ?? tags["building:part"]);
    wallTop = n * LEVEL_M;
    heightKind = "synthetic";
    heightRule = `no height or levels: ${n} level${n > 1 ? "s" : ""} × ${LEVEL_M} m for building=${tags.building ?? tags["building:part"] ?? "yes"}`;
  }
  wallTop = Math.max(wallTop, minHeight + 0.5);
  const roofKind: ProvenanceKind = roofShapeTagged ? "observed" : "synthetic";
  const dir = num(tags["roof:direction"]) ?? COMPASS[tags["roof:direction"] ?? ""] ?? null;
  return {
    id,
    outline,
    holes,
    minHeightM: minHeight,
    wallHeightM: wallTop,
    roofHeightM,
    roofShapeTagged,
    roofShape,
    roofDirectionDeg: dir,
    roofAcross: tags["roof:orientation"] === "across",
    colour: tags["building:colour"] ?? null,
    roofColour: tags["roof:colour"] ?? null,
    material: tags["building:material"] ?? null,
    use: tags["building:use"] ?? tags.building ?? tags["building:part"] ?? null,
    ...(levels !== null && levels > 0 ? { levels: minLevel !== null && levels <= minLevel ? minLevel + levels : levels } : {}),
    ...(minLevel ? { minLevel } : {}),
    ...(tags.shop ? { shop: tags.shop } : {}),
    ...(startYear(tags) ? { startYear: startYear(tags)! } : {}),
    ...(tags["bridge:support"] ? { bridgeSupport: tags["bridge:support"] } : {}),
    provenance: {
      footprint: "observed",
      height: heightKind,
      roof: roofKind,
      heightRule,
      footprintSource: `OpenStreetMap ${id}`,
      footprintLicence: "ODbL-1.0",
      footprintCredit: "© OpenStreetMap contributors",
      ...(roofShapeTagged ? {} : { roofRule: "no roof:shape: flat by default" }),
      ...(baseRule ? { baseRule } : {}),
    },
  };
}

/** The year an OSM date gives (`1985`, `1985-06-01`, `~1985`, `1980s`, `before 1990`: its first four digits), else null. */
export function startYear(tags: Record<string, string>): number | null {
  for (const k of ["start_date", "building:start_date", "construction_date"]) {
    const y = /(?:^|\D)(1[5-9]\d\d|20\d\d)(?!\d)/.exec(tags[k] ?? "")?.[1];
    if (y) return Number(y);
  }
  return null;
}

const COMPASS: Record<string, number> = { N: 0, NNE: 22.5, NE: 45, ENE: 67.5, E: 90, ESE: 112.5, SE: 135, SSE: 157.5, S: 180, SSW: 202.5, SW: 225, WSW: 247.5, W: 270, WNW: 292.5, NW: 315, NNW: 337.5 };

function num(v: string | undefined): number | null {
  if (v === undefined) return null;
  const n = Number(v.trim());
  return Number.isFinite(n) ? n : null;
}

/**
 * The parts to draw from an Overpass answer (`buildingsQuery`): every `building:part`, and every `building` outline that
 * holds no part (OSM's rule: where parts exist, they are the building and the outline is not drawn). Multipolygon
 * relations give their outer rings, each with the inner rings (courtyards) that lie inside it as its holes.
 */
export function osmBuildings(answer: { elements?: OsmElement[] }): BuildingPart[] {
  const nodes = new Map<number, [number, number]>();
  const ways = new Map<number, OsmElement>();
  for (const e of answer.elements ?? []) {
    if (e.type === "node" && e.lat !== undefined && e.lon !== undefined) nodes.set(e.id, [e.lat, e.lon]);
    else if (e.type === "way") ways.set(e.id, e);
  }
  const ring = (w: OsmElement | undefined): Array<[number, number]> | null => {
    if (!w?.nodes) return null;
    const pts = w.nodes.map((n) => nodes.get(n));
    if (pts.some((p) => !p)) return null;
    const r = pts as Array<[number, number]>;
    if (r.length > 1 && r[0]![0] === r.at(-1)![0] && r[0]![1] === r.at(-1)![1]) r.pop();
    return r.length >= 3 ? r : null;
  };
  const parts: BuildingPart[] = [];
  const outlines: BuildingPart[] = [];
  const memberWays = new Set<number>();
  for (const e of answer.elements ?? []) {
    if (e.type !== "relation" || !e.tags) continue;
    const role = (want: string) => (e.members ?? []).filter((m) => m.type === "way" && m.role === want).map((m) => ways.get(m.ref));
    // A ring may be mapped as several ways joined end to end (Fort Point's outside is two): they are joined first.
    const outerWays = role("outer");
    const asRing = (ids: number[]) => ring({ type: "way", id: 0, nodes: ids });
    const outer = closedRings(outerWays).map(asRing);
    const inner = closedRings(role("inner")).map(asRing).filter((r): r is Array<[number, number]> => !!r);
    for (const m of e.members ?? []) if (m.type === "way") memberWays.add(m.ref);
    // A lone outer way keeps its own tags under the relation's.
    const wayTags = outerWays.length === 1 ? (outerWays[0]?.tags ?? {}) : {};
    outer.forEach((r, i) => {
      if (!r) return;
      const own = inner.filter((h) => pointInRing(centroid(h), r));
      const p = partFromTags(`relation/${e.id}${outer.length > 1 ? `#${i}` : ""}`, r, own, { ...wayTags, ...e.tags });
      (e.tags!["building:part"] ? parts : outlines).push(p);
    });
  }
  for (const w of ways.values()) {
    if (!w.tags || (!w.tags.building && !w.tags["building:part"])) continue;
    if (memberWays.has(w.id) && !w.tags.building && !w.tags["building:part"]) continue;
    const r = ring(w);
    if (!r) continue;
    const p = partFromTags(`way/${w.id}`, r, [], w.tags);
    (w.tags["building:part"] ? parts : outlines).push(p);
  }
  // Each part's building is the smallest outline that holds its centre: the parts of one building stand on one ground.
  for (const p of parts) {
    const c = centroid(p.outline);
    let best: BuildingPart | null = null, area = Infinity;
    for (const o of outlines) {
      if (!pointInRing(c, o.outline)) continue;
      const a = ringArea(o.outline);
      if (a < area) (area = a), (best = o);
    }
    if (best) p.stack = best.id;
  }
  // An outline is drawn by its parts where they cover it. Parts that cover under half of it (Fort Point's lighthouse,
  // 12 m² on a fort of 3 530 m²) stand on it, and the outline is drawn too: hiding it would drop the building.
  const envelopes = structures([...outlines, ...parts]).envelopes;
  const kept = outlines.filter((o) => {
    const inside = parts.filter((p) => pointInRing(centroid(p.outline), o.outline));
    if (!inside.length) return true;
    // A tower's or a mast's outline round its mapped members is the ground it stands over, not a solid (`structures`).
    if (envelopes.has(o.id)) return false;
    const covered = inside.reduce((s, p) => s + ringArea(p.outline) - p.holes.reduce((h, r) => h + ringArea(r), 0), 0);
    return covered < PARTS_COVER * (ringArea(o.outline) - o.holes.reduce((h, r) => h + ringArea(r), 0));
  });
  return [...kept, ...parts];
}

/** The uses that are structures, not buildings with rooms: no storey and no window is made up on one. */
export const STRUCTURE_USES: ReadonlySet<string> = new Set(["tower", "mast", "chimney", "bridge", "water_tower", "communications_tower", "pylon"]);

const ENVELOPE_USES: ReadonlySet<string> = new Set(["tower", "mast", "chimney", "water_tower", "communications_tower"]);

/**
 * The structures among some parts. An `envelope` is a part of a structure's use that stands on the ground and holds
 * the centre of another part that is not taller than it: the outline a mapper drew round a lattice tower's legs and
 * platforms, which the members inside it model (Sutro Tower's relation, 298 m, round 28 members). Drawn as a solid it
 * was a windowed slab 298 m high with the tower inside it (2026-11-24). Its `members` are those parts: steel, no rooms.
 * `osmBuildings` leaves an envelope out; a viewer that holds a tile filled before does the same.
 */
export function structures(parts: ReadonlyArray<Pick<BuildingPart, "id" | "outline" | "use" | "minHeightM" | "wallHeightM" | "roofHeightM"> & Pick<Partial<BuildingPart>, "deck" | "bridgeSupport">>): { envelopes: Set<string>; members: Set<string> } {
  const envelopes = new Set<string>(), members = new Set<string>();
  for (const o of parts) {
    // A bridge's deck and its supports are solids themselves: an envelope is a tower's, a mast's or a chimney's.
    if (!ENVELOPE_USES.has((o.use ?? "").toLowerCase()) || o.minHeightM > 0 || o.deck || o.bridgeSupport) continue;
    const top = o.wallHeightM + o.roofHeightM;
    const inside = parts.filter((p) => p !== o && p.wallHeightM + p.roofHeightM <= top + 1 && pointInRing(centroid(p.outline), o.outline));
    if (!inside.length) continue;
    envelopes.add(o.id);
    for (const p of inside) members.add(p.id);
  }
  return { envelopes, members };
}

/** The share of an outline its parts must cover to be drawn in its place. */
export const PARTS_COVER = 0.5;

/** A ring's area in square degrees of latitude (longitude scaled by the cosine of the latitude): for ratios only. */
function ringArea(r: Array<[number, number]>): number {
  const k = Math.cos(((r[0]?.[0] ?? 0) * Math.PI) / 180);
  return Math.abs(signedArea(r.map(([lat, lon]) => [lon * k, lat] as Vec2)));
}

/**
 * The closed rings a multipolygon's ways of one role make: a closed way is a ring; the others are joined end to end
 * (either way round) until they close. A chain that does not close (a way the answer lacks) is no ring: it is dropped,
 * never closed by a chord across the building.
 */
export function closedRings(ways: Array<OsmElement | undefined>): number[][] {
  const open: number[][] = [];
  const out: number[][] = [];
  for (const w of ways) {
    const n = w?.nodes;
    if (!n || n.length < 2) continue;
    (n[0] === n.at(-1) ? out : open).push([...n]);
  }
  while (open.length) {
    const chain = open.shift()!;
    while (chain[0] !== chain.at(-1)) {
      const end = chain.at(-1)!;
      const k = open.findIndex((w) => w[0] === end || w.at(-1) === end);
      if (k < 0) break;
      const next = open.splice(k, 1)[0]!;
      chain.push(...(next[0] === end ? next : [...next].reverse()).slice(1));
    }
    if (chain[0] === chain.at(-1) && chain.length >= 4) out.push(chain);
  }
  return out;
}

function centroid(r: Array<[number, number]>): [number, number] {
  let a = 0, b = 0;
  for (const p of r) {
    a += p[0];
    b += p[1];
  }
  return [a / r.length, b / r.length];
}

export function pointInRing(p: [number, number], r: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [yi, xi] = r[i]!, [yj, xj] = r[j]!;
    if (yi > p[0] !== yj > p[0] && p[1] < ((xj - xi) * (p[0] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// ── planar geometry ─────────────────────────────────────────────────────────────────────────────────────────────

export function signedArea(poly: Vec2[]): number {
  let s = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) s += (poly[j]![0] - poly[i]![0]) * (poly[j]![1] + poly[i]![1]);
  return s / 2;
}

/** Ear clipping of a simple polygon (either winding): triangles as index triples, counter-clockwise. */
export function triangulate(poly: Vec2[]): Array<[number, number, number]> {
  const n = poly.length;
  if (n < 3) return [];
  const idx = Array.from({ length: n }, (_, i) => i);
  if (signedArea(poly) < 0) idx.reverse();
  const out: Array<[number, number, number]> = [];
  const cross = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inTri = (p: Vec2, a: Vec2, b: Vec2, c: Vec2) => cross(a, b, p) >= -1e-12 && cross(b, c, p) >= -1e-12 && cross(c, a, p) >= -1e-12;
  let guard = 0;
  while (idx.length > 3 && guard++ < n * n) {
    let clipped = false;
    for (let k = 0; k < idx.length; k++) {
      const i0 = idx[(k + idx.length - 1) % idx.length]!, i1 = idx[k]!, i2 = idx[(k + 1) % idx.length]!;
      const a = poly[i0]!, b = poly[i1]!, c = poly[i2]!;
      if (cross(a, b, c) <= 1e-12) continue;
      let ear = true;
      for (const j of idx) {
        if (j === i0 || j === i1 || j === i2) continue;
        const p = poly[j]!;
        if ((p[0] === a[0] && p[1] === a[1]) || (p[0] === b[0] && p[1] === b[1]) || (p[0] === c[0] && p[1] === c[1])) continue;
        if (inTri(p, a, b, c)) {
          ear = false;
          break;
        }
      }
      if (!ear) continue;
      out.push([i0, i1, i2]);
      idx.splice(k, 1);
      clipped = true;
      break;
    }
    // A degenerate remainder (collinear points): drop its flattest vertex and go on.
    if (!clipped) {
      let worst = 0, area = Infinity;
      for (let k = 0; k < idx.length; k++) {
        const a = poly[idx[(k + idx.length - 1) % idx.length]!]!, b = poly[idx[k]!]!, c = poly[idx[(k + 1) % idx.length]!]!;
        const s = Math.abs(cross(a, b, c));
        if (s < area) (area = s), (worst = k);
      }
      idx.splice(worst, 1);
    }
  }
  if (idx.length === 3 && Math.abs(cross(poly[idx[0]!]!, poly[idx[1]!]!, poly[idx[2]!]!)) > 1e-12) out.push([idx[0]!, idx[1]!, idx[2]!]);
  return out;
}

/**
 * One ring that is the outer ring (counter-clockwise) less its holes (clockwise): each hole joined to the ring by a
 * cut there and back (a bridge from the hole's rightmost vertex to the nearest ring vertex it can see), so ear
 * clipping triangulates the polygon with holes. The bridge's two ends appear twice; `triangulate` allows that.
 */
export function bridgeHoles(outer: Vec2[], holes: Vec2[][]): Vec2[] {
  let ring = [...outer];
  const rest = holes.map((h) => [...h]);
  const crosses = (a: Vec2, b: Vec2, c: Vec2, d: Vec2) => {
    const o = (p: Vec2, q: Vec2, r: Vec2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
    return ((d1 > 1e-12 && d2 < -1e-12) || (d1 < -1e-12 && d2 > 1e-12)) && ((d3 > 1e-12 && d4 < -1e-12) || (d3 < -1e-12 && d4 > 1e-12));
  };
  const blocked = (a: Vec2, b: Vec2, hole: Vec2[]) => {
    for (const r of [ring, hole, ...rest])
      for (let i = 0; i < r.length; i++) if (crosses(a, b, r[i]!, r[(i + 1) % r.length]!)) return true;
    return false;
  };
  rest.sort((x, y) => Math.max(...y.map((p) => p[0])) - Math.max(...x.map((p) => p[0])));
  while (rest.length) {
    const hole = rest.shift()!;
    let m = 0;
    for (let i = 1; i < hole.length; i++) if (hole[i]![0] > hole[m]![0]) m = i;
    const M = hole[m]!;
    const order = ring.map((p, i) => [Math.hypot(p[0] - M[0], p[1] - M[1]), i] as const).sort((x, y) => x[0] - y[0]);
    let k = -1;
    for (const [, i] of order) {
      const P = ring[i]!;
      const mid: Vec2 = [(P[0] + M[0]) / 2, (P[1] + M[1]) / 2];
      // The bridge runs inside the solid: it meets no edge, and its middle is in the outer ring and in no hole.
      if (blocked(M, P, hole) || !pointInRing(mid, outer) || holes.some((h) => pointInRing(mid, h))) continue;
      k = i;
      break;
    }
    if (k < 0) continue; // A hole no vertex sees (it crosses the outer ring): not cut, rather than a folded roof.
    const loop = [...hole.slice(m), ...hole.slice(0, m), M];
    ring = [...ring.slice(0, k + 1), ...loop, ring[k]!, ...ring.slice(k + 1)];
  }
  return ring;
}

/** Sutherland–Hodgman: the part of `poly` where `a·p + b ≤ 0`, with the crossing points inserted. */
export function clipHalfPlane(poly: Vec2[], a: Vec2, b: number): Vec2[] {
  const f = (p: Vec2) => a[0] * p[0] + a[1] * p[1] + b;
  const out: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
    const fp = f(p), fq = f(q);
    if (fp <= 0) out.push(p);
    if ((fp < 0 && fq > 0) || (fp > 0 && fq < 0)) {
      const t = fp / (fp - fq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return dedupe(out);
}

function dedupe(poly: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of poly) {
    const q = out.at(-1);
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-9) out.push(p);
  }
  if (out.length > 1 && Math.hypot(out[0]![0] - out.at(-1)![0], out[0]![1] - out.at(-1)![1]) <= 1e-9) out.pop();
  return out;
}

/** The convex hull (Andrew's monotone chain), counter-clockwise. */
export function convexHull(points: Vec2[]): Vec2[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Vec2[] = [], upper: Vec2[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower.at(-2)!, lower.at(-1)!, q) <= 0) lower.pop();
    lower.push(q);
  }
  for (const q of [...p].reverse()) {
    while (upper.length >= 2 && cross(upper.at(-2)!, upper.at(-1)!, q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** The minimum-area rectangle around a polygon: its centre, its long axis (unit), and its half length and half width. */
export interface OrientedRect {
  centre: Vec2;
  along: Vec2;
  across: Vec2;
  halfLength: number;
  halfWidth: number;
}

export function minimumRectangle(poly: Vec2[]): OrientedRect {
  const hull = convexHull(poly);
  let best: OrientedRect | null = null, bestArea = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const p = hull[i]!, q = hull[(i + 1) % hull.length]!;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len < 1e-9) continue;
    const u: Vec2 = [(q[0] - p[0]) / len, (q[1] - p[1]) / len], v: Vec2 = [-u[1], u[0]];
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const h of hull) {
      const a = h[0] * u[0] + h[1] * u[1], b = h[0] * v[0] + h[1] * v[1];
      minU = Math.min(minU, a), maxU = Math.max(maxU, a), minV = Math.min(minV, b), maxV = Math.max(maxV, b);
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < bestArea - 1e-9) {
      bestArea = area;
      const cu = (minU + maxU) / 2, cv = (minV + maxV) / 2;
      const centre: Vec2 = [cu * u[0] + cv * v[0], cu * u[1] + cv * v[1]];
      const lu = (maxU - minU) / 2, lv = (maxV - minV) / 2;
      best = lu >= lv
        ? { centre, along: u, across: v, halfLength: lu, halfWidth: lv }
        : { centre, along: v, across: [-u[0], -u[1]], halfLength: lv, halfWidth: lu };
    }
  }
  return best ?? { centre: poly[0] ?? [0, 0], along: [1, 0], across: [0, 1], halfLength: 0, halfWidth: 0 };
}

// ── roofs as the minimum of planes ──────────────────────────────────────────────────────────────────────────────

/** A plane over the footprint: height = c0 + c[0]·x + c[1]·y (m above the eaves). */
export interface RoofPlane {
  c0: number;
  c: Vec2;
}

const planeAt = (p: RoofPlane, q: Vec2) => p.c0 + p.c[0] * q[0] + p.c[1] * q[1];

/** One face of a roof of several planes: its plane (m above the eaves) and its score (it is the roof where highest). */
export interface RoofFace extends RoofPlane {
  s0: number;
  s: Vec2;
}

/**
 * A roof's faces in the frame they were fitted in, with the footprint's corners in that frame (in the outline's order):
 * a mesh in another planar frame maps them over by the affine fit of the corners.
 */
export interface RoofFaces {
  frame: Vec2[];
  faces: RoofFace[];
}

/** The faces in the frame of `footprint` (the outline's corners in the caller's frame, in the outline's order). */
export function facesInFrame(roof: RoofFaces, footprint: Vec2[]): RoofFace[] {
  const f = roof.frame;
  // q_frame = A·q + t, by least squares over the corners; with a frame of other corners, the first corner pins a shift.
  let A = [1, 0, 0, 1];
  let t: Vec2 = [(f[0]?.[0] ?? 0) - (footprint[0]?.[0] ?? 0), (f[0]?.[1] ?? 0) - (footprint[0]?.[1] ?? 0)];
  if (f.length === footprint.length && f.length >= 3) {
    const n = f.length;
    let px = 0, py = 0, fx = 0, fy = 0;
    for (let i = 0; i < n; i++) (px += footprint[i]![0]), (py += footprint[i]![1]), (fx += f[i]![0]), (fy += f[i]![1]);
    (px /= n), (py /= n), (fx /= n), (fy /= n);
    let sxx = 0, sxy = 0, syy = 0, uxx = 0, uxy = 0, uyx = 0, uyy = 0;
    for (let i = 0; i < n; i++) {
      const dx = footprint[i]![0] - px, dy = footprint[i]![1] - py, ex = f[i]![0] - fx, ey = f[i]![1] - fy;
      (sxx += dx * dx), (sxy += dx * dy), (syy += dy * dy), (uxx += ex * dx), (uxy += ex * dy), (uyx += ey * dx), (uyy += ey * dy);
    }
    const det = sxx * syy - sxy * sxy;
    if (det > 1e-9) {
      A = [(uxx * syy - uxy * sxy) / det, (uxy * sxx - uxx * sxy) / det, (uyx * syy - uyy * sxy) / det, (uyy * sxx - uyx * sxy) / det];
      t = [fx - A[0]! * px - A[1]! * py, fy - A[2]! * px - A[3]! * py];
    }
  }
  // A linear function k0 + k·(A q + t) is (k0 + k·t) + (Aᵀk)·q.
  const map = (k0: number, k: Vec2): [number, Vec2] => [k0 + k[0] * t[0] + k[1] * t[1], [k[0] * A[0]! + k[1] * A[2]!, k[0] * A[1]! + k[1] * A[3]!]];
  return roof.faces.map((x) => {
    const [c0, c] = map(x.c0, x.c), [s0, s] = map(x.s0, x.s);
    return { c0, c, s0, s };
  });
}

const scoreAt = (f: RoofFace, q: Vec2) => f.s0 + f.s[0] * q[0] + f.s[1] * q[1];

/**
 * The planes of a roof over a footprint (planar metres, x east, y north). Each plane's height is measured from the
 * eaves; the roof is their minimum, clamped at 0 (the eaves) and at `rise` (the ridge or apex).
 */
export function roofPlanes(shape: RoofShape, footprint: Vec2[], rise: number, opts: { directionDeg?: number | null; across?: boolean } = {}): RoofPlane[] {
  if (shape === "flat" || rise <= 0) return [{ c0: 0, c: [0, 0] }];
  const r = minimumRectangle(footprint);
  let along = r.along, across = r.across, hl = r.halfLength, hw = r.halfWidth;
  if (opts.across) [along, across, hl, hw] = [across, along, hw, hl];
  // A plane that is `rise` on the line through the centre along `axis`'s normal and falls to 0 at distance `run`.
  const fall = (dir: Vec2, run: number): RoofPlane => {
    const k = rise / Math.max(run, 1e-6);
    // height = rise − k·((q − centre)·dir)
    return { c0: rise + k * (dir[0] * r.centre[0] + dir[1] * r.centre[1]), c: [-k * dir[0], -k * dir[1]] };
  };
  if (shape === "skillion") {
    // Falls toward roof:direction (compass degrees), else across the short side.
    let d: Vec2 = across;
    if (opts.directionDeg !== null && opts.directionDeg !== undefined) {
      const a = (opts.directionDeg * Math.PI) / 180;
      d = [Math.sin(a), Math.cos(a)];
    }
    let lo = Infinity, hi = -Infinity;
    for (const q of footprint) {
      const s = q[0] * d[0] + q[1] * d[1];
      lo = Math.min(lo, s), hi = Math.max(hi, s);
    }
    const k = rise / Math.max(hi - lo, 1e-6);
    // rise at s = lo, 0 at s = hi
    return [{ c0: rise + k * lo, c: [-k * d[0], -k * d[1]] }];
  }
  const neg = (v: Vec2): Vec2 => [-v[0], -v[1]];
  // A plane `h0` high at signed distance `s0` from the centre along `dir`, falling `k` a metre further out.
  const plane = (dir: Vec2, s0: number, h0: number, k: number): RoofPlane => ({
    c0: h0 + k * s0 + k * (dir[0] * r.centre[0] + dir[1] * r.centre[1]),
    c: [-k * dir[0], -k * dir[1]],
  });
  // A gambrel or mansard side: a steep lower pitch (0.6 of the rise over 0.3 of the run) under a shallow upper one.
  const twoPitch = (dir: Vec2, ridgeS: number, eaveS: number): RoofPlane[] => {
    const run = Math.max(eaveS - ridgeS, 1e-6);
    return [plane(dir, eaveS, 0, (0.6 * rise) / (0.3 * run)), plane(dir, ridgeS, rise, (0.4 * rise) / (0.7 * run))];
  };
  if (shape === "gabled") return [fall(across, hw), fall(neg(across), hw)];
  if (shape === "gambrel") return [...twoPitch(across, 0, hw), ...twoPitch(neg(across), 0, hw)];
  if (shape === "mansard") {
    const ridge = Math.max(0, hl - hw);
    return [...twoPitch(across, 0, hw), ...twoPitch(neg(across), 0, hw), ...twoPitch(along, ridge, hl), ...twoPitch(neg(along), ridge, hl)];
  }
  if (shape === "round") {
    // A barrel: the planes tangent to the half-ellipse of the rise over the width, at four angles a side.
    const out: RoofPlane[] = [];
    for (const deg of [20, 40, 60, 78])
      for (const dir of [across, neg(across)]) {
        const t = (deg * Math.PI) / 180;
        out.push(plane(dir, 0, rise / Math.cos(t), (rise * Math.tan(t)) / Math.max(hw, 1e-6)));
      }
    return out;
  }
  if (shape === "dome" || shape === "cone") {
    // Round the footprint's centre, out to its farthest corner: a dome's tangent planes (a half-ellipsoid of the rise),
    // or a cone's (a straight fall from the apex), at 16 headings.
    let R = 0;
    for (const q of footprint) R = Math.max(R, Math.hypot(q[0] - r.centre[0], q[1] - r.centre[1]));
    R = Math.max(R, 1e-6);
    const out: RoofPlane[] = [];
    const rings = shape === "dome" ? [22, 42, 60, 74, 84] : [null];
    for (let a = 0; a < 16; a++) {
      const th = (a / 16) * 2 * Math.PI, dir: Vec2 = [Math.cos(th), Math.sin(th)];
      for (const deg of rings) {
        if (deg === null) {
          // Each face touches the cone along its slant at its heading, so the 16 of them stand just outside it.
          out.push(plane(dir, 0, rise, rise / R));
          continue;
        }
        const t = (deg * Math.PI) / 180;
        out.push(plane(dir, 0, rise / Math.cos(t), (rise * Math.tan(t)) / R));
      }
    }
    return out;
  }
  // Hipped: the ends fall at the sides' pitch, so the ridge is 2·(hl − hw) long; pyramidal: every face meets at the apex.
  const endRun = shape === "pyramidal" ? hl : Math.min(hl, hw);
  const end = (dir: Vec2): RoofPlane => {
    const k = rise / Math.max(endRun, 1e-6);
    return { c0: rise + k * (dir[0] * r.centre[0] + dir[1] * r.centre[1]) + k * (hl - endRun), c: [-k * dir[0], -k * dir[1]] };
  };
  if (shape === "half-hipped") {
    // A gable whose ends are hipped at the top: each end plane is HALF_HIP_SHARE of the rise down from the ridge at the
    // end wall and climbs at the sides' pitch, so the gable wall stops under a small hip.
    const k = rise / Math.max(hw, 1e-6), eave = rise * (1 - HALF_HIP_SHARE);
    return [fall(across, hw), fall(neg(across), hw), plane(along, hl, eave, k), plane(neg(along), hl, eave, k)];
  }
  return [fall(across, hw), fall(neg(across), hw), end(along), end(neg(along))];
}

/** The share of a half-hipped roof's rise its hips take: a rule, since the tag gives none. */
export const HALF_HIP_SHARE = 0.5;

/** The roof's height above the eaves at a point: the lowest plane, kept between 0 and the rise. */
export function roofHeightAt(planes: RoofPlane[], q: Vec2, rise: number): number {
  let h = Infinity;
  for (const p of planes) h = Math.min(h, planeAt(p, q));
  return Math.min(Math.max(h, 0), Math.max(rise, 0));
}

/**
 * A roof is no steeper than this (rise over run: 60°, the bound the several-plane fit holds each face to, roof-planes.ts
 * `MAX_FACE_SLOPE_DEG`). A crown that covers a whole footprint fits a "roof" too, and its side is steeper.
 */
export const MAX_ROOF_PITCH = Math.tan((60 * Math.PI) / 180);

/** The steepest fall of a roof of one shape over a footprint (m per m), for its rise. */
export function roofPitch(shape: RoofShape, footprint: Vec2[], rise: number, opts: { directionDeg?: number | null; across?: boolean } = {}): number {
  if (shape === "flat" || rise <= 0) return 0;
  return rise * Math.max(...roofPlanes(shape, footprint, 1, opts).map((p) => Math.hypot(p.c[0], p.c[1])));
}

type Roofed = Pick<BuildingPart, "outline" | "roofShape" | "roofHeightM" | "roofAcross" | "roofDirectionDeg" | "roofFaces" | "provenance">;

/**
 * Whether a part's fitted roof is one the fill would give now (building-fill.ts `fitRoof`, `chooseRoof`): a derived roof
 * of one shape no steeper than `MAX_ROOF_PITCH`, a roof of faces no higher than that across the footprint's short side.
 * A stored tile that holds a roof that fails this was filled before the bound: the api worker's door makes it again,
 * and a viewer that still holds it draws the part without that roof (`standingRoof`).
 */
export function roofStands(p: Roofed): boolean {
  if (p.provenance.roof !== "derived" || p.roofHeightM <= 0) return true;
  const lat0 = p.outline[0]![0], lon0 = p.outline[0]![1], k = Math.cos((lat0 * Math.PI) / 180) * 111_320;
  const fp: Vec2[] = p.outline.map(([la, lo]) => [(lo - lon0) * k, (la - lat0) * 110_540]);
  // A hundredth over: the stored rise is rounded.
  if (p.roofFaces) return p.roofHeightM <= 1.01 * MAX_ROOF_PITCH * 2 * minimumRectangle(fp).halfWidth;
  return roofPitch(p.roofShape, fp, p.roofHeightM, { across: p.roofAcross, directionDeg: p.roofDirectionDeg }) <= 1.01 * MAX_ROOF_PITCH;
}

/**
 * A part as it is where its roof stands; else without the fit that failed: its height its dataset's estimate (DERIVED)
 * or its use's default levels (SYNTHETIC), its roof flat by default, on the terrain under it. The rules say why.
 */
export function standingRoof(p: BuildingPart): BuildingPart {
  if (roofStands(p)) return p;
  const was = `a fitted roof rising ${p.roofHeightM.toFixed(1)} m is steeper than a roof (a crown over it)`;
  const n = defaultLevels(p.use ?? undefined);
  const top = p.heightEstimate?.m ?? n * LEVEL_M;
  const next: BuildingPart = {
    ...p,
    roofShape: "flat",
    roofHeightM: 0,
    roofAcross: false,
    roofDirectionDeg: null,
    wallHeightM: Math.max(p.minHeightM + 0.5, top),
    provenance: {
      ...p.provenance,
      roof: "synthetic",
      roofRule: `${was}: flat by default`,
      height: p.heightEstimate ? "derived" : "synthetic",
      heightRule: p.heightEstimate ? `an estimate of ${p.heightEstimate.source}: ${p.heightEstimate.m.toFixed(1)} m; ${was}` : `${was}: ${n} level${n > 1 ? "s" : ""} × ${LEVEL_M} m for building=${p.use ?? "yes"}`,
    },
  };
  delete next.roofFaces;
  delete next.groundM;
  return next;
}

/** The triangles of a building: walls then roof, as flat arrays of x, y, z (m) per vertex, three vertices a triangle. */
export interface BuildingMesh {
  wall: number[];
  roof: number[];
  /** Per roof vertex, its texture coordinate where `uv` was given (u, v in 0–1). */
  roofUv: number[];
  /** Per wall vertex, where it lies on its wall (m): along the edge from its start, and up from the wall's bottom. */
  wallSt: number[];
  /** Per wall triangle, the index of its wall in `walls`. */
  wallEdge: number[];
  /**
   * One wall per footprint edge, counter-clockwise from above, then one per edge of each courtyard (clockwise): the
   * planes a façade texture is laid on. The outside's walls come first, so their indices do not depend on the holes.
   */
  walls: WallFace[];
  /** The underside, facing down, where the solid starts above its ground (a deck, a part on stilts): drawn as a wall is. */
  under: number[];
}

/** One wall: the footprint edge a → b (counter-clockwise, so the outside is on its right), from `bottomZ` to `topZ`. */
export interface WallFace {
  a: Vec2;
  b: Vec2;
  lengthM: number;
  bottomZ: number;
  /** The highest point of the wall: its eaves, or a gable's peak. */
  topZ: number;
}

/**
 * The solid of one part over its footprint (planar metres, x east, y north, any winding), standing on the ground at
 * `baseZ` (m): walls from `baseZ + minHeight` to the eaves at `baseZ + wallHeight`, then the roof. `uv(x, y)` maps a
 * roof point to its imagery texture, so the roof shows the orthophoto of itself. `holes` are the courtyards, in the
 * same frame: cut out of the roof, each with its own walls facing into it.
 */
export function buildingMesh(
  part: Pick<BuildingPart, "minHeightM" | "wallHeightM" | "roofHeightM" | "roofShape" | "roofDirectionDeg" | "roofAcross"> & Pick<Partial<BuildingPart>, "roofFaces" | "deck">,
  footprint: Vec2[],
  baseZ: number,
  uv?: (x: number, y: number) => Vec2,
  holes: Vec2[][] = [],
): BuildingMesh {
  const poly = signedArea(footprint) < 0 ? [...footprint].reverse() : footprint;
  // A courtyard's ring runs clockwise, so its walls, like the outside's, have the open air on their right.
  const inner = holes.filter((h) => h.length >= 3).map((h) => (signedArea(h) > 0 ? [...h].reverse() : h));
  const rise = part.roofHeightM;
  const planes = roofPlanes(part.roofShape, poly, rise, { directionDeg: part.roofDirectionDeg, across: part.roofAcross });
  const eave = baseZ + part.wallHeightM, bottom = baseZ + part.minHeightM;
  const zAt = (q: Vec2) => eave + roofHeightAt(planes, q, rise);
  const out: BuildingMesh = { wall: [], roof: [], roofUv: [], wallSt: [], wallEdge: [], walls: [], under: [] };
  const lay = (region: Vec2[], z: (q: Vec2) => number) => {
    // A convex region (a triangle cut by half-planes): a fan.
    if (region.length < 3 || Math.abs(signedArea(region)) < 1e-9) return;
    for (let k = 1; k + 1 < region.length; k++)
      for (const q of [region[0]!, region[k]!, region[k + 1]!]) {
        out.roof.push(q[0], q[1], z(q));
        if (uv) out.roofUv.push(...uv(q[0], q[1]));
      }
  };

  const ring = inner.length ? bridgeHoles(poly, inner) : poly;
  // Under a solid that does not reach the ground, its underside (clockwise from above: it faces down).
  if (part.minHeightM > 0 || part.deck)
    for (const [ta, tb, tc] of triangulate(ring)) for (const q of [ring[ta]!, ring[tc]!, ring[tb]!]) out.under.push(q[0], q[1], bottom);
  if (part.roofFaces?.faces.length) {
    facesMesh(out, facesInFrame(part.roofFaces, footprint), poly, inner, ring, eave, bottom, rise, lay);
    return out;
  }
  // The footprint less its courtyards in triangles; each triangle cut into the regions where one plane is lowest.
  for (const [ta, tb, tc] of triangulate(ring)) {
    const tri = [ring[ta]!, ring[tb]!, ring[tc]!];
    if (planes.length === 1) {
      lay(tri, zAt);
      continue;
    }
    for (let i = 0; i < planes.length; i++) {
      let region = tri;
      for (let j = 0; j < planes.length && region.length >= 3; j++) {
        if (j === i) continue;
        // plane_i − plane_j ≤ 0
        const a: Vec2 = [planes[i]!.c[0] - planes[j]!.c[0], planes[i]!.c[1] - planes[j]!.c[1]];
        const b = planes[i]!.c0 - planes[j]!.c0;
        if (Math.abs(a[0]) < 1e-12 && Math.abs(a[1]) < 1e-12) {
          if (b > 0 || (b === 0 && j < i)) region = [];
          continue;
        }
        region = clipHalfPlane(region, a, b);
      }
      // The ridge's plateau (where every plane is above the rise) and the eaves are exact too: clip at the rise.
      if (region.length >= 3) region = clipHalfPlane(region, planes[i]!.c, planes[i]!.c0 - rise);
      lay(region, zAt);
    }
    // A flat cap where every plane rises above the ridge (a hipped roof's ridge is a line, a pyramid's apex a point;
    // a curved roof's top, and a roof whose rise is clamped, are plateaus).
    let plateau = tri;
    for (const p of planes) plateau = plateau.length >= 3 ? clipHalfPlane(plateau, [-p.c[0], -p.c[1]], rise - p.c0) : plateau;
    lay(plateau, () => eave + rise);
  }

  // Walls: every edge of the outside, then of each courtyard, broken where the roof's height bends along it, up to the roof.
  const edges: Array<[Vec2, Vec2]> = [];
  for (const r of [poly, ...inner]) for (let i = 0; i < r.length; i++) edges.push([r[i]!, r[(i + 1) % r.length]!]);
  for (let i = 0; i < edges.length; i++) {
    const [p, q] = edges[i]!;
    const ts = new Set<number>([0, 1]);
    for (let a = 0; a < planes.length; a++)
      for (let b = a + 1; b < planes.length; b++) {
        const fp = planeAt(planes[a]!, p) - planeAt(planes[b]!, p), fq = planeAt(planes[a]!, q) - planeAt(planes[b]!, q);
        if ((fp < 0 && fq > 0) || (fp > 0 && fq < 0)) ts.add(fp / (fp - fq));
      }
    for (const pl of planes) {
      for (const level of [0, rise]) {
        const fp = planeAt(pl, p) - level, fq = planeAt(pl, q) - level;
        if ((fp < 0 && fq > 0) || (fp > 0 && fq < 0)) ts.add(fp / (fp - fq));
      }
    }
    const sorted = [...ts].sort((x, y) => x - y);
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const face: WallFace = { a: p, b: q, lengthM: len, bottomZ: bottom, topZ: bottom };
    out.walls.push(face);
    for (let k = 0; k + 1 < sorted.length; k++) {
      const t0 = sorted[k]!, t1 = sorted[k + 1]!;
      if (t1 - t0 < 1e-9) continue;
      const a: Vec2 = [p[0] + (q[0] - p[0]) * t0, p[1] + (q[1] - p[1]) * t0];
      const b: Vec2 = [p[0] + (q[0] - p[0]) * t1, p[1] + (q[1] - p[1]) * t1];
      const za = zAt(a), zb = zAt(b);
      // Outward-facing for a counter-clockwise footprint: a, b at the bottom, b, a at the top.
      out.wall.push(a[0], a[1], bottom, b[0], b[1], bottom, b[0], b[1], zb);
      out.wall.push(a[0], a[1], bottom, b[0], b[1], zb, a[0], a[1], za);
      const sa = len * t0, sb = len * t1;
      out.wallSt.push(sa, 0, sb, 0, sb, zb - bottom, sa, 0, sb, zb - bottom, sa, za - bottom);
      out.wallEdge.push(i, i);
      face.topZ = Math.max(face.topZ, za, zb);
    }
  }
  return out;
}

/**
 * The roof and walls of a roof of several faces (`buildingMesh` with `roofFaces`): each triangle of the footprint cut
 * into the faces' regions, each region laid on its plane (at the eaves below 0, flat at the rise above it); the walls
 * of the outside and the courtyards broken where the face or a plane's clamp changes along them; and a wall up every
 * step, where two faces' regions meet at different heights, facing the lower one.
 */
function facesMesh(
  out: BuildingMesh,
  faces: RoofFace[],
  poly: Vec2[],
  inner: Vec2[][],
  ring: Vec2[],
  eave: number,
  bottom: number,
  rise: number,
  lay: (region: Vec2[], z: (q: Vec2) => number) => void,
): void {
  const top = Math.max(rise, 0);
  const zFace = (k: number, q: Vec2) => eave + Math.min(Math.max(planeAt(faces[k]!, q), 0), top);
  const faceAtQ = (q: Vec2) => {
    let best = 0, bs = -Infinity;
    for (let k = 0; k < faces.length; k++) {
      const s = scoreAt(faces[k]!, q);
      if (s > bs) (bs = s), (best = k);
    }
    return best;
  };
  const steps: Array<{ a: Vec2; b: Vec2; za: [number, number]; zb: [number, number] }> = [];
  for (const [ta, tb, tc] of triangulate(ring)) {
    const tri = [ring[ta]!, ring[tb]!, ring[tc]!];
    for (let k = 0; k < faces.length; k++) {
      const fk = faces[k]!;
      let region = tri;
      for (let j = 0; j < faces.length && region.length >= 3; j++) {
        if (j === k) continue;
        const fj = faces[j]!;
        // score_j − score_k ≤ 0; a tie of two identical scores goes to the lower index.
        const a: Vec2 = [fj.s[0] - fk.s[0], fj.s[1] - fk.s[1]];
        const b = fj.s0 - fk.s0;
        if (Math.abs(a[0]) < 1e-12 && Math.abs(a[1]) < 1e-12) {
          if (b > 0 || (b === 0 && j < k)) region = [];
          continue;
        }
        region = clipHalfPlane(region, a, b);
      }
      if (region.length < 3) continue;
      lay(clipHalfPlane(region, fk.c, fk.c0), () => eave);
      lay(clipHalfPlane(clipHalfPlane(region, [-fk.c[0], -fk.c[1]], -fk.c0), fk.c, fk.c0 - top), (q) => eave + planeAt(fk, q));
      lay(clipHalfPlane(region, [-fk.c[0], -fk.c[1]], top - fk.c0), () => eave + top);
      // The region's edges on a boundary with a face of a higher index: a step there (each boundary once).
      for (let e = 0; e < region.length; e++) {
        const p = region[e]!, q = region[(e + 1) % region.length]!;
        if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-6) continue;
        for (let j = k + 1; j < faces.length; j++) {
          const fj = faces[j]!;
          const tol = 1e-7 * (1 + Math.abs(scoreAt(fk, p)) + Math.abs(scoreAt(fj, p)));
          if (Math.abs(scoreAt(fk, p) - scoreAt(fj, p)) > tol || Math.abs(scoreAt(fk, q) - scoreAt(fj, q)) > tol) continue;
          steps.push({ a: p, b: q, za: [zFace(k, p), zFace(j, p)], zb: [zFace(k, q), zFace(j, q)] });
        }
      }
    }
  }

  // Walls of the outside and the courtyards, broken where the face changes or a face's plane meets 0 or the rise.
  const edges: Array<[Vec2, Vec2]> = [];
  for (const r of [poly, ...inner]) for (let i = 0; i < r.length; i++) edges.push([r[i]!, r[(i + 1) % r.length]!]);
  for (let i = 0; i < edges.length; i++) {
    const [p, q] = edges[i]!;
    const ts = new Set<number>([0, 1]);
    const cross = (fp: number, fq: number) => {
      if ((fp < 0 && fq > 0) || (fp > 0 && fq < 0)) ts.add(fp / (fp - fq));
    };
    for (let a = 0; a < faces.length; a++) {
      for (let b = a + 1; b < faces.length; b++) cross(scoreAt(faces[a]!, p) - scoreAt(faces[b]!, p), scoreAt(faces[a]!, q) - scoreAt(faces[b]!, q));
      for (const level of [0, top]) cross(planeAt(faces[a]!, p) - level, planeAt(faces[a]!, q) - level);
    }
    const sorted = [...ts].sort((x, y) => x - y);
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const face: WallFace = { a: p, b: q, lengthM: len, bottomZ: bottom, topZ: bottom };
    out.walls.push(face);
    for (let k = 0; k + 1 < sorted.length; k++) {
      const t0 = sorted[k]!, t1 = sorted[k + 1]!;
      if (t1 - t0 < 1e-9) continue;
      const a: Vec2 = [p[0] + (q[0] - p[0]) * t0, p[1] + (q[1] - p[1]) * t0];
      const b: Vec2 = [p[0] + (q[0] - p[0]) * t1, p[1] + (q[1] - p[1]) * t1];
      const f = faceAtQ([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
      const za = zFace(f, a), zb = zFace(f, b);
      out.wall.push(a[0], a[1], bottom, b[0], b[1], bottom, b[0], b[1], zb);
      out.wall.push(a[0], a[1], bottom, b[0], b[1], zb, a[0], a[1], za);
      const sa = len * t0, sb = len * t1;
      out.wallSt.push(sa, 0, sb, 0, sb, zb - bottom, sa, 0, sb, zb - bottom, sa, za - bottom);
      out.wallEdge.push(i, i);
      face.topZ = Math.max(face.topZ, za, zb);
    }
  }

  // The steps, from the lower face up to the higher, split where the two change places. A region's edge runs
  // counter-clockwise round it, so its outside (the other face) is on the edge's right.
  for (const st of steps) {
    const da = st.za[0] - st.za[1], db = st.zb[0] - st.zb[1];
    const pieces: Array<[number, number]> = (da > 0 && db < 0) || (da < 0 && db > 0) ? [[0, da / (da - db)], [da / (da - db), 1]] : [[0, 1]];
    for (const [t0, t1] of pieces) {
      const at = (t: number): Vec2 => [st.a[0] + (st.b[0] - st.a[0]) * t, st.a[1] + (st.b[1] - st.a[1]) * t];
      const zk = (t: number) => st.za[0] + (st.zb[0] - st.za[0]) * t, zj = (t: number) => st.za[1] + (st.zb[1] - st.za[1]) * t;
      if (Math.abs(zk(t0) - zj(t0)) < 1e-3 && Math.abs(zk(t1) - zj(t1)) < 1e-3) continue;
      const tm = (t0 + t1) / 2;
      // Faced toward the lower face: a → b with the low side on the right.
      const [ta, tb] = zk(tm) > zj(tm) ? [t0, t1] : [t1, t0];
      const a = at(ta), b = at(tb);
      const lo = (t: number) => Math.min(zk(t), zj(t)), hi = (t: number) => Math.max(zk(t), zj(t));
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const floor = Math.min(lo(ta), lo(tb));
      const index = out.walls.length;
      out.walls.push({ a, b, lengthM: len, bottomZ: floor, topZ: Math.max(hi(ta), hi(tb)) });
      out.wall.push(a[0], a[1], lo(ta), b[0], b[1], lo(tb), b[0], b[1], hi(tb));
      out.wall.push(a[0], a[1], lo(ta), b[0], b[1], hi(tb), a[0], a[1], hi(ta));
      out.wallSt.push(0, lo(ta) - floor, len, lo(tb) - floor, len, hi(tb) - floor, 0, lo(ta) - floor, len, hi(tb) - floor, 0, hi(ta) - floor);
      out.wallEdge.push(index, index);
    }
  }
}

/**
 * A part as it stands on the terrain, and the base it stands on (m). A part the LiDAR measured (`groundM`: a building
 * whose height the fill took, a support, a deck) keeps its top where the survey saw it: it stands on the lower of its
 * measured ground and the lowest terrain under it, its walls (and a deck's underside, or a part on stilts) raised by
 * the difference, so no top moves and no wall hangs over lower ground. Any other part stands on the lowest terrain.
 * Both grounds are the elevation's datum: the 3DEP surveys' ground returns lie within 0.5 m of 3DEP's 1 m DEM at Fort
 * Point and Sausalito (docs/research/matrix-photoreal.md § bridges). Before this, a part measured over the survey's
 * ground stood on the lowest terrain corner: Fort Point's South Anchorage, measured from 5.4 m, stood on 15.8 m.
 */
export function standing<P extends Pick<BuildingPart, "groundM" | "minHeightM" | "wallHeightM" | "deck">>(p: P, lowestTerrainM: number): { part: P; baseM: number } {
  if (p.groundM === undefined) return { part: p, baseM: lowestTerrainM };
  const baseM = Number.isFinite(lowestTerrainM) ? Math.min(p.groundM, lowestTerrainM) : p.groundM;
  const d = p.groundM - baseM;
  if (d <= 0) return { part: p, baseM };
  return { part: { ...p, wallHeightM: p.wallHeightM + d, minHeightM: p.deck || p.minHeightM > 0 ? p.minHeightM + d : 0 }, baseM };
}

/** The ground a part stands on: the lowest of `heightAt` under its outline's corners (m), or undefined where one is not held. */
export function lowestGround(outline: ReadonlyArray<readonly [number, number]>, heightAt: (latDeg: number, lonDeg: number) => number | undefined): number | undefined {
  let low = Infinity;
  for (const [lat, lon] of outline) {
    const h = heightAt(lat, lon);
    if (h === undefined) return undefined;
    low = Math.min(low, h);
  }
  return low;
}

/** A part as it is drawn: the part `standing` gives, and the seat it stands on (m, the elevation's datum). */
export interface SeatedPart {
  part: BuildingPart;
  seatM: number;
}

/**
 * Where the parts of one tile stand, from the lowest ground under each (`lowestGround`, undefined where not held): the
 * parts of one building (`stack`) on the lowest ground under any of them (OSM's rule: a part's heights are over its
 * building's ground), so a stepped tower's setbacks and a tower on its podium meet on a slope; a part with no ground
 * on the lowest the tile's other parts stand on (`assumed` counts them); each then `standing` on it. Undefined: a part
 * that cannot be placed (no part of the tile has ground). What the view draws (./photorealGround) and what a walker
 * collides with (./ground-patch.ts) are seated by this one rule.
 */
export function seatParts(parts: readonly BuildingPart[], grounds: ReadonlyArray<number | undefined>): { seated: Array<SeatedPart | undefined>; assumed: number } {
  let lowest = Infinity;
  for (const g of grounds) if (g !== undefined && g < lowest) lowest = g;
  let assumed = 0;
  const placed = Number.isFinite(lowest) ? grounds.map((g) => (g === undefined ? (assumed++, lowest) : g)) : [...grounds];
  const stackLow = new Map<string, number>();
  parts.forEach((p, i) => {
    const g = placed[i];
    if (g !== undefined) stackLow.set(p.stack ?? p.id, Math.min(stackLow.get(p.stack ?? p.id) ?? Infinity, g));
  });
  const seated = parts.map((p, i) => {
    if (placed[i] === undefined) return undefined;
    const stood = standing(p, stackLow.get(p.stack ?? p.id)!);
    return { part: stood.part, seatM: stood.baseM };
  });
  return { seated, assumed };
}

/**
 * A mesh's roof split where a mapped deck is over it (`decksOver`): the orthophoto there shows the deck, so those
 * triangles (by their centre) are drawn in the roof's colour, not textured. `latLonAt(x, y)` maps a mesh point to
 * [lat, lon]. A triangle half under a deck goes by its centre: approximated.
 */
export function roofUnderDecks(
  p: Pick<BuildingPart, "decksOver">,
  mesh: Pick<BuildingMesh, "roof" | "roofUv">,
  latLonAt: (x: number, y: number) => [number, number],
): { roof: number[]; roofUv: number[]; under: number[] } {
  if (!p.decksOver?.length) return { roof: mesh.roof, roofUv: mesh.roofUv, under: [] };
  const out = { roof: [] as number[], roofUv: [] as number[], under: [] as number[] };
  const r = mesh.roof, uv = mesh.roofUv.length === (r.length / 3) * 2;
  for (let i = 0; i < r.length; i += 9) {
    const c = latLonAt((r[i]! + r[i + 3]! + r[i + 6]!) / 3, (r[i + 1]! + r[i + 4]! + r[i + 7]!) / 3);
    const covered = p.decksOver.some((ring) => pointInRing(c, ring));
    for (let k = 0; k < 9; k++) (covered ? out.under : out.roof).push(r[i + k]!);
    if (!covered && uv) for (let k = 0; k < 6; k++) out.roofUv.push(mesh.roofUv[(i / 9) * 6 + k]!);
  }
  return out;
}

/** The volume a mesh's footprint and roof enclose above `baseZ` (m³): the roof's triangles' prisms down to the base. */
export function roofVolume(mesh: BuildingMesh, baseZ: number): number {
  let v = 0;
  const r = mesh.roof;
  for (let i = 0; i < r.length; i += 9) {
    const ax = r[i]!, ay = r[i + 1]!, bx = r[i + 3]!, by = r[i + 4]!, cx = r[i + 6]!, cy = r[i + 7]!;
    const area = ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 2;
    v += area * ((r[i + 2]! + r[i + 5]! + r[i + 8]!) / 3 - baseZ);
  }
  return v;
}
