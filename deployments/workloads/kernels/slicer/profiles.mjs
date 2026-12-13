// The printer and the slice profiles. The printer is a device definition's `process.print`
// (global/devices/<name>/definition.tsx): its build volume, its nozzle and `slicer_bundles`, the config bundles of
// config/ that are its printer (config/generate.py), one per filament. A resin printer (`technology: "sla"`) has no
// nozzle; its bundle is PrusaSlicer's SLA printer and material, and its slice is a layer archive, not G-code. A profile
// id (the ids the 3D editor offers: packages/applets/3d-design/src/ui/ui/fabApi.ts SLICE_PROFILES) names a filament
// (or a resin) and the few CLI deltas over the bundle. Keep the FDM ids in sync with fabApi.ts.

/**
 * The printer a request that names none is sliced for: the Creality Ender-3 V3 SE, the fleet's printer. These are its
 * definition's values (global/devices/creality-ender3-v3-se/definition.tsx, process.print); a test holds the two
 * equal (tests/workbench/dfm.test.mjs), so the image's default is the definition's.
 */
export const DEFAULT_PRINTER = Object.freeze({
  name: "Creality Ender-3 V3 SE",
  build_mm: [220, 220, 250],
  nozzle_mm: 0.4,
  slicer_bundles: ["ender3-v3-se-pla.ini", "ender3-v3-se-petg.ini"],
});

export const PROFILES = {
  "fdm_pla_0.20_draft": { filament: "PLA", layerHeight: 0.2, fillDensity: 15 },
  "fdm_pla_0.12_fine": { filament: "PLA", layerHeight: 0.12, fillDensity: 20 },
  "fdm_petg_0.20": { filament: "PETG", layerHeight: 0.2, fillDensity: 20 },
  "sla_resin_0.05": { technology: "sla", layerHeight: 0.05 },
};

export const DEFAULT_PROFILE = "fdm_pla_0.20_draft";
/** The profile a request that names none is sliced with, by the printer's technology. */
export const defaultProfileFor = (printer) => (printer?.technology === "sla" ? "sla_resin_0.05" : DEFAULT_PROFILE);

const bad = (message, status = 400, code) => Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

/** A profile by id. An unknown id throws: a typo must never slice the wrong thing. */
export function profileOf(id) {
  const p = PROFILES[id];
  if (!p) throw bad(`unknown slice profile "${id}" — one of ${Object.keys(PROFILES).join(", ")}`);
  return p;
}

const positive = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;

/**
 * The printer a request names (a definition's `process.print` with its `name`), or the default. A printer that does not
 * say its build volume, nozzle and bundles is refused: a slice is never made for a guessed machine.
 */
export function printerOf(asked) {
  if (asked === undefined || asked === null) return DEFAULT_PRINTER;
  if (typeof asked !== "object" || Array.isArray(asked)) throw bad("printer is a device definition's process.print with its name");
  const { name, build_mm, nozzle_mm, slicer_bundles, technology } = asked;
  if (typeof name !== "string" || !name.trim()) throw bad("printer.name: the device's name");
  if (technology !== undefined && technology !== "sla") throw bad(`printer.technology is "sla" for a resin printer, or absent (FDM), not ${JSON.stringify(technology)}`);
  if (!Array.isArray(build_mm) || build_mm.length !== 3 || !build_mm.every(positive)) throw bad("printer.build_mm: [x, y, z] in mm");
  if (technology !== "sla" && !positive(nozzle_mm)) throw bad("printer.nozzle_mm: the nozzle's diameter in mm");
  if (!Array.isArray(slicer_bundles) || !slicer_bundles.length || !slicer_bundles.every((b) => typeof b === "string" && /^[\w.-]+\.ini$/.test(b)))
    throw bad(`${name} names no slicer bundle (process.print.slicer_bundles: files of this slicer's config folder)`);
  return technology === "sla" ? { name, technology, build_mm, slicer_bundles } : { name, build_mm, nozzle_mm, slicer_bundles };
}

const iniValue = (text, key) => new RegExp(`^${key}\\s*=\\s*(.+)$`, "m").exec(text)?.[1]?.trim();

