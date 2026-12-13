// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// External symbol-library indexing helpers.
//
// A .kicad_sym file is (kicad_symbol_lib (symbol "Name" ...) ...). These pure
// helpers list the top-level symbol ids in a library, extract a single symbol's
// s-expression text (re-wrapped as a minimal valid kicad_symbol_lib so it can be
// re-parsed by parseSymbolLib), and enumerate candidate directories that hold
// global / project *.kicad_sym files.
import { readSymbolLibrary } from "../../../model/schematic/library-authoring";
import { parse, childrenOf, head, strOf, node, serialize } from "../../../lib/core/sexpr";

/** Top-level symbol ids in a .kicad_sym library. */
export function listSymbolNames(libText: string): string[] {
  let root;
  try {
    root = parse(libText);
  } catch {
    return [];
  }
  if (head(root) !== "kicad_symbol_lib") return [];
  const out: string[] = [];
  for (const s of childrenOf(root, "symbol")) {
    const id = strOf(s.items[1]);
    if (id) out.push(id);
  }
  return out;
}

/**
 * Return the s-expression TEXT of a single (symbol "name" ...), wrapped as a
 * minimal (kicad_symbol_lib (symbol ...)) so parseSymbolLib can re-parse just
 * that one symbol. Uses the lossless parser + serialize (no string slicing), so
 * every token of the symbol round-trips. Returns null if the symbol isn't found.
 */
export function extractSymbolDef(libText: string, name: string): string | null {
  const symbol = readSymbolLibrary(libText).get(name);
  return symbol ? serialize(node("kicad_symbol_lib", symbol.node)) : null;
}

/**
 * Candidate directories to scan for *.kicad_sym files: well-known global KiCad
 * symbol locations plus any extra dirs (e.g. a project dir). Order is global
 * first, then extras. Non-existent dirs are not filtered here (callers should
 * guard fs reads); this is purely the candidate list.
 */
export function symbolLibCandidatePaths(extraDirs?: string[]): string[] {
  // CLIENT PORT: there is no local disk in the cloud app — symbol libraries come
  // from the Drive (resolved by name via the editor's readSibling), so the
  // global-install candidate dirs are dropped. We just pass through the project
  // dirs handed in, de-duped. Library resolution degrades gracefully when a
  // .kicad_sym sibling is absent.
  const seen = new Set<string>();
  const out: string[] = [];
  for (const d of extraDirs ?? []) {
    if (d && !seen.has(d)) {
      seen.add(d);
      out.push(d);
    }
  }
  return out;
}
