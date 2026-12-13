/**
 * A ROD AS THE MATERIALS TABLES STATE IT (docs/formats.md § a 3D document's rods): a row of a rods table
 * (`materials/rods.csv`: a wire's layers, a ribbon) or a grade of the engineering tables with a section, turned into the
 * simulation format's `rod.section` (metres) with each layer's solid in SI (Pa, kg/m³).
 *
 * A `layers` cell is `GRADE:d_mm …` from the centre out (each layer the ring out to its d: a conductor, then its
 * insulation); a `ribbon` cell is `GRADE:w_mm:h_mm`. Each grade is a row of the engineering tables. A row states its
 * bulk density too, and it must be its layers' (within 2 %): a row whose numbers disagree is refused.
 */
import { findMaterial } from "./engineering";
import type { EngineeringMaterial } from "./standards-data";
import type { RodSection } from "./types";

/** The rod columns of a row (`materials/rods.csv`), as the readers carry them. */
export interface RodColumns {
  layers?: string;
  ribbon?: string;
  /** The slope past yield over the elastic slope (0: perfectly plastic). */
  hardening?: number;
}

/** A solid in the format's terms (world/sim-rod.js `material`). */
export interface RodSolid {
  E: number;
  density: number;
  nu?: number;
  yield?: number;
  hardening?: number;
}
/** A section in the format's terms (metres) with its solid, or its layers each with theirs (world/sim-rod.js). */
export interface SimRod {
  section: { d: number; wall?: number } | { w: number; h: number } | { layers: { d: number; material: RodSolid }[] };
  /** The one solid of a section that is not layered. */
  material?: RodSolid;
}

type Row = EngineeringMaterial & Partial<RodColumns>;

/** A grade's solid in SI, or why it has none (a rod needs its modulus). */
export function solidOf(grade: string, tables: readonly EngineeringMaterial[], hardening?: number): RodSolid | { error: string } {
  const row = findMaterial(grade, tables);
  if (!row) return { error: `no materials table has ${grade}` };
  if (!(row.youngsModulusGPa! > 0)) return { error: `${row.id} states no Young's modulus` };
  return {
    E: row.youngsModulusGPa! * 1e9,
    density: row.densityGCm3 * 1000,
    ...(row.poissonsRatio !== undefined ? { nu: row.poissonsRatio } : {}),
    ...(row.yieldStrengthMPa !== undefined ? { yield: row.yieldStrengthMPa * 1e6 } : {}),
    ...(hardening !== undefined ? { hardening } : {}),
  };
}

/** Whether a row states a rod: its layers or its ribbon. */
export function hasRod(row: Partial<RodColumns>): boolean {
  return row.layers !== undefined || row.ribbon !== undefined;
}

/** A rods row's section in SI, its layers' solids read from the tables; or why it has none. */
export function rodOfRow(row: Row, tables: readonly EngineeringMaterial[]): SimRod | { error: string } {
  if (row.ribbon !== undefined) {
    const [grade, w, h] = row.ribbon.trim().split(":");
    const solid = solidOf(grade ?? "", tables, row.hardening);
    if ("error" in solid) return { error: `${row.id}: ribbon: ${solid.error}` };
    if (!(Number(w) > 0 && Number(h) > 0)) return { error: `${row.id}: ribbon is GRADE:w_mm:h_mm` };
    return { section: { w: Number(w) / 1000, h: Number(h) / 1000 }, material: solid };
  }
  if (row.layers === undefined) return { error: `${row.id} states no rod (layers or ribbon)` };
  const layers: { d: number; material: RodSolid }[] = [];
  let mass = 0, inner = 0;
  for (const cell of row.layers.trim().split(/\s+/)) {
    const [grade, d] = cell.split(":");
    const dm = Number(d);
    if (!(dm > inner)) return { error: `${row.id}: layers is GRADE:d_mm …, each d more than the one inside it` };
    // The hardening is the yielding layer's: the row's, given to every layer that yields.
    const solid = solidOf(grade ?? "", tables, row.hardening);
    if ("error" in solid) return { error: `${row.id}: layers: ${solid.error}` };
    mass += (solid.density / 1000) * (Math.PI / 4) * (dm * dm - inner * inner);
    layers.push({ d: dm / 1000, material: solid });
    inner = dm;
  }
  const bulk = mass / ((Math.PI / 4) * inner * inner);
  if (Math.abs(bulk - row.densityGCm3) > 0.02 * bulk)
    return { error: `${row.id}: density_g_cm3 is ${row.densityGCm3}, its layers' is ${bulk.toFixed(3)}` };
  return layers.length === 1 ? { section: { d: layers[0]!.d }, material: layers[0]!.material } : { section: { layers } };
}

/**
 * A rod's section and solids for the format: its material's rods row (which gives its section), or its material's
 * engineering grade with its own section (mm). The second element says what could not be read; the rod is then the
 * default wire's.
 */
export function rodSectionOf(
  material: string | undefined,
  section: RodSection | undefined,
  tables: readonly (EngineeringMaterial & Partial<RodColumns>)[],
): SimRod & { problem?: string } {
  const fallback = (problem: string) => {
    const row = findMaterial(DEFAULT_ROD, tables) as Row | null;
    const r = row ? rodOfRow(row, tables) : null;
    if (!r || "error" in r) throw new Error(`the default rod ${DEFAULT_ROD} is not in the materials tables`);
    return { ...r, problem };
  };
  if (!material) return fallback(`it names no material; it is ${DEFAULT_ROD}`);
  const row = findMaterial(material, tables) as Row | null;
  if (!row) return fallback(`no materials table has ${material}; it is ${DEFAULT_ROD}`);
  if (hasRod(row)) {
    const r = rodOfRow(row, tables);
    if ("error" in r) return fallback(`${r.error}; it is ${DEFAULT_ROD}`);
    return r;
  }
  if (!section) return fallback(`${material} is a grade with no section: the rod names its section; it is ${DEFAULT_ROD}`);
  const solid = solidOf(material, tables);
  if ("error" in solid) return fallback(`${solid.error}; it is ${DEFAULT_ROD}`);
  const s = "w" in section ? { w: section.w / 1000, h: section.h / 1000 } : { d: section.d / 1000, ...(section.wall !== undefined ? { wall: section.wall / 1000 } : {}) };
  return { section: s, material: solid };
}

/** The rod a document's rod is when it names no material it can be read from. */
export const DEFAULT_ROD = "WIRE-22AWG-SOLID-PVC";

/**
 * An OBJ's polylines as a rod's strands (`<rod file>`): each `l` record a strand, its points the `v` records it names
 * (1-based, or negative from the last read), in order, in the file's units (mm). Faces and other records are not
 * strands and are passed over. Throws when a polyline names a vertex the file does not have.
 */
export function objPolylines(text: string): [number, number, number][][] {
  const v: [number, number, number][] = [], out: [number, number, number][][] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("v ")) {
      const [, x, y, z] = line.split(/\s+/);
      v.push([Number(x), Number(y), Number(z)]);
    } else if (line.startsWith("l ")) {
      const strand = line
        .split(/\s+/)
        .slice(1)
        .map((tok) => {
          const k = parseInt(tok, 10), i = k < 0 ? v.length + k : k - 1;
          const p = v[i];
          if (!p) throw new Error(`an OBJ polyline names vertex ${tok}, and the file has ${v.length} before it`);
          return p;
        });
      if (strand.length >= 2) out.push(strand);
    }
  }
  return out;
}
