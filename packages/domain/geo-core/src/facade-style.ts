// A BUILDING'S FAÇADE FROM ITS DATA — what the photoreal viewer draws on a wall that no photo saw
// (docs/worlds-and-runs.md § a building's façade in the viewer). Every wall has storeys and windows; what they look like
// comes from the building's tags where it has them, and from a rule by its use, height and age where it does not:
//
//   - `building:material` sets the kind (glass: a curtain wall; brick, concrete, stone, plaster, wood, metal: windows
//     punched in a wall of that material) and the wall's albedo; `building:colour` sets the albedo over it. Both are
//     OBSERVED.
//   - `building:levels` (or a dataset's storeys) sets the storey height: the wall's height over its storeys (DERIVED).
//     Else a storey is 3 m in a home and 3.8 m at work (SYNTHETIC).
//   - Without a material, a workplace 40 m or taller is taken for a curtain wall, any other building for windows
//     punched in a plain wall; a garage, a shed or a tank has none (SYNTHETIC, by `use`: the night's own classes,
//     ./night-lights.ts `windowClass`). The share of glass is the night's (`WINDOW_RULES`), so a wall seen from far has
//     the same mean by day and by night.
//   - Without a colour or a material, the wall's finish is one of the façade families of Hong Kong's towers (`FAMILIES`:
//     curtain-wall glass in four tints, mosaic tile in five, exposed or stained concrete, pastel paint, a plain render),
//     chosen by a hash of the building's id with weights by its use, its height and its age (`startYear`), so one
//     building always looks the same and its neighbours differ (SYNTHETIC; the rule names the family and why).
//   - A low home (under 30 m, not a workplace) takes the finishes of where it stands (`facadeRegion`, from its outline):
//     painted siding, wood shingles and stucco in North America; sun-darkened timber and white plaster in the Alps;
//     plaster, warm stucco and brick in the rest of Europe; siding, dark boards and plaster in Japan (`REGION_LOW`,
//     SYNTHETIC, by eye). Elsewhere, and for every tower and workplace, the families above.
//   - A low home whose roof no tag and no survey gives is not a flat box where homes have pitched roofs: `defaultRoof`
//     gives it a gable or a hip of the region's usual pitch (SYNTHETIC; the part's `roofRule` says so).
//
// Nothing here contradicts a tag: a building tagged brick is drawn brick, whatever its height, and a tagged colour or
// material is never tinted, banded or toned. The albedos are linear (0–1), from published broadband reflectances where
// a material names one (each value's comment); the families' tints are set by eye, and say so. The weights of a
// building of no stated age are the counts of a survey of 208 buildings in photographs (`SURVEY`); the rest by eye.

import { STRUCTURE_USES, minimumRectangle, pointInRing, type BuildingPart, type RoofShape, type Vec2 } from "./buildings.js";
import { WINDOW_RULES, windowClass } from "./night-lights.js";
import type { ProvenanceKind } from "./ground-sources.js";

export type FacadeKind = "curtain" | "punched" | "blank";

/** The made-up finishes of a wall of no stated colour or material (`FAMILIES`). */
export type FacadeFamily =
  | "curtain-blue-green"
  | "curtain-grey"
  | "curtain-bronze"
  | "curtain-silver"
  | "curtain-dark"
  | "tile-white"
  | "tile-cream"
  | "tile-beige"
  | "tile-pink"
  | "tile-grey"
  | "concrete-grey"
  | "concrete-stained"
  | "paint-pastel"
  | "render"
  | "siding-painted"
  | "shingle-wood"
  | "stucco-warm"
  | "chalet-timber"
  | "plaster-white"
  | "brick-red";

/** What a wall is drawn with: its windows' grid and the albedos of its wall and its glass. */
export interface FacadeStyle {
  kind: FacadeKind;
  /** A storey's height (m): the window grid's rows. */
  storeyM: number;
  /** The width a bay aims at (m): each wall takes the whole number of bays nearest its length over this. */
  bayM: number;
  /** The share of a bay's width, and of a storey's height, that is glass (their product is the wall's share of glass). */
  glassWidth: number;
  glassHeight: number;
  /** The opaque wall's albedo (linear RGB): render, brick, a curtain wall's mullions and spandrels. */
  wall: [number, number, number];
  /**
   * What the glass shows in daylight besides the sky's reflection, which the viewer draws by Fresnel (linear RGB): a
   * punched window's room, dark; a curtain wall's coated pane, its family's tint.
   */
  glass: [number, number, number];
  /** The family the made-up part of the façade is from (the wall's finish where no tag gives it, a curtain wall's glass); null where its tags give all of it. */
  family: FacadeFamily | null;
  /** Darker vertical bands, one bay wide every `everyBays` bays, the wall's albedo times `factor`: a tiled tower's strips. */
  band: { everyBays: number; factor: number } | null;
  /** A light well: a slot `width` of each wide face at its middle, the wall's albedo times `factor` (`LIGHT_WELL`). */
  well: { width: number; factor: number } | null;
  /** How a wall of no tag has weathered and what hangs on it (`FacadeWear`); all 0 on a tagged wall. */
  wear: FacadeWear;
  /**
   * A podium: the wall's lowest `topM` (m above its foot) is the base of shops and car parks a tower stands on, in a
   * family of its own (`PODIUM`); null on a tagged wall, a part that does not stand on the ground, and any but a tower.
   */
  podium: { topM: number; wall: [number, number, number]; family: FacadeFamily } | null;
  /** The shopfronts of a podium's ground storeys (`shopfront`); null on a part with none. */
  shopfront: Shopfront | null;
  provenance: { wall: ProvenanceKind; storeys: ProvenanceKind; windows: ProvenanceKind; glass: ProvenanceKind; rule: string };
}

/**
 * What a wall seen from 1.5 to 4 km shows of its detail, where a storey is under a pixel or two: each 0 to 1, drawn by
 * the viewer's façade shader (3d-design ui/facadeMaterial.ts) as tone, not geometry. All SYNTHETIC: set by eye from
 * photographs of Victoria Harbour's towers, and only on a wall no tag describes.
 *
 *   - `streaks`: the dark streaks rain leaves under sills and ledges, and the grime at a wall's foot. Concrete and paint
 *     streak most, tile less, glass hardly; more with age, and more on a tall tower, whose face takes more driven rain
 *     (the mechanism: Mostafavi and Leatherbarrow, "On Weathering", MIT Press 1993; the amounts by eye).
 *   - `storeyTone`: the spread of tone from storey to storey and between groups of storeys (blinds, curtains, a refuge
 *     floor, re-tiled floors), as a fraction of the wall's albedo.
 *   - `balcony`: the share of each storey's height that is a balcony slab's shade, with air-conditioners in it: the
 *     horizontal banding of a tower of homes. The slab's underside faces down, so the sun's height sets its shade.
 *   - `panel`: a curtain wall's panes, each a little out of plane and of tint, so the sky's reflection breaks up pane
 *     by pane (a pane's bow, the "oil canning" of tempered glass).
 */
