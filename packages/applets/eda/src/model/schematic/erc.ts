/**
 * THE ELECTRICAL RULE CHECK OF A CIRCUIT, AS DATA (docs/eda-authoring.md § checks with no editor open).
 *
 * One function for the sheet's Run ERC button, the `erc` operation (`sch_erc`) and an analysis's precondition. It
 * reads the circuit's netlist and nothing drawn: a circuit in code states what is connected, so the check needs no
 * editor and no KiCad file. A circuit that carries a KiCad schematic and has no sheet of its own (a KiCad import) is
 * checked on that drawing's connectivity instead, with its no-connect markers.
 *
 * The rules are this repository's (`lib/engine/erc.ts`: open pins, pin types that conflict on a net, a power input
 * that no power output drives, an input that nothing drives, a pin marked or typed no-connect that is connected;
 * and here: a part not placed on the sheet, a reference that names two parts, a `noConnect` that names no pin, a
 * sheet with no part; and `../package-pins.ts`: a pin map that is not its footprint's package's), and the result
 * says so (`engine`). For pin types they give KiCad's answer at its default severities, pair by pair (`lib/engine/erc-kicad.test.ts`). A part's `noConnect` is its no-connect markers. It is not
 * KiCad's ERC: `kicad-cli sch erc` reads a `.kicad_sch`, and a circuit in code has none (`exportKicadSch`).
 *
 * Each violation names the pins it is about and the code elements that declare their parts (`elements`: the file,
 * the tag, the line), read from the `meta.source` each declared node carries.
 *
 * PURE.
 */
import type { GraphNode, OpGraph } from "@commandagi/document/graph";
import { documentNetlist, readParts } from "../circuit";
import { exportKicadSch } from "../kicad-export";
import { runErc, runNetlistErc } from "../../lib/engine/erc";
import { acceptFindings, applyDeclared, duplicateChecks, skippedChecks, strayAccepts, type AcceptStatus } from "../declared-checks";
import { SchDocument } from "../../lib/model/sch-doc";
import type { RuleViolation } from "../../lib/model/types";
import { partIndex } from "./bind";
import { hasSheet, readPlacements } from "./sheet";
import { packagePinFindings } from "../package-pins";

/** What an electrical rule check takes (its op panel, its agent tool `sch_erc`: app-eda operations.ts). */
export interface ErcOptions {
  /**
   * List the warnings too. Off: only the errors are listed; the counts still say how many warnings there are.
   * @default true
   */
  warnings?: boolean;
}

/** The name of the rule engine: this repository's rules over the netlist. */
export const ERC_ENGINE = "commandagi-netlist-rules";

/** A pin a violation is about: its part's reference, its number, and its name and electrical type when it has them. */
export interface ErcPin {
  ref: string;
  pin: string;
  name?: string;
  type?: string;
}
/** The code element that declares a part a violation is about. */
export interface ErcElement {
  ref: string;
  /** The file, by its path from the opened file's folder, when the caller knows the circuit's files. */
  file?: string;
  tag: string;
  line: number;
  column: number;
}
export interface ErcViolation {
  rule: string;
  /** `suppressed` when an `<accept>` covers it; its own severity is then `coveredSeverity`. */
  severity: "error" | "warning" | "suppressed";
  coveredSeverity?: "error" | "warning";
  message: string;
  /** The net it is on. */
  net?: string;
  pins: ErcPin[];
  elements: ErcElement[];
  /** The `<accept>` of the circuit's code that accepts it: it stays listed and is not counted. */
  suppressedBy?: string;
}
export interface ErcReport extends Record<string, unknown> {
  engine: typeof ERC_ENGINE;
  /** What states the connections: the circuit's code, or the KiCad schematic it carries. */
  connectivity: "circuit" | "kicad-schematic";
  /** Every violation found, listed or not. */
  count: number;
  /** The violations no `<accept>` covers, by severity (after the declared check's `severity`). */
  errors: number;
  warnings: number;
  /** Violations an `<accept>` covers. */
  suppressed: number;
  /** The circuit's `<accept>` entries for this check: used, unused, or refused with the reason. */
  accepts: AcceptStatus[];
  /** Checks the circuit declares that no engine here runs (a circuit runs erc, drc, pinout and footprint). */
  skipped: { id: string; kind: string; reason: string }[];
  violations: ErcViolation[];
}

