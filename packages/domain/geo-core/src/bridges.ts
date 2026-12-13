// BRIDGES — the decks OpenStreetMap maps, for the photoreal ground (docs/worlds-and-runs.md § bridges).
//
// A deck is where a LiDAR's first returns are a bridge, not a tree crown and not a roof under it. Its outline is
// OBSERVED where OSM maps it as an area (`man_made=bridge`), and DERIVED from a mapped `bridge=*` way and a width
// otherwise: the `width` tag, else the lane count times `LANE_M` (an assumed lane width), else a width assumed by the
// way's kind (SYNTHETIC). Each deck says which (`widthRule`, `widthKind`). The deck's height is not here: it is read
// from the LiDAR's returns over the outline (building-fill.ts `measureDeck`), so a deck is drawn only where a survey saw it.
//
// Pure: OSM elements in, outlines and a mask out.

import { parseLength, pointInRing, type BuildingPart, type OsmElement } from "./buildings.js";
import type { ProvenanceKind } from "./ground-sources.js";

export type LatLon = [number, number];

/** The width a lane of a mapped road is drawn with (m), where a bridge way has `lanes` and no `width`: assumed. */
export const LANE_M = 3.5;
/** The widths assumed where a bridge way has neither `width` nor `lanes` (m): a path or a track, a railway, a road. */
export const ASSUMED_WIDTH_M = Object.freeze({ path: 3, railway: 5, road: 7 });
/** A band longer than this is cut into pieces (m): each piece's height is its own returns', so a sagging span is followed. */
export const DECK_PIECE_M = 40;

const PATHS = new Set(["footway", "cycleway", "path", "pedestrian", "steps", "bridleway", "track", "corridor"]);

export interface BridgeDeck {
  /** `way/<id>` for an area; `way/<id>/<piece>` for a piece of a way's band. */
  id: string;
  /** The deck's outline, [lat, lon], not closed. */
  ring: LatLon[];
  kind: "area" | "band";
  /** The way's centreline piece and its width (a band); null for an area. */
  line: [LatLon, LatLon] | null;
  widthM: number | null;
  widthKind: ProvenanceKind;
  widthRule: string;
  name: string | null;
  /** OSM's `layer` (1 where none is tagged): which deck is over which. */
  layer: number;
  colour: string | null;
  material: string | null;
}

/** A bridge way's width (m) and how it is known. */
export function deckWidth(tags: Record<string, string>): { m: number; kind: ProvenanceKind; rule: string } {
  const w = parseLength(tags.width ?? tags.est_width);
  if (w !== null && w > 0) return { m: w, kind: tags.width ? "observed" : "derived", rule: tags.width ? `width tag ${tags.width}` : `est_width tag ${tags.est_width}` };
  const lanes = Number.parseInt(tags.lanes ?? "", 10);
  if (lanes > 0) return { m: lanes * LANE_M, kind: "derived", rule: `lanes ${lanes} × ${LANE_M} m (approximated: the lane width is assumed)` };
  const kind = tags.railway ? "railway" : !tags.highway || PATHS.has(tags.highway) ? "path" : "road";
  return { m: ASSUMED_WIDTH_M[kind], kind: "synthetic", rule: `no width or lanes: ${ASSUMED_WIDTH_M[kind]} m assumed for a ${kind}` };
}

const isBridge = (t: Record<string, string>) => (t.bridge !== undefined && t.bridge !== "no") || t.man_made === "bridge";

/**
 * The decks of an OSM answer: every closed `man_made=bridge` way (or closed bridge way tagged `area=yes`) as an area,
 * and every other `bridge=*` way as a band of its width, cut into pieces of at most `DECK_PIECE_M`. A band piece whose
 * middle lies in a mapped area is that area's: the area's outline stands for it.
 */
