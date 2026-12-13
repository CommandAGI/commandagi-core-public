/**
 * DATASHEET-CHECKED PARTS (docs/eda-authoring.md § datasheet-checked parts). A part states how its symbol's pinout
 * and its footprint's pads are known, as two of its fields, and its datasheet's package numbers as a third:
 *
 *   Pinout Verified, Footprint Verified   "memory" | "datasheet <url> p. <page>, <YYYY-MM-DD>" | "measured <YYYY-MM-DD>[, <how>]"
 *   Package Dimensions                     "<n> pins, pitch <mm> mm, body <l> x <w> mm"
 *
 * Two checks read them, each only when the circuit declares it (`<check kind="pinout">`, `<check kind="footprint">`):
 *
 *   pinout      every part that has a pinout to get wrong is checked against a datasheet or measured
 *   footprint   the same for its pads, and its footprint's pad count, pitch and body equal its Package Dimensions
 *
 * A part with no pinout to get wrong is a symmetric two-terminal part (at most two pins, none named: a resistor, a
 * test pad), a power symbol, or an ideal part of the simulator. A check that cannot read a number (a footprint that
 * draws no body on its fabrication layer) says so as a finding; it never passes what it did not compare.
 *
 * Pure.
 */
import type { OpGraph } from "@commandagi/document/graph";
import { readParts, type EdaPart } from "./circuit";
import { applyDeclared, circuitChecks, type AcceptStatus, type CircuitCheck } from "./declared-checks";
import { fieldsOf, NAMED_FIELDS } from "../lib/model/kicad-forms";

/** How a pinout or a footprint is known. */
export type Verified =
  | { state: "memory" }
  | { state: "datasheet"; url: string; page: number; date: string }
  | { state: "measured"; date: string; how?: string };

const VERIFIED = /^(?:(memory)|datasheet (https?:\/\/\S+) p\. (\d+), (\d{4}-\d{2}-\d{2})|measured (\d{4}-\d{2}-\d{2})(?:, (.+))?)$/;
const PACKAGE = /^(\d+) pins, pitch (\d+(?:\.\d+)?) mm, body (\d+(?:\.\d+)?) x (\d+(?:\.\d+)?) mm$/;

/** A `Pinout Verified` or `Footprint Verified` value, or null when it is off the grammar. */
export function parseVerified(text: string): Verified | null {
  const m = VERIFIED.exec(text.trim());
  if (!m) return null;
  if (m[1]) return { state: "memory" };
  if (m[2]) return { state: "datasheet", url: m[2], page: Number(m[3]), date: m[4]! };
  return { state: "measured", date: m[5]!, ...(m[6] ? { how: m[6] } : {}) };
}

/** The datasheet's package: its pin count, its pitch and its body (mm), or null when off the grammar. */
export interface PackageDimensions {
  pins: number;
  pitch: number;
  body: [number, number];
}
export function parsePackage(text: string): PackageDimensions | null {
  const m = PACKAGE.exec(text.trim());
  return m ? { pins: Number(m[1]), pitch: Number(m[2]), body: [Number(m[3]), Number(m[4])] } : null;
}

/** What a footprint measures: its pads' count and pitch, and its body when it draws one (`F.Fab` or `B.Fab`). */
export interface FootprintMeasure {
  pads: number;
  /** The smallest centre distance of two pads in one row (equal x or equal y); null with fewer than two in a row. */
  pitch: number | null;
  /** The body's sides, the longer first; null when the footprint draws nothing on a fabrication layer. */
  body: [number, number] | null;
}

const round = (v: number) => Math.round(v * 1000) / 1000;

export function measureFootprint(part: EdaPart): FootprintMeasure {
  const pads = part.params.pins.filter((p) => p.pad);
  const numbers = new Set(pads.map((p) => p.number).filter((n) => n !== ""));
  let pitch: number | null = null;
  for (let i = 0; i < pads.length; i++)
    for (let j = i + 1; j < pads.length; j++) {
      const a = pads[i]!.pad!.at, b = pads[j]!.pad!.at;
      const dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y);
      if (dx > 1e-3 && dy > 1e-3) continue;
      const d = Math.max(dx, dy);
      if (d > 1e-3 && (pitch === null || d < pitch)) pitch = d;
    }
  const points = (part.params.boardArtwork?.graphics ?? []).filter((g) => /\.Fab$/.test(g.layer)).flatMap((g) => [...g.points]);
  let body: [number, number] | null = null;
  if (points.length) {
    const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
    const sides = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)].sort((a, b) => b - a);
    body = [round(sides[0]!), round(sides[1]!)];
  }
  return { pads: numbers.size, pitch: pitch === null ? null : round(pitch), body };
}

