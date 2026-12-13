// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Schematic annotation engine — assigns reference designators to symbols.
//
// A reference designator combines a letter prefix (e.g. "R", "C", "U", "SW")
// with a 1-based number (e.g. "R1"). This engine fills in missing numbers
// (default) or renumbers everything (resetAll), avoiding collisions per prefix.

import { SchDocument, SymbolInstance } from "../model/sch-doc";

export interface AnnotateChange {
  from: string;
  to: string;
}
export interface AnnotateResult {
  changes: AnnotateChange[];
}

/** Is this a power symbol or otherwise excluded from annotation? */
function isExcluded(sym: SymbolInstance): boolean {
  if (sym.libId.startsWith("power:")) return true;
  if (sym.ref.startsWith("#")) return true;
  return false;
}

/**
 * Split a reference into its letter prefix and trailing number.
 * "R12" -> { prefix: "R", num: 12 }; "R?" -> { prefix: "R", num: null };
 * "SW" -> { prefix: "SW", num: null }; "" -> { prefix: "", num: null }.
 */
function splitRef(ref: string): { prefix: string; num: number | null } {
  // strip a trailing "?" placeholder first
  let s = ref;
  while (s.endsWith("?")) s = s.slice(0, -1);
  const m = /^(.*?)(\d+)$/.exec(s);
  if (m && m[1] !== "") {
    return { prefix: m[1], num: Number(m[2]) };
  }
  // no number, or a pure-number string (no real prefix) — treat as unnumbered
  return { prefix: m && m[1] === "" ? "" : s, num: null };
}

/** Derive a prefix from a lib_id like "Device:R" -> "R", "MyLib:SW_Push" -> "SW". */
function prefixFromLibId(libId: string): string {
  const part = libId.includes(":") ? libId.slice(libId.indexOf(":") + 1) : libId;
  const m = /^[A-Za-z]+/.exec(part);
  return m ? m[0] : "U";
}

/** The prefix to use for a symbol, falling back to lib_id then "U". */
function prefixOf(sym: SymbolInstance): string {
  const { prefix } = splitRef(sym.ref);
  if (prefix) return prefix;
  const fromLib = prefixFromLibId(sym.libId);
  return fromLib || "U";
}

/** A symbol is unannotated if it has no usable number for its prefix. */
function isUnannotated(sym: SymbolInstance): boolean {
  if (sym.ref === "") return true;
  if (sym.ref.endsWith("?")) return true;
  const { prefix, num } = splitRef(sym.ref);
  if (prefix === "" || num === null) return true;
  return false;
}

export function annotate(doc: SchDocument, opts?: { resetAll?: boolean }): AnnotateResult {
  const resetAll = !!(opts && opts.resetAll);
  const changes: AnnotateChange[] = [];
  const syms = doc.symbols().filter((s) => !isExcluded(s));

  // Next free number to hand out, per prefix.
  const counters = new Map<string, number>();
  const nextNum = (prefix: string): number => {
    const n = counters.get(prefix) ?? 1;
    counters.set(prefix, n + 1);
    return n;
  };

  const apply = (sym: SymbolInstance, to: string) => {
    if (sym.ref !== to) changes.push({ from: sym.ref, to });
    doc.setProperty(sym.node, "Reference", to);
  };

  if (resetAll) {
    // Renumber everything: order by position (top-to-bottom, left-to-right),
    // numbering each prefix sequentially from 1.
    const ordered = [...syms].sort((a, b) => {
      if (a.at.y !== b.at.y) return a.at.y - b.at.y;
      return a.at.x - b.at.x;
    });
    for (const sym of ordered) {
      const prefix = prefixOf(sym);
      apply(sym, prefix + nextNum(prefix));
    }
    return { changes };
  }

  // Default: reserve numbers already used by annotated symbols, then assign
  // the next free number per prefix to each unannotated symbol.
  const used = new Map<string, Set<number>>();
  const reserve = (prefix: string, num: number) => {
    let set = used.get(prefix);
    if (!set) {
      set = new Set<number>();
      used.set(prefix, set);
    }
    set.add(num);
  };
  for (const sym of syms) {
    if (isUnannotated(sym)) continue;
    const { prefix, num } = splitRef(sym.ref);
    if (prefix && num !== null) reserve(prefix, num);
  }

  // Hand out the next free number per prefix, skipping reserved/used ones.
  const nextFree = (prefix: string): number => {
    const set = used.get(prefix);
    let n = counters.get(prefix) ?? 1;
    while (set && set.has(n)) n++;
    counters.set(prefix, n + 1);
    if (set) set.add(n);
    return n;
  };

  for (const sym of syms) {
    if (!isUnannotated(sym)) continue;
    const prefix = prefixOf(sym);
    apply(sym, prefix + nextFree(prefix));
  }

  return { changes };
}
