/**
 * KICAD AS THE ORACLE (docs/eda-authoring.md § KiCad's own check): the circuit as the KiCad project KiCad's own DRC or
 * ERC reads, and each violation KiCad reports mapped back to the code that declares what it is about.
 *
 * The rules here are KiCad's, not this repository's (`drc-report.ts`, `schematic/erc.ts`): an engineer trusts a tool
 * that a second, independent tool agrees with. A board is checked as it is handed to KiCad (`kicadHandoff`: the board,
 * the net-label sheet and the library tables), with `kicad-cli pcb drc --schematic-parity`; a schematic as a net-label
 * sheet whose pins carry their electrical types and whose open pins are flagged only where a part's `noConnect` says
 * so, with `kicad-cli sch erc` (a circuit that carries its own `.kicad_sch` is checked on that drawing). The host runs
 * KiCad (packages/runtime/local-host/kicad-check.mjs); this module is pure.
 *
 * A KiCad item is found in the circuit by its uuid (a part's, or copper's that a KiCad import kept), else by the
 * reference its description names, else by its kind, net and position among the board's copper. An item that none of
 * these finds keeps KiCad's own words and no element: nothing is guessed.
 */
import type { GraphNode, OpGraph } from "@commandagi/document/graph";
import { distPointSeg, type Pt } from "../lib/core/geometry";
import { projectBoard, type DocumentBoard } from "../lib/model/board-view";
import { trackPieces } from "../lib/model/types";
import { footprintLibraryTable, kicadHandoff, netLabelFiles } from "../lib/layout/kicad";
import { exportKicadSch } from "./kicad-export";
import { readNets, readParts } from "./circuit";
import { hasSheet } from "./schematic/sheet";
import { applyDeclared, type AcceptStatus } from "./declared-checks";

/** The code element a KiCad item is about: its file, tag and line, and a part's reference. */
export interface KicadElement {
  ref?: string;
  file?: string;
  tag: string;
  line: number;
  column: number;
}

/** One item of a KiCad violation, as KiCad states it, with what it is in the circuit. */
export interface KicadItem {
  description: string;
  at?: Pt;
  ref?: string;
  /** The symbol's pin or the footprint's pad, by its number. */
  pin?: string;
  net?: string;
  element?: KicadElement;
}

/** One violation KiCad reported. `section`: KiCad's DRC list it is in (a violation, an unconnected item, a parity issue). */
export interface KicadFinding {
  section: "violation" | "unconnected" | "parity";
  rule: string;
  /** KiCad's severity, or `suppressed` when an `<accept>` of the circuit's `kicad` check covers it (`suppressedBy`). */
  severity: string;
  suppressedBy?: string;
  message: string;
  items: KicadItem[];
  /** The code elements of its items, each once. */
  elements: KicadElement[];
}

export interface KicadCheckReport {
  engine: "kicad";
  kicad?: string;
  check: "drc" | "erc";
  count: number;
  errors: number;
  warnings: number;
  /** Items KiCad named that no code element declares (copper the editor added and did not save, a KiCad import's). */
  unmapped: number;
  findings: KicadFinding[];
  /** What each `<accept>` of the circuit's `kicad` check did: used, unused, or refused. */
  accepts?: AcceptStatus[];
}

/** The project a check writes, and the file KiCad's command reads. */
export interface KicadCheckProject {
  check: "drc" | "erc";
  target: string;
  files: { name: string; content: string }[];
}

/** The project KiCad checks: a board's hand-off (DRC with parity), or a schematic's sheet (ERC). */
export function kicadCheckProject(graph: OpGraph, stem: string, kind: "sch" | "pcb"): KicadCheckProject {
  if (kind === "pcb") {
    const files = kicadHandoff(graph, stem);
    if (!files) throw new Error("the circuit has no board yet: Create board first");
    return { check: "drc", target: `${stem}.kicad_pcb`, files };
  }
  const own = hasSheet(graph) ? null : exportKicadSch(graph);
  const fpTable = footprintLibraryTable(graph);
  const files = [
    ...(own !== null ? [{ name: `${stem}.kicad_sch`, content: own }] : netLabelFiles(graph, stem, { openPins: "marked", pinTypes: true })),
    // KiCad reads a project's library tables only beside its project file.
    { name: `${stem}.kicad_pro`, content: `${JSON.stringify({ meta: { filename: `${stem}.kicad_pro`, version: 1 } }, null, 2)}\n` },
    ...(fpTable !== null ? [{ name: "fp-lib-table", content: fpTable }] : []),
  ];
  return { check: "erc", target: `${stem}.kicad_sch`, files };
}

