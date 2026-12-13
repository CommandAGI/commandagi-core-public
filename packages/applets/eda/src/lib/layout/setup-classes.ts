/**
 * THE BOARD SETUP'S NET CLASSES AS `<netclass>` — the table a person edits in Board Setup, set on the board as its
 * constraints (docs/eda-layout.md § the constraint model). A class removed or renamed in the table leaves the board;
 * each row is set with the attributes the table does not show (kind, current, criticality …) kept from the class it
 * was. A row with no nets is refused, except `Default`, which holds every other net (`nets={["*"]}`).
 *
 * PURE: a graph in, a new graph out.
 */
import type { OpGraph } from "@commandagi/document/graph";
import { constraintOf, readConstraints, removeConstraint, setConstraint, type NetClass } from "./constraints";
import { boardDesignRules } from "./checks";

export interface NetClassRow {
  /** The class's name on the board when the table was read; absent for a row added since. */
  was?: string;
  name: string;
  clearance?: number;
  width?: number;
  viaDiameter?: number;
  viaDrill?: number;
  nets: string[];
  /** The nets as typed, while a person types them. */
  netsText?: string;
}

/** KiCad's own Default class: its rules apply to every net no other class names, written or not. */
export const DEFAULT_CLASS_ROW: NetClassRow = Object.freeze({ name: "Default", clearance: 0.2, width: 0.25, viaDiameter: 0.6, viaDrill: 0.3, nets: ["*"] }) as NetClassRow;

/**
 * The rows of Board Setup's table: the board's classes, with Default first. A board that states no Default class still
 * has one (KiCad shows it), so the table starts with it and its rules are visible; it is written on the board only when
 * the table is saved. A new row has no `was`.
 */
export function netClassRowsOf(graph: OpGraph): NetClassRow[] {
  const rows = readConstraints(graph)
    .filter((c): c is NetClass => c.constraint === "netclass")
    .map((c) => ({ was: c.name, name: c.name, clearance: c.clearance, width: c.width, viaDiameter: c.viaDiameter, viaDrill: c.viaDrill, nets: c.nets }));
  return rows.some((r) => r.name === "Default") ? rows : [{ ...DEFAULT_CLASS_ROW, nets: [...DEFAULT_CLASS_ROW.nets] }, ...rows];
}

/** The board with the rows as its net classes. `needsNets` says why a row with no nets is refused. */
export function withNetClassRows(graph: OpGraph, rows: readonly NetClassRow[], needsNets: (name: string) => string): OpGraph {
  const before = new Map(readConstraints(graph).filter((c): c is NetClass => c.constraint === "netclass").map((c) => [c.name, c]));
  const kept = new Set(rows.map((r) => r.name.trim()));
  let next = graph;
  for (const name of before.keys()) if (!kept.has(name)) next = removeConstraint(next, "netclass", name);
  for (const row of rows) {
    const name = row.name.trim();
    const nets = row.nets.length ? row.nets : name === "Default" ? ["*"] : [];
    if (!nets.length) throw new Error(needsNets(name));
    const { constraint: _c, name: _n, nets: _s, width: _w, clearance: _cl, viaDiameter: _vd, viaDrill: _vr, ...rest } = before.get(row.was ?? name) ?? ({} as Partial<NetClass>);
    const attrs: Record<string, unknown> = { ...rest, nets };
    for (const key of ["width", "clearance", "viaDiameter", "viaDrill"] as const) if (row[key] !== undefined) attrs[key] = row[key];
    next = setConstraint(next, constraintOf("netclass", name, attrs));
  }
  // The rules as the DRC reads them: a via drill as wide as its via is refused before the write.
  boardDesignRules(next);
  return next;
}
