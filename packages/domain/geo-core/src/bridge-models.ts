// THE BRIDGES DRAWN FROM THEIR DIMENSIONS (docs/worlds-and-runs.md § bridges): one list of models the viewer draws as
// members (3d-design ui/photorealGround.ts), each from published dimensions with their sources. Beside the suspension
// bridges of two towers (suspension-bridge.ts) it holds three more kinds of structure:
//
// - a SELF-ANCHORED SUSPENSION span of one tower, whose one cable is anchored in its own roadway (the Bay Bridge's East
//   Span): the cable goes from the east end up over the tower, down to the west end, round it, and back the same way,
//   so each side of the roadway hangs from one pass of it, in a plane that leans in to the tower's top;
// - a CABLE-STAYED bridge, whose roadway hangs from straight stays to its towers, as a fan, a harp or between the two;
// - a DECK ARCH under a roadway (the steel arch that carries the Golden Gate Bridge's approach over Fort Point).
//
// A member is suspension-bridge.ts's `BridgeMember` in the model's own frame: [station along the axis from the model's
// first point (m), offset to the left of the axis (m), height (m)]. Pure: no DOM, no network.

import { srgbToLinear } from "./facade-style.js";
import { BAY_BRIDGE_WEST_A, BAY_BRIDGE_WEST_B, GOLDEN_GATE, bridgeAxis, bridgePoint, suspensionFloods, suspensionLamps, suspensionMembers, towerFloods, type BridgeFlood, type BridgeLamp, type BridgeLightRule, type BridgeMember, type LatLon, type SuspensionBridge, type Vec3 } from "./suspension-bridge.js";

const hex = (h: string): Vec3 => [1, 3, 5].map((i) => srgbToLinear(Number.parseInt(h.slice(i, i + 2), 16) / 255)) as Vec3;
const stations = (a: number, z: number, step: number): number[] => {
  const n = Math.max(1, Math.round(Math.abs(z - a) / step));
  return Array.from({ length: n + 1 }, (_, i) => a + ((z - a) * i) / n);
};

// ── a self-anchored suspension span ────────────────────────────────────────────────────────────────

export interface SelfAnchoredBridge {
  id: string;
  name: string;
  /** The tower, and a point on the axis past the main span's end: the axis runs from the tower along the main span. */
  tower: LatLon;
  axisTo: LatLon;
  towerTopM: number;
  /** The main span (from the tower along the axis) and the back span (the other way). */
  mainSpanM: number;
  backSpanM: number;
  /** The roadways' surface. */
  deckM: number;
  /** Each of the two roadways' box girders: its width and depth; and the gap between the two. */
  deckWidthM: number;
  deckDepthM: number;
  deckGapM: number;
  /** A crossbeam between the two girders every this far. */
  crossbeamEveryM: number;
  cableDiameterM: number;
  /** Half the distance between the cable's two passes on the tower's saddle. */
  cableAtTowerM: number;
  /** A cable band and its suspender every this far along the axis. */
  suspenderEveryM: number;
  suspenderWidthM: number;
  colour: Vec3;
  deckColour: Vec3;
  lights?: BridgeLightRule;
  replaces?: string[];
  sources: string[];
}

/**
 * The Bay Bridge's East Span, its self-anchored suspension span (SAS). Caltrans' fact sheets (BayBridgeInfo; in MTC's
 * library as 47654_26.pdf "Fast facts" and 47654_11.pdf "Load transfer", read 2026-11-24): the span is 2,047 ft (624 m),
 * its single tower 525 ft (160 m), the East Span's roadways 258.33 ft (78.74 m) wide in all, one main cable nearly a
 * mile long looped round the west end and anchored in the east end, 200 suspender ropes on 100 cable bands, painted
 * "Bay Bridge White". The clear main span is 385 m (Guinness World Records, "Longest self-anchored suspension span
 * bridge", as a search quoted it on 2026-11-24).
 *
 * The tower's place and top (160 m) are OpenStreetMap's (way 237735191, ODbL). The axis is the line through the
 * mapped crossbeams between the two roadways (ways 1000066943 to 1000066962: 35.7° north of east). The roadway's
 * height, 54.5 m, is the 3DEP LiDAR's on those crossbeams (CA_SanFrancisco_1_B23, the filled buildings tile
 * 16/10493/25321 on 2026-11-24: 54.4 to 54.9 m).
 *
 * DERIVED: the back span (the 100 bands at 10 m less the main span: 180 m, which leaves the rest of the 624 m to the
 * roadway past the end piers); the cable's curve (the main span hangs as half of a span twice as long, its lowest
 * point at the east end; the back span by the same horizontal pull). SYNTHETIC: each girder's width (the published
 * width in all, less a 10 m gap, halved) and depth, the cable's diameter (0.78 m: not read from a source), and the
 * crossbeams' spacing (30 m, as OSM maps them).
 */
