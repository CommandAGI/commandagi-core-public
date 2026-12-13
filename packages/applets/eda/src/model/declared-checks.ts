/**
 * THE CHECKS A CIRCUIT DECLARES, APPLIED (`<check>` and `<accept>` in its code: the SDK's `design/circuit-checks.ts`
 * keeps them in the graph's `meta`). A circuit's checks are the electrical rule check (`erc`), on a board the design
 * rule check (`drc`), and when declared the datasheet checks of its parts (`pinout`, `footprint`:
 * `./part-checks.ts`); a `<check>` of another kind is skipped with its reason, never passed. A check declared
 * `severity="warning"` reports its errors as warnings. An `<accept>` suppresses the findings of its check and rule
 * that it matches; a suppressed finding stays in the report with `suppressedBy`, its severity `suppressed` and the
 * severity it had in `coveredSeverity` (as a 3D document's report says it), so a count by severity counts it nowhere. A region larger than 5 % of the
 * board (or 100 mm² where the board has no size) is refused and suppresses nothing.
 *
 * Pure.
 */
import type { OpGraph } from "@commandagi/document/graph";
import { LOGISTICS_KINDS } from "@commandagi/world/logistics.js";

export interface CircuitCheck {
  id: string;
  kind: string;
  severity?: "error" | "warning";
  /** A logistics check's own fields (the cost check's `quantities`). */
  options?: Record<string, unknown>;
}
export interface CircuitAccept {
  id: string;
  check: string;
  rule: string;
  refs?: string[];
  net?: string;
  region?: { min: [number, number]; max: [number, number] };
  reason: string;
}
export interface AcceptStatus {
  id: string;
  status: "used" | "unused" | "refused";
  reason?: string;
}

/** The kinds of check a circuit runs: its rules, its parts against their datasheets, the logistics kinds
 * (`model/logistics.ts`), and KiCad's own DRC or ERC (`kicad`, `model/kicad-check.ts`: `commandagi kicad check`). */
export const CIRCUIT_CHECK_KINDS = ["erc", "drc", "pinout", "footprint", "kicad", ...LOGISTICS_KINDS] as const;

/** What a circuit's code declares: its checks (none declared: erc, and drc on a board) and its accepts. */
export function circuitChecks(graph: OpGraph, board = false): { declared: boolean; checks: CircuitCheck[]; accepted: CircuitAccept[] } {
  const meta = graph.meta ?? {};
  const declared = Array.isArray(meta.checks) && meta.checks.length > 0;
  const checks = declared ? (meta.checks as CircuitCheck[]) : [{ id: "erc", kind: "erc" }, ...(board ? [{ id: "drc", kind: "drc" }] : [])];
  return { declared, checks, accepted: Array.isArray(meta.accepted) ? (meta.accepted as CircuitAccept[]) : [] };
}

/** The checks a circuit declares that no engine here runs, each with why. */
export function skippedChecks(graph: OpGraph): { id: string; kind: string; reason: string }[] {
  return circuitChecks(graph).checks
    .filter((c) => !(CIRCUIT_CHECK_KINDS as readonly string[]).includes(c.kind))
    .map((c) => ({ id: c.id, kind: c.kind, reason: `a circuit runs ${CIRCUIT_CHECK_KINDS.join(", ")}; no check of the kind ${c.kind} runs on it` }));
}

interface Violation {
  rule: string;
  severity: "error" | "warning" | "suppressed";
  net?: string;
  pins?: { ref: string }[];
  /** The parts a design rule finding is about. */
  refs?: string[];
  at?: { x: number; y: number };
  suppressedBy?: string;
}

/** A finding with the declarations applied: a covered one has the severity `suppressed` and its own in `coveredSeverity`. */
export type Declared<V extends Violation> = Omit<V, "severity" | "coveredSeverity"> & { severity: V["severity"] | "suppressed"; suppressedBy?: string; coveredSeverity?: Exclude<V["severity"], "suppressed"> };

/**
 * The findings of one kind of check with the circuit's declarations applied: the declared severity, then each accept
 * of a check of that kind. `boardArea` bounds an accept's region (mm²).
 */