export interface FacadeWear {
  streaks: number;
  storeyTone: number;
  balcony: number;
  panel: number;
}
export const NO_WEAR: FacadeWear = Object.freeze({ streaks: 0, storeyTone: 0, balcony: 0, panel: 0 });
/** How much each family streaks (by eye: concrete and paint most, glass least). */
const STREAKS: Readonly<Record<FacadeFamily, number>> = Object.freeze({
  "curtain-blue-green": 0.05, "curtain-grey": 0.05, "curtain-bronze": 0.05, "curtain-silver": 0.05, "curtain-dark": 0.05,
  "tile-white": 0.35, "tile-cream": 0.35, "tile-beige": 0.3, "tile-pink": 0.35, "tile-grey": 0.3,
  "concrete-grey": 0.6, "concrete-stained": 0.85, "paint-pastel": 0.55, render: 0.5,
  "siding-painted": 0.25, "shingle-wood": 0.3, "stucco-warm": 0.4, "chalet-timber": 0.2, "plaster-white": 0.4, "brick-red": 0.25,
});
/** Streaks by age: an old wall has had decades of rain (by eye). */
const STREAKS_BY_AGE = { old: 1.3, mid: 1, new: 0.55, unknown: 0.9 } as const;
/**
 * A tower of homes' light well (by eye, from photographs of the harbour): seven in ten untagged towers of homes have a
 * slot in shade at the middle of each wide face, 10 to 18 % of the face's width, at 0.4 to 0.55 of the wall's albedo
 * (a re-entrant well open to the sky only above). As wide as the face's share, not a bay: one bay of 2.6 m is under a
 * pixel at 2 to 4 km, and a well a bay wide did not show in a ride's frame (2026-11-08, r3). The viewer draws it on a
 * face 15 m or wider (`WELL_FROM_M`).
 */
export const LIGHT_WELL = { share: 0.7, width: [0.1, 0.18], factor: [0.4, 0.55] } as const;
export const WELL_FROM_M = 15;
/**
 * A tower's podium (SYNTHETIC). Its share on a curtain wall is the survey's (`SURVEY`: 21 of the 27 it could judge);
 * on a punched tower it is by eye, 0.65 (the survey saw a podium under 4 of 126 towers, most of them from the Peak,
 * where a tower's foot is hidden, so it does not count them); the storeys by eye. Many of Hong Kong's towers of
 * 30 m or more stand on a base of shops, a market or a car park a few storeys high, clad apart from the tower and darker
 * from far (shopfronts, signs, the shade under a canopy). Where OSM maps the podium as its own part, the tower's part
 * starts above the ground (`minHeightM`) and has none. A podium's storey is 4.5 m (shop and car-park storeys of 4 to
 * 5 m, by eye); its walls are 3 to 6 of them, at most a third of the wall.
 */
export const PODIUM = { share: { punched: 0.65, curtain: 21 / 27 }, storeys: [3, 6], storeyM: 4.5, maxShare: 1 / 3, fromM: 1 } as const;
const PODIUM_WEIGHTS: ReadonlyArray<readonly [FacadeFamily, number]> = [["concrete-stained", 0.3], ["tile-grey", 0.25], ["concrete-grey", 0.2], ["render", 0.15], ["curtain-grey", 0.1]];
/**
 * A podium's wall is its family's tint darkened by what it carries over its shopfronts (`shopfront`, drawn on its
 * ground storeys): car parks' openings, signs and their shade (SYNTHETIC, by eye).
 */
const PODIUM_DARK = 0.75;
/**
 * A podium's ground storeys as shopfronts: in each shop storey, from its floor, glass between mullions, a darker soffit
 * (the shade under a canopy or the next floor's slab), then a sign band, one sign a shop. The viewer's façade shader
 * draws it (3d-design ui/facadeMaterial.ts `facadeShop`); every value is in metres over the wall's foot.
 */
export interface Shopfront {
  /** The band's top over the wall's foot (m): its storeys × their height. */
  topM: number;
  storeyM: number;
  storeys: number;
  /** A shop's frontage (m): each takes its own sign. */
  unitM: number;
  /** The mullions' spacing in the glass (m). */
  mullionM: number;
  provenance: { shop: ProvenanceKind; storeys: ProvenanceKind; rule: string };
}

/**
 * The shopfront's proportions (all SYNTHETIC, set by eye from street photographs of Hong Kong's podiums): glass up to
 * 0.62 of a shop storey, the soffit to 0.74, the sign band above; a shop's frontage 4 to 8 m (a tenement's lot is
 * about 4.5 m wide, reported); mullions every 1.2 to 1.8 m; the ground storey, and the one above it where the podium
 * has `upperFrom` storeys or more (the street shops of G/F and 1/F). What a lit shop shows through its glass by day is
 * brighter than a dark room (`glass`, linear, by eye).
 */
export const SHOPFRONT = { glassTop: 0.62, soffitTop: 0.74, soffitK: 0.35, unitM: [4, 8], mullionM: [1.2, 1.8], upperFrom: 3, glass: [0.1, 0.095, 0.085] } as const;

/**
 * The sign bands' colours. No count of Hong Kong's sign colours is published; the hues and their weights are the
 * colours a catalogue of 13 traditional Hong Kong shop signs names for 11 of them (University of Hong Kong CCCH9051
 * Group 23, "Illuminated Shop Signs", learning.hku.hk/ccch9051/group-23/collections/show/1, read 2026-11-08: red 8,
 * green 5, yellow 4, white 4, blue 3, purple 2; reported). The albedos (linear) are SYNTHETIC, set by eye as painted and
 * acrylic panels, the white held under white tile's 0.75 (`FAMILIES`). `share`: the shops with a sign band (by eye).
 */
export const SIGNS = {
  source: "University of Hong Kong CCCH9051 Group 23, Illuminated Shop Signs (13 signs, colours named for 11)",
  colours: [
    ["red", 8, [0.4, 0.03, 0.02]],
    ["green", 5, [0.03, 0.2, 0.07]],
    ["yellow", 4, [0.62, 0.42, 0.03]],
    ["white", 4, [0.65, 0.65, 0.62]],
    ["blue", 3, [0.03, 0.08, 0.33]],
    ["purple", 2, [0.15, 0.04, 0.25]],
  ],
  share: 0.8,
} as const satisfies { source: string; colours: ReadonlyArray<readonly [string, number, readonly [number, number, number]]>; share: number };

/** A tower part this high or higher over its ground (m) stands on a podium where a part under it meets its base. */
export const TOWER_BASE_FROM_M = 3;
/** A part under a tower is its podium where its top is within this of the tower's base (m): one storey. */
export const PODIUM_MEET_M = 3;

/** The tower that stands on a part: its id, where it starts, and its min level where it has one. */
export interface TowerOnPodium {
  id: string;
  minHeightM: number;
  minLevel?: number;
}

const centreOf = (r: Array<[number, number]>): [number, number] => [r.reduce((a, p) => a + p[0], 0) / r.length, r.reduce((a, p) => a + p[1], 0) / r.length];

/**
 * The podiums under towers, by the podium's id: a part P is a podium where a tower part T (starting `TOWER_BASE_FROM_M`
 * or more over its ground) has its centre in P's outline, P stands on the ground, P's top is within `PODIUM_MEET_M` of
 * T's base, and both are of one building (`stack`) where both say. Derived: from where the parts' tags put them.
 */
