// TECTONIC PLATE BOUNDARIES & FAULT LINES — compact built-in GeoJSON FeatureCollection of Earth's
// major plate boundaries (derived from simplified Peter Bird PB2002 plate boundary segments) with
// divergent / convergent / transform kinematics styling for the Geoeconomics globe and flat map.
//
// Pure: no DOM, no network, no React. Projects through d3-geo `geoPath` so boundaries clip cleanly
// at the orthographic globe limb and antimeridian.

import { geoPath, type GeoPath, type GeoProjection } from "d3-geo";
import type { Feature, FeatureCollection, LineString } from "geojson";

export type TectonicBoundaryKind = "divergent" | "convergent" | "transform";

export interface TectonicBoundaryProperties {
  id: string;
  name: string;
  plates: [string, string];
  kind: TectonicBoundaryKind;
}

export type TectonicBoundaryFeature = Feature<LineString, TectonicBoundaryProperties>;

export interface TectonicBoundaryStyle {
  color: string;
  width: number;
  dash?: string;
  label: string;
}

/** Kinematic styling matching standard seismological maps (EMSC / USGS / Bird PB2002). */
export const TECTONIC_BOUNDARY_STYLE: Readonly<Record<TectonicBoundaryKind, TectonicBoundaryStyle>> = {
  convergent: {
    color: "#ef4444",
    width: 1.5,
    label: "Convergent / Subduction",
  },
  divergent: {
    color: "#f97316",
    width: 1.25,
    dash: "5 3",
    label: "Divergent / Spreading Ridge",
  },
  transform: {
    color: "#facc15",
    width: 1.25,
    dash: "2 3",
    label: "Transform / Strike-Slip Fault",
  },
};

function boundary(
  id: string,
  name: string,
  plates: [string, string],
  kind: TectonicBoundaryKind,
  coordinates: [number, number][],
): TectonicBoundaryFeature {
  return {
    type: "Feature",
    id,
    properties: { id, name, plates, kind },
    geometry: {
      type: "LineString",
      coordinates,
    },
  };
}