export function bridgeDecks(answer: { elements?: OsmElement[] }): BridgeDeck[] {
  const nodes = new Map<number, LatLon>();
  for (const e of answer.elements ?? []) if (e.type === "node" && e.lat !== undefined && e.lon !== undefined) nodes.set(e.id, [e.lat, e.lon]);
  const areas: BridgeDeck[] = [], bands: BridgeDeck[] = [];
  const seen = new Set<number>();
  for (const e of answer.elements ?? []) {
    const t = e.tags;
    if (e.type !== "way" || !t || !isBridge(t) || seen.has(e.id) || !e.nodes || e.nodes.length < 2) continue;
    seen.add(e.id);
    const pts = e.nodes.map((n) => nodes.get(n));
    if (!pts.every(Boolean)) continue;
    const line = pts as LatLon[];
    const layer = Number.parseInt(t.layer ?? "", 10);
    const common = { name: t.name ?? t["bridge:name"] ?? null, layer: Number.isFinite(layer) ? layer : 1, colour: t.colour ?? t["bridge:colour"] ?? null, material: t.material ?? t["bridge:material"] ?? null };
    const closed = e.nodes[0] === e.nodes.at(-1) && e.nodes.length >= 4;
    if (closed && (t.man_made === "bridge" || t.area === "yes")) {
      areas.push({ id: `way/${e.id}`, ring: line.slice(0, -1), kind: "area", line: null, widthM: null, widthKind: "observed", widthRule: "the mapped outline (man_made=bridge)", ...common });
      continue;
    }
    if (t.man_made === "bridge") continue;
    const w = deckWidth(t);
    let piece = 0;
    for (let i = 0; i + 1 < line.length; i++) {
      const [a, b] = [line[i]!, line[i + 1]!];
      const k = metres(a[0]);
      const len = Math.hypot((b[0] - a[0]) * k[0], (b[1] - a[1]) * k[1]);
      const cuts = Math.max(1, Math.ceil(len / DECK_PIECE_M));
      for (let c = 0; c < cuts; c++) {
        const p: LatLon = [a[0] + ((b[0] - a[0]) * c) / cuts, a[1] + ((b[1] - a[1]) * c) / cuts];
        const q: LatLon = [a[0] + ((b[0] - a[0]) * (c + 1)) / cuts, a[1] + ((b[1] - a[1]) * (c + 1)) / cuts];
        bands.push({ id: `way/${e.id}/${piece++}`, ring: bandRing(p, q, w.m), kind: "band", line: [p, q], widthM: w.m, widthKind: w.kind, widthRule: w.rule, ...common });
      }
    }
  }
  const inArea = (d: BridgeDeck) => {
    const [p, q] = d.line!;
    const mid: LatLon = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    return areas.some((a) => pointInRing(mid, a.ring));
  };
  return [...areas, ...bands.filter((d) => !inArea(d))];
}

/**
 * How deep a deck is drawn under its surface (m): assumed, not measured. A LiDAR flown over a deck sees its surface,
 * not its underside (the Golden Gate Bridge's stiffening truss is 7.6 m deep; a slab of a footbridge, under 1 m).
 */
export const DECK_DEPTH_M = 2;

/**
 * A deck as a part to be measured (building-fill.ts `measureDeck`): its outline and its width's provenance; its
 * height is a placeholder until the LiDAR gives it, and a deck the LiDAR does not see is not drawn.
 */
export function deckPart(d: BridgeDeck): BuildingPart {
  // An area's outline is mapped; a band's is its mapped centreline widened, by a tag (derived) or an assumption.
  const footprint: ProvenanceKind = d.kind === "area" ? "observed" : d.widthKind === "synthetic" ? "synthetic" : "derived";
  return {
    id: `bridge/${d.id}`,
    outline: d.ring,
    holes: [],
    minHeightM: 0,
    wallHeightM: DECK_DEPTH_M,
    roofHeightM: 0,
    roofShapeTagged: null,
    roofShape: "flat",
    roofDirectionDeg: null,
    roofAcross: false,
    colour: d.colour,
    roofColour: null,
    material: d.material,
    use: "bridge",
    deck: { kind: d.kind, widthM: d.widthM, widthRule: d.widthRule },
    provenance: {
      footprint,
      height: "synthetic",
      roof: "synthetic",
      heightRule: "a bridge deck the LiDAR has not measured",
      footprintSource: `OpenStreetMap ${d.id}${d.name ? ` (${d.name})` : ""}: ${d.kind === "area" ? d.widthRule : `its centreline, ${d.widthRule}`}`,
      footprintLicence: "ODbL-1.0",
      footprintCredit: "© OpenStreetMap contributors",
    },
  };
}

/** Metres a degree of latitude and of longitude at a latitude (the local plane every outline here is built in). */
function metres(latDeg: number): [number, number] {
  return [111_320, 111_320 * Math.cos((latDeg * Math.PI) / 180)];
}

/** The rectangle of a centreline piece and its width, [lat, lon], counter-clockwise. */
function bandRing(a: LatLon, b: LatLon, widthM: number): LatLon[] {
  const k = metres(a[0]);
  const dx = (b[1] - a[1]) * k[1], dy = (b[0] - a[0]) * k[0];
  const len = Math.hypot(dx, dy) || 1;
  // The left normal, half the width long, in degrees.
  const nx = (-dy / len) * (widthM / 2), ny = (dx / len) * (widthM / 2);
  const off = (p: LatLon, s: number): LatLon => [p[0] + (s * ny) / k[0], p[1] + (s * nx) / k[1]];
  return [off(a, -1), off(b, -1), off(b, 1), off(a, 1)];
}