export const BAY_BRIDGE_SAS: SelfAnchoredBridge = Object.freeze({
  id: "bay-bridge-sas",
  name: "Bay Bridge, East Span (self-anchored suspension span)",
  tower: [37.815265, -122.358479] as LatLon,
  axisTo: [37.817295, -122.354924] as LatLon,
  towerTopM: 160,
  mainSpanM: 385,
  backSpanM: 180,
  deckM: 54.5,
  deckWidthM: 34.4,
  deckDepthM: 5.5,
  deckGapM: 10,
  crossbeamEveryM: 30,
  cableDiameterM: 0.78,
  cableAtTowerM: 1.2,
  suspenderEveryM: 10,
  suspenderWidthM: 0.12,
  colour: hex("#e9ebe8"),
  deckColour: hex("#d6d8d5"),
  // SYNTHETIC: the roadway's light poles as a rule, and white floodlights round the tower's foot at the roadway (four
  // at each corner's place, 20,000 lm each): where each stands, its aim and its beam.
  lights: {
    roadway: { everyM: 30, heightM: 12, cd: 300, cctK: 4000 },
    floods: { aims: [{ upM: 20, beamDeg: 26 }, { upM: 60, beamDeg: 12 }], lampLm: 20_000, efficiency: 0.7, standoffM: 12, cctK: 4000 },
  },
  sources: [
    "Caltrans, Bay Bridge fast facts and SAS load transfer fact sheets (BayBridgeInfo; MTC library 47654_26.pdf, 47654_11.pdf): 2,047 ft, a 525 ft tower, 258.33 ft of roadway, one looped cable, 200 suspender ropes",
    "Guinness World Records, Longest self-anchored suspension span bridge: a clear main span of 385 m (as quoted by a search)",
    "© OpenStreetMap contributors (the tower's place and top, the crossbeams' line; ODbL 1.0)",
    "USGS 3D Elevation Program LiDAR CA_SanFrancisco_1_B23 (the roadway's height)",
  ],
});

/** The frame of a model whose axis runs from `from` toward `to`. */
const frameOf = (from: LatLon, to: LatLon) => ({ towers: [from, to] as [LatLon, LatLon] });

/**
 * A pass of the cable at a station (the tower at 0, the main span positive): its height and how far it is from the
 * axis. Over the main span the cable is half of a span twice as long, level at the far end; over the back span it is
 * the curve the same horizontal pull gives on the chord from the tower's top to the roadway's end. Its distance from
 * the axis grows as it comes down, in the same measure: each pass lies in one leaning plane.
 */
export function selfAnchoredCable(b: SelfAnchoredBridge, s: number): { z: number; left: number } {
  const drop = b.towerTopM - (b.deckM + b.cableDiameterM), edge = b.deckGapM / 2 + b.deckWidthM - 1.5;
  let fall: number;
  if (s >= 0) {
    const u = Math.min(1, s / b.mainSpanM);
    fall = 1 - (1 - u) ** 2;
  } else {
    const u = Math.min(1, -s / b.backSpanM), sag = (b.backSpanM / (2 * b.mainSpanM)) ** 2;
    fall = u + 4 * sag * u * (1 - u);
  }
  return { z: b.towerTopM - drop * fall, left: b.cableAtTowerM + (edge - b.cableAtTowerM) * fall };
}

