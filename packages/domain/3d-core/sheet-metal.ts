/**
 * SHEET METAL, WITHOUT A KERNEL: the part's rules (`<sheetMetal>`), the bend allowance, and the flat pattern's files —
 * its DXF (outline, and each bend's lines on a layer of its direction) and its bend table (CSV). The kernel develops the
 * flat (3d-design `ui/model/sheet-unfold.ts`); this module writes what it developed. No DOM, no kernel.
 */
import type { SheetGauge, SheetMetalFeature, ThreeDDocument } from "./types";

/**
 * The built-in gauge tables, in millimetres: steel by the Manufacturers' Standard Gauge, stainless steel by the US
 * Standard Gauge as the trade uses it for stainless sheet, aluminium by the Brown & Sharpe (AWG) gauge. Each row is a
 * gauge and its thickness (the inch value × 25.4, to 0.001 mm).
 */
export const GAUGES: Record<"steel" | "stainless" | "aluminium", { label: string; rows: [string, number][] }> = {
  steel: {
    label: "Steel (Manufacturers' Standard Gauge)",
    rows: [["7", 4.554], ["8", 4.176], ["9", 3.797], ["10", 3.416], ["11", 3.038], ["12", 2.657], ["13", 2.278], ["14", 1.897], ["15", 1.709], ["16", 1.519], ["17", 1.367], ["18", 1.214], ["19", 1.062], ["20", 0.912], ["22", 0.759], ["24", 0.607], ["26", 0.455], ["28", 0.378], ["30", 0.305]],
  },
  stainless: {
    label: "Stainless steel (US Standard Gauge)",
    rows: [["7", 4.762], ["8", 4.191], ["10", 3.571], ["11", 3.175], ["12", 2.778], ["14", 1.984], ["16", 1.588], ["18", 1.270], ["20", 0.953], ["22", 0.794], ["24", 0.635], ["26", 0.476], ["28", 0.397], ["30", 0.318]],
  },
  aluminium: {
    label: "Aluminium (Brown & Sharpe)",
    rows: [["8", 3.264], ["10", 2.588], ["11", 2.305], ["12", 2.053], ["14", 1.628], ["16", 1.291], ["18", 1.024], ["20", 0.812], ["22", 0.644], ["24", 0.511], ["26", 0.405], ["28", 0.321]],
  },
};

/** The rows of a part's gauge table, built-in or its own. */
export function gaugeRows(rules: Pick<SheetMetalFeature, "gaugeTable" | "gauges">): { gauge: string; thickness: number; bendRadius?: number; kFactor?: number }[] {
  if (!rules.gaugeTable) return [];
  if (rules.gaugeTable === "custom") return rules.gauges ?? [];
  return GAUGES[rules.gaugeTable].rows.map(([gauge, thickness]) => ({ gauge, thickness }));
}

/**
 * The part's sheet-metal rules as every feature reads them (a gauge's row sets the thickness, and the bend radius and
 * K-factor where it gives them), or null when the part states none. Two are refused: which one a bend takes would be a
 * guess; so is a gauge its table does not hold.
 */
export function sheetRules(doc: Pick<ThreeDDocument, "features">): SheetMetalFeature | null {
  const rules = Object.values(doc.features).filter((f): f is SheetMetalFeature => !!f && f.type === "sheetMetal" && !f.suppressed);
  if (rules.length > 1) throw new Error(`the part states sheet-metal rules twice (${rules.map((r) => r.name || r.id).join(", ")}): keep one`);
  const r = rules[0];
  if (!r || !r.gaugeTable || r.gauge === undefined || r.gauge === "") return r ?? null;
  const rows = gaugeRows(r);
  const row = rows.find((g) => g.gauge === String(r.gauge));
  if (!row) throw new Error(`the ${r.gaugeTable} gauge table has no gauge ${r.gauge}: it has ${rows.map((g) => g.gauge).join(", ") || "no rows"}`);
  return { ...r, thickness: row.thickness, ...(row.bendRadius ? { bendRadius: row.bendRadius } : {}), ...(row.kFactor !== undefined ? { kFactor: row.kFactor } : {}) };
}

