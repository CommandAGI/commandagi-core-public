// Moved here from old commandagi's sim-core (deleted in wave G finish, sim): the scene environment of a 3D document (gravity, atmosphere, georeference).
import type { Vec3 } from "./sim-geom.js";
import { georeferencedGravity, type GeoReference } from "@commandagi/geo-core/geodesy";

/** One named constituent of the surrounding medium. Both representations may coexist when authored. */
export interface EnvironmentSpecies {
  /** Human-readable chemical/species name, e.g. Oxygen or Carbon dioxide. */
  name: string;
  /** Dimensionless mole/volume fraction in [0,1]. */
  fraction?: number;
  /** Absolute amount concentration in mol/m³. */
  concentrationMolPerM3?: number;
  /** Species molar mass (kg/mol), used by density and mass-transfer consumers. */
  molarMassKgPerMol?: number;
}

export interface EnvironmentProvenance {
  /** Where these boundary conditions came from (sensor id, standard, weather file, user, etc.). */
  source?: string;
  /** Acquisition/derivation method. */
  method?: string;
  /** ISO-8601 timestamp when measured or generated. */
  capturedAt?: string;
  /** Explicit evidence status; the built-in ambient baseline is only estimated. */
  validation: "unvalidated" | "estimated" | "measured" | "validated";
  notes?: string;
}

/**
 * WHEN this world is, and what its air column holds — the two things a place alone does not determine.
 *
 * Wholly optional, and absent from {@link DEFAULT_ENVIRONMENT}: a bracket has no time of day any more
 * than it has a latitude, and the seven presets stay exactly what they were.
 *
 * The division of labour with {@link ThreeDEnvironment.georeference} is the point. A georeference says
 * WHERE, and a place plus an instant determines the sun COMPLETELY — direction, distance, irradiance —
 * so none of that is authorable here and `model/solar.ts` derives all of it. What survives is the part
 * a location cannot tell you: the instant itself, and the columnar amounts (ozone, water vapour,
 * aerosol) that vary with weather rather than with position. Surface pressure and temperature are
 * deliberately NOT repeated here — they are already boundary conditions on this same object, and a fact
 * spelled twice is a fact that can disagree with itself.
 */
export interface EnvironmentSolar {
  /**
   * The UTC instant the world's sky is at, ISO-8601. The companion of the georeference's WHERE, and the
   * only reason a document can have a sun at all: `model/solar.ts` refuses to accept a typed sun
   * direction, so this is what replaces one.
   */
  instantUtc?: string;
  /** Total column ozone, atm-cm. Global mean ~0.34; 0.26 in the tropics, 0.45 near the poles. */
  ozoneColumnCm?: number;
  /** Precipitable water vapour, cm. ~1.42 in the ASTM reference atmosphere. */
  precipitableWaterCm?: number;
  /** Aerosol optical depth at 500 nm. 0.084 is the ASTM reference; 0.02 pristine, 0.5 heavy smog. */
  aerosolOpticalDepth500?: number;
  /** Ångström exponent α — the aerosol size fingerprint. ~1.3 continental, ~0.5 maritime, 0 grey. */
  angstromAlpha?: number;
  /** Ground albedo, for the sky↔ground multiple reflection in the diffuse term. */
  groundAlbedo?: number;
  /** ΔT = TT − UT1 in seconds, when a document needs to reproduce a historical ephemeris exactly. */
  deltaTSeconds?: number;
}

/**
 * General document-level boundary conditions shared by every 3D domain.
 *
 * This is solver input infrastructure, not a claim that a given solver models atmospheric chemistry,
 * physiology, organ perfusion, or vascular transport. Solvers must explicitly consume the fields they
 * support and state their own validation envelope.
 */
