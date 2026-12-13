// A SUSPENSION BRIDGE AS ITS MEMBERS — what OSM and the LiDAR do not give of a landmark bridge (docs/worlds-and-runs.md
// § bridges: suspension bridges). OSM maps the towers as building parts and the roadway as ways; the LiDAR gives the
// deck's surface. Neither holds the main cables, the suspender ropes or the stiffening truss, so the Golden Gate Bridge
// stood as towers and a slab 2 m deep (2026-11-24). Here a bridge is a row of published dimensions (`SuspensionBridge`,
// each value with its source) and a pure function that turns it into its members: the two main cables (parabolas over
// the towers, as a cable under a uniform deck load hangs), a pair of suspenders at every cable band, and the two
// stiffening trusses under the deck with their chords, posts, diagonals and bottom struts. The viewer draws each
// member as a painted steel prism (3d-design ui/photorealGround.ts).
//
// What is OBSERVED: the towers' places and tops (OSM), the deck's heights (3DEP LiDAR), the spans, the cables' spacing
// and diameter, the suspenders' spacing, the truss's depth (the owner's published statistics). What is DERIVED: the
// cables' sag (the tower's top less the deck at midspan and `cableOverDeckM`), the side spans' curve (the main span's
// horizontal tension). What is SYNTHETIC: `cableOverDeckM`, a member's drawn width where no size is published, and the
// truss's web pattern (posts with one diagonal a panel).
//
// Pure: no DOM, no network.

import { srgbToLinear } from "./facade-style.js";

export type LatLon = [number, number];
export type Vec3 = [number, number, number];

/** One suspension bridge of two towers, by its published dimensions (m; heights on the terrain's vertical datum). */
export interface SuspensionBridge {
  id: string;
  name: string;
  /** The towers' centres on the deck's axis, in the order the stations run. */
  towers: [LatLon, LatLon];
  /** The top of the towers, where the cables pass over their saddles. */
  towerTopM: number;
  /** Each side span: from its tower out to where the cable meets the deck's level at its anchorage. */
  sideSpanM: [number, number];
  /** The roadway's surface: at the first side span's end, the first tower, midspan, the second tower, the second end. */
  deckM: [number, number, number, number, number];
  /** Centre to centre of the two main cables (and of the two stiffening trusses under them). */
  cableSpacingM: number;
  cableDiameterM: number;
  /** A cable band, and a pair of suspender ropes, every this far along the deck. */
  suspenderEveryM: number;
  /** The width a pair of suspender ropes is drawn at. */
  suspenderWidthM: number;
  /** The stiffening truss: its depth under the roadway and its panel's length. */
  trussDepthM: number;
  trussPanelM: number;
  /** How far over the roadway the cable's lowest point is, and the cable at an anchorage. */
  cableOverDeckM: number;
  /** A truss member's drawn width. */
  memberWidthM: number;
  /** The paint (linear RGB). */
  colour: Vec3;
  /**
   * The roadway as plates, where no survey and no mapped way gives a deck to draw: the plate's width and depth, the
   * second roadway of a double-deck truss this far under the first, and the roadway's colour.
   */
  deck?: { widthM: number; depthM: number; lowerUnderM?: number; colour: Vec3 };
  /** The lights it carries at night (`bridgeLights`). */
  lights?: BridgeLightRule;
  /** The mapped parts this model stands in for (a buildings tile's part ids): the viewer does not draw them. */
  replaces?: string[];
  /** Where each value is from. */
  sources: string[];
}

/** A bridge's lights at night: lamps along its main cables, lamps along its roadway, and floodlights on its steel. */
export interface BridgeLightRule {
  /** A lamp on each main cable every this far (m), its luminous intensity (cd) and its colour temperature (K). */
  cable?: { everyM: number; cd: number; cctK: number };
  /** A lamp over each side of the roadway every this far (m), this high over it. */
  roadway?: { everyM: number; heightM: number; cd: number; cctK: number };
  /** Floodlights on its towers (`towerFloods`). */
  floods?: BridgeFloodRule;
}

