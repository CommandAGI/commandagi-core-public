import { assessSource, keyRequirement, type LicenceClearance } from "@commandagi/geo-core/availability";
import { assertCrosswalkTargets, crosswalkAliases, resolveCrosswalk } from "@commandagi/geo-core/crosswalk";
import { isMeasured, VALUE_GRADES, type ValueGrade } from "@commandagi/geo-core/observation";
import { greatCircleDistanceM, greatCircleInterpolator } from "@commandagi/geo-core/wgs84";
import { describe, expect, it } from "vitest";

import { datasetDataSchema, valueQualitySchema } from "../schemas";
import { arcPath, buildProjection, type Viewport } from "../projection";
import { provenanceOf } from "../series";
import { entityLocation } from "../world";
import {
  COMTRADE_CROSSWALK,
  GEO_COUNTRY_UNIVERSE,
  GEO_CROSSWALKS,
  GEO_SOURCES,
  GEO_SOURCE_IDS,
  GEO_SOURCE_READINESS,
  geoIngestReport,
  geoSourceLicenceLine,
  geoSourceReport,
} from "../sources";

// ── The seam itself ──────────────────────────────────────────────────────────────────────────────
//
// These tests exist because a shared vocabulary that is only shared by convention is not shared. The
// applet's `.dataset` validator and the substrate's `ValueGrade` were the SAME six words written
// twice; the point of the change they check is that there is now one list and a second one cannot be
// added without failing here.

describe("the value-grade vocabulary has one owner", () => {
  it("the applet's zod enum is the substrate's tuple, not a copy of it", () => {
    expect([...valueQualitySchema.options]).toEqual([...VALUE_GRADES]);
  });

  it("every grade the substrate defines validates inside a .dataset file", () => {
    for (const grade of VALUE_GRADES) {
      const parsed = datasetDataSchema.parse({
        units: "mb/d",
        entityKind: "country",
        provenance: { source: "test" },
        observations: [{ entity: "SA", date: "2026-01", value: 10.4, quality: grade }],
      });
      expect(parsed.observations[0]!.quality).toBe(grade);
    }
  });

  it("rejects a word neither side defines", () => {
    expect(valueQualitySchema.safeParse("withheld").success).toBe(false);
  });
});

// The distinction that was deliberately NOT merged. If someone later replaces `provenanceOf` with
// `isMeasured` because "they are the same function", this fails and names the grade they differ on.
describe("provenanceOf is not isMeasured", () => {
  it("agrees on five grades and parts on `missing`", () => {
    const disagreements: ValueGrade[] = [];
    for (const grade of VALUE_GRADES) {
      const measuredHere = provenanceOf(grade) === "measured";
      if (measuredHere !== isMeasured(grade)) disagreements.push(grade);
    }
    expect(disagreements).toEqual(["missing"]);
    // Stated the other way round, so the reason survives the list changing: a gap in a published
    // table is something the studio READ, and must never be presented as this app's own output.
    expect(provenanceOf("missing")).toBe("measured");
    expect(isMeasured("missing")).toBe(false);
  });

  it("takes `mixed`, which has no observation-level counterpart", () => {
    expect(provenanceOf("mixed")).toBe("measured");
  });
});

// ── One sphere under the map ─────────────────────────────────────────────────────────────────────
//
// The applet used to draw arcs through d3's `geoInterpolate` and price them through a local haversine
// on a rounded 6371 km radius. Both now come from `@commandagi/geo-core`. The anchor below is a
// PUBLISHED figure, not this code's output.