/**
 * What a bundle says of its machine: { technology, printerSettingsId, filament, nozzleMm, buildMm }. Its bed is the
 * extent of its `bed_shape` (a resin printer's: its screen, `display_width` × `display_height`), its height
 * `max_print_height`.
 */
export function bundleMachine(text) {
  const bed = (iniValue(text, "bed_shape") ?? "").split(",").map((p) => p.split("x").map(Number));
  const span = (k) => Math.max(...bed.map((p) => p[k])) - Math.min(...bed.map((p) => p[k]));
  if (iniValue(text, "printer_technology") === "SLA")
    return {
      technology: "sla",
      printerSettingsId: iniValue(text, "printer_settings_id") ?? null,
      filament: null,
      nozzleMm: null,
      buildMm: [Number(iniValue(text, "display_width")), Number(iniValue(text, "display_height")), Number(iniValue(text, "max_print_height"))],
    };
  return {
    technology: "fdm",
    printerSettingsId: iniValue(text, "printer_settings_id") ?? null,
    filament: iniValue(text, "filament_type") ?? null,
    nozzleMm: Number(iniValue(text, "nozzle_diameter")),
    buildMm: bed.length >= 3 && bed.every((p) => p.length === 2 && p.every(Number.isFinite)) ? [span(0), span(1), Number(iniValue(text, "max_print_height"))] : null,
  };
}

/**
 * The bundle of `printer` for `profile`'s filament: the one of its `slicer_bundles` whose filament is the profile's,
 * and whose machine is the printer's (its nozzle and its build volume, to the 0.01 mm). `read(file)` → the bundle's
 * text or null. → { file, text, machine }. A bundle that is missing, or that is another machine, refuses the slice
 * (503 no_config): plausible G-code for the wrong printer is the dangerous outcome.
 */
export async function bundleFor(printer, profileId, read) {
  const { filament, technology = "fdm" } = profileOf(profileId);
  if (technology !== (printer.technology ?? "fdm"))
    throw bad(`the profile ${profileId} is for ${technology === "sla" ? "a resin" : "an FDM"} printer; the ${printer.name} is ${printer.technology === "sla" ? "a resin" : "an FDM"} printer`);
  if (technology === "sla") {
    // A resin printer's bundle is its one printer and resin; it must be that printer's screen and height.
    for (const file of printer.slicer_bundles) {
      const text = await read(file);
      if (text === null) continue;
      const machine = bundleMachine(text);
      if (machine.technology !== "sla" || !machine.buildMm.every((v, i) => Math.abs(v - printer.build_mm[i]) < 0.01))
        throw bad(`${file} is not the ${printer.name}'s: it is ${machine.printerSettingsId ?? "an unnamed printer"} (${machine.technology}, build ${machine.buildMm?.join(" × ") ?? "unknown"} mm), the definition says build ${printer.build_mm.join(" × ")} mm`, 503, "no_config");
      return { file, text, machine };
    }
    throw bad(`the ${printer.name} has no bundle here (${printer.slicer_bundles.join(", ")})`, 503, "no_config");
  }
  const seen = [];
  for (const file of printer.slicer_bundles) {
    const text = await read(file);
    if (text === null) {
      seen.push(`${file}: not in this slicer's config folder`);
      continue;
    }
    const machine = bundleMachine(text);
    if (machine.filament !== filament) {
      seen.push(`${file}: ${machine.filament ?? "no filament_type"}`);
      continue;
    }
    const same = (a, b) => Math.abs(a - b) < 0.01;
    if (!same(machine.nozzleMm, printer.nozzle_mm) || !machine.buildMm || !machine.buildMm.every((v, i) => same(v, printer.build_mm[i])))
      throw bad(`${file} is not the ${printer.name}'s: it is ${machine.printerSettingsId ?? "an unnamed printer"} (nozzle ${machine.nozzleMm} mm, build ${machine.buildMm?.join(" × ") ?? "unknown"} mm), the definition says nozzle ${printer.nozzle_mm} mm, build ${printer.build_mm.join(" × ")} mm`, 503, "no_config");
    return { file, text, machine };
  }
  throw bad(`the ${printer.name} has no ${filament} bundle here (${seen.join("; ")})`, 503, "no_config");
}