/**
 * A tower's floodlights: at each of the tower's four corners, `standoffM` off it at the roadway's level, one fixture
 * for each entry of `aims`, pointed at the tower's leg `upM` over the roadway with a beam of `beamDeg` (the angle from
 * its axis at which its intensity is 1/e of the peak). Each fixture holds one lamp of `lampLm` lumens and puts
 * `efficiency` of it into its beam, so its peak intensity is that flux over π·beam² (a Gaussian beam's solid angle).
 */
export interface BridgeFloodRule {
  aims: ReadonlyArray<{ upM: number; beamDeg: number }>;
  lampLm: number;
  efficiency: number;
  standoffM: number;
  cctK: number;
}

/** One floodlight: where it stands and the point it is aimed at ([station, left, height]), its peak intensity (cd) and its beam (rad, 1/e). */
export interface BridgeFlood {
  at: Vec3;
  toward: Vec3;
  cd: number;
  beamRad: number;
  cctK: number;
}

/**
 * The floodlights of towers at these stations, their legs `halfM` to each side of the axis, the roadway at `deckM(s)`.
 * Nothing else of the bridge has one: a pylon, an anchorage or a pier is lit only by what these and the roadway's
 * lamps send it.
 */
export function towerFloods(rule: BridgeFloodRule | undefined, towerStations: readonly number[], halfM: number, deckM: (s: number) => number): BridgeFlood[] {
  if (!rule) return [];
  const out: BridgeFlood[] = [];
  for (const s of towerStations)
    for (const along of [-1, 1])
      for (const side of [-1, 1])
        for (const aim of rule.aims) {
          const beamRad = (aim.beamDeg * Math.PI) / 180, deck = deckM(s);
          out.push({
            at: [s + along * rule.standoffM, side * (halfM + 0.4 * rule.standoffM), deck + 1],
            toward: [s, side * halfM, deck + aim.upM],
            cd: (rule.lampLm * rule.efficiency) / (Math.PI * beamRad * beamRad),
            beamRad,
            cctK: rule.cctK,
          });
        }
  return out;
}

/**
 * The light a floodlight sends to a point (lx on a surface facing it), all in one frame of metres: its peak intensity
 * times the beam's Gaussian at the angle off its axis, over the distance squared. The viewer's shader does the same
 * sum (3d-design ui/nightFixtures.ts); this one is the test's.
 */
export function floodIlluminanceLux(f: { at: readonly number[]; toward: readonly number[]; cd: number; beamRad: number }, p: readonly number[]): number {
  const ax = [f.toward[0]! - f.at[0]!, f.toward[1]! - f.at[1]!, f.toward[2]! - f.at[2]!], to = [p[0]! - f.at[0]!, p[1]! - f.at[1]!, p[2]! - f.at[2]!];
  const la = Math.hypot(ax[0]!, ax[1]!, ax[2]!), d = Math.hypot(to[0]!, to[1]!, to[2]!);
  if (!(la > 0) || !(d > 0.5)) return 0;
  const cos = Math.min(1, (ax[0]! * to[0]! + ax[1]! * to[1]! + ax[2]! * to[2]!) / (la * d));
  if (cos <= 0) return 0;
  const off = Math.acos(cos);
  return (f.cd * Math.exp(-((off / f.beamRad) ** 2))) / (d * d);
}

/** One lamp of a bridge: where it is ([station, left, height]) and what it sends toward the eye. */
export interface BridgeLamp {
  at: Vec3;
  cd: number;
  cctK: number;
  /** How far over the roadway it lights it stands (m); none for a lamp strung on a cable, which lights no roadway. */
  overM?: number;
}

const hex = (h: string): Vec3 => [1, 3, 5].map((i) => srgbToLinear(Number.parseInt(h.slice(i, i + 2), 16) / 255)) as Vec3;

