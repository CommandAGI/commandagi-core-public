/**
 * What the circuit editors take from the shell's library (docs/regions.md § the library), and how a dropped file is
 * named in the circuit's code: by its ref, never by a copy of its text.
 *
 *   a symbol      `<Library>.kicad_sym`, or one symbol's file in KiCad's `<Library>.kicad_symdir/<Name>.kicad_sym`: the
 *                 part's `symbol` is `<Library>:<Name>` and its `library` is the file's ref
 *   a footprint   `<Library>.pretty/<Name>.kicad_mod`: the part's footprint is `<Library>:<Name>` and its library is
 *                 the `.pretty` folder's ref
 *   a sheet       `.sch.tsx` (or .jsx, .py, .rs): a code part, by its path from the circuit's file
 */

/** The sheet takes symbol libraries and sheets in code. */
export const SHEET_ACCEPTS = [".kicad_sym", ".sch.tsx", ".sch.jsx", ".sch.py", ".sch.rs"] as const;
/** A KiCad schematic (`.kicad_sch`) holds the symbols it uses: it takes symbol libraries. */
export const KICAD_SCH_ACCEPTS = [".kicad_sym"] as const;
/** The board takes footprints. */
export const BOARD_ACCEPTS = [".kicad_mod"] as const;

/** A ref that is an address (`cloud://…`, `local://…`): a file on another drive, read where it is. */
export const isAddressRef = (ref: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(ref);

const parts = (address: string) => address.replace(/\/+$/, "").split("/");

/** The library nickname a symbol file gives its parts (`Device` for `Device.kicad_symdir/R.kicad_sym` or `Device.kicad_sym`). */
export function symbolLibraryName(address: string): string {
  const p = parts(address), file = p[p.length - 1] ?? "", dir = p[p.length - 2] ?? "";
  if (/\.kicad_symdir$/i.test(dir)) return dir.replace(/\.kicad_symdir$/i, "");
  return file.replace(/\.kicad_sym$/i, "");
}

/** The symbol a one-symbol file is named for (`R` for `…/R.kicad_sym`). */
export const symbolFileStem = (address: string) => (parts(address).pop() ?? "").replace(/\.kicad_sym$/i, "");

/**
 * A footprint file → how a part names it: `<Library>:<Name>` and its folder's address (`refTo` makes the ref). The
 * folder is the library, `.pretty` or not.
 */
export function footprintOf(address: string): { footprint: string; folder: string } {
  const p = parts(address), file = p.pop() ?? "", folder = p.join("/");
  const lib = (p[p.length - 1] ?? "").replace(/\.pretty$/i, "") || "Library";
  return { footprint: `${lib}:${file.replace(/\.kicad_mod$/i, "")}`, folder };
}

/** Bytes or text read from a ref, as text. */
export const asText = (raw: ArrayBuffer | Uint8Array | string) => (typeof raw === "string" ? raw : new TextDecoder().decode(raw));