interface RawItem {
  description?: unknown;
  pos?: { x?: unknown; y?: unknown };
  uuid?: unknown;
}
interface RawViolation {
  type?: unknown;
  severity?: unknown;
  description?: unknown;
  items?: RawItem[];
}
/** KiCad's JSON report (`--format json`) of `pcb drc` or `sch erc`. */
export interface KicadJsonReport {
  kicad_version?: string;
  violations?: RawViolation[];
  unconnected_items?: RawViolation[];
  schematic_parity?: RawViolation[];
  sheets?: { violations?: RawViolation[] }[];
}

const sourceOf = (node: GraphNode | undefined, key: "source" | "boardSource") => {
  const s = node?.meta?.[key] as { tag?: unknown; line?: unknown; column?: unknown } | undefined;
  return s && typeof s.tag === "string" && typeof s.line === "number" ? { tag: s.tag, line: s.line, column: typeof s.column === "number" ? s.column : 0 } : null;
};

/**
 * The first place a file's text writes `name` as a string literal (`ref: "J3"`, `net("VBUS", …)`): the line of a node
 * a function call declared, which carries no element of its own (a `.circuit.ts` code part).
 */
function literalAt(text: string, name: string): { line: number; column: number } | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`(["'\`])${escaped}\\1`).exec(text);
  if (!m) return null;
  const before = text.slice(0, m.index);
  return { line: before.split("\n").length, column: m.index - before.lastIndexOf("\n") - 1 };
}

/**
 * KiCad's report on the project `kicadCheckProject` wrote, mapped to the circuit's code. `boardFile`: the board's file
 * (a board's parts and copper are its elements); `fileOf`: the file a node is declared in; `texts`: the circuit's files
 * by path, where a node with no element (a part a function call declared) is found by its reference or net name.
 */