/**
 * The Golden Gate Bridge. Spans, width between cables, cable and suspender sizes, tower height: the Golden Gate Bridge,
 * Highway and Transportation District, "Design & Construction Stats" (goldengate.org/bridge/history-research/
 * statistics-data/design-construction-stats, read 2026-11-24): main span 4,200 ft (1,280 m), each side span 1,125 ft
 * (343 m), width 90 ft (27 m), towers 746 ft (227 m) above the water and 500 ft (152 m) above the roadway, main cables
 * 36 3/8 in (0.92 m) over the wrapping, cable bands every 50 ft with 250 pairs of suspender ropes of 2 11/16 in. The
 * truss's depth, 25 ft (7.6 m), and its 25 ft panels: Strauss's Chief Engineer's report (1938), as this repository's
 * bridges.ts already cites the depth.
 *
 * The towers' places and their top (225 m) are OpenStreetMap's (ways 1329550151 and 1329761880, 1330832679 and
 * 1330832689: the legs' top parts, ODbL): their centres are 1,280 m apart and each pair of legs 27.3 m. The deck's
 * heights are the 3DEP LiDAR's (CA_SanFrancisco_1_B23, returns classed bridge deck, as the filled buildings tiles
 * 16/10471/25318 to 25323 held them on 2026-11-24): 72.7 m at the south tower, 81.6 m at midspan, 75.5 m at the north
 * tower. The paint is the colour OSM's mappers gave the towers (`building:colour` #bf4e3b), so the cables and the truss
 * match the towers drawn from OSM; the District calls it International Orange.
 */
export const GOLDEN_GATE: SuspensionBridge = Object.freeze({
  id: "golden-gate",
  name: "Golden Gate Bridge",
  towers: [[37.814015, -122.477895], [37.8255, -122.479235]] as [LatLon, LatLon],
  towerTopM: 225,
  sideSpanM: [343, 343] as [number, number],
  deckM: [66.3, 72.7, 81.6, 75.5, 66.5] as [number, number, number, number, number],
  cableSpacingM: 27.4,
  cableDiameterM: 0.92,
  suspenderEveryM: 15.24,
  suspenderWidthM: 0.14,
  trussDepthM: 7.62,
  trussPanelM: 7.62,
  cableOverDeckM: 1.2,
  memberWidthM: 0.6,
  colour: hex("#bf4e3b"),
  // The roadway's lamps: 128 high-pressure sodium lamps of 250 W since 1972 (the District's history, as radianthistory.com
  // and a search quoted it on 2026-11-24): 64 a side over 2,737 m is one every 42.8 m, and a 250 W lamp gives about
  // 27,500 lm (`lampHorizontalIntensityCd` of it is 630 cd). The towers' floodlights: twelve 400 W high-pressure sodium
  // floodlights a tower, lit on 1987-06-22 (the District, "Color & Art Deco Styling", as a search quoted it on
  // 2026-11-24), each about 50,000 lm. SYNTHETIC: where each stands, its aim, its beam and its efficiency. Three at
  // each corner, wide low, narrower higher: the light thins toward the top, as Irving Morrow drew it. The pylons, the
  // anchorages and Fort Point have no floodlights.
  lights: {
    roadway: { everyM: 42.8, heightM: 10, cd: 630, cctK: 2100 },
    floods: { aims: [{ upM: 22, beamDeg: 30 }, { upM: 60, beamDeg: 18 }, { upM: 115, beamDeg: 11 }], lampLm: 50_000, efficiency: 0.7, standoffM: 14, cctK: 2100 },
  },
  sources: [
    "Golden Gate Bridge, Highway and Transportation District: Design & Construction Stats (spans, width, towers, cables, suspenders)",
    "© OpenStreetMap contributors (the towers' places, top and colour; ODbL 1.0)",
    "USGS 3D Elevation Program LiDAR CA_SanFrancisco_1_B23 (the deck's heights)",
  ],
});