/** The span's members: the cable's two passes and the loop round the west end, the suspenders, the two box girders and their crossbeams. */
export function selfAnchoredMembers(b: SelfAnchoredBridge): BridgeMember[] {
  const out: BridgeMember[] = [];
  const bands = [...stations(-b.backSpanM, 0, b.suspenderEveryM), ...stations(0, b.mainSpanM, b.suspenderEveryM).slice(1)];
  const edge = b.deckGapM / 2 + b.deckWidthM - 1.5;
  for (const side of [1, -1]) {
    for (let i = 0; i + 1 < bands.length; i++) {
      const p = selfAnchoredCable(b, bands[i]!), q = selfAnchoredCable(b, bands[i + 1]!);
      out.push({ kind: "cable", a: [bands[i]!, side * p.left, p.z], b: [bands[i + 1]!, side * q.left, q.z], widthM: b.cableDiameterM });
    }
    for (const s of bands) {
      const c = selfAnchoredCable(b, s);
      // No rope at the tower's saddle, nor where the cable is at the roadway.
      if (Math.abs(s) < 1 || c.z - b.deckM < 3) continue;
      out.push({ kind: "suspender", a: [s, side * edge, b.deckM], b: [s, side * c.left, c.z], widthM: b.suspenderWidthM });
    }
    // Each roadway's box girder, between the end piers.
    const mid = side * (b.deckGapM / 2 + b.deckWidthM / 2);
    for (const [s0, s1] of [[-b.backSpanM, 0], [0, b.mainSpanM]] as const)
      out.push({ kind: "deck", a: [s0, mid, b.deckM - b.deckDepthM / 2], b: [s1, mid, b.deckM - b.deckDepthM / 2], widthM: b.deckWidthM, depthM: b.deckDepthM, colour: b.deckColour });
  }
  // The loop: the cable crosses under the west end from one side to the other.
  const w = selfAnchoredCable(b, -b.backSpanM);
  out.push({ kind: "cable", a: [-b.backSpanM, w.left, w.z], b: [-b.backSpanM, -w.left, w.z], widthM: b.cableDiameterM });
  for (const s of stations(-b.backSpanM, b.mainSpanM, b.crossbeamEveryM))
    out.push({ kind: "girder", a: [s, b.deckGapM / 2, b.deckM - b.deckDepthM / 2], b: [s, -b.deckGapM / 2, b.deckM - b.deckDepthM / 2], widthM: 4, depthM: b.deckDepthM * 0.8, colour: b.deckColour });
  return out;
}

// ── a cable-stayed bridge ──────────────────────────────────────────────────────────────────────────

export interface CableStayedBridge {
  id: string;
  name: string;
  /** The towers on the roadway's axis (one or two), in the order the stations run; with one, `axisTo` gives the axis. */
  towers: LatLon[];
  axisTo?: LatLon;
  /** The towers' top, and the height on a tower from which its highest stay leaves. */
  towerTopM: number;
  /** The roadway's surface at the towers and at the middle of the main span (a parabola between, level outside). */
  deckM: [number, number];
  /** The span each tower's stays reach on its outer side (the side or back span). */
  sideSpanM: number;
  /** The roadway's width and its girder's depth. */
  deckWidthM: number;
  deckDepthM: number;
  /** The stays of one plane on one side of a tower, and where they hold the roadway: every this far, from this far out. */
  staysPerSide: number;
  stayEveryM: number;
  firstStayM: number;
  /**
   * How the stays meet the tower: 0 a fan (all at the top), 1 a harp (parallel, spread evenly down to the roadway);
   * between the two, the share of the tower over the roadway that the anchors take.
   */
  spread: number;
  /** The planes of stays: 2 at the roadway's edges, or 1 on its axis. */
  planes: 1 | 2;
  stayDiameterM: number;
  /** A tower drawn here (where OSM maps none): its two legs' distance at the roadway and their width; 0 across for one mast. */
  tower?: { acrossM: number; legM: number; colour: Vec3 };
  colour: Vec3;
  deckColour: Vec3;
  lights?: BridgeLightRule;
  replaces?: string[];
  sources: string[];
}

/** The axis's frame and the main span (0 with one tower). */
export function cableStayedFrame(b: CableStayedBridge): { towers: [LatLon, LatLon]; spanM: number } {
  const second = b.towers[1] ?? b.axisTo;
  if (!second) throw new Error(`${b.id}: one tower and no axisTo`);
  const towers: [LatLon, LatLon] = [b.towers[0]!, second];
  return { towers, spanM: b.towers.length > 1 ? bridgeAxis({ towers }).spanM : 0 };
}

