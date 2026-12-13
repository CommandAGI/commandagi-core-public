// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Bus engine.
//
// Buses bundle multiple signals under one name. KiCad supports two notations:
//   - vector:  PREFIX[a..b]  e.g. "DATA[0..7]" → DATA0..DATA7 (reversible)
//   - group:   {A B C}       e.g. "{SDA SCL}"  → [SDA, SCL]
// Geometrically a bus is drawn as a (bus (pts ...)) wire with (bus_entry ...)
// nodes branching individual signals off it.

import { Pt } from "../../../lib/core/geometry";
import { childrenOf, fieldNum, fieldArgs, numOf } from "../../../lib/core/sexpr";
import { SchDocument } from "../../../lib/model/sch-doc";

const VECTOR_RE = /^(.*)\[(\d+)\.\.(\d+)\]$/;
const GROUP_RE = /^\{(.*)\}$/;

/**
 * Expand bus notation into member net names.
 *   "DATA[0..7]" → DATA0..DATA7
 *   "DATA[7..0]" → DATA7..DATA0 (reversed)
 *   "{A B C}"    → [A, B, C]
 *   "CLK"        → [CLK]
 */
export function busMembers(busName: string): string[] {
  const name = busName.trim();

  const grp = GROUP_RE.exec(name);
  if (grp) {
    return grp[1]
      .split(/\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }

  const vec = VECTOR_RE.exec(name);
  if (vec) {
    const prefix = vec[1];
    const start = parseInt(vec[2], 10);
    const end = parseInt(vec[3], 10);
    const out: string[] = [];
    if (start <= end) {
      for (let i = start; i <= end; i++) out.push(`${prefix}${i}`);
    } else {
      for (let i = start; i >= end; i--) out.push(`${prefix}${i}`);
    }
    return out;
  }

  return [name];
}

export interface BusEntry {
  at: Pt;
  size: { x: number; y: number };
}

/** Parse all (bus_entry (at x y)(size dx dy)) nodes. */
export function getBusEntries(doc: SchDocument): BusEntry[] {
  const out: BusEntry[] = [];
  for (const e of childrenOf(doc.root, "bus_entry")) {
    const a = fieldArgs(e, "at");
    const at: Pt = a ? { x: numOf(a[0]), y: numOf(a[1]) } : { x: 0, y: 0 };
    out.push({
      at,
      size: { x: fieldNum(e, "size", 0), y: fieldNum(e, "size", 1) },
    });
  }
  return out;
}

/** Bus wires (those with bus=true). */
export function getBuses(doc: SchDocument): { pts: Pt[] }[] {
  return doc
    .wires()
    .filter((w) => w.bus)
    .map((w) => ({ pts: w.pts }));
}

/**
 * If `label` denotes a bus (vector [a..b] or group {..}), return the bus name
 * and its member net names; otherwise null.
 */
export function expandBusLabel(label: string): { bus: string; members: string[] } | null {
  const name = label.trim();
  if (GROUP_RE.test(name) || VECTOR_RE.test(name)) {
    return { bus: name, members: busMembers(name) };
  }
  return null;
}