/**
 * The San Francisco–Oakland Bay Bridge's West Span: two suspension bridges end to end on a centre anchorage (Caltrans,
 * "Seismic Innovations & Enhancements" fact sheet, BayBridgeInfo, in MTC's library as 47654_25.pdf, read 2026-11-24:
 * "its twin suspension bridges"). Each main span is 2,310 ft (704 m) and each end span 1,160 ft (354 m) (Structurae,
 * "San Francisco-Oakland Bay Bridge (West)", as a search quoted it on 2026-11-24; the page itself refused the read).
 * The cables are 28¾ in (0.73 m) of 37 strands of 472 wires each, 17,464 wires (California Department of Public
 * Works' construction photographs, as Google Arts & Culture captions them; the diameter from the press of 1936). The
 * clearance is 220 ft (67 m) (MTC, "San Francisco-Oakland Bay Bridge", read 2026-11-24).
 *
 * The towers' places and their top (160 m) are OpenStreetMap's (ways 432712476 to 432712479, ODbL): W2 to W3 and W5
 * to W6 are 703 m apart by the model's flat metres against the published 704 m; the centre anchorage (way 236374789)
 * is 372 m from W3 and from W5. The upper roadway's mean height, 71.8 m, is the 3DEP LiDAR's (CA_SanFrancisco_1_B23:
 * the plane the filled buildings tile 16/10491/25323 holds through the returns over the span's mapped outline, way
 * 1011568818, on 2026-11-24).
 *
 * SYNTHETIC, and said so here: the roadway's profile about that mean, the two roadways 8 m apart on a stiffening truss
 * of that depth with 9.1 m panels, the cables 20 m apart (OSM's towers are 28 m across), the suspenders' spacing, and
 * the paint (a grey: OSM gives the towers no colour). The model draws its own two roadways and stands in for the one
 * plane OSM's outline gives (`replaces`).
 */
const BAY_GREY = hex("#9aa0a3");
const BAY_ROADWAY = hex("#4b4d50");
const bayWest = (id: string, name: string, towers: [LatLon, LatLon], sideSpanM: [number, number], deckM: SuspensionBridge["deckM"]): SuspensionBridge =>
  Object.freeze({
    id,
    name,
    towers,
    towerTopM: 160,
    sideSpanM,
    deckM,
    cableSpacingM: 20,
    cableDiameterM: 0.73,
    suspenderEveryM: 9.1,
    suspenderWidthM: 0.12,
    trussDepthM: 8,
    trussPanelM: 9.1,
    cableOverDeckM: 3,
    memberWidthM: 0.6,
    colour: BAY_GREY,
    deck: { widthM: 20, depthM: 0.6, lowerUnderM: 7.4, colour: BAY_ROADWAY },
    // The necklace of lamps on the main cables and the roadway's lamps (synthetic: their spacing and strength are a rule).
    lights: { cable: { everyM: 9.1, cd: 60, cctK: 3000 }, roadway: { everyM: 36.4, heightM: 9, cd: 400, cctK: 3000 } },
    replaces: ["bridge/way/1011568818"],
    sources: [
      "Caltrans, Seismic Innovations & Enhancements fact sheet (BayBridgeInfo; MTC library 47654_25.pdf): twin suspension bridges",
      "Structurae, San Francisco-Oakland Bay Bridge (West): main spans 704 m, end spans 354 m (as quoted by a search; the page was not read)",
      "California Department of Public Works, construction photographs (Google Arts & Culture): 37 strands of 472 wires",
      "MTC, San Francisco-Oakland Bay Bridge: vertical clearance 220 ft",
      "© OpenStreetMap contributors (the towers' and the anchorage's places, the towers' top; ODbL 1.0)",
      "USGS 3D Elevation Program LiDAR CA_SanFrancisco_1_B23 (the upper roadway's mean height)",
    ],
  });
