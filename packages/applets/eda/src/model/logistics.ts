/**
 * A CIRCUIT'S LOGISTICS, CHECKED (docs/formats.md § logistics). A schematic's parts state their suppliers and facets as
 * KiCad property forms (`fieldsOf`, decoded by `@commandagi/world/logistics.js`); a board states how it is made in its
 * `<fab>` (a constraint of the board node). The circuit declares which facets it must state (`<check kind="sourcing" />`
 * …) and accepts one part's finding by its check, rule and reference (`<accept refs={["J9"]}>`). Every rule is
 * `@commandagi/world/logistics.js`'s; this module only reads the circuit into its lines.
 *
 * Pure: no React, no files.
 */
import type { OpGraph } from "@commandagi/document/graph";
import { LOGISTICS_KINDS, logisticsFindings, logisticsOfFields, rollUp, type FabDesign, type LogisticsLine, type RollUp } from "@commandagi/world/logistics.js";
import { partKeys, samePart } from "@commandagi/world/part-identity.js";
import { fieldsOf } from "../lib/model/kicad-forms";
import type { RuleViolation } from "../lib/model/types";
import { projectBoard } from "../lib/model/board-view";
import { boardNode, readParts } from "./circuit";
import { circuitChecks, type AcceptStatus, type CircuitCheck } from "./declared-checks";

/** What the logistics check takes (its agent tool `sch_logistics`: app-eda operations.ts). */
export interface LogisticsOptions {
  /**
   * The product quantities the roll-up prices, each a whole number from 1. Absent: the circuit's cost check's
   * `options.quantities`, else [1].
   * @items {"type": "integer", "minimum": 1}
   */
  quantities?: number[];
  /** The day a last-time-buy is compared with, YYYY-MM-DD. Absent: today. @pattern ^\d{4}-\d{2}-\d{2}$ */
  today?: string;
}

export interface LogisticsFinding {
  check: string;
  kind: string;
  rule: string;
  severity: "error" | "warning";
  message: string;
  /** The parts it is about, by reference; the board's own findings name `board`. */
  refs?: string[];
  data: Record<string, unknown>;
  suppressedBy?: string;
}

export interface LogisticsReport {
  checks: { id: string; kind: string; status: "passed" | "warned" | "failed"; findings: number }[];
  findings: LogisticsFinding[];
  errors: number;
  warnings: number;
  suppressed: number;
  accepts: AcceptStatus[];
  /** The roll-up at the cost check's quantities (default [1]): cost and the critical path. */
  logistics: RollUp;
}

/** The fab a board states (`<fab>`), or null. */
export function fabOf(graph: OpGraph): Record<string, unknown> | null {
  const list = boardNode(graph)?.inputs.constraints;
  const fab = Array.isArray(list) ? (list as Record<string, unknown>[]).find((c) => c.constraint === "fab") : undefined;
  if (!fab) return null;
  const { constraint: _c, ...rest } = fab;
  return rest;
}

/** What the board is made to: its copper layers and thickness, and each width, clearance, drill and ring it asks for. */
function fabDesign(graph: OpGraph): FabDesign {
  const board = projectBoard(graph);
  const list = boardNode(graph)?.inputs.constraints;
  const classes = (Array.isArray(list) ? (list as Record<string, unknown>[]) : []).filter((c) => c.constraint === "netclass");
  const mm = (what: string, v: unknown) => (typeof v === "number" && v > 0 ? [{ what, mm: v }] : []);
  return {
    layers: board.copperLayers().length,
    thickness: board.thickness,
    widths: [...classes.flatMap((c) => mm(`net class ${String(c.name)} width`, c.width)), ...board.tracks().map((t) => ({ what: `a track on ${t.layer}${t.uuid ? ` (${t.uuid})` : ""}`, mm: t.widthMm }))],
    spaces: classes.flatMap((c) => mm(`net class ${String(c.name)} clearance`, c.clearance)),
    drills: [...classes.flatMap((c) => mm(`net class ${String(c.name)} via drill`, c.viaDrill)), ...board.vias().map((v) => ({ what: `a via at (${v.at.x}, ${v.at.y})`, mm: v.drill }))],
    rings: [
      ...classes.flatMap((c) => (typeof c.viaDiameter === "number" && typeof c.viaDrill === "number" ? [{ what: `net class ${String(c.name)} via ring`, mm: (c.viaDiameter - c.viaDrill) / 2 }] : [])),
      ...board.vias().map((v) => ({ what: `the ring of a via at (${v.at.x}, ${v.at.y})`, mm: (v.size - v.drill) / 2 })),
    ],
  };
}

/**
 * The circuit's parts as lines, and its board when it has one. A power symbol, a simulation source (a part with an
 * excitation) and a part its footprint excludes from the BOM (a test point) are nothing bought.
 */
export function circuitLines(graph: OpGraph): LogisticsLine[] {
  const lines: LogisticsLine[] = [];
  for (const part of readParts(graph)) {
    const p = part.params;
    if (p.powerSymbol || p.excitation !== undefined || /^Ideal:[VI]$/.test(p.symbol ?? "") || p.attr?.includes("exclude_from_bom")) continue;
    const fields = fieldsOf(p.foreign);
    const { data } = logisticsOfFields(fields);
    const partNumber = fields.get("CommandAGI IPN") ?? fields.get("MPN");
    lines.push({
      id: p.ref, name: p.ref, ...(partNumber ? { partNumber } : {}), qty: 1, kind: "part", made: false,
      data: { process: "purchased", ...(fields.get("Manufacturer") ? { manufacturer: fields.get("Manufacturer") } : {}), ...(fields.get("MPN") ? { mpn: fields.get("MPN") } : {}), ...data },
    });
  }
  const board = boardNode(graph);
  if (board) lines.push({ id: "board", name: typeof board.label === "string" && board.label ? board.label : "the board", qty: 1, kind: "board", made: true, data: {} });
  return lines;
}

