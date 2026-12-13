/**
 * WHAT THIS PRINT WILL COST YOU — time on the machine, and filament off the spool.
 *
 * Both numbers are derived from the G-code and from stated physical facts, and neither is allowed to
 * appear unless it can be derived. That constraint is the whole design of this module: a slicer that
 * shows "about 4 hours" when it does not know is worse than one that shows nothing, because the number
 * is believed, a spool is not changed, and the print fails at 90%.
 *
 * ## Filament
 *
 * A normal slicer emits E in MILLIMETRES OF FILAMENT, so the net E total out of `parseGcode` is a
 * length. Everything else is geometry and a published density:
 *
 *     volume = π · (d/2)² · length          (a cylinder — the filament is one)
 *     mass   = volume · density
 *
 * with `d` the filament diameter the spool is sold as (1.75 mm or 2.85 mm — a fact about the spool, not
 * about the file) and `density` the polymer's, from {@link FILAMENTS}. Nothing here is fitted, tuned or
 * measured against our own output; the arithmetic is checked in `estimate.test.ts` against πr²L
 * computed independently and against published densities.
 *
 * The one configuration this refuses is VOLUMETRIC extrusion (`M200 D<x>`), where E is mm³ and the
 * length interpretation is simply wrong. `parseGcode` detects it and this returns null, which the
 * workspace renders as a stated reason rather than a blank.
 *
 * ## Time
 *
 * `motionSeconds` is Σ distance ÷ commanded feed. It is a LOWER BOUND — see `gcode.ts` — because
 * acceleration, jerk limits and the planner's look-ahead only ever add time, and a segment shorter than
 * the accel ramp never reaches its commanded feed at all. Real firmware also spends time this file
 * cannot see: heat-up, `G4` dwells, filament changes, bed levelling.
 *
 * So the estimate is returned as {@link PrintTimeEstimate} with `atCommandedFeed: true` and the
 * workspace SAYS SO next to the number. It is not padded by a fudge factor to look more like reality:
 * a multiplier tuned on one machine is a made-up number wearing the costume of a measured one, and the
 * honest version of "it will take longer than this" is the sentence, not a coefficient.
 *
 * When any motion was commanded before the program's first F word there is no speed for that distance,
 * so the total would be low by an unknown amount rather than by a bounded one. That returns null.
 */
import type { ParsedGcode } from "./gcode";

/**
 * Filament densities, g/cm³, from the polymers' published values (the figure a filament vendor prints
 * on the spool's datasheet). They are here as DATA, not as a default buried in a function, because a
 * PETG estimate that used PLA's density is wrong by 2.4% and looks completely plausible.
 */
export const FILAMENTS: readonly { id: string; densityGPerCm3: number }[] = [
  { id: "pla", densityGPerCm3: 1.24 },
  { id: "petg", densityGPerCm3: 1.27 },
  { id: "abs", densityGPerCm3: 1.04 },
  { id: "asa", densityGPerCm3: 1.07 },
  { id: "tpu", densityGPerCm3: 1.21 },
  { id: "nylon", densityGPerCm3: 1.14 },
];

/** The two diameters filament is sold in. A machine is built for one of them. */
export const FILAMENT_DIAMETERS_MM: readonly number[] = [1.75, 2.85];

export function filamentById(id: string): (typeof FILAMENTS)[number] | undefined {
  return FILAMENTS.find((f) => f.id === id);
}

/** The material a profile id implies, so a fresh document starts from the profile rather than from a
 *  house default. Unknown profiles yield `undefined` — a guess here is a wrong mass, silently. */
export function filamentIdForProfile(profileId: string): string | undefined {
  const lower = profileId.toLowerCase();
  return FILAMENTS.find((f) => lower.includes(f.id))?.id;
}

export interface FilamentEstimate {
  /** Net filament length pulled off the spool, mm. */
  lengthMm: number;
  /** Its volume, mm³. */
  volumeMm3: number;
  /** Its mass, grams. */
  grams: number;
}

/** Why no filament estimate could be made. Rendered as a sentence; never as a blank or a zero. */
export type FilamentBlocker = "volumetric-e" | "no-extrusion";

export function estimateFilament(
  parsed: Pick<ParsedGcode, "filamentMm" | "volumetricE">,
  spool: { diameterMm: number; densityGPerCm3: number },
): { ok: true; value: FilamentEstimate } | { ok: false; reason: FilamentBlocker } {
  if (parsed.volumetricE) return { ok: false, reason: "volumetric-e" };
  // A cutting or milling program has no extruder at all, and neither does a print whose E axis never
  // moved. Zero is a real answer for the first and a broken file for the second, and this module cannot
  // tell them apart — so it declines instead of reporting "0 g", which reads as a measurement.
  if (!(parsed.filamentMm > 0)) return { ok: false, reason: "no-extrusion" };

  const r = spool.diameterMm / 2;
  const volumeMm3 = Math.PI * r * r * parsed.filamentMm;
  // g/cm³ → g/mm³ is a factor of 1000: 1 cm³ = 1000 mm³.
  const grams = (volumeMm3 / 1000) * spool.densityGPerCm3;
  return { ok: true, value: { lengthMm: parsed.filamentMm, volumeMm3, grams } };
}

export interface PrintTimeEstimate {
  seconds: number;
  /**
   * Always true, and present so no caller can render this number without having read what it is: the
   * time if every move ran at its commanded feed. Acceleration, heat-up and dwells are not in it.
   */
  atCommandedFeed: true;
}

/** Why no time estimate could be made. */
export type PrintTimeBlocker = "no-feed-rate" | "untimed-motion" | "no-motion";

export function estimatePrintTime(
  parsed: Pick<ParsedGcode, "motionSeconds" | "untimedMoveMm" | "extrudeLen">,
): { ok: true; value: PrintTimeEstimate } | { ok: false; reason: PrintTimeBlocker } {
  if (parsed.untimedMoveMm > 0) return { ok: false, reason: "untimed-motion" };
  if (parsed.extrudeLen === 0 && parsed.motionSeconds === 0)
    return { ok: false, reason: "no-motion" };
  if (!(parsed.motionSeconds > 0)) return { ok: false, reason: "no-feed-rate" };
  return { ok: true, value: { seconds: parsed.motionSeconds, atCommandedFeed: true } };
}

/**
 * Seconds → `{ hours, minutes }`, for a catalog message that says "2 h 41 min" in whatever word order
 * its locale uses.
 *
 * Rounded UP to the minute, and hours are not converted to days: a print is a thing you come back to,
 * and "1 d 4 h" reads as a different scale of commitment than "28 h" for the same wait.
 */
export function splitDuration(seconds: number): { hours: number; minutes: number } {
  const total = Math.ceil(seconds / 60);
  return { hours: Math.floor(total / 60), minutes: total % 60 };
}