/**
 * PrusaSlicer CLI args for a profile id, with per-slice OVERRIDES layered on top.
 *
 * The overrides are the questions a person has at a slicer: thinner layers here, more infill because this part is
 * structural, hotter because the filament is damp. They ride on top of the loaded bundle.
 *
 * An override that is absent passes no flag: the bundle's value stands. The Worker validates the overrides first
 * (deployments/platform/cloudflare/api-worker/src/slice-params.ts); this end refuses what it cannot name.
 */
export function profileArgs(id, overrides = {}, printer = DEFAULT_PRINTER) {
  const p = profileOf(id);
  if (p.technology === "sla") {
    // A resin slice takes its layer and its supports; the rest is the printer's and the resin's (the bundle).
    const other = Object.keys(overrides).filter((k) => !["layerHeightMm", "supports"].includes(k));
    if (other.length) throw bad(`${other.join(", ")}: not a resin printer's setting (a resin slice takes layerHeightMm and supports)`);
    const layerHeight = overrides.layerHeightMm ?? p.layerHeight;
    // A guard against a slip of units, not the machine's bound (the definition's layer_mm is its own).
    if (!Number.isFinite(layerHeight) || layerHeight <= 0 || layerHeight > 0.2) throw bad("a resin layer is more than 0 and at most 0.2 mm");
    const args = [`--layer-height=${layerHeight}`, `--initial-layer-height=${layerHeight}`];
    if (overrides.supports !== undefined) args.push(`--supports-enable=${overrides.supports ? 1 : 0}`, `--pad-enable=${overrides.supports ? 1 : 0}`);
    return args;
  }
  const layerHeight = overrides.layerHeightMm ?? p.layerHeight;
  const fillDensity = overrides.infillPct ?? p.fillDensity;
  // Another nozzle needs its own preset (extrusion widths, retraction); one CLI number cannot change that identity.
  if (overrides.nozzleDiameterMm !== undefined && overrides.nozzleDiameterMm !== printer.nozzle_mm)
    throw bad(`the ${printer.name}'s bundles are for its ${printer.nozzle_mm} mm nozzle`);
  // Creality's preset allows 0.08–0.32 mm layers on the 0.4 mm nozzle: 20–80% of the nozzle.
  const lo = Number((0.2 * printer.nozzle_mm).toFixed(3)), hi = Number((0.8 * printer.nozzle_mm).toFixed(3));
  if (!Number.isFinite(layerHeight) || layerHeight < lo || layerHeight > hi)
    throw bad(`layer height must be ${lo}–${hi} mm for the ${printer.nozzle_mm} mm nozzle`);
  const args = [`--layer-height=${layerHeight}`, `--fill-density=${fillDensity}%`];
  if (overrides.nozzleTempC !== undefined)
    args.push(`--temperature=${overrides.nozzleTempC}`, `--first-layer-temperature=${overrides.nozzleTempC}`);
  if (overrides.bedTempC !== undefined)
    args.push(`--bed-temperature=${overrides.bedTempC}`, `--first-layer-bed-temperature=${overrides.bedTempC}`);
  if (overrides.perimeters !== undefined) args.push(`--perimeters=${overrides.perimeters}`);
  if (overrides.solidLayers !== undefined) {
    args.push(`--top-solid-layers=${overrides.solidLayers}`);
    args.push(`--bottom-solid-layers=${overrides.solidLayers}`);
  }
  if (overrides.speedMmPerSec !== undefined) {
    args.push(`--perimeter-speed=${overrides.speedMmPerSec}`);
    args.push(`--infill-speed=${overrides.speedMmPerSec}`);
  }
  if (overrides.supports !== undefined)
    args.push(`--support-material=${overrides.supports ? 1 : 0}`, "--support-material-auto=1");
  if (overrides.brim !== undefined) args.push(`--brim-width=${overrides.brim ? 5 : 0}`);
  return args;
}
