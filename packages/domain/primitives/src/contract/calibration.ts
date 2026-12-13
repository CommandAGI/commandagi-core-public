/**
 * The criminal calibration report (kernel k7): the evidence behind an engine's claim that its positive
 * criminal-element findings meet the criminal standard.
 *
 * k7 requires "a valid adopted calibration report for the pinned engine". The report carries the findings, not a
 * self-reported count: every held-out example, the seat that answered it, what the seat found, and the label an
 * independent auditor confirmed. The digest is over those findings, so changing one finding changes the digest and
 * the engine's pin no longer matches. The report travels inside the engine, so it is always available to check and it
 * is public with the RFC that adopted it (k11).
 *
 * This arithmetic bounds precision; it cannot validate the examples, their labels, the auditor's independence or the
 * auditor's honesty. Those are what the independent audit is for (`docs/next.md` § coordination contract review).
 * Pure.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { contractHash } from "./hash";

export const CriminalCalibrationFinding = lazySchema(() => z.object({
  /** The held-out example this finding answers. */
  example: z.string().min(1),
  /** The element that was put to the seat, as the report states it. */
  element: z.string().min(1),
  /** The seat that answered. */
  seat: z.string().min(1),
  /** What the seat found. Only `established` findings are positives; precision is computed over those. */
  finding: z.enum(["established", "not_established"]),
  /** The held-out label the auditor confirmed for the same example and element. */
  heldOut: z.enum(["established", "not_established"]),
}));
export type CriminalCalibrationFinding = z.infer<typeof CriminalCalibrationFinding>;

export const CriminalCalibrationReport = lazySchema(() => z.object({
  /** The engine configuration the examples were answered under: `contractHash("criminal-configuration", …)`. */
  configurationHash: z.string().regex(/^[0-9a-f]{64}$/),
  /** Where the held-out examples come from, so a reader can ask for them. */
  heldOut: z.string().min(1),
  evaluatedAt: z.number().int(),
  validUntil: z.number().int(),
  /** Every finding. A report needs at least 100 positives; a schema floor of 100 examples is the same bound. */
  findings: z.array(CriminalCalibrationFinding).min(100),
}));
export type CriminalCalibrationReport = z.infer<typeof CriminalCalibrationReport>;

/** The content digest an engine pins as `criminalCalibration.reportSha256`. */
export function criminalCalibrationDigest(report: CriminalCalibrationReport): Promise<string> {
  return contractHash("criminal-calibration-report", report);
}

/** Positive findings (the seat found the element established) and how many of them the held-out labels confirm. */
export function calibrationCounts(report: CriminalCalibrationReport): { positives: number; correct: number } {
  const positives = report.findings.filter((f) => f.finding === "established");
  return { positives: positives.length, correct: positives.filter((f) => f.heldOut === "established").length };
}

/** The 95% Wilson lower bound on precision, per mille (unrounded): the figure the criminal standard is compared against. */
export function wilsonLowerPermille(correct: number, positives: number): number {
  if (positives <= 0) return 0;
  const p = correct / positives, z = 1.959963984540054;
  const lower = (p + z * z / (2 * positives) - z * Math.sqrt(p * (1 - p) / positives + z * z / (4 * positives * positives))) / (1 + z * z / positives);
  return lower * 1000;
}