/** Compact, geographically accurate major Earth tectonic plate boundaries. */
export const TECTONIC_PLATE_BOUNDARIES: FeatureCollection<LineString, TectonicBoundaryProperties> = {
  type: "FeatureCollection",
  features: [
    // ── Divergent ridges & rifts ─────────────────────────────────────────────────────────────────
    boundary(
      "mid-atlantic-north",
      "Mid-Atlantic Ridge (North)",
      ["North American", "Eurasian"],
      "divergent",
      [
        [-24.0, 71.0],
        [-19.0, 64.5],
        [-27.5, 58.0],
        [-32.5, 51.0],
        [-29.5, 42.5],
        [-34.0, 36.0],
        [-43.5, 29.0],
        [-45.0, 21.0],
        [-45.5, 13.0],
        [-40.0, 7.0],
        [-31.0, 1.0],
      ],
    ),
    boundary(
      "mid-atlantic-south",
      "Mid-Atlantic Ridge (South)",
      ["South American", "African"],
      "divergent",
      [
        [-31.0, 1.0],
        [-18.0, -1.0],
        [-14.5, -8.0],
        [-13.5, -16.0],
        [-12.5, -24.0],
        [-14.0, -32.0],
        [-16.0, -40.0],
        [-12.0, -48.0],
        [-1.0, -54.5],
      ],
    ),
    boundary(
      "east-pacific-rise",
      "East Pacific Rise",
      ["Pacific", "Nazca / Cocos"],
      "divergent",
      [
        [-109.0, 23.0],
        [-105.5, 16.0],
        [-104.0, 9.0],
        [-102.5, 2.0],
        [-106.0, -6.0],
        [-111.0, -15.0],
        [-114.5, -23.0],
        [-112.0, -32.0],
        [-111.5, -42.0],
        [-118.0, -52.0],
        [-136.0, -58.0],
      ],
    ),
    boundary(
      "east-african-rift",
      "East African Rift & Red Sea",
      ["Nubian", "Somalian / Arabian"],
      "divergent",
      [
        [34.5, 27.5],
        [38.5, 21.0],
        [42.0, 14.0],
        [41.0, 10.5],
        [37.0, 4.0],
        [35.5, -3.0],
        [34.5, -10.5],
        [35.0, -17.5],
      ],
    ),
    boundary(
      "carlsberg-central-indian-ridge",
      "Carlsberg & Central Indian Ridge",
      ["African", "Indo-Australian"],
      "divergent",
      [
        [43.5, 12.2],
        [52.0, 13.5],
        [60.0, 10.0],
        [66.5, 3.0],
        [68.0, -6.0],
        [66.5, -16.0],
        [70.0, -25.5],
      ],
    ),
    boundary(
      "southwest-indian-ridge",
      "Southwest Indian Ridge",
      ["African", "Antarctic"],
      "divergent",
      [
        [-1.0, -54.5],
        [12.0, -52.5],
        [28.0, -49.0],
        [43.0, -42.0],
        [57.0, -34.0],
        [70.0, -25.5],
      ],
    ),
    boundary(
      "southeast-indian-ridge",
      "Southeast Indian Ridge",
      ["Indo-Australian", "Antarctic"],
      "divergent",
      [
        [70.0, -25.5],
        [78.0, -37.0],
        [95.0, -44.0],
        [115.0, -49.5],
        [135.0, -50.5],
        [152.0, -55.0],
        [164.0, -61.5],
      ],
    ),

    // ── Convergent subduction trenches & collision belts ─────────────────────────────────────────
    boundary(
      "aleutian-kuril-japan-trench",
      "Aleutian – Kuril – Japan Trench",
      ["Pacific", "North American / Okhotsk"],
      "convergent",
      [
        [-149.0, 59.5],
        [-158.0, 55.0],
        [-169.0, 52.0],
        [179.0, 51.0],
        [168.0, 54.0],
        [161.0, 52.5],
        [154.0, 46.5],
        [147.0, 42.5],
        [144.0, 38.0],
        [142.0, 34.0],
      ],
    ),
    boundary(
      "izu-bonin-mariana-trench",
      "Izu-Bonin – Mariana Trench",
      ["Pacific", "Philippine Sea"],
      "convergent",
      [
        [142.0, 34.0],
        [142.5, 29.0],
        [144.5, 23.5],
        [147.0, 18.0],
        [145.5, 13.0],
        [139.0, 10.5],
      ],
    ),
    boundary(
      "ryukyu-taiwan-philippine-trench",
      "Ryukyu – Taiwan – Philippine Trench",
      ["Philippine Sea", "Eurasian"],
      "convergent",
      [
        [139.5, 34.5],
        [134.5, 32.5],
        [130.5, 28.5],
        [126.0, 24.5],
        [121.8, 24.0],
        [121.2, 21.5],
        [122.5, 17.0],
        [124.5, 12.5],
        [127.0, 7.5],
        [126.5, 2.5],
      ],
    ),
    boundary(
      "sunda-java-trench",
      "Sunda – Java Trench",
      ["Indo-Australian", "Sunda / Eurasian"],
      "convergent",
      [
        [92.5, 16.5],
        [92.0, 10.5],
        [94.5, 5.0],
        [98.5, 0.0],
        [102.5, -5.5],
        [108.5, -9.2],
        [115.5, -10.5],
        [123.0, -10.8],
        [131.0, -7.5],
      ],
    ),
    boundary(
      "tonga-kermadec-hikurangi-trench",
      "Tonga – Kermadec – Hikurangi Trench",
      ["Pacific", "Australian"],
      "convergent",
      [
        [-172.0, -15.0],
        [-173.5, -20.5],
        [-175.0, -26.0],
        [-177.0, -32.0],
        [179.0, -37.5],
        [176.0, -41.5],
        [169.0, -45.5],
      ],
    ),
    boundary(
      "peru-chile-trench",
      "Peru – Chile Trench",
      ["Nazca", "South American"],
      "convergent",
      [
        [-80.0, 4.0],
        [-81.5, -3.5],
        [-79.5, -10.5],
        [-75.5, -16.5],
        [-71.5, -22.5],
        [-72.5, -30.0],
        [-74.0, -38.0],
        [-75.5, -46.0],
      ],
    ),
    boundary(
      "cascadia-middle-america-trench",
      "Cascadia & Middle America Trench",
      ["Juan de Fuca / Cocos", "North American / Caribbean"],
      "convergent",
      [
        [-127.5, 49.5],
        [-125.0, 44.5],
        [-124.5, 40.4],
      ],
    ),
    boundary(
      "middle-america-trench",
      "Middle America Trench",
      ["Cocos", "North American / Caribbean"],
      "convergent",
      [
        [-105.5, 20.0],
        [-101.0, 16.5],
        [-94.5, 14.5],
        [-89.0, 12.5],
        [-84.5, 9.0],
        [-80.5, 7.5],
      ],
    ),
    boundary(
      "alpine-himalayan-belt",
      "Alpine – Zagros – Himalayan Collision Belt",
      ["Eurasian", "African / Arabian / Indian"],
      "convergent",
      [
        [-6.0, 36.0],
        [3.0, 36.8],
        [12.5, 38.0],
        [20.5, 38.5],
        [26.5, 35.5],
        [35.0, 36.8],
        [43.0, 37.5],
        [51.5, 30.5],
        [60.0, 25.5],
        [67.0, 27.5],
        [74.0, 34.5],
        [82.0, 29.5],
        [91.0, 27.2],
        [96.5, 25.5],
        [94.0, 20.0],
      ],
    ),

    // ── Major continental & oceanic transform faults ─────────────────────────────────────────────
    boundary(
      "san-andreas-transform",
      "San Andreas – Gulf of California Transform",
      ["Pacific", "North American"],
      "transform",
      [
        [-124.5, 40.4],
        [-122.5, 37.8],
        [-120.5, 35.7],
        [-117.5, 34.2],
        [-115.5, 32.5],
        [-112.5, 28.0],
        [-109.0, 23.0],
      ],
    ),
    boundary(
      "north-anatolian-fault",
      "North Anatolian Fault Zone",
      ["Anatolian", "Eurasian"],
      "transform",
      [
        [26.0, 40.2],
        [29.5, 40.7],
        [33.5, 40.9],
        [37.5, 40.3],
        [41.0, 39.4],
      ],
    ),
    boundary(
      "alpine-fault-nz",
      "Alpine Fault (New Zealand)",
      ["Pacific", "Australian"],
      "transform",
      [
        [173.8, -41.5],
        [171.5, -42.8],
        [169.0, -44.2],
        [166.5, -46.2],
      ],
    ),
    boundary(
      "scotia-north-transform",
      "North Scotia Ridge Transform",
      ["South American", "Scotia"],
      "transform",
      [
        [-74.0, -52.5],
        [-64.0, -54.5],
        [-50.0, -53.8],
        [-36.0, -54.2],
        [-27.0, -56.0],
      ],
    ),
  ],
};

export interface ProjectedBoundary {
  id: string;
  name: string;
  plates: [string, string];
  kind: TectonicBoundaryKind;
  path: string;
  color: string;
  width: number;
  dash?: string;
}

/** Project tectonic boundaries through any d3-geo projection / GeoPath. */
export function projectTectonicBoundaries(
  proj: GeoProjection,
  pathGen?: GeoPath,
  filterKinds?: ReadonlySet<TectonicBoundaryKind>,
): ProjectedBoundary[] {
  const path = pathGen ?? geoPath(proj);
  const out: ProjectedBoundary[] = [];
  for (const feat of TECTONIC_PLATE_BOUNDARIES.features) {
    const { id, name, plates, kind } = feat.properties;
    if (filterKinds && filterKinds.size > 0 && !filterKinds.has(kind)) continue;
    const d = path(feat);
    if (!d) continue;
    const st = TECTONIC_BOUNDARY_STYLE[kind];
    out.push({
      id,
      name,
      plates,
      kind,
      path: d,
      color: st.color,
      width: st.width,
      dash: st.dash,
    });
  }
  return out;
}