export function towersOnPodiums(parts: ReadonlyArray<Pick<BuildingPart, "id" | "outline" | "minHeightM" | "wallHeightM" | "roofHeightM" | "minLevel" | "stack">>): Map<string, TowerOnPodium> {
  const out = new Map<string, TowerOnPodium>();
  const towers = parts.filter((t) => t.minHeightM >= TOWER_BASE_FROM_M);
  if (!towers.length) return out;
  const boxOf = (r: Array<[number, number]>) => r.reduce((b, [la, lo]) => [Math.min(b[0]!, la), Math.min(b[1]!, lo), Math.max(b[2]!, la), Math.max(b[3]!, lo)], [Infinity, Infinity, -Infinity, -Infinity]);
  for (const t of towers) {
    const c = centreOf(t.outline);
    let best: { id: string; d: number } | null = null;
    for (const p of parts) {
      if (p === t || p.minHeightM >= PODIUM.fromM) continue;
      const d = Math.abs(p.wallHeightM + p.roofHeightM - t.minHeightM);
      if (d > PODIUM_MEET_M || (best && d >= best.d)) continue;
      if (t.stack && p.stack !== t.stack && p.id !== t.stack) continue;
      const b = boxOf(p.outline);
      if (c[0] < b[0]! || c[0] > b[2]! || c[1] < b[1]! || c[1] > b[3]! || !pointInRing(c, p.outline)) continue;
      best = { id: p.id, d };
    }
    if (best && !out.has(best.id)) out.set(best.id, { id: t.id, minHeightM: t.minHeightM, ...(t.minLevel ? { minLevel: t.minLevel } : {}) });
  }
  return out;
}

/**
 * The shopfront of a part's ground storeys, or null. A podium has one: a part tagged `shop` (OBSERVED that it holds a
 * shop), a part a tower stands on (`towersOnPodiums`, DERIVED), or the podium `facadeStyle` makes up at a tower's foot
 * (SYNTHETIC). Its storeys are the part's `building:levels` (or the tower's min level) over its height, held to the
 * storey range, else 4.5 m (`PODIUM.storeyM`, synthetic); the shops are in the lowest one or two (`SHOPFRONT`). None on
 * a part of no windows that no `shop` tag names, or under 3 m.
 */
function shopfrontOf(
  p: Pick<BuildingPart, "id" | "levels" | "shop">,
  cls: ReturnType<typeof windowClass>,
  tall: number,
  podium: FacadeStyle["podium"],
  tower: TowerOnPodium | undefined,
): Shopfront | null {
  if (tall < 3 || (cls === "none" && !p.shop)) return null;
  let shop: ProvenanceKind;
  let why: string;
  let counted: number | null;
  let over = tall;
  if (tower) (shop = p.shop ? "observed" : "derived"), (counted = p.levels ?? tower.minLevel ?? null), (why = `${tower.id} stands on it from ${tower.minHeightM} m${p.shop ? `; shop=${p.shop}` : ""}`);
  else if (p.shop) (shop = "observed"), (counted = p.levels ?? null), (why = `shop=${p.shop}`);
  else if (podium) (shop = "synthetic"), (counted = null), (over = podium.topM), (why = "the made-up podium at a tower's foot");
  else return null;
  const storeyM = counted ? Math.min(STOREY_RANGE[1], Math.max(STOREY_RANGE[0], over / counted)) : Math.min(PODIUM.storeyM, over);
  const podiumStoreys = counted ?? Math.max(1, Math.round(over / storeyM));
  const storeys = Math.min(podiumStoreys, podiumStoreys >= SHOPFRONT.upperFrom ? 2 : 1);
  const [u0, u1] = SHOPFRONT.unitM;
  const [m0, m1] = SHOPFRONT.mullionM;
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const unitM = r1(u0 + (u1 - u0) * idUnit(p.id, 18));
  const mullionM = r1(m0 + (m1 - m0) * idUnit(p.id, 19));
  const storeysKind: ProvenanceKind = counted ? "derived" : "synthetic";
  const storeyWhy = counted ? `${counted} storeys over ${r1(over)} m` : `a storey of ${r1(storeyM)} m (by eye)`;
  return {
    topM: r1(Math.min(tall, storeys * storeyM)),
    storeyM: Math.round(storeyM * 100) / 100,
    storeys,
    unitM,
    mullionM,
    provenance: {
      shop,
      storeys: storeysKind,
      rule: `a podium (${why}): shopfronts over its lowest ${storeys} of ${podiumStoreys} storeys (${storeyWhy}), shops ${unitM} m wide, mullions every ${mullionM} m, sign colours of ${SIGNS.source} (all by eye)`,
    },
  };
}

/** A storey of a tower of homes: its balcony slab's shade and its air-conditioners, as a share of the storey (by eye). */
export const BALCONY_SHARE = { tower: 0.28, low: 0.16 } as const;

/** A workplace this tall or taller, of no stated material, is drawn as a curtain wall. */
export const CURTAIN_FROM_M = 40;
/** A storey's height where no source counts the storeys (m). */
export const STOREY_M = { home: 3, work: 3.8 } as const;
/** The range a storey's height derived from levels is held to (m): a part whose levels and height disagree is not drawn with 9 m storeys. */
const STOREY_RANGE: [number, number] = [2.6, 6];

/**
 * Wall albedos (linear, broadband) by `building:material`. Concrete 0.35 and brick 0.3 are the middle of the ranges in
 * the ASHRAE Handbook — Fundamentals (2017) ch. 14 table of solar reflectances and in Taha, Sailor and Akbari (1992,
 * LBL-31721); a light render 0.6; glass's mullions an aluminium frame, 0.45. Colour is not in those tables: a brick is
 * red, the rest are near grey.
 */
const MATERIAL: Readonly<Record<string, [number, number, number]>> = Object.freeze({
  concrete: [0.36, 0.35, 0.33],
  brick: [0.36, 0.17, 0.11],
  stone: [0.42, 0.38, 0.32],
  plaster: [0.6, 0.57, 0.52],
  stucco: [0.6, 0.57, 0.52],
  wood: [0.35, 0.24, 0.15],
  metal: [0.45, 0.46, 0.47],
  steel: [0.45, 0.46, 0.47],
  glass: [0.45, 0.46, 0.47],
  mirror: [0.45, 0.46, 0.47],
  tiles: [0.4, 0.39, 0.36],
  timber_framing: [0.5, 0.45, 0.38],
});
/** What a window shows of a room in daylight: a room's mean reflectance (~0.4) through glass (0.8) seen against the sky's light on the wall (synthetic, set by the photograph's window bands). */
export const GLASS_INTERIOR: [number, number, number] = [0.045, 0.05, 0.055];
/** The share of a tagged colour a curtain wall's glass shows (by eye, within a coated pane's 10–35 %: `FAMILIES`). */
export const GLASS_OF_COLOUR = 0.2;

/** One family of finishes: its tints (the building's hash chooses one), a curtain wall's glass, its bands. */
interface Family {
  tints: ReadonlyArray<[number, number, number]>;
  /** A curtain wall's glass tint (linear): only the curtain families have one. */
  glass?: [number, number, number];
  /** The share of the family's buildings with darker bands, their spacing in bays and their factor's range. */
  band?: { share: number; everyBays: [number, number]; factor: [number, number] };
  what: string;
}