/**
 * Each part's keys on a tab's linked selection (docs/regions.md § linked selection), by its reference: `id:<ref>`, and
 * the `pn:` and `mpn:` of its line, so the roll-up's line of a part number (its first part's reference) names every
 * part of that number. Read from `circuitLines`, the lines the roll-up is made of. A part nothing buys has none.
 */
export function circuitPartKeys(graph: OpGraph): Map<string, string[]> {
  return new Map(
    circuitLines(graph)
      .filter((l) => l.kind === "part")
      .map((l) => [l.id, partKeys({ id: l.id, partNumber: l.partNumber, mpn: l.data.mpn as string | undefined })]),
  );
}

/** The references a selection's keys name. */
export function refsNamed(keys: ReadonlyMap<string, readonly string[]>, selection: readonly string[]): string[] {
  if (!selection.length) return [];
  return [...keys].filter(([, k]) => samePart(k as string[], selection as string[])).map(([ref]) => ref);
}

/** The roll-up of a circuit at `quantities` (default: its cost check's, else [1]). */
export function circuitRollUp(graph: OpGraph, quantities?: number[]): RollUp {
  const cost = circuitChecks(graph).checks.find((c) => c.kind === "cost");
  const q = quantities ?? (Array.isArray(cost?.options?.quantities) ? (cost!.options!.quantities as number[]) : [1]);
  return rollUp(circuitLines(graph), { quantities: q, fab: fabOf(graph) });
}

const isLogistics = (c: CircuitCheck) => (LOGISTICS_KINDS as string[]).includes(c.kind);

/**
 * The logistics checks a circuit declares, run: each finding with the parts it names, the circuit's accepts applied,
 * and the roll-up. A circuit that declares none has none run and still has its roll-up.
 */
export function circuitLogistics(graph: OpGraph, { today, quantities }: { today?: string; quantities?: number[] } = {}): LogisticsReport {
  const { checks: declared, accepted } = circuitChecks(graph);
  const checks = declared.filter(isLogistics);
  const lines = circuitLines(graph);
  const fab = fabOf(graph);
  const board = lines.find((l) => l.kind === "board");
  let design: FabDesign | undefined;
  const designOf = () => (design ??= board ? fabDesign(graph) : {});
  const rollup = circuitRollUp(graph, quantities);
  const findings: LogisticsFinding[] = [];
  for (const check of checks) {
    const found = logisticsFindings(check.kind, {
      options: check.options ?? {},
      lines,
      fab: fab ? { ...fab, ...(check.kind === "process" ? { design: designOf() } : {}), hasParts: lines.some((l) => l.kind === "part") } : null,
      rollup: check.kind === "cost" ? rollup : null,
      ...(today ? { today } : {}),
    });
    for (const f of found)
      findings.push({
        check: check.id, kind: check.kind, rule: f.rule, message: f.message, data: f.data,
        severity: check.severity === "warning" && f.severity === "error" ? "warning" : f.severity,
        ...(f.line ? { refs: [f.line] } : {}),
      });
  }
  const accepts: AcceptStatus[] = [];
  for (const a of accepted.filter((x) => checks.some((c) => c.id === x.check))) {
    if (!a.reason?.trim()) {
      accepts.push({ id: a.id, status: "refused", reason: "it gives no reason" });
      continue;
    }
    let used = false;
    for (const f of findings) {
      if (f.suppressedBy || f.check !== a.check || f.rule !== a.rule) continue;
      // A logistics finding is one part's: an accept names the parts it covers, any of them.
      if (a.refs && !a.refs.some((r) => f.refs?.includes(r))) continue;
      f.suppressedBy = a.id;
      used = true;
    }
    accepts.push({ id: a.id, status: used ? "used" : "unused" });
  }
  const standing = findings.filter((f) => !f.suppressedBy);
  return {
    checks: checks.map((c) => {
      const mine = standing.filter((f) => f.check === c.id);
      return { id: c.id, kind: c.kind, status: mine.some((f) => f.severity === "error") ? "failed" : mine.length ? "warned" : "passed", findings: mine.length };
    }),
    findings,
    errors: standing.filter((f) => f.severity === "error").length,
    warnings: standing.filter((f) => f.severity === "warning").length,
    suppressed: findings.length - standing.length,
    accepts,
    logistics: rollup,
  };
}

/**
 * The circuit's logistics findings as the board editor's DRC list shows them, beside the design rules: the rule as
 * `<kind>: <rule>`, the parts it names as its items, an accepted one with its accept.
 */
export function logisticsViolations(graph: OpGraph): (RuleViolation & { suppressedBy?: string })[] {
  return circuitLogistics(graph).findings.map((f) => ({
    severity: f.severity,
    rule: `${f.kind}: ${f.rule}`,
    message: f.message,
    ...(f.refs ? { items: f.refs } : {}),
    ...(f.suppressedBy ? { suppressedBy: f.suppressedBy } : {}),
  }));
}
