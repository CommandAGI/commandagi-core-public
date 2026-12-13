import { describe, expect, it } from "vitest";
import { assessSource } from "@commandagi/geo-core/availability";
import { cloudScene } from "@commandagi/3d-core/cloud-volume";
import { buildProjection, pathFor, type Viewport } from "../projection";
import { getRenderer, type EntityValue } from "../layers";
import { buildGeoFlowNetwork3D, eclipseSunDirection, geoUnitVector, globeMarks } from "../globeScene";
import { buildLegend, resolveScale } from "../scales";
import { datasetDataSchema } from "../schemas";
import type { ResolvedLayer } from "../resolvedLayers";
import {
  TECTONIC_BOUNDARY_STYLE,
  TECTONIC_PLATE_BOUNDARIES,
  projectTectonicBoundaries,
} from "../tectonics";
import {
  auxiliaryNodalPlane,
  depthColor,
  fetchSeismicCatalog,
  momentTensorFromNodalPlane,
  mwFromScalarMoment,
  pWaveRadiation,
  parseEmscEarthquakeFeed,
  parseUsgsEarthquakeFeed,
  renderBeachballSvg,
  scalarMomentFromMw,
  seismicEventsToDataset,
} from "../seismic";
import {
  WEATHER_LAYER_DESCRIPTORS,
  WEATHER_LAYER_IDS,
  buildOpenMeteoGridUrl,
  getWeatherLayerDescriptor,
  parseOpenMeteoGrid,
  weatherSamplesToDataset,
  weatherToCloudCover,
} from "../weather";
import {
  GEOPHYSICAL_SOURCES,
  GEOPHYSICAL_SOURCE_IDS,
  GEOPHYSICAL_SOURCE_READINESS,
} from "../sources";

const PACIFIC_VP: Viewport = {
  width: 960,
  height: 640,
  scale: 300,
  centerLng: 140,
  centerLat: 25,
  projection: "orthographic",
};

const MERCATOR_VP: Viewport = {
  width: 960,
  height: 640,
  scale: 150,
  centerLng: 0,
  centerLat: 15,
  projection: "mercator",
};

function makeResolvedLayer(
  id: string,
  renderer: string,
  values: Map<string, EntityValue>,
  places?: NonNullable<ResolvedLayer["dataset"]>["places"],
  domain: [number, number] = [0, 10],
): ResolvedLayer {
  const scale = resolveScale({ kind: "linear", domain, ramp: [] }, [...values.values()].map((v) => v.value));
  return {
    path: `layers/${id}.geolayer.tsx`,
    name: id,
    layer: {
      renderer,
      category: "geophysical",
      scale: { kind: "linear", domain, ramp: [] },
      opacity: 0.9,
      visible: true,
    },
    dataset: places
      ? {
          units: "u",
          entityKind: "place",
          temporalResolution: "daily",
          provenance: { source: "test" },
          observations: [],
          places,
        }
      : null,
    values,
    scale,
    legend: buildLegend(scale, "", "observed"),
    units: "",
    loading: false,
  };
}

describe("tectonic plate boundaries & polyline renderer", () => {
  it("bundles divergent, convergent, and transform global plate boundaries", () => {
    const kinds = new Set(TECTONIC_PLATE_BOUNDARIES.features.map((f) => f.properties.kind));
    expect(kinds).toEqual(new Set(["divergent", "convergent", "transform"]));
    expect(TECTONIC_PLATE_BOUNDARIES.features.length).toBeGreaterThanOrEqual(15);
    for (const f of TECTONIC_PLATE_BOUNDARIES.features) {
      expect(f.geometry.type).toBe("LineString");
      expect(f.geometry.coordinates.length).toBeGreaterThanOrEqual(3);
    }
  });

  it("projects boundaries cleanly on both orthographic globe and mercator map", () => {
    const orthoProj = buildProjection(PACIFIC_VP);
    const orthoBoundaries = projectTectonicBoundaries(orthoProj, pathFor(orthoProj));
    expect(orthoBoundaries.length).toBeGreaterThan(3);
    expect(orthoBoundaries.some((b) => b.id === "ryukyu-taiwan-philippine-trench")).toBe(true);

    const mercProj = buildProjection(MERCATOR_VP);
    const mercBoundaries = projectTectonicBoundaries(mercProj, pathFor(mercProj));
    expect(mercBoundaries.length).toBe(TECTONIC_PLATE_BOUNDARIES.features.length);
  });

  it("registers polyline & tectonic-boundaries renderers in globeMarks", () => {
    expect(getRenderer("polyline")).toBeDefined();
    expect(getRenderer("tectonic-boundaries")).toBeDefined();

    const proj = buildProjection(PACIFIC_VP);
    const layer = makeResolvedLayer("plates", "tectonic-boundaries", new Map());
    const marks = globeMarks([layer], PACIFIC_VP, proj, {
      byIso: new Map(),
      path: pathFor(proj),
    });

    expect(marks.polylines.length).toBeGreaterThan(3);
    for (const m of marks.polylines) {
      expect(m.path.startsWith("M")).toBe(true);
      expect(m.boundaryKind).toBeDefined();
      const style = TECTONIC_BOUNDARY_STYLE[m.boundaryKind!];
      expect(m.color).toBe(style.color);
      expect(m.width).toBe(style.width);
    }
  });
});