/** The roadway's height at a station. */
export function cableStayedDeck(b: CableStayedBridge, s: number): number {
  const L = cableStayedFrame(b).spanM;
  if (L <= 0 || s <= 0 || s >= L) return b.deckM[0];
  const u = s / L;
  return b.deckM[0] + 4 * (b.deckM[1] - b.deckM[0]) * u * (1 - u);
}

/**
 * The members: each tower's stays (straight, from the roadway's edge to the tower: the k-th from the tower holds the
 * roadway `firstStayM + k·stayEveryM` out and meets the tower `spread` of the way down for the nearest), the roadway
 * from the end of one side span to the end of the other, and the towers where the row draws them.
 */
export function cableStayedMembers(b: CableStayedBridge): BridgeMember[] {
  const out: BridgeMember[] = [];
  const L = cableStayedFrame(b).spanM, at = b.towers.length > 1 ? [0, L] : [0];
  const lefts = b.planes === 2 ? [b.deckWidthM / 2 - 1, -(b.deckWidthM / 2 - 1)] : [0];
  for (const t of at) {
    const over = b.towerTopM - cableStayedDeck(b, t);
    for (const dir of [1, -1]) {
      for (let k = 0; k < b.staysPerSide; k++) {
        const s = t + dir * (b.firstStayM + k * b.stayEveryM);
        // The farthest stay is the highest: the anchors go down the tower by `spread` toward the nearest.
        const top = b.towerTopM - 2 - b.spread * (over - 6) * (1 - (k + 1) / b.staysPerSide);
        for (const left of lefts)
          out.push({ kind: "stay", a: [s, left, cableStayedDeck(b, s)], b: [t, b.tower && b.planes === 2 && b.tower.acrossM > 0 ? Math.sign(left) * 1.5 : 0, top], widthM: b.stayDiameterM });
      }
    }
    if (b.tower) {
      const foot = b.tower.acrossM / 2, deck = cableStayedDeck(b, t);
      if (foot > 0) {
        // Two legs that lean in to meet over the roadway (an A or an inverted Y), and a beam under the roadway.
        const join = deck + 0.55 * (b.towerTopM - deck);
        for (const side of [1, -1]) out.push({ kind: "tower", a: [t, side * foot, 0], b: [t, 0, join], widthM: b.tower.legM, colour: b.tower.colour });
        out.push({ kind: "tower", a: [t, 0, join], b: [t, 0, b.towerTopM], widthM: b.tower.legM, colour: b.tower.colour });
        out.push({ kind: "tower", a: [t, foot * (1 - (deck - b.deckDepthM) / join), deck - b.deckDepthM - 1], b: [t, -foot * (1 - (deck - b.deckDepthM) / join), deck - b.deckDepthM - 1], widthM: b.tower.legM * 0.7, colour: b.tower.colour });
      } else out.push({ kind: "tower", a: [t, 0, 0], b: [t, 0, b.towerTopM], widthM: b.tower.legM, colour: b.tower.colour });
    }
  }
  const from = -b.sideSpanM, to = (b.towers.length > 1 ? L : 0) + b.sideSpanM;
  const cuts = stations(from, to, b.stayEveryM);
  for (let i = 0; i + 1 < cuts.length; i++) {
    const s0 = cuts[i]!, s1 = cuts[i + 1]!;
    out.push({ kind: "deck", a: [s0, 0, cableStayedDeck(b, s0) - b.deckDepthM / 2], b: [s1, 0, cableStayedDeck(b, s1) - b.deckDepthM / 2], widthM: b.deckWidthM, depthM: b.deckDepthM, colour: b.deckColour });
  }
  return out;
}

// ── a deck arch ───────────────────────────────────────────────────────────────────────────────────

export interface DeckArch {
  id: string;
  name: string;
  /** The arch's two springings on the roadway's axis. */
  ends: [LatLon, LatLon];
  /** The springings' height, the crown's, and the roadway's at each end. */
  springM: number;
  crownM: number;
  deckM: [number, number];
  /** The two ribs' distance, a rib's depth, the spandrel posts' spacing, and the truss's depth under the roadway. */
  ribSpacingM: number;
  ribDepthM: number;
  postEveryM: number;
  trussDepthM: number;
  memberWidthM: number;
  colour: Vec3;
  sources: string[];
}