/**
 * The façade families of Hong Kong's towers, for a wall no tag describes. The tints are set by eye from photographs of
 * Victoria Harbour's waterfront, held to the broadband ranges published for each material:
 *
 *   - Glazed ceramic and mosaic tile: white tile 0.6–0.75 solar reflectance, coloured tile lower (LBNL Heat Island
 *     Group's Cool Roofing Materials Database; Levinson et al. 2007, Solar Energy Materials & Solar Cells 91). A wall
 *     tiled white decades ago is drawn at 0.56–0.6, weathered. The darker bands are the strips of darker tile and the
 *     shade of recessed bays that a tiled tower's face shows from far (by eye).
 *   - Concrete: 0.35 (the ASHRAE table above); soiling and weathering take 0.05–0.2 off concrete (Levinson and Akbari
 *     2002, Cement and Concrete Research 32), so stained concrete is 0.22.
 *   - Paint: light pastels 0.45–0.6 (ASHRAE Fundamentals 2017 ch. 14, light-coloured paints); the public estates'
 *     yellows, greens, blues and salmons by eye.
 *   - Curtain-wall glass: a coated pane's outside visible reflectance is 10–35 % in the glass makers' tables
 *     (Pilkington Suncool and Guardian SunGuard data sheets), coloured by its coating. The viewer draws an uncoated
 *     pane's 4 % by Fresnel, so `glass` is the rest as a diffuse tint, set by eye. The wall of a curtain wall is its
 *     mullions and spandrels: aluminium (0.45), or a spandrel panel of the glass's colour.
 */
export const FAMILIES: Readonly<Record<FacadeFamily, Family>> = Object.freeze({
  "curtain-blue-green": { tints: [[0.2, 0.27, 0.28], [0.18, 0.24, 0.28]], glass: [0.05, 0.1, 0.1], what: "blue-green coated glass" },
  "curtain-grey": { tints: [[0.3, 0.31, 0.32], [0.22, 0.23, 0.24]], glass: [0.06, 0.065, 0.07], what: "grey tinted glass" },
  "curtain-bronze": { tints: [[0.28, 0.22, 0.16], [0.24, 0.19, 0.14]], glass: [0.09, 0.065, 0.045], what: "bronze tinted glass" },
  "curtain-silver": { tints: [[0.45, 0.46, 0.47]], glass: [0.15, 0.16, 0.17], what: "silver reflective glass" },
  // Near-black glass and dark spandrels (the survey's "curtain-dark": The Center, Cheung Kong Center, AIA Central); a
  // dark coated pane reflects about 8 % (the glass makers' tables above): 4 % by Fresnel and 0.04 here; its spandrels
  // and mullions dark grey (by eye).
  "curtain-dark": { tints: [[0.1, 0.105, 0.11], [0.11, 0.11, 0.115]], glass: [0.035, 0.037, 0.04], what: "near-black glass" },
  "tile-white": { tints: [[0.6, 0.6, 0.56], [0.56, 0.56, 0.54]], band: { share: 0.5, everyBays: [3, 6], factor: [0.6, 0.8] }, what: "white mosaic tile" },
  "tile-cream": { tints: [[0.58, 0.5, 0.36], [0.55, 0.49, 0.38]], band: { share: 0.5, everyBays: [3, 6], factor: [0.6, 0.8] }, what: "cream tile" },
  "tile-beige": { tints: [[0.48, 0.4, 0.29], [0.44, 0.38, 0.3]], band: { share: 0.5, everyBays: [3, 6], factor: [0.6, 0.8] }, what: "beige tile" },
  "tile-pink": { tints: [[0.56, 0.4, 0.36], [0.52, 0.42, 0.4]], band: { share: 0.5, everyBays: [3, 6], factor: [0.65, 0.85] }, what: "pale pink tile" },
  "tile-grey": { tints: [[0.42, 0.42, 0.41], [0.36, 0.37, 0.37]], band: { share: 0.5, everyBays: [3, 6], factor: [0.6, 0.8] }, what: "light grey tile" },
  "concrete-grey": { tints: [[0.34, 0.33, 0.31], [0.31, 0.31, 0.3]], what: "exposed concrete" },
  "concrete-stained": { tints: [[0.22, 0.21, 0.19], [0.25, 0.23, 0.2]], what: "stained concrete" },
  "paint-pastel": {
    tints: [[0.6, 0.52, 0.3], [0.42, 0.52, 0.4], [0.4, 0.48, 0.56], [0.58, 0.4, 0.32], [0.6, 0.6, 0.56]],
    band: { share: 0.4, everyBays: [4, 8], factor: [0.7, 0.85] },
    what: "painted concrete in a pastel",
  },
  // A mid grey-beige: the middle of the material table above.
  render: { tints: [[0.38, 0.36, 0.33]], what: "a grey-beige render" },
  // The low homes' finishes by region (`REGION_LOW`), tints by eye within each material's published range: painted
  // wood 0.25–0.7 by colour (ASHRAE Fundamentals 2017 ch. 14, paints); unpainted weathered wood 0.15–0.3 (the same
  // table's wood, darkened or silvered by weather); stucco and plaster as `MATERIAL`; brick as `MATERIAL`.
  "siding-painted": {
    tints: [[0.62, 0.62, 0.58], [0.55, 0.5, 0.4], [0.33, 0.34, 0.34], [0.3, 0.34, 0.27], [0.25, 0.3, 0.36], [0.36, 0.31, 0.25], [0.3, 0.13, 0.1]],
    what: "painted board siding (white, cream, grey, sage, slate blue, taupe or barn red)",
  },
  "shingle-wood": { tints: [[0.2, 0.14, 0.1], [0.3, 0.28, 0.25], [0.17, 0.12, 0.1], [0.24, 0.2, 0.16]], what: "wood shingles or board, stained brown or weathered grey" },
  "stucco-warm": { tints: [[0.56, 0.48, 0.36], [0.5, 0.42, 0.32], [0.6, 0.56, 0.48]], what: "a warm stucco" },
  "chalet-timber": { tints: [[0.15, 0.11, 0.1], [0.19, 0.13, 0.1], [0.22, 0.15, 0.1]], what: "sun-darkened larch or cedar boards" },
  "plaster-white": { tints: [[0.65, 0.64, 0.6], [0.6, 0.58, 0.52]], what: "white lime plaster" },
  "brick-red": { tints: [[0.36, 0.17, 0.11], [0.3, 0.16, 0.11], [0.4, 0.24, 0.16]], what: "red or brown brick" },
});

/** Where a building stands, for the finishes and roofs of its low homes: a box of latitude and longitude each (SYNTHETIC). */
export type FacadeRegion = "north-america" | "alps" | "europe" | "japan" | "elsewhere";

/** The region of a point: the Alps before the rest of Europe; the boxes are coarse and say so. */
export function facadeRegion(latDeg: number, lonDeg: number): FacadeRegion {
  const within = (s: number, n: number, w: number, e: number) => latDeg >= s && latDeg <= n && lonDeg >= w && lonDeg <= e;
  if (within(43.5, 48.5, 5, 16.5)) return "alps";
  if (within(35, 72, -11, 40)) return "europe";
  if (within(24, 46, 123, 146)) return "japan";
  if (within(24, 72, -170, -52)) return "north-america";
  return "elsewhere";
}