describe("moment tensor math & focal-mechanism beachball SVG", () => {
  it("computes exact Hanks-Kanamori Mw <-> M0 round-trip", () => {
    const m0 = scalarMomentFromMw(6.5);
    expect(m0).toBeGreaterThan(1e18);
    expect(mwFromScalarMoment(m0)).toBeCloseTo(6.5, 2);
  });

  it("computes exact conjugate auxiliary nodal plane and deviatoric tensor for pure strike-slip", () => {
    const sol = momentTensorFromNodalPlane({ strikeDeg: 0, dipDeg: 90, rakeDeg: 0 }, 6.0, 12);
    expect(sol.mechanism).toBe("strike-slip");
    expect(sol.nodalPlane2.dipDeg).toBeCloseTo(90, 1);
    expect(sol.nodalPlane2.strikeDeg === 90 || sol.nodalPlane2.strikeDeg === 270).toBe(true);
    // Double-couple tensor must be traceless (zero isotropic component)
    const trace = sol.mrr + sol.mtt + sol.mpp;
    expect(Math.abs(trace) / sol.scalarMomentNm).toBeLessThan(1e-9);
    // Double-couple P/T plunges are horizontal (~0 deg) for vertical strike-slip
    expect(sol.pAxis.plungeDeg).toBeCloseTo(0, 1);
    expect(sol.tAxis.plungeDeg).toBeCloseTo(0, 1);
    // Alternating quadrant radiation at takeoff 90 deg: 45° vs 135° have opposite signs
    const q1 = pWaveRadiation(sol, 45, 90);
    const q2 = pWaveRadiation(sol, 135, 90);
    expect(q1 * q2).toBeLessThan(0);
  });

  it("distinguishes reverse (compressional center) vs normal (dilatational center) dip-slip mechanisms", () => {
    const reverse = momentTensorFromNodalPlane({ strikeDeg: 0, dipDeg: 45, rakeDeg: 90 }, 7.1, 25);
    expect(reverse.mechanism).toBe("reverse");
    // Straight downward ray (takeoff=0): reverse fault has positive mrr -> compressional center
    expect(pWaveRadiation(reverse, 0, 0)).toBeGreaterThan(0);

    const normal = momentTensorFromNodalPlane({ strikeDeg: 0, dipDeg: 45, rakeDeg: -90 }, 6.2, 10);
    expect(normal.mechanism).toBe("normal");
    // Straight downward ray (takeoff=0): normal fault has negative mrr -> dilatational center
    expect(pWaveRadiation(normal, 0, 0)).toBeLessThan(0);

    // Applying auxiliaryNodalPlane twice recovers an equivalent conjugate plane
    const aux1 = auxiliaryNodalPlane({ strikeDeg: 215, dipDeg: 38, rakeDeg: 112 });
    const aux2 = auxiliaryNodalPlane(aux1);
    expect(aux2.dipDeg).toBeCloseTo(38, 1);
  });

  it("renders valid deterministic SVG beachballs in both stereographic and equal-area projections", () => {
    const sol = momentTensorFromNodalPlane({ strikeDeg: 195, dipDeg: 28, rakeDeg: 85 }, 6.8, 32);
    const stereoSvg = renderBeachballSvg(sol, { size: 180, projection: "stereographic" });
    const equalAreaSvg = renderBeachballSvg(sol, { size: 180, projection: "equal-area" });

    for (const svg of [stereoSvg, equalAreaSvg]) {
      expect(svg).toContain("<svg");
      expect(svg).toContain("</svg>");
      expect(svg).toContain('data-quadrant="compressional"');
      expect(svg).toContain('data-nodal-plane="1"');
      expect(svg).toContain('data-nodal-plane="2"');
      expect(svg).toContain(">P</text>");
      expect(svg).toContain(">T</text>");
    }
    expect(stereoSvg).not.toBe(equalAreaSvg);
  });
});

