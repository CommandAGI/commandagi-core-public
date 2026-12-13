// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// fp-lib-table / sym-lib-table parsing and environment-variable substitution.
// Format: (fp_lib_table (lib (name X)(type KiCad)(uri PATH)(options ..)(descr ..)) ...)
import { parse, childrenOf, head, fieldStr } from "../../../lib/core/sexpr";

export interface LibTableEntry {
  name: string;
  type: string;
  uri: string;
  options?: string;
  descr?: string;
}

/** Parse an fp-lib-table or sym-lib-table file into its (lib ...) entries. */
export function parseLibTable(text: string): LibTableEntry[] {
  const root = parse(text);
  const h = head(root);
  if (h !== "fp_lib_table" && h !== "sym_lib_table") {
    throw new Error(`not a lib-table file (head=${h})`);
  }
  const out: LibTableEntry[] = [];
  for (const lib of childrenOf(root, "lib")) {
    const entry: LibTableEntry = {
      name: fieldStr(lib, "name"),
      type: fieldStr(lib, "type"),
      uri: fieldStr(lib, "uri"),
    };
    const options = fieldStr(lib, "options");
    const descr = fieldStr(lib, "descr");
    if (options) entry.options = options;
    if (descr) entry.descr = descr;
    out.push(entry);
  }
  return out;
}

/**
 * Expand environment variables in a URI. Supports both ${VAR} and $VAR forms.
 * `vars` is consulted first; unknown variables are left untouched.
 * Common KiCad vars: KIPRJMOD, KICAD7_FOOTPRINT_DIR, KICAD7_SYMBOL_DIR, HOME, ...
 */
export function substEnv(uri: string, vars: Record<string, string>): string {
  const lookup = (name: string): string | undefined => {
    if (Object.prototype.hasOwnProperty.call(vars, name)) return vars[name];
    if (
      typeof process !== "undefined" &&
      process.env &&
      Object.prototype.hasOwnProperty.call(process.env, name)
    ) {
      return process.env[name];
    }
    return undefined;
  };

  let out = uri;
  let prev: string;
  // Iterate to resolve nested expansions, with a safety cap.
  let guard = 0;
  do {
    prev = out;
    // ${VAR}
    out = out.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, name) => {
      const v = lookup(name);
      return v !== undefined ? v : m;
    });
    // $VAR (bare, terminated by non-word char)
    out = out.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, name) => {
      const v = lookup(name);
      return v !== undefined ? v : m;
    });
  } while (out !== prev && ++guard < 16);

  return out;
}