/** The rule violations of a circuit with a sheet or stored nets: the netlist's, and the sheet's own. */
export function checkCircuit(graph: OpGraph): RuleViolation[] {
  const parts = readParts(graph);
  // A part's `noConnect` names the pins it leaves open on purpose, as a no-connect marker does on a drawing.
  const marked = new Set(parts.flatMap((p) => (p.params.noConnect ?? []).map((number) => `${p.params.ref}.${number}`)));
  const out = runNetlistErc(documentNetlist(graph), [], [], marked);
  for (const p of parts)
    for (const number of p.params.noConnect ?? [])
      if (p.params.pins.length && !p.params.pins.some((pin) => pin.number === number))
        out.push({ severity: "error", rule: "noconnect_unknown_pin", message: `${p.params.ref} marks pin ${number} as left open, and it has no pin ${number}.`, items: [p.node.id], pins: [{ ref: p.params.ref, pin: "" }] });
  // A netlist circuit has no sheet: its parts are not placed anywhere, and that is no fault.
  if (hasSheet(graph)) {
    const placed = new Set(readPlacements(graph, partIndex(graph)).map((p) => p.part?.node.id));
    for (const p of parts)
      if (!placed.has(p.node.id))
        out.push({ severity: "error", rule: "unplaced_symbol", message: `${p.params.ref} has not been placed on the schematic.`, items: [p.node.id], pins: [{ ref: p.params.ref, pin: "" }] });
  }
  // A pin on no net is open, as KiCad's ERC says of it (`pin_not_connected`), whatever declares its part: a library
  // part, a `component()` call, a part on a sheet. Only a `noConnect`, a free or no-connect pin type, or a further pad
  // of a pin is open without an error, and a pad of no number (a mounting hole's drill) is no pin. A floating part never
  // passes (microfab EDA-21).
  const onNet = new Set(documentNetlist(graph).nets.flatMap((n) => n.nodes.map((x) => `${x.ref}.${x.pin}`)));
  const sheet = hasSheet(graph);
  for (const p of parts) {
    for (const pin of p.params.pins) {
      const key = `${p.params.ref}.${pin.number}`;
      if (pin.padOf !== undefined || pin.number === "" || onNet.has(key) || marked.has(key) || pin.sym?.type === "free" || pin.sym?.type === "no_connect") continue;
      // A library part of a circuit with no sheet has only the pins a stored net names: a sheet is how to wire the rest.
      const hint = !sheet && p.params.library ? `${p.params.ref} is not on the sheet: give it schX and schY` : "wire it, or name it in the part's noConnect";
      out.push({ severity: "error", rule: "unconnected_pin", message: `Pin not connected: ${p.params.ref} pin ${pin.number}${pin.name ? ` (${pin.name})` : ""} (${hint})`, items: [key], pins: [{ ref: p.params.ref, pin: pin.number, ...(pin.name ? { name: pin.name } : {}), ...(pin.sym?.type ? { type: pin.sym.type } : {}) }] });
    }
  }
  // A part whose pins are another package's map (docs/eda-authoring.md § a pin map is its package's): every net is
  // whole and every pad where its footprint puts it, and the part does not work.
  out.push(...packagePinFindings(parts));
  if (!parts.length) out.push({ severity: "error", rule: "empty_sheet", message: "The schematic has no components.", items: [] });
  // A reference names one part. Two parts of one reference (a child sheet used twice with the same names) read as
  // one part to every list after this one: the netlist's pins, the board's placement, the bill of materials.
  const named = new Map<string, number>();
  for (const p of parts) named.set(p.params.ref, (named.get(p.params.ref) ?? 0) + 1);
  for (const [ref, count] of named)
    if (count > 1) out.push({ severity: "error", rule: "duplicate_reference", message: `${ref} names ${count} parts: a reference names one part.`, items: [ref], pins: [{ ref, pin: "" }] });
  return out;
}

/** The KiCad schematic a circuit carries when it is all the circuit has of a schematic (no sheet of its own). */
function carriedDrawing(graph: OpGraph): string | null {
  return hasSheet(graph) ? null : exportKicadSch(graph);
}

/**
 * The check's report. `fileOf` names the file a declared node is in (the circuit's files are the caller's to know);
 * without it an element has its tag and line only.
 */
export function ercReport(graph: OpGraph, options: ErcOptions = {}, fileOf?: (node: GraphNode) => string | undefined): ErcReport {
  const drawing = carriedDrawing(graph);
  const found = drawing != null ? runErc(SchDocument.parse(drawing)) : checkCircuit(graph);
  const byRef = new Map<string, GraphNode[]>();
  for (const p of readParts(graph)) byRef.set(p.params.ref, [...(byRef.get(p.params.ref) ?? []), p.node]);
  // Every element that declares a part of this reference (more than one only when the reference is used twice).
  const element = (ref: string): ErcElement[] =>
    (byRef.get(ref) ?? []).flatMap((node) => {
      const source = node.meta?.source as { tag?: unknown; line?: unknown; column?: unknown } | undefined;
      if (!source || typeof source.tag !== "string" || typeof source.line !== "number") return [];
      const file = fileOf?.(node);
      return [{ ref, ...(file ? { file } : {}), tag: source.tag, line: source.line, column: typeof source.column === "number" ? source.column : 0 }];
    });
  const all: ErcViolation[] = found.map((v) => {
    const pins = (v.pins ?? []).map((p) => (p.pin ? p : { ref: p.ref, pin: "" }));
    const refs = [...new Set(pins.map((p) => p.ref))];
    return {
      rule: v.rule,
      severity: v.severity,
      message: v.message,
      ...(v.net ? { net: v.net } : {}),
      pins: pins.filter((p) => p.pin),
      elements: refs.flatMap(element),
    };
  });
  const stray = strayAccepts(graph);
  for (const s of stray) all.push({ rule: s.rule, severity: s.severity, message: s.message, pins: [], elements: [] });
  for (const d of duplicateChecks(graph)) all.push({ rule: d.rule, severity: d.severity, message: d.message, pins: [], elements: [] });
  const declared = applyDeclared(graph, "erc", all);
  // An accept that is refused here as a stray one is already an error; the rest that cover nothing are warnings.
  const strayIds = new Set(stray.map((s) => s.accept));
  const unused = acceptFindings(declared.accepts.filter((a) => !strayIds.has(a.id))).map((a) => ({ ...a, pins: [], elements: [] }));
  declared.violations.push(...unused);
  all.push(...unused);
  const standing = declared.violations.filter((v) => !v.suppressedBy);
  const errors = standing.filter((v) => v.severity === "error").length;
  return {
    engine: ERC_ENGINE,
    connectivity: drawing != null ? "kicad-schematic" : "circuit",
    count: all.length,
    errors,
    warnings: standing.length - errors,
    suppressed: all.length - standing.length,
    accepts: [...declared.accepts, ...stray.map((s) => ({ id: s.accept, status: "refused" as const, reason: s.message }))],
    skipped: skippedChecks(graph),
    violations: (options.warnings === false ? declared.violations.filter((v) => (v.coveredSeverity ?? v.severity) === "error") : declared.violations).slice(0, 500),
  };
}