describe("USGS & EMSC seismic catalog adapters and globe seismic-events renderer", () => {
  const USGS_FIXTURE = {
    type: "FeatureCollection",
    features: [
      {
        id: "us7000test1",
        geometry: { type: "Point", coordinates: [121.65, 23.85, 18.4] },
        properties: {
          mag: 6.4,
          magType: "mww",
          place: "18 km SSW of Hualien City, Taiwan",
          time: Date.UTC(2026, 10, 28, 12, 30, 0),
          strike1: 205,
          dip1: 35,
          rake1: 82,
        },
      },
      {
        id: "us7000small",
        geometry: { type: "Point", coordinates: [140.0, 35.0, 50] },
        properties: {
          mag: 3.9,
          place: "Below threshold",
          time: Date.UTC(2026, 10, 28, 11, 0, 0),
        },
      },
    ],
  };

  const EMSC_FIXTURE = {
    type: "FeatureCollection",
    features: [
      {
        id: "20261128_0000042",
        geometry: { type: "Point", coordinates: [26.8, 38.4, -12.0] },
        properties: {
          mag: 5.3,
          magtype: "mw",
          flynn_region: "WESTERN TURKEY",
          depth: 12.0,
          time: "2026-11-28T10:15:00.000Z",
        },
      },
    ],
  };

  it("parses USGS and EMSC GeoJSON feeds, filtering by minMagnitude and hydrating moment tensors", async () => {
    const usgsEvents = parseUsgsEarthquakeFeed(USGS_FIXTURE, 4.5);
    expect(usgsEvents).toHaveLength(1);
    expect(usgsEvents[0]!.magnitude).toBe(6.4);
    expect(usgsEvents[0]!.momentTensor?.mechanism).toBe("reverse");

    const emscEvents = await fetchSeismicCatalog({
      provider: "emsc",
      minMagnitude: 4.5,
      fetchImpl: (async () =>
        new Response(JSON.stringify(EMSC_FIXTURE), { status: 200 })) as typeof fetch,
    });
    expect(emscEvents).toHaveLength(1);
    expect(emscEvents[0]!.source).toBe("emsc");
    expect(emscEvents[0]!.place).toBe("WESTERN TURKEY");
    expect(emscEvents[0]!.depthKm).toBe(12);
    expect(parseEmscEarthquakeFeed(EMSC_FIXTURE, 6.0)).toHaveLength(0);
  });

  it("converts events into a valid .dataset and renders depth-colored epicentral discs on the globe", () => {
    const events = parseUsgsEarthquakeFeed(USGS_FIXTURE, 4.5);
    const dataset = seismicEventsToDataset(events);
    expect(datasetDataSchema.safeParse(dataset).success).toBe(true);

    const values = new Map<string, EntityValue>([
      ["us7000test1", { value: 6.4, quality: "observed" }],
    ]);
    const layer = makeResolvedLayer("seismic", "seismic-events", values, dataset.places, [4.5, 8.5]);
    const proj = buildProjection(PACIFIC_VP);
    const marks = globeMarks([layer], PACIFIC_VP, proj, undefined);

    expect(marks.discs).toHaveLength(1);
    expect(marks.discs[0]!.color).toBe(depthColor(18.4));
    expect(marks.discs[0]!.r).toBeGreaterThan(6);
  });
});

