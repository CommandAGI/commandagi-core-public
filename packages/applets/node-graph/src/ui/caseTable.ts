// ─────────────────────────────────────────────────────────────────────────────
// CASE TABLES — a param that is a list of NAMED ALTERNATIVES, one per wire arriving at a port.
//
// The shape shows up the moment a graph can branch: many things arrive at one port, exactly one of
// them leaves, and something categorical says which. The table and the wires are then two statements
// of the same fact, and a domain that checks them against each other (the stage domain refuses in BOTH
// directions — a case with no wire, and a wire no case names) turns every wire drag into an error
// unless the editor keeps them in step. So the editor does, with one rule:
//
//   THE WIRES OWN THE ROWS. THE PERSON OWNS THE NAMES.
//
// One row exists per node wired into the source port — dragging a wire in adds a row, dragging it out
// removes one — and the only field a person edits is the name, which is the only part a wire cannot
// supply. That asymmetry is what makes the two representations incapable of disagreeing: there is no
// gesture that writes a row without a wire, and none that leaves a wire unnamed.
//
// PURE + domain-free: rows in, rows out. No React, no OpGraph, no node type ever named.
// ─────────────────────────────────────────────────────────────────────────────

import type { NGCaseRow } from "./types";

/** Which keys a domain's row objects use. Defaults match the obvious spelling. */
export interface NGCaseKeys {
  name?: string;
  node?: string;
  label?: string;
}

const DEFAULT_KEYS: Required<NGCaseKeys> = { name: "name", node: "node", label: "label" };

export function caseKeys(keys?: NGCaseKeys): Required<NGCaseKeys> {
  return { ...DEFAULT_KEYS, ...(keys ?? {}) };
}

/** Read a param value as case rows. Anything that is not a list of records with a node id is dropped. */
export function readCaseRows(value: unknown, keys?: NGCaseKeys): NGCaseRow[] {
  const k = caseKeys(keys);
  if (!Array.isArray(value)) return [];
  const rows: NGCaseRow[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const rec = raw as Record<string, unknown>;
    const node = rec[k.node];
    if (typeof node !== "string" || !node) continue;
    const name = typeof rec[k.name] === "string" ? (rec[k.name] as string) : "";
    const label = typeof rec[k.label] === "string" ? (rec[k.label] as string) : undefined;
    rows.push({ name, node, ...(label ? { label } : {}) });
  }
  return rows;
}

/** Write case rows back into the param shape the domain reads, preserving any extra keys per row. */
export function writeCaseRows(
  rows: readonly NGCaseRow[],
  previous: unknown,
  keys?: NGCaseKeys,
): unknown[] {
  const k = caseKeys(keys);
  const prior = new Map<string, Record<string, unknown>>();
  if (Array.isArray(previous)) {
    for (const raw of previous) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const rec = raw as Record<string, unknown>;
      if (typeof rec[k.node] === "string") prior.set(rec[k.node] as string, rec);
    }
  }
  return rows.map((row) => ({
    ...(prior.get(row.node) ?? {}),
    [k.name]: row.name,
    [k.node]: row.node,
    ...(row.label ? { [k.label]: row.label } : {}),
  }));
}

/**
 * A default case name for a newly-wired branch: the node's own title, lowered to a name-shaped token,
 * de-duplicated against the names already in the table.
 *
 * Derived rather than blank because a blank name is a row the domain will reject the instant it
 * evaluates, and a person who just dragged a wire has not made a mistake yet. It stays EDITABLE
 * because a derived name is a guess about intent, and the guess is worth exactly as much as the title.
 */
export function defaultCaseName(
  nodeId: string,
  title: string | undefined,
  taken: ReadonlySet<string>,
): string {
  const base =
    (title ?? "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || nodeId;
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export interface ReconcileResult {
  rows: NGCaseRow[];
  /** true when the table had to change to match the wires — the caller writes it back only then. */
  changed: boolean;
}

/**
 * Bring a case table into agreement with the wires arriving at its source port.
 *
 * Order follows the WIRES, not the old table: the fan-in is what the person sees on the canvas, and a
 * table ordered by something invisible reads as arbitrary. Existing rows keep their names (the part a
 * person authored); vanished wires lose their rows; new wires gain a derived name.
 */
export function reconcileCaseRows(
  rows: readonly NGCaseRow[],
  wiredNodeIds: readonly string[],
  titleOf?: (nodeId: string) => string | undefined,
): ReconcileResult {
  const byNode = new Map<string, NGCaseRow>();
  for (const row of rows) if (!byNode.has(row.node)) byNode.set(row.node, row);

  // Distinct wires only: a port wired twice to the same node is one alternative, not two.
  const wired: string[] = [];
  for (const id of wiredNodeIds) if (!wired.includes(id)) wired.push(id);

  const taken = new Set<string>();
  const next: NGCaseRow[] = [];
  for (const id of wired) {
    const existing = byNode.get(id);
    if (existing && existing.name && !taken.has(existing.name)) {
      taken.add(existing.name);
      next.push(existing);
      continue;
    }
    const name = defaultCaseName(id, titleOf?.(id), taken);
    taken.add(name);
    next.push({ ...(existing ?? {}), name, node: id });
  }

  const changed =
    next.length !== rows.length ||
    next.some(
      (row, i) =>
        rows[i]?.node !== row.node || rows[i]?.name !== row.name || rows[i]?.label !== row.label,
    );
  return { rows: next, changed };
}

/** Rename one row, keeping names unique (a duplicate name is a branch that can never be selected). */
export function renameCaseRow(rows: readonly NGCaseRow[], node: string, name: string): NGCaseRow[] {
  const trimmed = name.trim();
  const taken = new Set(rows.filter((r) => r.node !== node).map((r) => r.name));
  const target = rows.find((r) => r.node === node);
  if (!target) return [...rows];
  const unique =
    !trimmed || taken.has(trimmed) ? defaultCaseName(node, trimmed || target.name, taken) : trimmed;
  return rows.map((r) => (r.node === node ? { ...r, name: unique } : r));
}
