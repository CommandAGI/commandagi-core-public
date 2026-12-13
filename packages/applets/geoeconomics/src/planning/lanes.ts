// THE SEA LANES A CHOKEPOINT'S CLOSURE REROUTES, DECLARED AS WAYPOINTS.
//
// A lane is a voyage a closure changes: its usual path through the chokepoint and the shortest path that avoids it,
// each a list of named waypoints at sea. Its length is the sum of the great-circle legs between them (geo-core's
// haversine), so every number is computed here and can be checked by anyone with the coordinates. A great-circle
// chain is shorter than a ship's track (which keeps off shoals and inside traffic schemes), so both paths are under
// their published sea distances by a few per cent; the model uses the difference of the two, where that error mostly
// cancels, and says so (`planning/runtimes.ts`, the chokepoint model's limitations).
//
// A chokepoint with no sea route around it (Hormuz, the Bosphorus) has no alternative here: its closure strands the
// traffic, and the model reports what is stranded, not a detour.
//
// Pure: no files, no network.

import { distanceKm } from "./places";

export interface Waypoint {
  name: string;
  lat: number;
  lng: number;
}

export interface Lane {
  id: string;
  /** Where the voyage starts and ends, in words. */
  label: string;
  /** The chokepoints (`cp-*` of `world.ts`) the usual path passes. */
  through: readonly string[];
  usual: readonly Waypoint[];
  /** The shortest path that passes none of `avoids`; absent when there is none at sea. */
  around?: readonly Waypoint[];
  /** The chokepoints of `through` that `around` does not pass (the ones a closure of sends this lane round). */
  avoids?: readonly string[];
  /** The way around, in words. */
  aroundVia?: string;
}

const w = (name: string, lat: number, lng: number): Waypoint => ({ name, lat, lng });

// The waypoints, each a point at sea a lane passes (a cape's offing, a strait's middle, a port's approach).
const SINGAPORE = w("Singapore Strait", 1.2, 103.9);
const DONDRA = w("off Dondra Head, Sri Lanka", 5.6, 80.6);
const GUARDAFUI = w("off Cape Guardafui", 12.3, 51.8);
const BAB = w("Bab-el-Mandeb", 12.6, 43.4);
const RED_SEA = w("central Red Sea", 20.5, 38.3);
const SUEZ_S = w("Gulf of Suez, south end", 27.8, 33.7);
const PORT_SAID = w("off Port Said", 31.4, 32.4);
const CRETE = w("south of Crete", 34.4, 24.5);
const SICILY = w("Strait of Sicily", 37.2, 11.6);
const GIBRALTAR = w("Strait of Gibraltar", 35.95, -5.6);
const ST_VINCENT = w("off Cape St Vincent", 36.9, -9.4);
const FINISTERRE = w("off Cape Finisterre", 43.1, -9.8);
const USHANT = w("off Ushant", 48.6, -5.6);
const DOVER = w("Dover Strait", 51.0, 1.5);
const ROTTERDAM = w("Rotterdam approach", 52.0, 3.9);
const SUNDA = w("Sunda Strait", -6.0, 105.8);
const INDIAN_S = w("southern Indian Ocean", -25.0, 75.0);
const AGULHAS = w("off Cape Agulhas", -35.3, 20.0);
const GOOD_HOPE = w("off the Cape of Good Hope", -34.6, 18.2);
const WALVIS = w("off Walvis Bay", -23.0, 12.5);
const GULF_GUINEA = w("Gulf of Guinea", 1.0, 2.0);
const DAKAR = w("off Cape Verde", 14.8, -18.0);
const CANARIES = w("off the Canaries", 28.5, -16.0);
const RAS_TANURA = w("Ras Tanura", 26.7, 50.3);
const HORMUZ = w("Strait of Hormuz", 26.5, 56.5);
const ARABIAN = w("Arabian Sea", 21.0, 61.0);
const MALACCA_N = w("Malacca Strait, north entrance", 5.8, 97.0);
const SCS = w("South China Sea", 10.0, 111.0);
const TAIWAN_STRAIT = w("Taiwan Strait", 24.5, 119.5);
const SHANGHAI = w("Shanghai approach", 31.0, 122.6);
const LOMBOK = w("Lombok Strait", -8.8, 115.8);
const MAKASSAR = w("Makassar Strait", -1.5, 118.0);
const CELEBES = w("Celebes Sea", 4.5, 122.0);
const PHILIPPINE_SEA = w("Philippine Sea", 13.0, 127.0);
const EAST_TAIWAN = w("east of Taiwan", 23.5, 123.5);
const LUZON = w("Luzon Strait", 20.5, 121.0);
const HOUSTON = w("Houston approach", 29.2, -94.6);
const YUCATAN = w("Yucatan Channel", 21.8, -85.8);
const COLON = w("Colón, Panama", 9.4, -79.9);
const BALBOA = w("Balboa, Panama", 8.8, -79.5);
const PACIFIC_N = w("North Pacific", 30.0, -150.0);
const YOKOHAMA = w("Tokyo Bay approach", 35.0, 139.8);
const WINDWARD = w("Windward Passage", 20.0, -73.8);
const CABO_BRANCO = w("off Cabo Branco, Brazil", -7.0, -34.0);
const RIO_PLATA = w("off the River Plate", -38.0, -55.0);
const MAGELLAN_E = w("Strait of Magellan, east", -52.5, -68.3);
const MAGELLAN_W = w("Strait of Magellan, west", -52.7, -74.8);
const PACIFIC_S = w("South Pacific", -30.0, -150.0);
const PACIFIC_W = w("western Pacific", 10.0, 160.0);
const MARMARA = w("Sea of Marmara", 40.8, 28.5);
const NOVOROSSIYSK = w("Novorossiysk approach", 44.6, 37.7);
const AEGEAN = w("Aegean Sea", 38.5, 25.0);