describe("global weather layer descriptors, Matrix cloud-volume bridge, and wind-vector renderer", () => {
  it("exposes all four global weather layer descriptors with valid LayerData configs", () => {
    expect(WEATHER_LAYER_IDS).toEqual([
      "wind-vectors",
      "precipitation-radar",
      "atmospheric-pressure",
      "cloud-cover",
    ]);
    for (const id of WEATHER_LAYER_IDS) {
      const desc = getWeatherLayerDescriptor(id);
      expect(WEATHER_LAYER_DESCRIPTORS[id]).toBe(desc);
      expect(getRenderer(desc.renderer)).toBeDefined();
      expect(desc.layerData.category).toBe("weather");
    }
  });

  it("parses Open-Meteo grid samples, bridges to Matrix cloudScene(), and emits wind-vector polylines", () => {
    const pts = [
      { id: "taipei", name: "Taipei", lat: 25.03, lng: 121.56 },
      { id: "tokyo", name: "Tokyo", lat: 35.68, lng: 139.69 },
    ];
    const url = buildOpenMeteoGridUrl(pts);
    expect(url).toContain("wind_speed_10m");
    expect(url).toContain("cloud_cover_low");

    const samples = parseOpenMeteoGrid(
      [
        {
          latitude: 25.03,
          longitude: 121.56,
          current: {
            time: "2026-11-28T18:00",
            temperature_2m: 22.1,
            precipitation: 4.5,
            pressure_msl: 1012.4,
            wind_speed_10m: 14.2,
            wind_direction_10m: 45,
            cloud_cover: 75,
            cloud_cover_low: 50,
            cloud_cover_mid: 30,
            cloud_cover_high: 20,
          },
        },
        {
          latitude: 35.68,
          longitude: 139.69,
          current: {
            time: "2026-11-28T18:00",
            temperature_2m: 14.8,
            precipitation: 0.0,
            pressure_msl: 1018.0,
            wind_speed_10m: 8.5,
            wind_direction_10m: 315,
            cloud_cover: 20,
            cloud_cover_low: 15,
            cloud_cover_mid: 0,
            cloud_cover_high: 10,
          },
        },
      ],
      pts,
    );

    expect(samples).toHaveLength(2);
    // Matrix cloud-volume bridge: produces valid CloudCover & non-empty CloudScene volumes + cirrus
    const cover = weatherToCloudCover(samples[0]!);
    expect(cover.total).toBeCloseTo(0.75, 4);
    expect(cover.low).toBeCloseTo(0.5, 4);
    const scene = cloudScene(cover, 100);
    expect(scene.volumes.length).toBe(2);
    expect(scene.cirrus).not.toBeNull();

    // Dataset & globe wind-vector polyline rendering
    const windDataset = weatherSamplesToDataset(samples, "wind-vectors");
    expect(datasetDataSchema.safeParse(windDataset).success).toBe(true);
    const values = new Map<string, EntityValue>(
      windDataset.observations.map((o) => [o.entity, { value: o.value!, quality: "observed" }]),
    );
    const layer = makeResolvedLayer("wind", "wind-vector", values, windDataset.places, [0, 35]);
    const proj = buildProjection(PACIFIC_VP);
    const marks = globeMarks([layer], PACIFIC_VP, proj, undefined);

    expect(marks.polylines).toHaveLength(2);
    for (const m of marks.polylines) {
      expect(m.path).toContain("M");
      expect(m.path).toContain("L");
    }
  });

  it("registers all four live geophysical/weather upstreams cleanly through geo-core availability", () => {
    const now = Date.UTC(2026, 10, 29, 12);
    for (const id of GEOPHYSICAL_SOURCE_IDS) {
      const report = assessSource(
        GEOPHYSICAL_SOURCES[id],
        GEOPHYSICAL_SOURCE_READINESS[id],
        { lastObservedAt: now - 60_000 },
        now,
      );
      expect(report.availability).toBe("live");
      expect(report.mayServe).toBe(true);
    }
  });

  it("computes eclipseSunDirection directly behind Earth and builds 3-D geoeconomics flow arcs", () => {
    const obs = geoUnitVector(24, 52);
    const sun = eclipseSunDirection(24, 52, { azimuthDeg: 38, offsetDeg: 0.35 });
    const len = Math.hypot(sun[0], sun[1], sun[2]);
    expect(len).toBeCloseTo(1, 10);
    const cosBack = -(obs[0] * sun[0] + obs[1] * sun[1] + obs[2] * sun[2]);
    const angleDeg = (Math.acos(Math.max(-1, Math.min(1, cosBack))) * 180) / Math.PI;
    expect(angleDeg).toBeCloseTo(0.35, 6);

    const net = buildGeoFlowNetwork3D([
      { route: "SA>CN", value: 1.8, category: "energy" },
      { route: "cp-hormuz>SGSIN", value: 2.2, category: "maritime" },
      { route: "fab-tsmc-hsinchu>US", value: 1.4, category: "semiconductor" },
    ]);
    expect(net.arcs).toHaveLength(3);
    expect(net.nodes.length).toBeGreaterThanOrEqual(5);
    for (const arc of net.arcs) {
      expect(arc.points).toHaveLength(57);
      const mid = arc.points[28]!;
      expect(Math.hypot(mid[0], mid[1], mid[2])).toBeGreaterThan(1.03);
    }
  });
});