/** A custom gauge table from CSV text: a header naming `gauge` and `thickness` (mm), and optionally `bend_radius`, `k_factor`. */
export function parseGaugeCsv(text: string): SheetGauge[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) throw new Error("the gauge table is empty");
  const head = lines[0]!.split(",").map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, "_"));
  const col = (...names: string[]) => head.findIndex((h) => names.includes(h));
  const g = col("gauge", "name"), t = col("thickness", "thickness_mm"), r = col("bend_radius", "bend_radius_mm", "radius"), k = col("k_factor", "k");
  if (g < 0 || t < 0) throw new Error("a gauge table's first line names its columns: gauge, thickness (and bend_radius, k_factor)");
  return lines.slice(1).map((line, i) => {
    const cells = line.split(",").map((c) => c.trim());
    const num = (at: number, what: string) => {
      if (at < 0 || cells[at] === undefined || cells[at] === "") return undefined;
      const v = Number(cells[at]);
      if (!Number.isFinite(v) || v <= 0 && what !== "K-factor") throw new Error(`line ${i + 2}: the ${what} "${cells[at]}" is not a positive number`);
      return v;
    };
    const thickness = num(t, "thickness");
    if (!cells[g] || thickness === undefined) throw new Error(`line ${i + 2}: a row needs its gauge and its thickness`);
    const bendRadius = num(r, "bend radius"), kFactor = num(k, "K-factor");
    return { gauge: cells[g]!, thickness, ...(bendRadius !== undefined ? { bendRadius } : {}), ...(kFactor !== undefined ? { kFactor } : {}) };
  });
}

/** The arc length of the neutral fibre through a bend: angle × (inner radius + K × thickness). */
export const bendAllowance = (angle: number, radius: number, thickness: number, kFactor: number) => Math.abs(angle) * (radius + kFactor * thickness);

type P2 = [number, number];

/** A flat pattern on its own plane, in millimetres: what the kernel developed, ready to write. */
export interface FlatPattern2D {
  /** The outline and every cutout, as lines and arcs (counter-clockwise from `start` to `end` about `center`). */
  outline: ({ type: "line"; a: P2; b: P2 } | { type: "circle"; center: P2; radius: number } | { type: "arc"; center: P2; radius: number; start: number; end: number })[];
  bends: FlatBend2D[];
}

export interface FlatBend2D {
  name: string;
  /** Degrees. */
  angle: number;
  radius: number;
  thickness: number;
  kFactor: number;
  allowance: number;
  up: boolean;
  /** Where the bend zone starts and ends, and its centre line. */
  lines: [[P2, P2], [P2, P2]];
}

/** The pattern's bounding box. */
export function flatExtent(flat: FlatPattern2D): { min: P2; max: P2; size: P2 } {
  const xs: number[] = [], ys: number[] = [];
  for (const e of flat.outline) {
    if (e.type === "line") xs.push(e.a[0], e.b[0]), ys.push(e.a[1], e.b[1]);
    else xs.push(e.center[0] - e.radius, e.center[0] + e.radius), ys.push(e.center[1] - e.radius, e.center[1] + e.radius);
  }
  if (!xs.length) return { min: [0, 0], max: [0, 0], size: [0, 0] };
  const min: P2 = [Math.min(...xs), Math.min(...ys)], max: P2 = [Math.max(...xs), Math.max(...ys)];
  return { min, max, size: [max[0] - min[0], max[1] - min[1]] };
}

const n = (v: number) => (Math.abs(v) < 5e-7 ? "0" : String(Math.round(v * 1e6) / 1e6));

/**
 * The flat pattern as a DXF (R12, millimetres): OUTLINE (the cut), BEND_UP and BEND_DOWN (each bend's centre line,
 * dashed, by the side it bends to) and BEND_ZONE (where each bend zone starts and ends), and a note per bend on BEND_NOTE.
 */