export interface ThreeDEnvironment {
  /** Ambient thermodynamic temperature (K). */
  dryBulbTemperatureK: number;
  /** Ambient absolute pressure (Pa), never gauge pressure. */
  absolutePressurePa: number;
  /** Ambient relative humidity as a fraction in [0,1]. */
  relativeHumidity: number;
  /**
   * World gravitational acceleration (m/s²).
   *
   * DERIVED, not authored, whenever {@link georeference} is set — see {@link normalizeEnvironment}. A
   * document that says where it is has already said what its gravity is.
   */
  gravityMps2: Vec3;
  /**
   * WHERE THIS WORLD IS — a datum, a geodetic origin and a local frame ({@link GeoReference}).
   *
   * Optional, and most documents have none: a bracket, a gearbox or a robot arm is a thing, not a
   * place, and pretending otherwise would attach a meaningless latitude to every part in the library.
   *
   * What it buys when present: gravity stops being a constant somebody typed and becomes a property of
   * the location (`sim/geodesy.ts`); real captured geometry can be placed by its actual coordinates
   * (`sim/terrain.ts`); and a simulated pose can be reported back as a place somebody could walk to.
   * The Matrix has one — it is the whole difference between a twin of the world and a room with a floor.
   */
  georeference?: GeoReference;
  /**
   * WHEN this world is, and what its air column holds ({@link EnvironmentSolar}) — everything the sun
   * and sky need that the georeference does not already determine. Absent on every existing document,
   * and absent means "this scene has no sky", not "assume noon".
   */
  solar?: EnvironmentSolar;
  /** Uniform bulk medium velocity / wind vector (m/s), world axes. */
  bulkFlowMps: Vec3;
  /** Turbulence intensity u′/U, dimensionless and non-negative. */
  turbulenceIntensity: number;
  /** Integral turbulence length scale (m). */
  turbulenceLengthScaleM: number;
  /** Mean radiant temperature of surrounding surfaces (K). */
  radiativeTemperatureK: number;
  /** Effective convective heat-transfer coefficient (W/(m²·K)). */
  heatTransferCoefficientWPerM2K: number;
  /** Effective convective mass-transfer coefficient (m/s). */
  massTransferCoefficientMPerS: number;
  /** Named constituents keyed by stable, consumer-defined ids such as O2, CO2, or argon. */
  species: Record<string, EnvironmentSpecies>;
  provenance: EnvironmentProvenance;
}

export const DEFAULT_ENVIRONMENT: Readonly<ThreeDEnvironment> = Object.freeze({
  dryBulbTemperatureK: 293.15,
  absolutePressurePa: 101_325,
  relativeHumidity: 0.5,
  gravityMps2: [0, 0, -9.80665] as Vec3,
  bulkFlowMps: [0, 0, 0] as Vec3,
  turbulenceIntensity: 0.05,
  turbulenceLengthScaleM: 0.1,
  radiativeTemperatureK: 293.15,
  heatTransferCoefficientWPerM2K: 5,
  massTransferCoefficientMPerS: 0.005,
  // A convenient ambient-air baseline. Fractions sum to exactly 1; humidity remains a separate boundary
  // condition because RH is temperature-dependent and is not itself a fixed H2O mole fraction.
  species: Object.freeze({
    N2: Object.freeze({
      name: "Nitrogen",
      fraction: 0.78078,
      molarMassKgPerMol: 0.0280134,
    }),
    O2: Object.freeze({
      name: "Oxygen",
      fraction: 0.20946,
      molarMassKgPerMol: 0.0319988,
    }),
    Ar: Object.freeze({
      name: "Argon",
      fraction: 0.00934,
      molarMassKgPerMol: 0.039948,
    }),
    CO2: Object.freeze({
      name: "Carbon dioxide",
      fraction: 0.00042,
      molarMassKgPerMol: 0.0440095,
    }),
  }),
  provenance: Object.freeze({
    source: "built-in ambient baseline",
    method: "nominal indoor air boundary conditions",
    validation: "estimated",
    notes: "Generic initialization only; replace with measured or scenario-specific inputs.",
  }),
});

function finite(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

function vector(value: unknown, fallback: Vec3): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) return [...fallback] as Vec3;
  return [
    finite(value[0], fallback[0], -1e9, 1e9),
    finite(value[1], fallback[1], -1e9, 1e9),
    finite(value[2], fallback[2], -1e9, 1e9),
  ];
}

/**
 * Validate a georeference and derive the gravity it implies, or explain why it cannot be used.
 *
 * Returns an EMPTY result for a georeference that is absent, and a `rejected` reason for one that is
 * malformed or geometrically impossible — this is a SANITIZER (see {@link normalizeEnvironment}), so it
 * must not throw on untrusted document data. The
 * reason is returned alongside so the caller can record it rather than discard it: a georeference that
 * was silently dropped, leaving the world at a default 9.80665, is indistinguishable from one that was
 * never authored.
 */