export const BAY_BRIDGE_WEST_A: SuspensionBridge = bayWest("bay-bridge-west-a", "Bay Bridge, West Span (San Francisco side)", [[37.790764, -122.385856], [37.7956, -122.380677]], [354, 372], [62, 69, 74, 73, 71.5]);
export const BAY_BRIDGE_WEST_B: SuspensionBridge = bayWest("bay-bridge-west-b", "Bay Bridge, West Span (Yerba Buena side)", [[37.8008, -122.375112], [37.805635, -122.369929]], [372, 354], [71.5, 73, 75, 72, 66]);

/** The suspension bridges drawn from their dimensions. A bridge not listed is drawn as OSM and the LiDAR give it. */
export const SUSPENSION_BRIDGES: readonly SuspensionBridge[] = Object.freeze([GOLDEN_GATE, BAY_BRIDGE_WEST_A, BAY_BRIDGE_WEST_B]);

/**
 * A suspension bridge's lamps at night (`BridgeLightRule`): one on each main cable every `cable.everyM` between the
 * anchorages, and one over each side of the roadway every `roadway.everyM`.
 */
export function suspensionFloods(b: SuspensionBridge): BridgeFlood[] {
  return towerFloods(b.lights?.floods, [0, bridgeAxis(b).spanM], b.cableSpacingM / 2, (s) => deckHeight(b, s));
}

export function suspensionLamps(b: SuspensionBridge): BridgeLamp[] {
  const out: BridgeLamp[] = [], L = bridgeAxis(b).spanM, from = -b.sideSpanM[0], to = L + b.sideSpanM[1], half = b.cableSpacingM / 2;
  const each = (everyM: number, put: (s: number) => void) => {
    const n = Math.max(1, Math.round((to - from) / everyM));
    for (let i = 0; i <= n; i++) put(from + ((to - from) * i) / n);
  };
  const c = b.lights?.cable, r = b.lights?.roadway;
  if (c) each(c.everyM, (s) => { for (const left of [half, -half]) out.push({ at: [s, left, cableHeight(b, s) + 0.6], cd: c.cd, cctK: c.cctK }); });
  if (r) each(r.everyM, (s) => { for (const left of [half, -half]) out.push({ at: [s, left * 0.9, deckHeight(b, s) + r.heightM], cd: r.cd, cctK: r.cctK, overM: r.heightM }); });
  return out;
}

/** One straight member: its ends as [station along the axis from the first tower (m), offset to the left of it (m), height (m)]. */
export interface BridgeMember {
  kind: "cable" | "suspender" | "chord" | "web" | "strut" | "deck" | "girder" | "stay" | "tower" | "arch";
  a: Vec3;
  b: Vec3;
  /** Its section: `widthM` across (level, square to the member), `depthM` the other way (the same when not given). */
  widthM: number;
  depthM?: number;
  /** Its own colour (linear RGB), where it is not the bridge's paint: a roadway, a concrete pier. */
  colour?: Vec3;
}

const M_PER_DEG_LAT = 110_574;
const mPerDegLon = (latDeg: number) => 111_320 * Math.cos((latDeg * Math.PI) / 180);

/** The main span (m) and the axis's unit vector (east, north) from the first tower to the second. */
export function bridgeAxis(b: Pick<SuspensionBridge, "towers">): { spanM: number; east: number; north: number } {
  const [[la0, lo0], [la1, lo1]] = b.towers;
  const e = (lo1 - lo0) * mPerDegLon((la0 + la1) / 2), n = (la1 - la0) * M_PER_DEG_LAT;
  const spanM = Math.hypot(e, n);
  return { spanM, east: e / spanM, north: n / spanM };
}

