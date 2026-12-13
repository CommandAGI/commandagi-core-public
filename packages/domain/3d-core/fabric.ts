/**
 * A FABRIC AS A MATERIALS TABLE STATES IT (docs/engineering.md § fabrics): the columns a cloth reads of a grade's row,
 * turned into the simulation format's `cloth.fabric` (SI: kg/m², N/m, N·m; docs/formats.md § simulations, cloth).
 *
 * A tension cell is a number (N/m, linear) or a table of `strain:N/m` pairs separated by spaces ("0.1:6 0.3:30"),
 * rising, from zero strain; u is the course of a knit or the weft of a woven fabric, v the wale or the warp.
 */
import type { EngineeringMaterial } from "./standards-data";

/** The fabric columns of a row (`materials/<name>.csv`), as the readers carry them. */
export interface FabricColumns {
  /** @unit g/m² */
  arealDensityGM2?: number;
  /** Tension along u (N/m): a number, or "strain:N/m …". */
  tensionUNm?: string;
  tensionVNm?: string;
  /** @unit N/m */
  shearNM?: number;
  /** @unit N·m */
  bendingNM?: number;
}

export type TensionCurve = number | [number, number][];
/** The simulation format's fabric (`cloth.fabric`). */
export interface SimFabric {
  density: number;
  stretch: [TensionCurve, TensionCurve];
  shear: number;
  bend: number;
}

/** A tension cell as a curve, or the reason it is not one. */
export function tensionCell(cell: string): TensionCurve | { error: string } {
  const s = cell.trim();
  if (/^[0-9.eE+-]+$/.test(s)) {
    const k = Number(s);
    return Number.isFinite(k) && k >= 0 ? k : { error: `"${cell}" is not a stiffness of 0 N/m or more` };
  }
  const rows: [number, number][] = [];
  let e0 = 0, t0 = 0;
  for (const pair of s.split(/\s+/)) {
    const [e, t] = pair.split(":").map(Number);
    if (!(Number.isFinite(e) && Number.isFinite(t))) return { error: `"${pair}" is not strain:N/m` };
    if (!(e! > e0 && t! >= t0)) return { error: `the table "${cell}" does not rise from zero strain` };
    rows.push([e!, t!]);
    e0 = e!;
    t0 = t!;
  }
  return rows.length ? rows : { error: "an empty tension" };
}

/** Whether a row states a fabric: its areal density and both tensions. */
export function hasFabric(row: Partial<FabricColumns>): boolean {
  return row.arealDensityGM2 !== undefined && row.tensionUNm !== undefined && row.tensionVNm !== undefined;
}

/** A row's fabric in SI units, or the reason it has none. */
export function fabricOfRow(row: EngineeringMaterial & Partial<FabricColumns>): SimFabric | { error: string } {
  if (!hasFabric(row)) return { error: `${row.id} states no fabric (areal_density_g_m2, tension_u_n_m, tension_v_n_m)` };
  const u = tensionCell(row.tensionUNm!), v = tensionCell(row.tensionVNm!);
  if (typeof u === "object" && "error" in u) return { error: `${row.id}: tension_u_n_m: ${u.error}` };
  if (typeof v === "object" && "error" in v) return { error: `${row.id}: tension_v_n_m: ${v.error}` };
  return { density: row.arealDensityGM2! / 1000, stretch: [u, v], shear: row.shearNM ?? 0, bend: row.bendingNM ?? 0 };
}