export function flatPatternDxf(flat: FlatPattern2D): string {
  const g: (string | number)[] = [];
  const add = (...pairs: (string | number)[]) => void g.push(...pairs);
  const { min, max } = flatExtent(flat);
  add(0, "SECTION", 2, "HEADER", 9, "$ACADVER", 1, "AC1009", 9, "$INSUNITS", 70, 4, 9, "$EXTMIN", 10, n(min[0]), 20, n(min[1]), 9, "$EXTMAX", 10, n(max[0]), 20, n(max[1]), 0, "ENDSEC");
  add(0, "SECTION", 2, "TABLES", 0, "TABLE", 2, "LTYPE", 70, 2);
  add(0, "LTYPE", 2, "CONTINUOUS", 70, 0, 3, "Solid line", 72, 65, 73, 0, 40, 0);
  add(0, "LTYPE", 2, "DASHED", 70, 0, 3, "Dashed __ __ __", 72, 65, 73, 2, 40, 6, 49, 4, 49, -2);
  add(0, "ENDTAB");
  const layers: [string, string, number][] = [["OUTLINE", "CONTINUOUS", 7], ["BEND_UP", "DASHED", 3], ["BEND_DOWN", "DASHED", 1], ["BEND_ZONE", "CONTINUOUS", 8], ["BEND_NOTE", "CONTINUOUS", 8]];
  add(0, "TABLE", 2, "LAYER", 70, layers.length);
  for (const [name, lt, colour] of layers) add(0, "LAYER", 2, name, 70, 0, 62, colour, 6, lt);
  add(0, "ENDTAB", 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES");
  const line = (layer: string, a: P2, b: P2) => add(0, "LINE", 8, layer, 10, n(a[0]), 20, n(a[1]), 30, 0, 11, n(b[0]), 21, n(b[1]), 31, 0);
  for (const e of flat.outline) {
    if (e.type === "line") line("OUTLINE", e.a, e.b);
    else if (e.type === "circle") add(0, "CIRCLE", 8, "OUTLINE", 10, n(e.center[0]), 20, n(e.center[1]), 30, 0, 40, n(e.radius));
    else add(0, "ARC", 8, "OUTLINE", 10, n(e.center[0]), 20, n(e.center[1]), 30, 0, 40, n(e.radius), 50, n(e.start), 51, n(e.end));
  }
  for (const b of flat.bends) {
    const [[a0, a1], [b0, b1]] = b.lines;
    line("BEND_ZONE", a0, a1);
    line("BEND_ZONE", b0, b1);
    const c0: P2 = [(a0[0] + b0[0]) / 2, (a0[1] + b0[1]) / 2], c1: P2 = [(a1[0] + b1[0]) / 2, (a1[1] + b1[1]) / 2];
    line(b.up ? "BEND_UP" : "BEND_DOWN", c0, c1);
    const at: P2 = [(c0[0] + c1[0]) / 2, (c0[1] + c1[1]) / 2];
    const rot = (Math.atan2(c1[1] - c0[1], c1[0] - c0[0]) * 180) / Math.PI;
    add(0, "TEXT", 8, "BEND_NOTE", 10, n(at[0]), 20, n(at[1]), 30, 0, 40, n(Math.max(1.5, b.thickness)), 1, `${b.up ? "UP" : "DOWN"} ${n(b.angle)}%%d R${n(b.radius)}`, 50, n(rot));
  }
  add(0, "ENDSEC", 0, "EOF");
  return g.join("\n") + "\n";
}

/** The bend table as CSV: one row per bend, in the order the part was built. */
export function bendTableCsv(flat: FlatPattern2D): string {
  const rows = flat.bends.map((b, i) => [i + 1, b.name, b.up ? "up" : "down", n(b.angle), n(b.radius), n(b.thickness), n(b.kFactor), n(b.allowance)]);
  const q = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return ["bend,name,direction,angle_deg,inner_radius_mm,thickness_mm,k_factor,allowance_mm", ...rows.map((r) => r.map(q).join(","))].join("\n") + "\n";
}

/**
 * A DXF's entities, read back: the layer and the kind of each, and the numbers of its group codes. Enough to check a
 * written pattern (a test, a journey) without a CAD program.
 */
export function readDxfEntities(text: string): { type: string; layer: string; codes: Record<number, string> }[] {
  const lines = text.split(/\r?\n/);
  const out: { type: string; layer: string; codes: Record<number, string> }[] = [];
  let inEntities = false;
  let cur: { type: string; layer: string; codes: Record<number, string> } | null = null;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i]!.trim()), value = lines[i + 1]!.trim();
    if (code === 2 && value === "ENTITIES") inEntities = true;
    if (!inEntities) continue;
    if (code === 0) {
      if (cur) out.push(cur);
      cur = value === "ENDSEC" || value === "EOF" ? null : { type: value, layer: "", codes: {} };
      if (value === "ENDSEC") inEntities = false;
      continue;
    }
    if (!cur) continue;
    if (code === 8) cur.layer = value;
    else cur.codes[code] = value;
  }
  return out;
}