/** Where a member's point is: [lat, lon, height]. */
export function bridgePoint(b: Pick<SuspensionBridge, "towers">, [s, left, z]: Vec3): Vec3 {
  const ax = bridgeAxis(b), [la0, lo0] = b.towers[0];
  // Left of the axis is its direction turned a quarter turn counter-clockwise: (−north, east).
  const e = s * ax.east - left * ax.north, n = s * ax.north + left * ax.east;
  return [la0 + n / M_PER_DEG_LAT, lo0 + e / mPerDegLon(la0), z];
}

/** The roadway's height at a station: a parabola through the towers and midspan, a straight grade on each side span. */
export function deckHeight(b: Pick<SuspensionBridge, "towers" | "sideSpanM" | "deckM">, s: number): number {
  const L = bridgeAxis(b).spanM, [e0, t0, mid, t1, e1] = b.deckM;
  if (s < 0) return t0 + (e0 - t0) * Math.min(1, -s / b.sideSpanM[0]);
  if (s > L) return t1 + (e1 - t1) * Math.min(1, (s - L) / b.sideSpanM[1]);
  const u = s / L;
  return t0 + (t1 - t0) * u + 4 * (mid - (t0 + t1) / 2) * u * (1 - u);
}

/** The main span's sag: the towers' top less the cable's lowest point, just over the roadway at midspan. */
export function cableSag(b: SuspensionBridge): number {
  return b.towerTopM - (b.deckM[2] + b.cableOverDeckM);
}

/**
 * A main cable's height at a station. Over the main span a parabola of the sag; over a side span the parabola the same
 * horizontal tension gives (its sag the main one's times the square of the spans' ratio) on the chord from the tower's
 * top down to the anchorage, just over the roadway's end.
 */
export function cableHeight(b: SuspensionBridge, s: number): number {
  const L = bridgeAxis(b).spanM, f = cableSag(b);
  if (s >= 0 && s <= L) return b.towerTopM - 4 * f * (s / L) * (1 - s / L);
  const side = s < 0 ? 0 : 1, Ls = b.sideSpanM[side], u = Math.min(1, (s < 0 ? -s : s - L) / Ls);
  const end = b.deckM[side === 0 ? 0 : 4] + b.cableOverDeckM;
  return b.towerTopM - (b.towerTopM - end) * u - 4 * f * (Ls / L) ** 2 * u * (1 - u);
}

/**
 * The bridge's members (`BridgeMember`), from one end of the suspended structure to the other: each cable as chords
 * between its bands; a suspender at every band but the ones at a tower; under the roadway two trusses, each a top and a
 * bottom chord, a post at every panel point and one diagonal a panel (leaning to midspan), and a strut across the
 * bottom at every panel point.
 */