/**
 * The Golden Gate Bridge's arch over Fort Point: a steel arch between the two concrete pylons south of the suspended
 * spans, built so the fort could stay. Its ends are OpenStreetMap's pylons S1 and S2 (ways 1560010162 to 1560010165,
 * ODbL: 112 m apart centre to centre, so the arch between their faces is about the 320 ft, 98 m, it is said to span).
 * The roadway's heights are the suspension row's at its south end (the LiDAR's 66.3 m) and the grade's a pylon further
 * south. SYNTHETIC: the springings' and the crown's heights (no dimension of the arch was read from the District's
 * statistics, which do not hold one), the ribs' depth and the posts' spacing. The paint is the bridge's.
 */
export const FORT_POINT_ARCH: DeckArch = Object.freeze({
  id: "golden-gate-fort-point-arch",
  name: "Golden Gate Bridge, the arch over Fort Point",
  ends: [[37.809995, -122.477406], [37.8109, -122.47752]] as [LatLon, LatLon],
  springM: 22,
  crownM: 52,
  deckM: [64.5, 66.3] as [number, number],
  ribSpacingM: 27.4,
  ribDepthM: 2.4,
  postEveryM: 9.8,
  trussDepthM: 7.62,
  memberWidthM: 0.6,
  colour: GOLDEN_GATE.colour,
  sources: ["© OpenStreetMap contributors (the pylons the arch stands between; ODbL 1.0)", "USGS 3D Elevation Program LiDAR CA_SanFrancisco_1_B23 (the roadway's height at the suspended span's end)"],
});

/** The arch's members: two parabolic ribs, a post from each rib up to the roadway's truss at every panel, the truss's chords, and struts between the ribs. */
export function archMembers(a: DeckArch): BridgeMember[] {
  const out: BridgeMember[] = [];
  const L = bridgeAxis({ towers: a.ends }).spanM, half = a.ribSpacingM / 2;
  const rib = (s: number) => a.springM + 4 * (a.crownM - a.springM) * (s / L) * (1 - s / L);
  const deck = (s: number) => a.deckM[0] + ((a.deckM[1] - a.deckM[0]) * s) / L;
  const cuts = stations(0, L, a.postEveryM);
  cuts.forEach((s, i) => {
    const next = cuts[i + 1];
    for (const left of [half, -half]) {
      const under = deck(s) - a.trussDepthM;
      if (under - rib(s) > 0.5) out.push({ kind: "web", a: [s, left, rib(s)], b: [s, left, under], widthM: a.memberWidthM });
      if (next === undefined) continue;
      out.push({ kind: "arch", a: [s, left, rib(s)], b: [next, left, rib(next)], widthM: a.memberWidthM * 1.6, depthM: a.ribDepthM });
      out.push({ kind: "chord", a: [s, left, under], b: [next, left, deck(next) - a.trussDepthM], widthM: a.memberWidthM });
      out.push({ kind: "chord", a: [s, left, deck(s) - a.memberWidthM], b: [next, left, deck(next) - a.memberWidthM], widthM: a.memberWidthM });
      out.push({ kind: "web", a: [s, left, under], b: [next, left, deck(next) - a.memberWidthM], widthM: a.memberWidthM });
    }
    out.push({ kind: "strut", a: [s, half, rib(s)], b: [s, -half, rib(s)], widthM: a.memberWidthM });
  });
  return out;
}

// ── the list the viewer draws ─────────────────────────────────────────────────────────────────────

/** One bridge as the viewer draws it: its members and lamps in its own frame, and how a point of that frame stands on the ground. */
export interface BridgeModel {
  id: string;
  name: string;
  /** Where it is, for a tile to ask whether it could hold any of it: a point of it, and how far from that point it reaches (m). */
  near: LatLon;
  reachM: number;
  colour: Vec3;
  members: () => BridgeMember[];
  lamps: () => BridgeLamp[];
  /** Its floodlights (in its own frame, as the members are): what lights its towers at night. */
  floods: () => BridgeFlood[];
  /** A member's point as [lat, lon, height]. */
  point: (p: Vec3) => Vec3;
  replaces: string[];
  sources: string[];
}