describe("drawn arcs and priced distances are the same great circle", () => {
  // The anchor is PUBLISHED and outside this repo: London Heathrow (51.4700 N, 0.4543 W) to New York
  // JFK (40.6413 N, 73.7781 W) is a great-circle distance of 5 541 km / 3 443 statute miles, the
  // figure every airline distance table gives. The rounded 6 371 km radius this applet used to carry
  // and the IUGG mean radius it uses now both clear this band, which is the point: the change was a
  // 1.4e-6 correction, and the test is here to catch a WRONG formula, not to pin a decimal.
  it("the shared haversine reproduces a published airline distance", () => {
    const km =
      greatCircleDistanceM({ lon: -0.4543, lat: 51.47 }, { lon: -73.7781, lat: 40.6413 }) / 1000;
    expect(Math.abs(km - 5541)).toBeLessThan(5);
  });

  // A second, independent derivation over the applet's OWN gazetteer, since no published figure
  // exists for a country centroid somebody chose. The spherical law of cosines is a different
  // formula with different failure modes (it loses precision at short range, where haversine does
  // not), so agreement across every placed pair is evidence the shared function is being called with
  // the coordinates it thinks it is — a transposed lon/lat would show here and nowhere else.
  it("agrees with the spherical law of cosines across the whole gazetteer", () => {
    const RAD = Math.PI / 180;
    const R = 6371008.7714;
    const ids = ["US", "CN", "SA", "NL", "AU", "BR", "ZA", "NLRTM", "SGSIN", "cp-hormuz"];
    let checked = 0;
    for (const a of ids) {
      for (const b of ids) {
        if (a === b) continue;
        const A = entityLocation(a)!;
        const B = entityLocation(b)!;
        const haversine = greatCircleDistanceM({ lon: A.lng, lat: A.lat }, { lon: B.lng, lat: B.lat });
        const cosines =
          R *
          Math.acos(
            Math.sin(A.lat * RAD) * Math.sin(B.lat * RAD) +
              Math.cos(A.lat * RAD) * Math.cos(B.lat * RAD) * Math.cos((B.lng - A.lng) * RAD),
          );
        expect(Math.abs(haversine - cosines)).toBeLessThan(1);
        checked++;
      }
    }
    expect(checked).toBe(90);
  });

  it("an arc's samples lie on the circle its distance is measured along", () => {
    const from = entityLocation("SA")!;
    const to = entityLocation("CN")!;
    const a = { lon: from.lng, lat: from.lat };
    const b = { lon: to.lng, lat: to.lat };
    const along = greatCircleInterpolator(a, b);
    const total = greatCircleDistanceM(a, b);
    // Every sample splits the arc: the two legs sum to the whole, to a millimetre.
    for (const t of [0.1, 0.25, 0.5, 0.75, 0.9]) {
      const mid = along(t);
      const legs = greatCircleDistanceM(a, mid) + greatCircleDistanceM(mid, b);
      expect(Math.abs(legs - total)).toBeLessThan(1e-3);
    }
  });

  it("arcPath still emits a projected polyline for a visible flow", () => {
    const vp: Viewport = {
      width: 800,
      height: 600,
      scale: 300,
      centerLng: 60,
      centerLat: 25,
      projection: "orthographic",
    };
    const d = arcPath([45.1, 23.9], [104.2, 35.9], buildProjection(vp), vp);
    expect(d.startsWith("M")).toBe(true);
    expect(d.split("L").length).toBeGreaterThan(20);
  });
});

// ── The source registry: row 60 and §3.3 obligations 2 and 4 ─────────────────────────────────────
//
// `packages/domain/geo-core/src/availability.ts` is the substrate half — `SourceReadiness`, `assessSource`,
// `ingestReport` — and it has its own tests over its own fixtures. These are the CONSUMER half: that
// this studio's five real upstreams are declared through it, and that the declarations say the things
// the parity audit says a geo surface must be able to say.