export function suspensionMembers(b: SuspensionBridge): BridgeMember[] {
  const L = bridgeAxis(b).spanM, half = b.cableSpacingM / 2;
  const from = -b.sideSpanM[0], to = L + b.sideSpanM[1];
  const out: BridgeMember[] = [];
  // The bands' stations: every `suspenderEveryM` out from each tower, so a band's spacing is whole in each span.
  const stations = (a: number, z: number, step: number): number[] => {
    const n = Math.max(1, Math.round(Math.abs(z - a) / step));
    return Array.from({ length: n + 1 }, (_, i) => a + ((z - a) * i) / n);
  };
  const bands = [...stations(from, 0, b.suspenderEveryM), ...stations(0, L, b.suspenderEveryM).slice(1), ...stations(L, to, b.suspenderEveryM).slice(1)];
  for (const left of [half, -half]) {
    for (let i = 0; i + 1 < bands.length; i++) {
      const s0 = bands[i]!, s1 = bands[i + 1]!;
      out.push({ kind: "cable", a: [s0, left, cableHeight(b, s0)], b: [s1, left, cableHeight(b, s1)], widthM: b.cableDiameterM });
    }
    for (const s of bands) {
      const top = cableHeight(b, s), foot = deckHeight(b, s);
      // No rope at a tower (the cable is on its saddle) nor where the cable is at the roadway (midspan, an anchorage).
      if (Math.min(Math.abs(s), Math.abs(s - L)) < 1 || top - foot < 2) continue;
      out.push({ kind: "suspender", a: [s, left, foot], b: [s, left, top], widthM: b.suspenderWidthM });
    }
  }
  const panels = stations(from, to, b.trussPanelM);
  // The roadway's plates, panel to panel, where the row says no survey draws them; a double deck's second under it.
  if (b.deck) {
    for (let i = 0; i + 1 < panels.length; i++) {
      const s0 = panels[i]!, s1 = panels[i + 1]!;
      for (const under of [0, ...(b.deck.lowerUnderM ? [b.deck.lowerUnderM] : [])]) {
        const z0 = deckHeight(b, s0) - under - b.deck.depthM / 2, z1 = deckHeight(b, s1) - under - b.deck.depthM / 2;
        out.push({ kind: "deck", a: [s0, 0, z0], b: [s1, 0, z1], widthM: b.deck.widthM, depthM: b.deck.depthM, colour: b.deck.colour });
      }
    }
  }
  const topAt = (s: number) => deckHeight(b, s) - b.memberWidthM, bottomAt = (s: number) => deckHeight(b, s) - b.trussDepthM;
  panels.forEach((s, i) => {
    out.push({ kind: "strut", a: [s, half, bottomAt(s)], b: [s, -half, bottomAt(s)], widthM: b.memberWidthM });
    for (const left of [half, -half]) {
      out.push({ kind: "web", a: [s, left, bottomAt(s)], b: [s, left, topAt(s)], widthM: b.memberWidthM });
      const next = panels[i + 1];
      if (next === undefined) continue;
      out.push({ kind: "chord", a: [s, left, topAt(s)], b: [next, left, topAt(next)], widthM: b.memberWidthM });
      out.push({ kind: "chord", a: [s, left, bottomAt(s)], b: [next, left, bottomAt(next)], widthM: b.memberWidthM });
      // The diagonal rises toward midspan: in tension under the deck's load, as a Pratt truss's.
      const mid = (s + next) / 2 < L / 2;
      out.push({ kind: "web", a: [mid ? s : next, left, topAt(mid ? s : next)], b: [mid ? next : s, left, bottomAt(mid ? next : s)], widthM: b.memberWidthM });
    }
  });
  return out;
}

/**
 * A member as a prism between two points of one metric frame (x, y, z in m), `widthM` across (level where the member
 * is not upright) and `depthM` the other way: its four sides, 8 triangles as 72 numbers, counter-clockwise from
 * outside. A degenerate member gives none.
 */
export function memberPrism(a: Vec3, b: Vec3, widthM: number, depthM = widthM): number[] {
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], len = Math.hypot(...d);
  if (!(len > 1e-6)) return [];
  const u: Vec3 = [d[0] / len, d[1] / len, d[2] / len];
  // Any direction square to the member: the level one where it is not vertical.
  const ref: Vec3 = Math.abs(u[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
  const cross = (p: Vec3, q: Vec3): Vec3 => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  const norm = (p: Vec3): Vec3 => { const l = Math.hypot(...p); return [p[0] / l, p[1] / l, p[2] / l]; };
  const r = norm(cross(u, ref)), v = cross(r, u), h = widthM / 2, hv = depthM / 2;
  const corner = (p: Vec3, i: number): Vec3 => {
    const sr = i === 0 || i === 3 ? -h : h, sv = i < 2 ? -hv : hv;
    return [p[0] + r[0] * sr + v[0] * sv, p[1] + r[1] * sr + v[1] * sv, p[2] + r[2] * sr + v[2] * sv];
  };
  const out: number[] = [];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4, a0 = corner(a, i), a1 = corner(a, j), b0 = corner(b, i), b1 = corner(b, j);
    out.push(...a0, ...a1, ...b1, ...a0, ...b1, ...b0);
  }
  return out;
}