/**
 * A low home's finish by region, where no tag gives it (SYNTHETIC, by eye from each region's building practice; no
 * count stands behind a weight). "elsewhere" has no row: its low homes keep `WEIGHTS.low`.
 */
export const REGION_LOW: Readonly<Record<Exclude<FacadeRegion, "elsewhere">, Weights>> = Object.freeze({
  "north-america": [["siding-painted", 0.45], ["shingle-wood", 0.25], ["stucco-warm", 0.22], ["brick-red", 0.08]],
  alps: [["chalet-timber", 0.5], ["plaster-white", 0.4], ["render", 0.1]],
  europe: [["plaster-white", 0.4], ["stucco-warm", 0.3], ["brick-red", 0.2], ["render", 0.1]],
  japan: [["siding-painted", 0.45], ["plaster-white", 0.2], ["chalet-timber", 0.2], ["render", 0.15]],
});

/**
 * The roof a low home takes where no tag and no survey gives one, by region (SYNTHETIC, by eye): the share that are
 * gabled (the rest hipped) and the pitch (rise over run). North America's 5 in 12; the Alps' broad low chalet roofs;
 * Europe's steeper tiles; Japan's 5-sun (5 in 10). "elsewhere" has no row: its roofs stay flat.
 */
export const REGION_ROOF: Readonly<Record<Exclude<FacadeRegion, "elsewhere">, { gabled: number; pitch: number }>> = Object.freeze({
  "north-america": { gabled: 0.65, pitch: 5 / 12 },
  alps: { gabled: 1, pitch: 0.45 },
  europe: { gabled: 0.8, pitch: 0.7 },
  japan: { gabled: 0.5, pitch: 0.5 },
});
/** A home's roof is made up only under this height to the eaves (m) and this width (its short side, m): past them it is a block, whose roof is flat. */
export const DEFAULT_ROOF = { maxWallM: 11, maxWidthM: 18 } as const;

/** The region of a part: where its outline's first corner is; "elsewhere" for one with no outline. */
const regionOf = (p: { outline?: ReadonlyArray<readonly [number, number]> }): FacadeRegion => (p.outline?.[0] ? facadeRegion(p.outline[0][0], p.outline[0][1]) : "elsewhere");

/**
 * A part with the roof its region's homes have, where its roof is flat by default alone (no `roof:shape`, no fit) and
 * it is a low home: gabled or hipped by the id's hash, the rise the region's pitch over half its short side, on top of
 * its walls. Any other part is returned as it is. The roof stays SYNTHETIC and its rule says what made it.
 */
export function defaultRoof<P extends Pick<BuildingPart, "id" | "outline" | "use" | "minHeightM" | "wallHeightM" | "roofHeightM" | "roofShape" | "roofShapeTagged" | "roofDirectionDeg" | "roofAcross" | "provenance"> & Pick<Partial<BuildingPart>, "roofFaces" | "deck" | "bridgeSupport">>(p: P): P {
  const region = regionOf(p);
  if (region === "elsewhere" || p.provenance.roof !== "synthetic" || p.roofShapeTagged || p.roofShape !== "flat" || p.roofFaces || p.deck || p.bridgeSupport) return p;
  const cls = windowClass(p.use);
  if (cls === "work" || cls === "none" || p.minHeightM > 0 || p.wallHeightM > DEFAULT_ROOF.maxWallM) return p;
  const lat0 = p.outline[0]![0], lon0 = p.outline[0]![1], k = Math.cos((lat0 * Math.PI) / 180) * 111_320;
  const fp: Vec2[] = p.outline.map(([la, lo]) => [(lo - lon0) * k, (la - lat0) * 110_540]);
  const width = 2 * minimumRectangle(fp).halfWidth;
  if (width < 2 || width > DEFAULT_ROOF.maxWidthM) return p;
  const rule = REGION_ROOF[region];
  const roofShape: RoofShape = idUnit(p.id, 20) < rule.gabled ? "gabled" : "hipped";
  const roofHeightM = Math.round(rule.pitch * (width / 2) * 100) / 100;
  return {
    ...p,
    roofShape,
    roofHeightM,
    provenance: { ...p.provenance, roofRule: `no roof:shape and no fit: a ${roofShape} roof of pitch ${rule.pitch.toFixed(2)} over ${width.toFixed(1)} m, a home's in ${region} (by eye)` },
  };
}

/** Ages by the year built: before 1975 (the tenements and the first estates), 1975–1999, 2000 on. */
type Age = "old" | "mid" | "new" | "unknown";
const ageOf = (year: number | undefined): Age => (!year ? "unknown" : year < 1975 ? "old" : year < 2000 ? "mid" : "new");
/** A home, or a building of no stated use, this tall or taller is a tower: tile more than paint. */
export const TOWER_FROM_M = 30;

type Weights = ReadonlyArray<readonly [FacadeFamily, number]>;
const LOW: Weights = [["paint-pastel", 0.3], ["render", 0.25], ["tile-white", 0.15], ["tile-cream", 0.1], ["concrete-grey", 0.1], ["concrete-stained", 0.1]];
/**
 * The survey (`SURVEY`): 208 buildings of Victoria Harbour counted by family from 7 openly licensed photographs. A row
 * from it is the survey's counts of that class, and `pick` takes a count as its weight. Left out: 2 workplaces clad in
 * stone and 2 towers of a tile no family has (brown, blue), one each.
 */
export const SURVEY = {
  file: "fixtures/hk-facade-survey-2026-11-08.csv",
  curtain: [["curtain-blue-green", 21], ["curtain-dark", 11], ["curtain-grey", 10], ["curtain-silver", 4]],
  tower: [["tile-white", 31], ["paint-pastel", 27], ["tile-beige", 24], ["tile-grey", 17], ["tile-pink", 16], ["tile-cream", 12], ["render", 1]],
  work: [["tile-white", 10], ["tile-beige", 7], ["tile-grey", 3], ["tile-cream", 3], ["tile-pink", 1]],
  /** Of the towers of homes and the curtain walls the survey names as homes, the curtain walls: 10 of 140. */
  glassHomes: { homes: 10, of: 140 },
} as const satisfies Record<string, unknown>;
const WORK: Weights = SURVEY.work;
/**
 * Each family's weight by kind, use, height and age. A row of no stated age, and a workplace's since 1975, are the
 * survey's counts (`SURVEY`; most of Hong Kong's buildings carry no `start_date`). The rows by age are set by eye from
 * the waterfront's photographs: a curtain wall's reflective silver and bronze glass in the 1980s and 1990s, blue-green
 * and grey since (the survey found no bronze in 46 curtain walls, but it does not know their ages); an old tower's paint
 * and stained concrete (the survey found no bare concrete on any tower or workplace it could judge). A low home: paint
 * and render (the survey saw 6 low buildings: too few to count). Industry: concrete and paint (none in the survey).
 */