export const LANES: readonly Lane[] = [
  {
    id: "asia-europe",
    label: "Singapore to Rotterdam",
    through: ["cp-suez", "cp-babelmandeb"],
    avoids: ["cp-suez", "cp-babelmandeb"],
    usual: [SINGAPORE, DONDRA, GUARDAFUI, BAB, RED_SEA, SUEZ_S, PORT_SAID, CRETE, SICILY, GIBRALTAR, ST_VINCENT, FINISTERRE, USHANT, DOVER, ROTTERDAM],
    around: [SINGAPORE, SUNDA, INDIAN_S, AGULHAS, GOOD_HOPE, WALVIS, GULF_GUINEA, DAKAR, CANARIES, FINISTERRE, USHANT, DOVER, ROTTERDAM],
    aroundVia: "the Cape of Good Hope",
  },
  {
    id: "gulf-europe",
    label: "Ras Tanura to Rotterdam",
    through: ["cp-hormuz", "cp-suez", "cp-babelmandeb"],
    avoids: ["cp-suez", "cp-babelmandeb"],
    usual: [RAS_TANURA, HORMUZ, ARABIAN, GUARDAFUI, BAB, RED_SEA, SUEZ_S, PORT_SAID, CRETE, SICILY, GIBRALTAR, ST_VINCENT, FINISTERRE, USHANT, DOVER, ROTTERDAM],
    around: [RAS_TANURA, HORMUZ, ARABIAN, w("east of Madagascar", -15.0, 55.0), w("south of Madagascar", -28.0, 46.0), AGULHAS, GOOD_HOPE, WALVIS, GULF_GUINEA, DAKAR, CANARIES, FINISTERRE, USHANT, DOVER, ROTTERDAM],
    aroundVia: "the Cape of Good Hope",
  },
  {
    id: "gulf-east-asia",
    label: "Ras Tanura to Shanghai",
    through: ["cp-hormuz", "cp-malacca", "cp-taiwan"],
    avoids: ["cp-malacca", "cp-taiwan"],
    usual: [RAS_TANURA, HORMUZ, ARABIAN, DONDRA, MALACCA_N, SINGAPORE, SCS, TAIWAN_STRAIT, SHANGHAI],
    around: [RAS_TANURA, HORMUZ, ARABIAN, DONDRA, LOMBOK, MAKASSAR, CELEBES, PHILIPPINE_SEA, EAST_TAIWAN, SHANGHAI],
    aroundVia: "the Lombok and Makassar straits",
  },
  {
    id: "singapore-shanghai",
    label: "Singapore to Shanghai",
    through: ["cp-taiwan"],
    avoids: ["cp-taiwan"],
    usual: [SINGAPORE, SCS, TAIWAN_STRAIT, SHANGHAI],
    around: [SINGAPORE, SCS, LUZON, EAST_TAIWAN, SHANGHAI],
    aroundVia: "the Luzon Strait, east of Taiwan",
  },
  {
    id: "usgulf-japan",
    label: "Houston to Tokyo Bay",
    through: ["cp-panama"],
    avoids: ["cp-panama"],
    usual: [HOUSTON, YUCATAN, COLON, BALBOA, PACIFIC_N, YOKOHAMA],
    around: [HOUSTON, YUCATAN, WINDWARD, CABO_BRANCO, RIO_PLATA, MAGELLAN_E, MAGELLAN_W, PACIFIC_S, PACIFIC_W, YOKOHAMA],
    aroundVia: "the Strait of Magellan",
  },
  {
    id: "black-sea-med",
    label: "Novorossiysk to the Aegean",
    through: ["cp-bosphorus"],
    usual: [NOVOROSSIYSK, w("Bosphorus", 41.1, 29.05), MARMARA, w("Dardanelles", 40.2, 26.4), AEGEAN],
  },
];

/** A path's length: the sum of its great-circle legs, in nautical miles (1 852 m). */
export function pathNm(path: readonly Waypoint[]): number {
  let km = 0;
  for (let i = 1; i < path.length; i++) km += distanceKm(path[i - 1]!, path[i]!);
  return (km * 1000) / 1852;
}

/** The lanes a closure of these chokepoints changes. */
export function lanesThrough(chokepoints: readonly string[]): Lane[] {
  return LANES.filter((l) => l.through.some((c) => chokepoints.includes(c)));
}

/** Whether a lane has a way round every one of these chokepoints. */
export function goesAround(lane: Lane, chokepoints: readonly string[]): boolean {
  return !!lane.around && chokepoints.filter((c) => lane.through.includes(c)).every((c) => lane.avoids?.includes(c));
}

/**
 * Each built-in chokepoint's id in IMF PortWatch (`docs/providers/imf-portwatch.md` § the chokepoints), the source
 * of its daily transits.
 */
export const PORTWATCH_CHOKEPOINT: Readonly<Record<string, string>> = {
  "cp-suez": "chokepoint1",
  "cp-panama": "chokepoint2",
  "cp-bosphorus": "chokepoint3",
  "cp-babelmandeb": "chokepoint4",
  "cp-malacca": "chokepoint5",
  "cp-hormuz": "chokepoint6",
  "cp-taiwan": "chokepoint11",
};
