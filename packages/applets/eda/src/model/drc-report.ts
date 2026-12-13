/**
 * THE BOARD'S DESIGN RULE CHECK, AS DATA (docs/eda-authoring.md § checks with no editor open).
 *
 * One function for the DRC operation (`pcb_drc`), the editor's checks panel and a host's check of a circuit in a
 * folder: the board's rules, the check's severities and accepts the code declares, and each violation's code elements
 * (the trace, via or pour; a pad's component). It reads the board and nothing drawn, so a board in code is checked
 * with no editor (`commandagi check`, the platform's check of an account's home).
 *
 * PURE.
 */
import type { OpGraph } from "@commandagi/document/graph";
import { runDrc, type DrcRules } from "../lib/engine/drc";
import type { DocumentBoard } from "../lib/model/board-view";
import { boardDesignRules } from "../lib/layout/checks";
import { constraintModel } from "../lib/layout/constraints";
import { acceptFindings, applyDeclared } from "./declared-checks";

/** One element of the board's code a violation is about: its tag and line, and a part's reference. */
export interface DrcElement {
  ref?: string;
  file?: string;
  tag: string;
  line: number;
  column: number;
}

/** What the design rule check found, its counts, what the board's code suppressed, and its accepts. */
export interface DrcReport {
  count: number;
  errors: number;
  warnings: number;
  suppressed: number;
  accepts: { id: string; status: string; reason?: string }[];
  violations: (Record<string, unknown> & { severity: string; rule: string; message: string; elements: DrcElement[] })[];
}

/**
 * The board file's elements that declare `nodes` (a conductor's own element; for a part, its `<component>`), each once:
 * its tag and line from the `meta` a run leaves on each declared node, and the part's reference. A node the board's
 * code does not declare (a KiCad import, the editor's unsaved copper) has no element.
 */
export function boardElements(graph: OpGraph, nodes: readonly string[], file?: string): DrcElement[] {
  const out = new Map<string, DrcElement>();
  for (const id of nodes) {
    const node = graph.nodes[id];
    const part = typeof node?.inputs.ref === "string";
    // A part's element here is its `<component>`; its own `meta.source` is the schematic's line, another file's.
    const source = (part ? node?.meta?.boardSource : node?.meta?.source) as { tag?: unknown; line?: unknown; column?: unknown } | undefined;
    if (!node || !source || typeof source.tag !== "string" || typeof source.line !== "number") continue;
    out.set(id, { ...(part ? { ref: node.inputs.ref as string } : {}), ...(file ? { file } : {}), tag: source.tag, line: source.line, column: typeof source.column === "number" ? source.column : 0 });
  }
  return [...out.values()];
}

/** `limit`: how many violations the report lists (the count says how many there are). */
export function drcReport(board: DocumentBoard, rules?: Partial<DrcRules>, options: { file?: string; limit?: number } = {}): DrcReport {
  // The fill the view holds is copper a plot writes, so the check covers it (`runDrc`). The check does not make one:
  // the board view holds the fill a Fill zones run left in it, and that is what a stale fill is about.
  const found = runDrc(board, rules, boardDesignRules(board.graph)).map((v) => {
    const elements = boardElements(board.graph, v.nodes ?? [], options.file);
    const refs = elements.flatMap((e) => (e.ref ? [e.ref] : []));
    return { ...v, elements, ...(refs.length ? { refs } : {}) };
  });
  const box = board.bbox();
  const area = Number.isFinite(box.maxX - box.minX) ? (box.maxX - box.minX) * (box.maxY - box.minY) : null;
  // A constraint that names a net or a part the circuit does not have leaves the net on the default rule: an error
  // here, not only in layout and route (`constraintModel`'s problems).
  const problems = constraintModel(board.graph).problems.map((message) => ({ severity: "error" as const, rule: "constraint", message, elements: [] as DrcElement[] }));
  const declared = applyDeclared(board.graph, "drc", [...found, ...problems], area);
  declared.violations.push(...acceptFindings(declared.accepts).map((a) => ({ ...a, elements: [] as DrcElement[] })));
  const standing = declared.violations.filter((v) => !v.suppressedBy);
  return {
    count: declared.violations.length,
    errors: standing.filter((v) => v.severity === "error").length,
    warnings: standing.filter((v) => v.severity !== "error").length,
    suppressed: declared.violations.length - standing.length,
    accepts: declared.accepts,
    violations: declared.violations.slice(0, options.limit ?? 200) as DrcReport["violations"],
  };
}