export const WEIGHTS = Object.freeze({
  curtain: {
    old: [["curtain-bronze", 0.35], ["curtain-grey", 0.3], ["curtain-silver", 0.2], ["curtain-blue-green", 0.15]],
    mid: [["curtain-silver", 0.35], ["curtain-bronze", 0.25], ["curtain-blue-green", 0.25], ["curtain-grey", 0.15]],
    new: [["curtain-blue-green", 0.4], ["curtain-grey", 0.4], ["curtain-silver", 0.1], ["curtain-bronze", 0.1]],
    unknown: SURVEY.curtain,
  },
  tower: {
    old: [["concrete-stained", 0.3], ["paint-pastel", 0.3], ["tile-grey", 0.15], ["tile-cream", 0.15], ["tile-white", 0.1]],
    mid: [["tile-white", 0.2], ["tile-cream", 0.2], ["tile-beige", 0.15], ["tile-grey", 0.15], ["paint-pastel", 0.15], ["tile-pink", 0.1], ["concrete-stained", 0.05]],
    new: [["tile-grey", 0.3], ["tile-white", 0.2], ["tile-cream", 0.15], ["tile-beige", 0.15], ["concrete-grey", 0.15], ["paint-pastel", 0.05]],
    unknown: SURVEY.tower,
  },
  low: { old: [["concrete-stained", 0.35], ["paint-pastel", 0.35], ["render", 0.2], ["tile-white", 0.1]], mid: LOW, new: LOW, unknown: LOW },
  work: { old: [["concrete-stained", 0.35], ["render", 0.3], ["tile-grey", 0.2], ["tile-white", 0.15]], mid: WORK, new: WORK, unknown: WORK },
  industry: [["concrete-grey", 0.35], ["concrete-stained", 0.3], ["paint-pastel", 0.25], ["tile-grey", 0.1]],
  blank: [["concrete-grey", 0.4], ["render", 0.4], ["concrete-stained", 0.2]],
} satisfies Record<string, Weights | Record<Age, Weights>>);
const INDUSTRY = new Set(["industrial", "warehouse"]);