const ofSuspension = (b: SuspensionBridge): BridgeModel => ({
  id: b.id, name: b.name, near: b.towers[0], reachM: bridgeAxis(b).spanM + b.sideSpanM[1] + 200, colour: b.colour,
  members: () => suspensionMembers(b), lamps: () => suspensionLamps(b), floods: () => suspensionFloods(b),
  point: (p) => bridgePoint(b, p), replaces: b.replaces ?? [], sources: b.sources,
});

/** A row of lamps over each side of a roadway of `halfM` half-width, from station `from` to `to`. */
function roadwayLamps(rule: BridgeLightRule | undefined, from: number, to: number, halfM: number, deck: (s: number) => number): BridgeLamp[] {
  const r = rule?.roadway;
  if (!r) return [];
  return stations(from, to, r.everyM).flatMap((s) => [halfM, -halfM].map((left): BridgeLamp => ({ at: [s, left, deck(s) + r.heightM], cd: r.cd, cctK: r.cctK, overM: r.heightM })));
}

const ofSelfAnchored = (b: SelfAnchoredBridge): BridgeModel => {
  const f = frameOf(b.tower, b.axisTo);
  return {
    id: b.id, name: b.name, near: b.tower, reachM: Math.max(b.mainSpanM, b.backSpanM) + 200, colour: b.colour,
    members: () => selfAnchoredMembers(b),
    lamps: () => roadwayLamps(b.lights, -b.backSpanM, b.mainSpanM, b.deckGapM / 2 + b.deckWidthM / 2, () => b.deckM),
    floods: () => towerFloods(b.lights?.floods, [0], b.deckGapM / 2, () => b.deckM), point: (p) => bridgePoint(f, p), replaces: b.replaces ?? [], sources: b.sources,
  };
};

/** A cable-stayed bridge as a model the viewer draws. */
export const ofCableStayed = (b: CableStayedBridge): BridgeModel => {
  const f = cableStayedFrame(b);
  return {
    id: b.id, name: b.name, near: b.towers[0]!, reachM: f.spanM + b.sideSpanM + 200, colour: b.colour,
    members: () => cableStayedMembers(b),
    lamps: () => roadwayLamps(b.lights, -b.sideSpanM, f.spanM + b.sideSpanM, b.deckWidthM / 2 - 1, (s) => cableStayedDeck(b, s)),
    floods: () => towerFloods(b.lights?.floods, [0, f.spanM].slice(0, b.towers.length), (b.tower?.acrossM ?? b.deckWidthM) / 2, (s) => cableStayedDeck(b, s)), point: (p) => bridgePoint(f, p), replaces: b.replaces ?? [], sources: b.sources,
  };
};

const ofArch = (a: DeckArch): BridgeModel => ({
  id: a.id, name: a.name, near: a.ends[0], reachM: bridgeAxis({ towers: a.ends }).spanM + 100, colour: a.colour,
  members: () => archMembers(a), lamps: () => [], floods: () => [], point: (p) => bridgePoint({ towers: a.ends }, p), replaces: [], sources: a.sources,
});

/**
 * The cable-stayed bridges drawn. None yet: a row needs its towers' places from a source that was read, and no
 * cable-stayed bridge stands in a region whose map this repository publishes (docs/next/matrix-photoreal.md § bridges).
 */
export const CABLE_STAYED_BRIDGES: readonly CableStayedBridge[] = Object.freeze([]);

/** Every bridge drawn from its dimensions. A bridge not listed is drawn as OSM and the LiDAR give it. */
export const BRIDGE_MODELS: readonly BridgeModel[] = Object.freeze([
  ofSuspension(GOLDEN_GATE),
  ofArch(FORT_POINT_ARCH),
  ofSuspension(BAY_BRIDGE_WEST_A),
  ofSuspension(BAY_BRIDGE_WEST_B),
  ofSelfAnchored(BAY_BRIDGE_SAS),
  ...CABLE_STAYED_BRIDGES.map(ofCableStayed),
]);