/** Whether a part has a pinout and pads that can be wrong (see the module's comment). */
export function needsDatasheet(part: EdaPart): boolean {
  const p = part.params;
  if (p.powerSymbol || p.symbol?.startsWith("Ideal:")) return false;
  return p.pins.length > 2 || p.pins.some((pin) => pin.name && pin.name !== pin.number && pin.name !== "~");
}

export interface PartFinding {
  rule: "pinout_unchecked" | "pinout_unreadable" | "footprint_unchecked" | "footprint_unreadable" | "package_undeclared" | "package_unreadable" | "footprint_absent" | "pad_count" | "pad_pitch" | "body_size" | "body_not_drawn";
  /** `suppressed` when an `<accept>` covers it; its own severity is then `coveredSeverity`. */
  severity: "error" | "warning" | "suppressed";
  coveredSeverity?: "error" | "warning";
  message: string;
  refs: string[];
  suppressedBy?: string;
}
export interface PartCheckReport extends Record<string, unknown> {
  check: CircuitCheck;
  /** The parts the check covered, and how each is known. */
  parts: { ref: string; verified: Verified | null; package?: PackageDimensions | null; measured?: FootprintMeasure }[];
  errors: number;
  warnings: number;
  suppressed: number;
  accepts: AcceptStatus[];
  findings: PartFinding[];
}

/** Pitch is compared to 0.01 mm, a body side to 0.1 mm (a datasheet's nominal against a drawn outline). */
const PITCH_TOLERANCE = 0.01;
const BODY_TOLERANCE = 0.1;

function stated(part: EdaPart, field: string, rule: "pinout" | "footprint", findings: PartFinding[]): Verified | null {
  const ref = part.params.ref;
  const text = fieldsOf(part.params.foreign).get(field);
  const verified = text === undefined ? null : parseVerified(text);
  if (text !== undefined && !verified)
    findings.push({ rule: `${rule}_unreadable`, severity: "error", refs: [ref], message: `${ref}'s ${field} is "${text}": say memory, datasheet <url> p. <page>, <YYYY-MM-DD>, or measured <YYYY-MM-DD>.` });
  else if (!verified || verified.state === "memory")
    findings.push({
      rule: `${rule}_unchecked`,
      severity: "error",
      refs: [ref],
      message: `${ref} (${part.params.value ?? "no value"}): ${verified ? `its ${rule === "pinout" ? "pinout is" : "pads are"} from memory` : `it states no ${field}`}. Check ${rule === "pinout" ? "it" : "them"} against the datasheet (${field}: datasheet <url> p. <page>, <date>) or measure ${rule === "pinout" ? "it" : "them"}.`,
    });
  return verified;
}

function pinoutFindings(parts: EdaPart[], out: PartCheckReport["parts"]): PartFinding[] {
  const findings: PartFinding[] = [];
  for (const part of parts) out.push({ ref: part.params.ref, verified: stated(part, NAMED_FIELDS.pinoutVerified, "pinout", findings) });
  return findings;
}