export function kicadFindings(
  graph: OpGraph,
  kind: "sch" | "pcb",
  report: KicadJsonReport,
  { boardFile, fileOf, texts = [] }: { boardFile?: string; fileOf?: (node: GraphNode) => string | undefined; texts?: readonly { path: string; text: string }[] } = {},
): KicadCheckReport {
  const board: DocumentBoard | null = kind === "pcb" ? projectBoard(graph) : null;
  const partByRef = new Map<string, GraphNode>();
  for (const p of readParts(graph)) if (!partByRef.has(p.params.ref)) partByRef.set(p.params.ref, p.node);
  const netByName = new Map(readNets(graph).map((n) => [n.name, n.node]));
  // A node's element: on a board, a part is its `<component>` and copper its own element, both in the board's file;
  // else the element that declared it, in its file; else the line of its file that names it.
  const elementOf = (node: GraphNode | undefined): KicadElement | undefined => {
    if (!node) return undefined;
    const ref = typeof node.inputs.ref === "string" ? node.inputs.ref : undefined;
    const placed = board && ref ? sourceOf(node, "boardSource") : null;
    if (placed) return { ...(ref ? { ref } : {}), ...(boardFile ? { file: boardFile } : {}), ...placed };
    const own = sourceOf(node, "source");
    const file = board && !ref ? boardFile : fileOf?.(node);
    if (own) return { ...(ref ? { ref } : {}), ...(file ? { file } : {}), ...own };
    const name = ref ?? (typeof node.label === "string" ? node.label : undefined);
    if (!name) return undefined;
    for (const t of [...texts.filter((t) => t.path === file), ...texts.filter((t) => t.path !== file)]) {
      const at = literalAt(t.text, name);
      if (at) return { ...(ref ? { ref } : {}), file: t.path, tag: "literal", ...at };
    }
    return undefined;
  };
  const byUuid = new Map<string, string>();
  if (board) {
    for (const f of board.footprints()) if (f.uuid) byUuid.set(f.uuid, f.node);
    for (const c of [...board.tracks(), ...board.arcs(), ...board.vias()]) if (c.uuid) byUuid.set(c.uuid, c.node);
    for (const g of board.graphics()) byUuid.set(g.id, g.node);
  }
  const netCode = (name: string) => (board ? [...board.nets()].find(([, n]) => n === name)?.[0] : undefined);
  /** The copper of a net nearest `at` of the kind KiCad names, within its own width (KiCad's position is on the item). */
  const copperAt = (what: string, net: string | undefined, at: Pt | undefined, layer: string | undefined): string | undefined => {
    if (!board || !at) return undefined;
    const code = net === undefined ? undefined : netCode(net);
    const onNet = (n: number) => code === undefined || n === code;
    const best: { node?: string; d: number } = { d: Infinity };
    const consider = (node: string, d: number, reach: number) => {
      if (d <= reach + 0.01 && d < best.d) Object.assign(best, { node, d });
    };
    if (/^track/i.test(what)) {
      for (const t of board.tracks()) if (onNet(t.net) && (!layer || t.layer === layer)) consider(t.node, Math.min(...trackPieces(t).map(([a, b]) => distPointSeg(at, a, b))), t.widthMm / 2);
      for (const t of board.arcs()) if (onNet(t.net) && (!layer || t.layer === layer)) consider(t.node, Math.min(distPointSeg(at, t.points[0], t.points[1]), distPointSeg(at, t.points[1], t.points[2])), t.widthMm / 2 + 0.05);
    } else if (/via/i.test(what)) {
      for (const v of board.vias()) if (onNet(v.net)) consider(v.node, Math.hypot(at.x - v.at.x, at.y - v.at.y), v.size / 2);
    } else if (/^zone/i.test(what)) {
      for (const z of board.zones()) if (onNet(z.net) && z.outline.length) consider(z.node, Math.min(...z.outline.map((p, i) => distPointSeg(at, p, z.outline[(i + 1) % z.outline.length]!))), Infinity);
    }
    return best.node;
  };
  const read = (raw: RawItem): KicadItem => {
    const description = String(raw.description ?? "");
    const at = typeof raw.pos?.x === "number" && typeof raw.pos?.y === "number" ? { x: raw.pos.x, y: raw.pos.y } : undefined;
    // A board item names its net in brackets; a symbol's brackets hold its unit or its pin's type.
    const net = /^Symbol /.test(description) ? undefined : /\[([^\]]*)\]/.exec(description)?.[1];
    const named = /^(?:Footprint|Symbol) (\S+)/.exec(description)?.[1] ?? /\bof ([^\s,]+)/.exec(description)?.[1];
    const layer = /\bon ([A-Za-z0-9_.]+\.Cu)\b/.exec(description)?.[1];
    const label = /Label '([^']*)'/i.exec(description)?.[1];
    const ref = named && partByRef.has(named) ? named : undefined;
    const id = (typeof raw.uuid === "string" ? byUuid.get(raw.uuid) : undefined) ?? (ref ? partByRef.get(ref)!.id : undefined) ?? copperAt(description, net, at, layer);
    const node = id ? graph.nodes[id] : label !== undefined ? netByName.get(label) : undefined;
    const element = elementOf(node);
    const nodeRef = node && typeof node.inputs.ref === "string" ? node.inputs.ref : ref;
    // A symbol's pin (`Symbol J3 Pin A8 […]`) or a footprint's pad (`Pad 1 […] of C10`).
    const pin = /^Symbol \S+ Pin (\S+)/.exec(description)?.[1] ?? /^(?:\S+ )?[Pp]ad (\S+) \[/.exec(description)?.[1];
    return { description, ...(at ? { at } : {}), ...(nodeRef ? { ref: nodeRef } : {}), ...(pin ? { pin } : {}), ...(net !== undefined ? { net } : label !== undefined ? { net: label } : {}), ...(element ? { element } : {}) };
  };
  const finding = (section: KicadFinding["section"]) => (v: RawViolation): KicadFinding => {
    const items = (v.items ?? []).map(read);
    const elements = new Map<string, KicadElement>();
    for (const i of items) if (i.element) elements.set(`${i.element.file}:${i.element.line}:${i.element.column}`, i.element);
    return { section, rule: String(v.type ?? ""), severity: String(v.severity ?? "error"), message: String(v.description ?? ""), items, elements: [...elements.values()] };
  };
  const findings = [
    ...(report.violations ?? []).map(finding("violation")),
    ...(report.sheets ?? []).flatMap((s) => (s.violations ?? []).map(finding("violation"))),
    ...(report.unconnected_items ?? []).map(finding("unconnected")),
    ...(report.schematic_parity ?? []).map(finding("parity")),
  ];
  // KiCad's findings meet the circuit's `<check kind="kicad">` and its accepts, as our own checks' findings meet theirs:
  // a finding an accept covers (its rule, every part it names) is kept, as `suppressed`, and is not an error.
  const declared = applyDeclared(graph, "kicad", findings.map((f) => ({
    rule: f.rule, severity: (f.severity === "error" || f.severity === "warning" ? f.severity : "warning") as "error" | "warning",
    refs: [...new Set(f.items.map((i) => i.ref).filter((r): r is string => !!r))], ...(f.items[0]?.at ? { at: f.items[0].at } : {}),
  })));
  declared.violations.forEach((v, i) => { if (v.suppressedBy) Object.assign(findings[i]!, { severity: "suppressed", suppressedBy: v.suppressedBy }); });
  const errors = findings.filter((f) => f.severity === "error").length;
  return {
    engine: "kicad",
    ...(report.kicad_version ? { kicad: report.kicad_version } : {}),
    check: kind === "pcb" ? "drc" : "erc",
    count: findings.length,
    errors,
    warnings: findings.filter((f) => f.severity !== "error" && f.severity !== "suppressed").length,
    unmapped: findings.reduce((n, f) => n + f.items.filter((i) => !i.element).length, 0),
    findings,
    ...(declared.accepts.length ? { accepts: declared.accepts } : {}),
  };
}