describe("the five upstreams are a registry, not five hand-rolled fetchers", () => {
  const NOW = Date.UTC(2026, 7, 29, 12);

  it("every declared source is assessable and every keyed one names its env var", () => {
    // The premise, first: this is only a test of keyedness if the registry actually contains both
    // kinds. Five keyless (World Bank, USGS, and the planning models' PortWatch, Census tracts and power plants) and
    // three keyed (EIA, Comtrade, Census trade).
    const keyed = GEO_SOURCE_IDS.filter((id) => GEO_SOURCE_READINESS[id].credential);
    expect(keyed).toEqual(["eia", "un-comtrade", "us-census"]);
    expect(GEO_SOURCE_IDS.length - keyed.length).toBe(5);

    for (const id of keyed) {
      // The NARROW question — "is this source's key missing" — is answerable for all three, and the
      // notice always names the env var, because a missing key that does not say WHICH key is
      // unactionable.
      const missing = keyRequirement(GEO_SOURCES[id], GEO_SOURCE_READINESS[id], {
        credentialPresent: false,
      });
      expect(missing).not.toBeNull();
      expect(missing!.mustDisplay).toContain("KEY REQUIRED");
      expect(missing!.mustDisplay).toContain(GEO_SOURCE_READINESS[id].credential!.envVar);
      expect(keyRequirement(GEO_SOURCES[id], GEO_SOURCE_READINESS[id], { credentialPresent: true })).toBeNull();
    }

    // The FULL assessment is a different question and gives a different answer for one of the three:
    // Comtrade's licence is unread, which outranks a missing key. That divergence is the reason the
    // import in `project-operations.ts` asks the narrow question rather than reading `availability`.
    const availabilities = Object.fromEntries(
      keyed.map((id) => [id, geoSourceReport(id, { credentialPresent: false }, NOW).availability]),
    );
    expect(availabilities).toEqual({
      eia: "key-required",
      "un-comtrade": "licence-unread",
      "us-census": "key-required",
    });
  });

  it("an unread licence blocks, and it travels into the .dataset's own bytes", () => {
    // The premise: exactly ONE of the five is unread, so the contrast below is not vacuous.
    const unread = GEO_SOURCE_IDS.filter(
      (id) => GEO_SOURCE_READINESS[id].clearance.state === "not-checked",
    );
    expect(unread).toEqual(["un-comtrade"]);

    // The registry says so...
    const report = geoSourceReport(
      "un-comtrade",
      { credentialPresent: true, lastObservedAt: NOW - 1_000 },
      NOW,
    );
    expect(report.availability).toBe("licence-unread");
    expect(report.health.freshness).toBe("fresh"); // the data is fine; the reading is what is missing

    // ...and so does every file built from it. A licence that lives only in a registry is lost the
    // moment an observation is forwarded; this is the half that survives a copy.
    expect(geoSourceLicenceLine("un-comtrade")).toContain("LICENCE NOT CHECKED");
    expect(geoSourceLicenceLine("usgs-mcs")).not.toContain("NOT CHECKED");
  });

  it("`we read, and they publish nothing` gets its own line — never the bare attribution", () => {
    // Two opposite claims about who is missing: `not-checked` says WE have not read, and
    // `no-terms-published` says the PUBLISHER grants nothing. Before geo-core had the second state,
    // the second fact could only be stored as the first. Asserted through a hand-built clearance
    // because no registry entry is in that state today — the branch has to be right BEFORE one is.
    const attribution = GEO_SOURCES["usgs-mcs"].licence.attribution;
    const absent: LicenceClearance = {
      state: "no-terms-published",
      readBy: "operator:test",
      readAt: NOW,
      detail: "the provider publishes operational limits and no licence grant",
    };
    const swapped = { ...GEO_SOURCE_READINESS["usgs-mcs"], clearance: absent };
    const report = assessSource(GEO_SOURCES["usgs-mcs"], swapped, { lastObservedAt: NOW - 1_000 }, NOW);
    expect(report.availability).toBe("licence-absent");
    expect(report.mayServe).toBe(false);
    expect(report.health.freshness).toBe("fresh"); // again: the data is fine, the grant is what is missing

    // The control: a clearance state with no line must NOT degrade to the bare provider name, which
    // reads exactly like a clearance.
    const bogus = {
      ...GEO_SOURCE_READINESS["usgs-mcs"],
      clearance: { state: "pending-legal-review", detail: "…" } as unknown as LicenceClearance,
    };
    expect(() => assessSource(GEO_SOURCES["usgs-mcs"], bogus, {}, NOW)).toThrow(
      /unhandled licence clearance state/,
    );
    expect(attribution.length).toBeGreaterThan(0);
  });

  it("an ingest is as bad as its worst source, and credits only what it serves", () => {
    const report = geoIngestReport(
      {
        "world-bank": { lastObservedAt: NOW - 1_000 },
        eia: { credentialPresent: true, lastObservedAt: NOW - 1_000 },
        "un-comtrade": { credentialPresent: true, lastObservedAt: NOW - 1_000 },
        "us-census": { credentialPresent: false },
        "usgs-mcs": { lastObservedAt: NOW - 1_000 },
        "imf-portwatch": { lastObservedAt: NOW - 1_000 },
        "census-cenpop": { lastObservedAt: NOW - 1_000 },
        "wri-gppd": { lastObservedAt: NOW - 1_000 },
      },
      NOW,
    );
    // Premise: two sources are not healthy, in two different ways; the others are.
    expect(report.serving).toEqual(["world-bank", "eia", "usgs-mcs", "imf-portwatch", "census-cenpop", "wri-gppd"]);
    expect(report.withheld).toEqual(["un-comtrade", "us-census"]);
    expect(report.availability).toBe("licence-unread"); // licence outranks the missing key
    // World Bank's, PortWatch's and the power plants' terms require credit and they are served, so they appear.
    // Comtrade requires credit and is NOT served, so it must not — a surface credits what it actually shows.
    expect(report.attribution).toEqual([
      "World Bank Open Data — CC BY 4.0",
      "IMF PortWatch (portwatch.imf.org); commercial reuse needs the IMF's permission (asked 2026-10-15)",
      "World Resources Institute, Global Power Plant Database — CC BY 4.0",
    ]);
    expect(report.mustDisplay.length).toBe(2);
  });

  it("no source is silently absent from a report", () => {
    // A source with no runtime entry is assessed with an empty one rather than skipped: a source
    // missing from a report reads as a source with nothing wrong.
    const report = geoIngestReport({}, NOW);
    expect(report.reports.map((r) => r.sourceId)).toEqual([...GEO_SOURCE_IDS]);
    expect(report.serving).toEqual([]);
  });
});