/** A number in [0, 1) from a building's id and a salt: FNV-1a, then a murmur finaliser, so each salt is its own draw. */
export function idUnit(id: string, salt: number): number {
  let h = 2166136261 ^ Math.imul(salt + 1, 0x9e3779b1);
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function pick(w: Weights, u: number): FacadeFamily {
  let t = u * w.reduce((a, [, x]) => a + x, 0);
  for (const [f, x] of w) if ((t -= x) < 0) return f;
  return w.at(-1)![0];
}

/** The family a building's made-up finish is from, and why: by its kind, use, height and age, drawn by its id. */
export function facadeFamily(id: string, kind: FacadeKind, use: string | null | undefined, tallM: number, year: number | undefined, region: FacadeRegion = "elsewhere"): { family: FacadeFamily; why: string } {
  const cls = windowClass(use);
  const age = ageOf(year);
  const built = year ? `built ${year}` : "of no stated age";
  const what = `building=${use ?? "yes"}`;
  const [w, why]: [Weights, string] =
    kind === "curtain"
      ? [WEIGHTS.curtain[age], `a curtain wall ${built}`]
      : kind === "blank"
        ? [WEIGHTS.blank, `${what}, no windows`]
        : cls === "work" && INDUSTRY.has((use ?? "").toLowerCase())
          ? [WEIGHTS.industry, `${what}: industry`]
          : cls === "work"
            ? [WEIGHTS.work[age], `${what}, a workplace ${Math.round(tallM)} m tall, ${built}`]
            : tallM >= TOWER_FROM_M
              ? [WEIGHTS.tower[age], `${what}, a tower ${Math.round(tallM)} m tall, ${built}`]
              : region !== "elsewhere"
                ? [REGION_LOW[region], `${what}, ${Math.round(tallM)} m tall (under ${TOWER_FROM_M} m), a low home's finish in ${region}`]
                : [WEIGHTS.low[age], `${what}, ${Math.round(tallM)} m tall (under ${TOWER_FROM_M} m), ${built}`];
  return { family: pick(w, idUnit(id, 0)), why };
}

/** The colours OSM's `building:colour` is commonly tagged with by name (taginfo's list), as sRGB. */
const NAMED: Readonly<Record<string, string>> = Object.freeze({
  white: "#f2f2ee", grey: "#999999", gray: "#999999", lightgrey: "#d3d3d3", lightgray: "#d3d3d3", darkgrey: "#555555", darkgray: "#555555",
  silver: "#c0c0c0", beige: "#d9c8a6", cream: "#efe4c8", ivory: "#f4f0de", brown: "#7f5a3f", tan: "#d2b48c", red: "#9b3b30",
  maroon: "#6e2a25", orange: "#d98a3a", yellow: "#dfc35e", gold: "#c9a646", green: "#5f7f55", olive: "#7a7a45", blue: "#4f6f99",
  lightblue: "#a9c4dc", navy: "#2b3a5c", black: "#262626", pink: "#e0a9a9", purple: "#6c4f80", teal: "#3f7f7f", turquoise: "#55aaa5",
});

/** An sRGB channel (0–1) as linear light. */
export const srgbToLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** A `building:colour` value (#rgb, #rrggbb or a name) as a linear albedo, or null where it cannot be read. */
export function tagColour(v: string | null | undefined): [number, number, number] | null {
  if (!v) return null;
  const t = v.trim().toLowerCase().replace(/[\s_-]/g, "");
  const hex = NAMED[t] ?? t;
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/.exec(hex);
  if (!m) return null;
  const h = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join("") : m[1]!;
  return [0, 2, 4].map((i) => srgbToLinear(parseInt(h.slice(i, i + 2), 16) / 255)) as [number, number, number];
}

/** A grey roof (linear): sRGB (0.52, 0.5, 0.47), a weathered concrete deck (SYNTHETIC, by eye). */
const ROOF_GREY = [0.52, 0.5, 0.47].map(srgbToLinear) as [number, number, number];

/** A roof's colour where its orthophoto is not its own (under a deck), linear: the tagged `roof:colour`, else a grey (synthetic). */
export function roofColour(p: Pick<BuildingPart, "roofColour">): [number, number, number] {
  return tagColour(p.roofColour) ?? ROOF_GREY;
}

/** The façade a building part is drawn with, and where each part of it came from. */
export function facadeStyle(
  p: Pick<BuildingPart, "id" | "use" | "material" | "colour" | "wallHeightM" | "minHeightM" | "levels" | "startYear"> & Pick<Partial<BuildingPart>, "shop" | "outline" | "bridgeSupport">,
  opts: { tower?: TowerOnPodium; structure?: boolean } = {},
): FacadeStyle {
  const material = (p.material ?? "").trim().toLowerCase() || null;
  // A structure has no rooms: a bridge's support, a tower's or a mast's member (`opts.structure`: geo-core `structures`),
  // and a part whose own use is one (buildings.ts `STRUCTURE_USES`). The Bay Bridge's towers stood in the bay as towers
  // of homes, 160 m of windows (2026-11-24).
  const structure = !!opts.structure || !!p.bridgeSupport || STRUCTURE_USES.has((p.use ?? "").toLowerCase());
  const cls = structure ? "none" : windowClass(p.use);
  const work = cls === "work";
  const tall = p.wallHeightM - p.minHeightM;
  const glassy = !structure && (material === "glass" || material === "mirror");
  const rules: string[] = [];
  // A tower of homes of no stated material, of no stated age or built since 2000, is glass as often as the survey found.
  const age = ageOf(p.startYear);
  const glassHome =
    !material && !work && cls !== "none" && tall >= TOWER_FROM_M && (age === "new" || age === "unknown") && idUnit(p.id, 17) < SURVEY.glassHomes.homes / SURVEY.glassHomes.of;

  let kind: FacadeKind;
  let windows: ProvenanceKind;
  if (glassy) (kind = "curtain"), (windows = "observed"), rules.push(`building:material=${material}: a curtain wall`);
  else if (cls === "none") (kind = "blank"), (windows = "synthetic"), rules.push(structure ? `a structure (${p.bridgeSupport ? `bridge:support=${p.bridgeSupport}` : opts.structure ? "a member of a tower" : `building=${p.use}`}): no windows` : `building=${p.use}: no windows`);
  else if (!material && work && tall >= CURTAIN_FROM_M) (kind = "curtain"), (windows = "synthetic"), rules.push(`no material; a ${p.use} ${Math.round(tall)} m tall: a curtain wall`);
  else if (glassHome) (kind = "curtain"), (windows = "synthetic"), rules.push(`no material; a tower of homes ${Math.round(tall)} m tall, ${p.startYear ? `built ${p.startYear}` : "of no stated age"}: a curtain wall, as ${SURVEY.glassHomes.homes} of ${SURVEY.glassHomes.of} in the survey`);
  else (kind = "punched"), (windows = "synthetic"), rules.push(`windows punched in the wall, ${work ? "a workplace's" : "a home's"} share of glass`);

  const tagged = tagColour(p.colour);
  const byMaterial = material ? MATERIAL[material] : undefined;
  // A wall's finish where no tag gives it, and a curtain wall's glass, are a family's: its tint and bands by the id's draws.
  const region = regionOf(p);
  const { family, why } = facadeFamily(p.id, kind, p.use, tall, p.startYear, region);
  const fam = FAMILIES[family];
  const made = !tagged && !byMaterial;
  let wall: [number, number, number];
  let band: FacadeStyle["band"] = null;
  let well: FacadeStyle["well"] = null;
  if (made) {
    const tint = fam.tints[Math.floor(idUnit(p.id, 1) * fam.tints.length)]!;
    // Each building a little lighter or darker than its tint (±8 %): a street of one finish weathers apart.
    const tone = 0.92 + 0.16 * idUnit(p.id, 2);
    wall = tint.map((v) => v * tone) as [number, number, number];
    if (fam.band && kind !== "blank" && idUnit(p.id, 3) < fam.band.share) {
      const [lo, hi] = fam.band.everyBays;
      const [f0, f1] = fam.band.factor;
      band = { everyBays: lo + Math.floor(idUnit(p.id, 4) * (hi - lo + 1)), factor: Math.round((f0 + (f1 - f0) * idUnit(p.id, 5)) * 100) / 100 };
    }
    // A tower of homes is mostly a cruciform or a slab with re-entrant light wells: from far, a dark slot in shade at the
    // middle of each wide face (`LIGHT_WELL`): what the harbour's towers lacked from 2 km against the photograph (2026-11-08).
    const tower = kind === "punched" && cls !== "work" && cls !== "none" && tall >= TOWER_FROM_M;
    if (tower && idUnit(p.id, 10) < LIGHT_WELL.share) {
      const [w0, w1] = LIGHT_WELL.width;
      const [f0, f1] = LIGHT_WELL.factor;
      well = { width: Math.round((w0 + (w1 - w0) * idUnit(p.id, 11)) * 100) / 100, factor: Math.round((f0 + (f1 - f0) * idUnit(p.id, 12)) * 100) / 100 };
    }
    rules.push(`no colour or material: ${family} (${fam.what}) by the id's hash, for ${why}${band ? `; a darker band every ${band.everyBays} bays` : ""}${well ? `; a light well ${well.width} of each face wide` : ""}`);
  } else {
    wall = tagged ?? byMaterial!;
    rules.push(tagged ? `building:colour=${p.colour}` : `building:material=${material}'s albedo`);
  }
  // A curtain wall tagged with a colour has glass of that colour: a coated pane's share of it, 0.2 (by eye, within the
  // 10–35 % above); else the family's tint. A punched window shows its dark room.
  let glass = GLASS_INTERIOR;
  let glassKind: ProvenanceKind = "synthetic";
  if (kind === "curtain" && tagged) (glass = tagged.map((v) => v * GLASS_OF_COLOUR) as [number, number, number]), (glassKind = "derived"), rules.push(`its glass building:colour=${p.colour} × ${GLASS_OF_COLOUR}`);
  else if (kind === "curtain") (glass = fam.glass ?? GLASS_INTERIOR), rules.push(`its glass ${fam.what} (${family}) by the id's hash, for ${why}`);

  // A wall of no tag has weathered, and a home's has balconies (`FacadeWear`): all made up, so a tagged wall has none.
  let wear: FacadeWear = NO_WEAR;
  if (made) {
    const r2 = (v: number) => Math.round(v * 100) / 100;
    const streaks = r2(Math.min(1, STREAKS[family] * STREAKS_BY_AGE[ageOf(p.startYear)] * Math.min(1.25, 0.8 + tall / 200) * (0.8 + 0.4 * idUnit(p.id, 6))));
    const storeyTone = kind === "curtain" ? 0.04 : family.startsWith("tile-") ? 0.07 : 0.1;
    const homes = kind === "punched" && cls !== "work" && cls !== "none";
    // A low home of a region's own finish is a house: no slab balconies with air-conditioners across each storey.
    const house = region !== "elsewhere" && tall < TOWER_FROM_M;
    const balcony = homes && !house ? r2((tall >= TOWER_FROM_M ? BALCONY_SHARE.tower : BALCONY_SHARE.low) * (0.8 + 0.4 * idUnit(p.id, 7))) : 0;
    wear = { streaks, storeyTone, balcony, panel: kind === "curtain" ? 1 : 0 };
    rules.push(
      `weathered by eye: streaks ${streaks} (${family}, ${p.startYear ? `built ${p.startYear}` : "of no stated age"}, ${Math.round(tall)} m), storey tone ±${storeyTone}` +
        (balcony ? `, balconies and air-conditioners over ${balcony} of each storey` : "") +
        (kind === "curtain" ? ", each pane a little out of plane" : ""),
    );
  }

  let podium: FacadeStyle["podium"] = null;
  if (made && kind !== "blank" && cls !== "none" && tall >= TOWER_FROM_M && p.minHeightM < PODIUM.fromM && idUnit(p.id, 13) < PODIUM.share[kind]) {
    const [s0, s1] = PODIUM.storeys;
    const storeys = s0 + Math.floor(idUnit(p.id, 14) * (s1 - s0 + 1));
    const topM = Math.min(storeys * PODIUM.storeyM, tall * PODIUM.maxShare);
    const pf = pick(PODIUM_WEIGHTS, idUnit(p.id, 15));
    const tint = FAMILIES[pf].tints[Math.floor(idUnit(p.id, 16) * FAMILIES[pf].tints.length)]!;
    podium = { topM: Math.round(topM * 10) / 10, wall: tint.map((v) => Math.round(v * PODIUM_DARK * 1000) / 1000) as [number, number, number], family: pf };
    rules.push(`a podium ${podium.topM} m high (${storeys} storeys of ${PODIUM.storeyM} m, by eye) in ${pf} (${FAMILIES[pf].what}) × ${PODIUM_DARK}`);
  }
  const shopfront = shopfrontOf(p, cls, tall, podium, opts.tower);
  if (shopfront) rules.push(shopfront.provenance.rule);

  const counted = p.levels && p.levels > 0 ? tall / p.levels : null;
  const storeyM = counted ? Math.min(STOREY_RANGE[1], Math.max(STOREY_RANGE[0], counted)) : (kind === "curtain" && !glassHome) || work ? STOREY_M.work : STOREY_M.home;
  rules.push(counted ? `${p.levels} storeys over ${tall.toFixed(1)} m` : `a storey of ${storeyM} m`);
  const provenance = { wall: made ? "synthetic" : "observed", storeys: counted ? "derived" : "synthetic", windows, glass: glassKind } as const satisfies Omit<FacadeStyle["provenance"], "rule">;
  const drawn = made || (kind === "curtain" && !tagged) ? family : null;

  if (kind === "curtain")
    return { kind, storeyM, bayM: 1.5, glassWidth: 0.9, glassHeight: 0.72, wall, glass, family: drawn, band: null, well: null, wear, podium, shopfront, provenance: { ...provenance, rule: rules.join("; ") } };
  // The night's share of glass, as a window of the bay's proportions: a home's taller than wide, a workplace's a band.
  const share = kind === "blank" ? 0 : WINDOW_RULES[cls === "work" ? "work" : "home"].windowToWall;
  const glassHeight = kind === "blank" ? 0 : work ? 0.5 : 0.45;
  return {
    kind,
    storeyM,
    bayM: work ? 3 : 2.6,
    glassWidth: glassHeight ? Math.min(0.95, share / glassHeight) : 0,
    glassHeight,
    wall,
    glass,
    family: drawn,
    band,
    well,
    wear,
    podium,
    shopfront,
    provenance: { ...provenance, rule: rules.join("; ") },
  };
}

/** The share of a wall that is glass: what a wall seen from far is the mean of, by day and by night. */
export const glassShare = (s: Pick<FacadeStyle, "glassWidth" | "glassHeight">): number => s.glassWidth * s.glassHeight;

/** A flat roof this high or higher (m), with no measured top, carries a plant room (`roofPlant`). */
export const PLANT_FROM_M = 20;

/**
 * What stands on a tall flat roof whose top nothing measured: one plant room (lift machines, water tanks, pumps), a
 * smaller prism of the footprint about its centre, so a skyline is not a row of clean flat tops. Hong Kong's towers
 * carry them (the Building (Planning) Regulations, Cap. 123F reg. 23(3)(a), leave floor space for lift and
 * air-conditioning machinery out of the gross floor area); the size is by eye, SYNTHETIC. None on a roof whose shape is tagged or drawn from LiDAR faces, on a part whose height
 * the LiDAR measured (its top already holds what stands on it), on a bridge, or under 20 m.
 */
export function roofPlant(
  p: Pick<BuildingPart, "id" | "use" | "wallHeightM" | "minHeightM" | "roofShape" | "roofShapeTagged" | "roofFaces" | "deck" | "bridgeSupport" | "provenance">,
): { scale: number; heightM: number; rule: string } | null {
  if (p.roofShape !== "flat" || (p.roofShapeTagged && p.roofShapeTagged !== "flat") || p.roofFaces?.faces.length || p.deck || p.bridgeSupport) return null;
  if (p.provenance.heightRule.startsWith("LiDAR")) return null;
  const cls = windowClass(p.use);
  const tall = p.wallHeightM - p.minHeightM;
  if (cls === "none" || tall < PLANT_FROM_M) return null;
  const work = cls === "work";
  const scale = Math.round(((work ? 0.45 : 0.35) + 0.15 * idUnit(p.id, 8)) * 100) / 100;
  const heightM = Math.round(((work ? 4.5 : 3.5) + 2 * idUnit(p.id, 9)) * 10) / 10;
  return { scale, heightM, rule: `a flat roof ${Math.round(tall)} m up, its top not measured: a plant room ${heightM} m tall over ${scale} of the footprint (by eye)` };
}

/** A parapet's height (m): a roof edge's protective barrier, 1.1 m high in Hong Kong's code for barriers (reported, not read here). */
export const PARAPET_M = 1.1;
/** A parapet stands on a flat roof this high or higher (m): a lower roof's edge is often a railing, not a wall (by eye). */
export const PARAPET_FROM_M = 8;

/**
 * The parapet round a flat roof whose top nothing measured (SYNTHETIC): a wall `PARAPET_M` high on the roof's edge, in
 * the wall's finish, above the stated height (OSM's `height` is the roof's; where a source's height already holds the
 * parapet, the top is 1.1 m high). From far it is a line of shade on the roof and a lip on the skyline. None where the LiDAR measured the
 * top (it holds what stands there), on a roof of another shape, a deck, a bridge's support, a part with no windows, or
 * under `PARAPET_FROM_M`.
 */
export function parapet(
  p: Pick<BuildingPart, "use" | "wallHeightM" | "minHeightM" | "roofShape" | "roofShapeTagged" | "roofFaces" | "deck" | "bridgeSupport" | "provenance">,
): { heightM: number; rule: string } | null {
  if (p.roofShape !== "flat" || (p.roofShapeTagged && p.roofShapeTagged !== "flat") || p.roofFaces?.faces.length || p.deck || p.bridgeSupport) return null;
  if (p.provenance.heightRule.startsWith("LiDAR")) return null;
  if (windowClass(p.use) === "none" || p.wallHeightM - p.minHeightM < PARAPET_FROM_M) return null;
  return { heightM: PARAPET_M, rule: `a flat roof, its top not measured: a parapet ${PARAPET_M} m high on its edge (synthetic)` };
}

/** A plant room's footprint: the roof's scaled about its area's centre, or null where that leaves the roof (a concave one) or is under 12 m². */
export function plantFootprint(fp: Vec2[], scale: number): Vec2[] | null {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < fp.length; i++) {
    const [x0, y0] = fp[i]!, [x1, y1] = fp[(i + 1) % fp.length]!;
    const c = x0 * y1 - x1 * y0;
    (a += c), (cx += (x0 + x1) * c), (cy += (y0 + y1) * c);
  }
  if (Math.abs(a / 2) * scale * scale < 12) return null;
  (cx /= 3 * a), (cy /= 3 * a);
  const box = fp.map(([x, y]): Vec2 => [cx + (x - cx) * scale, cy + (y - cy) * scale]);
  const inside = ([px, py]: Vec2) => {
    let odd = false;
    for (let i = 0, j = fp.length - 1; i < fp.length; j = i++) {
      const [xi, yi] = fp[i]!, [xj, yj] = fp[j]!;
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) odd = !odd;
    }
    return odd;
  };
  return box.every(inside) && inside([cx, cy]) ? box : null;
}