export function applyDeclared<V extends Violation>(graph: OpGraph, kind: (typeof CIRCUIT_CHECK_KINDS)[number], violations: readonly V[], boardArea: number | null = null): { check: CircuitCheck | null; violations: Declared<V>[]; accepts: AcceptStatus[] } {
  const { checks, accepted } = circuitChecks(graph, kind === "drc");
  const check = checks.find((c) => c.kind === kind) ?? null;
  const out: Declared<V>[] = violations.map((v) => ({ ...v, ...(check?.severity === "warning" && v.severity === "error" ? { severity: "warning" as const } : {}) }));
  const accepts: AcceptStatus[] = [];
  if (!check) return { check, violations: out, accepts };
  const cover = (v: Declared<V>, by: string) => {
    v.suppressedBy = by;
    v.coveredSeverity = v.severity as Exclude<V["severity"], "suppressed">;
    v.severity = "suppressed";
  };
  for (const a of accepted.filter((x) => x.check === check.id)) {
    const refused = refusal(a, boardArea);
    if (refused) {
      accepts.push({ id: a.id, status: "refused", reason: refused });
      continue;
    }
    let used = false;
    for (const v of out) {
      if (v.suppressedBy || v.rule !== a.rule) continue;
      const refs = new Set([...(v.pins ?? []).map((p) => p.ref), ...(v.refs ?? [])]);
      if (a.refs && !a.refs.every((r) => refs.has(r))) continue;
      if (a.net !== undefined && v.net !== a.net) continue;
      if (a.region && !(v.at && v.at.x >= Math.min(a.region.min[0], a.region.max[0]) && v.at.x <= Math.max(a.region.min[0], a.region.max[0]) && v.at.y >= Math.min(a.region.min[1], a.region.max[1]) && v.at.y <= Math.max(a.region.min[1], a.region.max[1]))) continue;
      cover(v, a.id);
      used = true;
    }
    accepts.push({ id: a.id, status: used ? "used" : "unused" });
  }
  return { check, violations: out, accepts };
}

function refusal(a: CircuitAccept, boardArea: number | null): string | null {
  if (!a.reason?.trim()) return "it gives no reason";
  if (!a.region) return null;
  const area = Math.abs(a.region.max[0] - a.region.min[0]) * Math.abs(a.region.max[1] - a.region.min[1]);
  const bound = boardArea !== null && boardArea > 0 ? 0.05 * boardArea : 100;
  return area > bound ? `its region is ${Number(area.toFixed(1))} mm², more than ${boardArea ? "5 % of the board" : "100 mm² (the board has no size)"} (${Number(bound.toFixed(1))} mm²)` : null;
}

/**
 * The accepts that name no check of the circuit (as a 3D document's do, CORE-63): a misnamed check covers nothing
 * and nothing else says so, so each is an error, reported with the electrical rule check that every circuit runs.
 */
export function strayAccepts(graph: OpGraph): { accept: string; rule: "accept-unknown-check"; severity: "error"; message: string }[] {
  const { checks, accepted } = circuitChecks(graph, true);
  const ids = checks.map((c) => c.id);
  return accepted
    .filter((a) => !ids.includes(a.check))
    .map((a) => ({ accept: a.id, rule: "accept-unknown-check", severity: "error", message: `<accept id="${a.id}">: check "${a.check}" is not a check of this circuit (its checks: ${ids.join(", ")}); it accepts nothing` }));
}

/**
 * Two checks of one kind under two ids: findings meet the first and its accepts, so the second would judge nothing. Each is an error,
 * reported with the electrical rule check that every circuit runs.
 */
export function duplicateChecks(graph: OpGraph): { rule: "duplicate-check"; severity: "error"; message: string }[] {
  const { checks } = circuitChecks(graph, true);
  // A board's graph joins its schematic's declarations, so one id declared on both sheets is the same check.
  return checks
    .filter((c, i) => checks.findIndex((x) => x.kind === c.kind) !== i && !checks.slice(0, i).some((x) => x.kind === c.kind && x.id === c.id))
    .map((c) => {
      const first = checks.find((x) => x.kind === c.kind)!;
      return { rule: "duplicate-check", severity: "error", message: `check "${c.id}" is a second check of the kind ${c.kind} (the first is "${first.id}"): only the first judges findings and takes accepts` };
    });
}

/** An accept that covers nothing, or is refused, is a warning of its own: a stale or misdrawn accept hides nothing and says so. */
export function acceptFindings(accepts: readonly AcceptStatus[]): { rule: "accept-unused" | "accept-refused"; severity: "warning"; message: string }[] {
  return accepts
    .filter((a) => a.status !== "used")
    .map((a) => ({
      rule: a.status === "refused" ? "accept-refused" : "accept-unused",
      severity: "warning",
      message: a.status === "refused" ? `<accept id="${a.id}"> is refused: ${a.reason}` : `<accept id="${a.id}"> covers no finding (check its rule, refs, net and region)`,
    }));
}