function footprintFindings(parts: EdaPart[], out: PartCheckReport["parts"]): PartFinding[] {
  const findings: PartFinding[] = [];
  for (const part of parts) {
    const ref = part.params.ref;
    const verified = stated(part, NAMED_FIELDS.footprintVerified, "footprint", findings);
    const text = fieldsOf(part.params.foreign).get(NAMED_FIELDS.packageDimensions);
    const pkg = text === undefined ? null : parsePackage(text);
    const measured = measureFootprint(part);
    out.push({ ref, verified, package: pkg, measured });
    if (text === undefined) {
      findings.push({ rule: "package_undeclared", severity: "error", refs: [ref], message: `${ref} states no Package Dimensions, so its footprint is compared with nothing (packageDimensions: "<n> pins, pitch <mm> mm, body <l> x <w> mm").` });
      continue;
    }
    if (!pkg) {
      findings.push({ rule: "package_unreadable", severity: "error", refs: [ref], message: `${ref}'s Package Dimensions is "${text}": say "<n> pins, pitch <mm> mm, body <l> x <w> mm".` });
      continue;
    }
    if (!measured.pads) {
      findings.push({ rule: "footprint_absent", severity: "error", refs: [ref], message: `${ref} has no pads yet (no footprint is assigned, or no board places it), so its ${pkg.pins} pins are compared with nothing.` });
      continue;
    }
    if (measured.pads !== pkg.pins) findings.push({ rule: "pad_count", severity: "error", refs: [ref], message: `${ref}'s footprint (${part.params.footprint ?? "unnamed"}) has ${measured.pads} numbered pads; its datasheet's package has ${pkg.pins} pins.` });
    if (measured.pitch !== null && Math.abs(measured.pitch - pkg.pitch) > PITCH_TOLERANCE)
      findings.push({ rule: "pad_pitch", severity: "error", refs: [ref], message: `${ref}'s footprint pads are ${measured.pitch} mm apart; its datasheet's pitch is ${pkg.pitch} mm.` });
    const body = [...pkg.body].sort((a, b) => b - a) as [number, number];
    if (!measured.body) findings.push({ rule: "body_not_drawn", severity: "error", refs: [ref], message: `${ref}'s footprint draws no body on a fabrication layer (F.Fab), so its ${body[0]} x ${body[1]} mm body is not compared.` });
    else if (Math.abs(measured.body[0] - body[0]) > BODY_TOLERANCE || Math.abs(measured.body[1] - body[1]) > BODY_TOLERANCE)
      findings.push({ rule: "body_size", severity: "error", refs: [ref], message: `${ref}'s footprint draws a ${measured.body[0]} x ${measured.body[1]} mm body; its datasheet's is ${body[0]} x ${body[1]} mm.` });
  }
  return findings;
}

/**
 * The declared part checks of a circuit (`pinout`, `footprint`), each with its severity and its accepts applied. A
 * circuit that declares neither gives `[]`: these checks run when a design asks for them. `all` runs them anyway, as a
 * release does (a board whose parts nobody checked is not released): then a kind the design did not declare reports
 * its findings at `error`, with no `<accept>` behind it. A circuit with no part that has a pinout to get wrong still
 * gives `[]`, and so does one with no pads anywhere when only the footprint check is left: a schematic nobody has laid
 * out has nothing to compare its pads with.
 */
export function partChecks(graph: OpGraph, { all = false } = {}): PartCheckReport[] {
  const { declared, checks } = circuitChecks(graph);
  if (!declared && !all) return [];
  const everyPart = readParts(graph);
  const parts = everyPart.filter(needsDatasheet);
  if (!parts.length) return [];
  const laidOut = everyPart.some((p) => p.params.pins.some((pin) => pin.pad));
  const reports: PartCheckReport[] = [];
  for (const kind of ["pinout", "footprint"] as const) {
    const asked = checks.some((c) => c.kind === kind);
    if (!asked && (!all || (kind === "footprint" && !laidOut))) continue;
    const covered: PartCheckReport["parts"] = [];
    const found = kind === "pinout" ? pinoutFindings(parts, covered) : footprintFindings(parts, covered);
    if (!asked) {
      const errors = found.filter((f) => f.severity === "error").length;
      reports.push({ check: { id: kind, kind }, parts: covered, errors, warnings: found.length - errors, suppressed: 0, accepts: [], findings: found });
      continue;
    }
    const applied = applyDeclared(graph, kind, found);
    const standing = applied.violations.filter((v) => !v.suppressedBy);
    const errors = standing.filter((v) => v.severity === "error").length;
    reports.push({ check: applied.check!, parts: covered, errors, warnings: standing.length - errors, suppressed: found.length - standing.length, accepts: applied.accepts, findings: applied.violations });
  }
  return reports;
}