describe("the four code crosswalks are documented tables, not lookups buried in a fetch", () => {
  it("every crosswalk target names a country the gazetteer actually has", () => {
    // Premise: the universe is the applet's own 40-country gazetteer, and it is non-trivial.
    expect(GEO_COUNTRY_UNIVERSE.size).toBeGreaterThan(30);
    // This was `!KNOWN.has(iso2)` inside five per-row loops. A table pointing at a country that does
    // not exist is a defect in the TABLE, checkable once, and every offender is named at once.
    for (const x of GEO_CROSSWALKS) {
      expect(() => assertCrosswalkTargets(x, GEO_COUNTRY_UNIVERSE)).not.toThrow();
    }
  });

  it("one country, four id spaces, one alias list — with each table's asserter on its own row", () => {
    // Taiwan is 490 to Comtrade and 5830 to Census, and until now nothing in the tree recorded that
    // those two codes name the same thing.
    const aliases = crosswalkAliases(GEO_CROSSWALKS, "TW");
    const bySource = Object.fromEntries(aliases.map((a) => [a.sourceId, a.externalId]));
    expect(bySource["un-comtrade"]).toBe("490");
    expect(bySource["us-census"]).toBe("5830");
    // The premise that makes this interesting: those are not the same string, and neither is the ISO
    // numeric. Three id spaces, one entity.
    expect(new Set(Object.values(bySource)).size).toBe(Object.values(bySource).length);
    for (const a of aliases) expect(a.assertedBy).toBeTruthy();
  });

  it("a crosswalk answers `excluded` and `unmapped` differently", () => {
    // The line this replaced could not: `if (!iso2) continue` collapsed both.
    expect(resolveCrosswalk(COMTRADE_CROSSWALK, "899").state).toBe("excluded");
    expect(resolveCrosswalk(COMTRADE_CROSSWALK, "344").state).toBe("unmapped");
    expect(resolveCrosswalk(COMTRADE_CROSSWALK, "842").state).toBe("mapped");
  });
});
