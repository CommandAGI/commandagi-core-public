// Client-side replacement for the eda-x server library routes.
//
// The original app read *.pretty / *.kicad_sym directories off local disk. Our
// cloud app has no disk: companion files live in the Drive and are fetched by
// name through the editor's `readSibling`. These helpers build the same shapes
// the editor UI expects (footprint lists, .kicad_mod text, symbol text), but
// resolved from sibling Drive files. When a library file is absent the helpers
// degrade gracefully to empty results — the engines keep working without libs.
//
// Sibling layout we look for (all best-effort, any subset may be present):
//   <project>.pretty.kicad_mod_index   (optional JSON: { "<lib:Name>": "<file>" })
//   <Name>.kicad_mod                    a single footprint, resolved by bare name
//   <lib>.kicad_sym                     a symbol library
// We also accept a packed footprint index file `footprints.json` of the form
//   { "libName": ["Footprint1", "Footprint2", ...], ... }
// and resolve each footprint's text from "<Footprint>.kicad_mod" siblings.

import { listSymbolNames, extractSymbolDef } from "./libs/sym-index";

export type ReadSibling = (name: string) => Promise<ArrayBuffer | null>;

const dec = new TextDecoder();

async function readText(readSibling: ReadSibling, name: string): Promise<string | null> {
  const buf = await readSibling(name);
  if (!buf) return null;
  try {
    return dec.decode(buf);
  } catch {
    return null;
  }
}

/**
 * List available footprint libraries, resolved from a sibling `footprints.json`
 * manifest if present. Returns [] when no manifest exists (placement then just
 * shows "no libraries" — still fully functional for everything else).
 */
export async function listFootprintLibs(
  readSibling: ReadSibling,
): Promise<{ lib: string; footprints: string[] }[]> {
  const manifest = await readText(readSibling, "footprints.json");
  if (!manifest) return [];
  try {
    const parsed = JSON.parse(manifest) as Record<string, string[]>;
    return Object.entries(parsed)
      .map(([lib, footprints]) => ({
        lib,
        footprints: Array.isArray(footprints) ? footprints : [],
      }))
      .sort((a, b) => a.lib.localeCompare(b.lib));
  } catch {
    return [];
  }
}

/** Resolve a "lib:Name" (or bare "Name") footprint id to its .kicad_mod text. */
export async function resolveFootprintMod(
  readSibling: ReadSibling,
  footprintId: string,
): Promise<string | null> {
  const name = footprintId.includes(":") ? footprintId.split(":")[1] : footprintId;
  return readText(readSibling, `${name}.kicad_mod`);
}

/** List symbol libraries: any sibling whose name we know is a .kicad_sym. */
export async function listSymbolLibs(
  readSibling: ReadSibling,
  knownLibNames: string[],
): Promise<{ lib: string; symbols: string[] }[]> {
  const out: { lib: string; symbols: string[] }[] = [];
  for (const lib of knownLibNames) {
    const text = await readText(readSibling, `${lib}.kicad_sym`);
    if (text) out.push({ lib, symbols: listSymbolNames(text) });
  }
  return out;
}

/** Extract a single "lib:Name" symbol's re-parseable text from a sibling lib. */
export async function resolveSymbol(
  readSibling: ReadSibling,
  symId: string,
): Promise<string | null> {
  const idx = symId.indexOf(":");
  if (idx < 0) return null;
  const lib = symId.slice(0, idx);
  const sym = symId.slice(idx + 1);
  const text = await readText(readSibling, `${lib}.kicad_sym`);
  if (!text) return null;
  return extractSymbolDef(text, sym);
}

/**
 * Build a synchronous FootprintResolver for update-from-schematic by PREFETCHING
 * every needed .kicad_mod up front (the engine's resolver is synchronous). Pass
 * the set of footprint ids the schematic references; we fetch them all, then
 * hand back a closure that reads from the prefetched cache.
 */
export async function buildFootprintResolver(
  readSibling: ReadSibling,
  footprintIds: string[],
): Promise<(footprintId: string) => string | null> {
  const cache = new Map<string, string | null>();
  await Promise.all(
    [...new Set(footprintIds)].map(async (id) => {
      cache.set(id, await resolveFootprintMod(readSibling, id));
    }),
  );
  return (footprintId: string): string | null => {
    if (cache.has(footprintId)) return cache.get(footprintId) ?? null;
    return null;
  };
}