/**
 * Whether a place is on a deck: inside an area, or within half a band's width of its centreline (round at the joints),
 * or within `marginM` of either. The trees take no margin; the buildings take `DECK_MARGIN_M`.
 */
export function deckMask(decks: readonly BridgeDeck[], marginM = 0): (latDeg: number, lonDeg: number) => boolean {
  const boxed = decks.map((d) => {
    const lats = d.ring.map((p) => p[0]), lons = d.ring.map((p) => p[1]);
    return { d, s: Math.min(...lats), n: Math.max(...lats), w: Math.min(...lons), e: Math.max(...lons) };
  });
  return (lat, lon) => {
    const k = metres(lat);
    // A place's offset from a point in metres, and its distance from a segment.
    const off = (p: LatLon): [number, number] => [(p[1] - lon) * k[1], (p[0] - lat) * k[0]];
    const dist = (a: LatLon, b: LatLon) => {
      const [ax, ay] = off(a), [bx, by] = off(b);
      const vx = bx - ax, vy = by - ay;
      const t = Math.max(0, Math.min(1, -(ax * vx + ay * vy) / (vx * vx + vy * vy || 1)));
      return Math.hypot(ax + t * vx, ay + t * vy);
    };
    for (const { d, s, n, w, e } of boxed) {
      // A band's round joint reaches half its width past its rectangle's box; the margin reaches past both.
      const reachM = (d.kind === "band" ? d.widthM! / 2 : 0) + marginM;
      if (lat < s - reachM / k[0] || lat > n + reachM / k[0] || lon < w - reachM / k[1] || lon > e + reachM / k[1]) continue;
      if (d.kind === "band") {
        if (dist(d.line![0], d.line![1]) <= d.widthM! / 2 + marginM) return true;
        continue;
      }
      if (pointInRing([lat, lon], d.ring)) return true;
      if (marginM > 0) for (let i = 0; i < d.ring.length; i++) if (dist(d.ring[i]!, d.ring[(i + 1) % d.ring.length]!) <= marginM) return true;
    }
    return false;
  };
}

/**
 * How far past a mapped deck's outline its returns reach, for the buildings (m): OSM maps a deck's road, and its
 * railings, its trusses and an arch under it stand wider. Measured at Fort Point: the returns over Fort Point Light
 * outside the arch's mapped outline are the arch's steel and the deck, 40 to 68 m up, over a light about 24 m high.
 */
export const DECK_MARGIN_M = 5;

/** The share of a footprint, [lat, lon], that a mask holds: sampled on a grid of 21 × 21 points over its box. */
export function shareUnder(ring: readonly LatLon[], mask: (latDeg: number, lonDeg: number) => boolean): number {
  const lats = ring.map((p) => p[0]), lons = ring.map((p) => p[1]);
  const s = Math.min(...lats), n = Math.max(...lats), w = Math.min(...lons), e = Math.max(...lons);
  let inside = 0, under = 0;
  for (let i = 0; i < 21; i++)
    for (let j = 0; j < 21; j++) {
      const q: LatLon = [s + ((n - s) * (i + 0.5)) / 21, w + ((e - w) * (j + 0.5)) / 21];
      if (!pointInRing(q, ring as LatLon[])) continue;
      inside++;
      if (mask(q[0], q[1])) under++;
    }
  return inside ? under / inside : 0;
}

/** The decks whose outline meets a ring (a building's footprint), [lat, lon]: a vertex of one inside the other, or two edges crossing. */
export function decksOver(decks: readonly BridgeDeck[], ring: readonly LatLon[]): BridgeDeck[] {
  const lats = ring.map((p) => p[0]), lons = ring.map((p) => p[1]);
  const s = Math.min(...lats), n = Math.max(...lats), w = Math.min(...lons), e = Math.max(...lons);
  return decks.filter((d) => {
    if (d.ring.every((p) => p[0] < s) || d.ring.every((p) => p[0] > n) || d.ring.every((p) => p[1] < w) || d.ring.every((p) => p[1] > e)) return false;
    if (d.ring.some((p) => pointInRing(p, ring as LatLon[])) || ring.some((p) => pointInRing(p, d.ring))) return true;
    for (let i = 0; i < d.ring.length; i++)
      for (let j = 0; j < ring.length; j++) if (crosses(d.ring[i]!, d.ring[(i + 1) % d.ring.length]!, ring[j]!, ring[(j + 1) % ring.length]!)) return true;
    return false;
  });
}

function crosses(a: LatLon, b: LatLon, c: LatLon, d: LatLon): boolean {
  const o = (p: LatLon, q: LatLon, r: LatLon) => Math.sign((q[1] - p[1]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[1] - p[1]));
  return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b);
}