function deriveGeoreference(geo: GeoReference | undefined): {
  /** Present only when the georeference is usable — a rejected one must not stay on the document. */
  geo?: GeoReference;
  /** Present exactly when `geo` is. */
  gravity?: Vec3;
  /** Why it was unusable, when it was authored but cannot be used. */
  rejected?: string;
} {
  if (!geo || typeof geo !== "object") return {};
  try {
    const g = georeferencedGravity(geo);
    return { geo, gravity: [g[0], g[1], g[2]] as Vec3 };
  } catch (err) {
    return { rejected: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Sanitize the optional solar block. Returns UNDEFINED when nothing usable was authored, so a document
 * that never had a sky does not acquire an empty one — `solar: {}` and no `solar` would then be two
 * spellings of the same absence.
 */
function sanitizeSolar(raw: EnvironmentSolar | undefined): EnvironmentSolar | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const parsed = typeof raw.instantUtc === "string" ? Date.parse(raw.instantUtc) : NaN;
  const out: EnvironmentSolar = {
    // An unparseable instant is DROPPED rather than replaced with "now": a world whose sky silently
    // followed the wall clock would render differently on every run, and this engine's determinism is
    // load-bearing for evals.
    ...(Number.isFinite(parsed) ? { instantUtc: new Date(parsed).toISOString() } : {}),
    ...(raw.ozoneColumnCm == null ? {} : { ozoneColumnCm: finite(raw.ozoneColumnCm, 0.34, 0, 1) }),
    ...(raw.precipitableWaterCm == null
      ? {}
      : { precipitableWaterCm: finite(raw.precipitableWaterCm, 1.42, 0, 20) }),
    ...(raw.aerosolOpticalDepth500 == null
      ? {}
      : { aerosolOpticalDepth500: finite(raw.aerosolOpticalDepth500, 0.084, 0, 5) }),
    ...(raw.angstromAlpha == null ? {} : { angstromAlpha: finite(raw.angstromAlpha, 1.14, -1, 4) }),
    ...(raw.groundAlbedo == null ? {} : { groundAlbedo: finite(raw.groundAlbedo, 0.2, 0, 1) }),
    ...(raw.deltaTSeconds == null
      ? {}
      : { deltaTSeconds: finite(raw.deltaTSeconds, 69, -500, 1000) }),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

/** How far two gravity vectors differ, m/s² — used to notice an authored value the georeference overrode. */
function gravityGap(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * Sanitize partial/untrusted document data into finite SI boundary conditions. If authored species
 * fractions exceed one, all authored fractions are proportionally normalized instead of silently
 * privileging whichever row happened to be last.
 *
 * GRAVITY PRECEDENCE, stated because it is the one field with two possible sources:
 *
 *   1. A valid {@link ThreeDEnvironment.georeference} DERIVES gravity, and wins outright. Saying where
 *      the world is and separately saying what its gravity is are two claims about one fact; the
 *      location is the one that can be checked, so it is the one that counts.
 *   2. Otherwise the authored `gravityMps2` is used, then the default.
 *
 * Case 1 overriding an authored value is never SILENT: the provenance records that gravity was derived,
 * and if the authored value disagreed by more than a milligal the note says by how much. A world that
 * quietly ignored what its author typed would be worse than one that refused it.
 */
export function normalizeEnvironment(
  input: Partial<ThreeDEnvironment> | null | undefined,
): ThreeDEnvironment {
  const sourceSpecies = input?.species ?? DEFAULT_ENVIRONMENT.species;
  const species: Record<string, EnvironmentSpecies> = {};
  for (const [rawId, raw] of Object.entries(sourceSpecies)) {
    const id = rawId.trim();
    if (!id || !raw || typeof raw !== "object") continue;
    const fraction = raw.fraction == null ? undefined : finite(raw.fraction, 0, 0, 1);
    const concentrationMolPerM3 =
      raw.concentrationMolPerM3 == null ? undefined : finite(raw.concentrationMolPerM3, 0, 0, 1e12);
    const molarMassKgPerMol =
      raw.molarMassKgPerMol == null ? undefined : finite(raw.molarMassKgPerMol, 0, 0, 1e6);
    species[id] = {
      name: raw.name?.trim() || id,
      ...(fraction == null ? {} : { fraction }),
      ...(concentrationMolPerM3 == null ? {} : { concentrationMolPerM3 }),
      ...(molarMassKgPerMol == null ? {} : { molarMassKgPerMol }),
    };
  }
  const fractionTotal = Object.values(species).reduce((sum, item) => sum + (item.fraction ?? 0), 0);
  if (fractionTotal > 1) {
    for (const item of Object.values(species)) {
      if (item.fraction != null) item.fraction /= fractionTotal;
    }
  }

  // ── Gravity: derived from the location when there is one (see this function's docs) ──────────────
  const authoredGravity = vector(input?.gravityMps2, DEFAULT_ENVIRONMENT.gravityMps2);
  const geoResult = deriveGeoreference(input?.georeference);
  const derivedGravity = geoResult.gravity ?? null;
  const gravityMps2 = derivedGravity ?? authoredGravity;

  // What the derivation did, appended to whatever the author wrote. Two cases are worth saying out
  // loud: a georeference that was REJECTED (otherwise the world silently sits at 9.80665 and looks
  // authored), and one that OVERRODE a value the author typed.
  const geoNotes: string[] = [];
  if (derivedGravity) {
    geoNotes.push(
      `gravity derived from the WGS84 georeference at ${geoResult.geo!.origin.latDeg.toFixed(4)}°, ` +
        `${geoResult.geo!.origin.lonDeg.toFixed(4)}°, ${geoResult.geo!.origin.heightM.toFixed(0)} m ` +
        `(Somigliana normal gravity + second-order height term). Local gravity ANOMALIES — terrain and ` +
        `density variation, up to ~±0.005 m/s² — are not modelled.`,
    );
    // 1 mGal = 1e-5 m/s², the threshold below which a difference is not a disagreement.
    const gap = gravityGap(authoredGravity, derivedGravity);
    if (gap > 1e-5 && input?.gravityMps2) {
      geoNotes.push(
        `an authored gravity of [${authoredGravity.join(", ")}] was overridden by the georeference ` +
          `(differs by ${gap.toFixed(5)} m/s²).`,
      );
    }
  } else if (geoResult.rejected) {
    geoNotes.push(`georeference REJECTED, gravity NOT derived: ${geoResult.rejected}`);
  }

  const authoredNotes = input?.provenance?.notes?.trim();
  const notes = [authoredNotes, ...geoNotes].filter(Boolean).join(" ");
  const solar = sanitizeSolar(input?.solar);

  return {
    dryBulbTemperatureK: finite(
      input?.dryBulbTemperatureK,
      DEFAULT_ENVIRONMENT.dryBulbTemperatureK,
      0,
      10_000,
    ),
    absolutePressurePa: finite(
      input?.absolutePressurePa,
      DEFAULT_ENVIRONMENT.absolutePressurePa,
      0,
      1e12,
    ),
    relativeHumidity: finite(input?.relativeHumidity, DEFAULT_ENVIRONMENT.relativeHumidity, 0, 1),
    gravityMps2,
    // Only a georeference that actually derived is kept: one that was rejected must not stay on the
    // document claiming to describe a place the frame cannot represent.
    ...(geoResult.geo ? { georeference: geoResult.geo } : {}),
    ...(solar ? { solar } : {}),
    bulkFlowMps: vector(input?.bulkFlowMps, DEFAULT_ENVIRONMENT.bulkFlowMps),
    turbulenceIntensity: finite(
      input?.turbulenceIntensity,
      DEFAULT_ENVIRONMENT.turbulenceIntensity,
      0,
      100,
    ),
    turbulenceLengthScaleM: finite(
      input?.turbulenceLengthScaleM,
      DEFAULT_ENVIRONMENT.turbulenceLengthScaleM,
      0,
      1e9,
    ),
    radiativeTemperatureK: finite(
      input?.radiativeTemperatureK,
      DEFAULT_ENVIRONMENT.radiativeTemperatureK,
      0,
      10_000,
    ),
    heatTransferCoefficientWPerM2K: finite(
      input?.heatTransferCoefficientWPerM2K,
      DEFAULT_ENVIRONMENT.heatTransferCoefficientWPerM2K,
      0,
      1e12,
    ),
    massTransferCoefficientMPerS: finite(
      input?.massTransferCoefficientMPerS,
      DEFAULT_ENVIRONMENT.massTransferCoefficientMPerS,
      0,
      1e9,
    ),
    species,
    provenance: {
      ...(input?.provenance?.source?.trim() ? { source: input.provenance.source.trim() } : {}),
      ...(input?.provenance?.method?.trim() ? { method: input.provenance.method.trim() } : {}),
      ...(input?.provenance?.capturedAt?.trim()
        ? { capturedAt: input.provenance.capturedAt.trim() }
        : {}),
      validation:
        input?.provenance?.validation === "unvalidated" ||
        input?.provenance?.validation === "measured" ||
        input?.provenance?.validation === "validated"
          ? input.provenance.validation
          : input?.provenance?.validation === "estimated"
            ? "estimated"
            : DEFAULT_ENVIRONMENT.provenance.validation,
      ...(notes ? { notes } : {}),
    },
  };
}

/**
 * Set one mole fraction exactly while proportionally rebalancing the other fraction-authored
 * constituents to keep a closed mixture. This avoids order-dependent drift in interactive editors.
 */
export function setEnvironmentSpeciesFraction(
  source: Partial<ThreeDEnvironment> | null | undefined,
  speciesId: string,
  requestedFraction: number,
): ThreeDEnvironment {
  const environment = normalizeEnvironment(source);
  const target = finite(requestedFraction, 0, 0, 1);
  const current = environment.species[speciesId] ?? { name: speciesId };
  const otherEntries = Object.entries(environment.species).filter(
    ([id, species]) => id !== speciesId && species.fraction != null,
  );
  const otherTotal = otherEntries.reduce((sum, [, species]) => sum + (species.fraction ?? 0), 0);
  const remaining = 1 - target;
  const factor = otherTotal > 0 ? remaining / otherTotal : 0;
  const species: Record<string, EnvironmentSpecies> = {
    ...environment.species,
    [speciesId]: { ...current, fraction: target },
  };
  for (const [id, item] of otherEntries) {
    species[id] = { ...item, fraction: (item.fraction ?? 0) * factor };
  }
  return normalizeEnvironment({ ...environment, species });
}

/**
 * A document's boundary conditions. The environment is the one home of gravity: a georeference derives
 * it, else `gravityMps2` states it (`[0, 0, 0]` is a world with no gravity), else the default.
 */
export function environmentForDocument(document: {
  environment?: Partial<ThreeDEnvironment>;
}): ThreeDEnvironment {
  return normalizeEnvironment(document.environment);
}

/**
 * Georeference a document — attach a place, and let its gravity follow.
 *
 * The counterpart of authoring gravity by hand, and mutually exclusive with it by construction: this
 * clears any authored `gravityMps2` before deriving, so the two can never sit on one document
 * disagreeing. `extentM` defaults to a kilometre, which comfortably clears the tangent-plane tolerance
 * at every latitude; a world with terrain should pass the extent its content actually spans
 * (`sim/terrain.ts` `tileExtentM`).
 *
 * Throws on a georeference the frame cannot represent, unlike {@link normalizeEnvironment} which
 * sanitizes: this is the AUTHORING path, and an author who names an impossible place should be told so
 * immediately rather than discovering later that the document does not carry one.
 */
export function georeferenceDocument(
  source: Partial<ThreeDEnvironment> | null | undefined,
  geo: Omit<GeoReference, "datum" | "frame" | "extentM"> &
    Partial<Pick<GeoReference, "datum" | "frame" | "extentM">>,
): ThreeDEnvironment {
  const full: GeoReference = {
    datum: geo.datum ?? "WGS84",
    frame: geo.frame ?? "ENU",
    origin: geo.origin,
    heightDatum: geo.heightDatum,
    extentM: geo.extentM ?? 1_000,
  };
  // Throws here rather than being quietly dropped by the sanitizer below.
  georeferencedGravity(full);
  const { gravityMps2: _dropped, ...rest } = source ?? {};
  return normalizeEnvironment({ ...rest, georeference: full });
}

/**
 * Consumer-friendly mapping from common display units into the authoritative SI schema. This is useful
 * to applets (including Human Body) without importing the 3D UI store or dynamics runtime.
 */
export function environmentFromAmbientInputs(input: {
  dryBulbC?: number;
  absolutePressureKPa?: number;
  relativeHumidityPercent?: number;
  gravityMps2?: Vec3;
  bulkFlowMps?: Vec3;
  species?: Record<string, EnvironmentSpecies>;
  provenance?: Partial<EnvironmentProvenance>;
}): ThreeDEnvironment {
  return normalizeEnvironment({
    dryBulbTemperatureK: input.dryBulbC == null ? undefined : input.dryBulbC + 273.15,
    absolutePressurePa:
      input.absolutePressureKPa == null ? undefined : input.absolutePressureKPa * 1000,
    relativeHumidity:
      input.relativeHumidityPercent == null ? undefined : input.relativeHumidityPercent / 100,
    gravityMps2: input.gravityMps2,
    bulkFlowMps: input.bulkFlowMps,
    species: input.species,
    provenance: {
      validation: input.provenance?.validation ?? "unvalidated",
      ...input.provenance,
    },
  });
}
