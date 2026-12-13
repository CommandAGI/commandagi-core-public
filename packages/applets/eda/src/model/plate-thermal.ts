/**
 * A BOARD'S STEADY TEMPERATURE AS A PLATE, on the one engine (docs/formats.md § simulations: a `potential` grid with a
 * loss). It replaced old commandagi's sim-core `conduction` and `electrothermal` field families (3-D voxel solves) in
 * wave G: the board is solved as a thin plate in its own plane —
 *
 *   -div(G grad T) + h (T - T_ambient) = q
 *
 * where G (W/K) is the sum over the bodies covering a cell of each body's conductivity x thickness (plus the medium's),
 * h (W/(m^2 K)) is the heat both faces lose to the air, and q (W/m^2) is each device's watts spread over the cells its
 * body covers (or over its region inside the body). It is a different, coarser model than the voxel solve it
 * replaced: there is no gradient through the thickness, and the copper's own Joule heating is not computed here (a
 * parasitic element's watts, from the extraction stack, are what stands for it). Every run says so in its report.
 *
 * The watts arrive through `control({ kind: 'device-dissipation', … })` exactly as they did at the old seam
 * (`applyBoardDissipation`), and a body this plate never rasterized refuses them by name.
 */
import { createGrid, stepGrid } from "@commandagi/world/sim-kernels.js";
import type { FieldVolume } from "@commandagi/3d-core/field-volume";
import type { StepDegradation } from "@commandagi/3d-core/step-report";

/** One body of the plate: its triangles (world mm) and what it conducts. */
export interface PlateBody {
  id: string;
  /** Interleaved positions (mm) and triangle indices, as a `meshBody` carries them. */
  positions: readonly number[];
  indices: readonly number[];
  /** W/(m·K). */
  thermalConductivity: number;
}

export interface PlateThermalOptions {
  /** K. The air the faces lose heat to, and the start of the solve. */
  ambientK: number;
  /** W/(m²·K) lost through BOTH faces together; default 2 × 10 (still air on each face). */
  faceLoss?: number;
  /** W/(m·K) of the medium between bodies (default still air) over the board's thickness. */
  backgroundThermalConductivity?: number;
  /** Cell size (mm); default: the smallest body's footprint over 3, between 0.25 and 2 mm, and at most 256 cells a side. */
  cellMm?: number;
  /** Or: this many cells across the longest side of the domain. */
  cellsAcross?: number;
  /** Margin of medium around the bodies (mm); default 5. */
  marginMm?: number;
  tolerance?: number;
  maxIterations?: number;
}

export interface PlateThermalResult {
  volume: FieldVolume;
  peakK: number;
  hotSpotMm: [number, number, number];
  /** Watts handed in, watts the faces lose at the answer — equal when the solve converged. */
  deviceW: number;
  lostW: number;
  iterations: number;
  residual: number;
  degradations: StepDegradation[];
}

export const PLATE_MODEL: StepDegradation = {
  code: "model-simplified",
  severity: "approximation",
  detail:
    "the board is solved as a thin plate in its plane (the one engine's potential grid with a loss): in-plane " +
    "conduction through each body's conductivity x thickness, heat lost through both faces to the ambient. There is " +
    "no temperature gradient through the thickness, and the copper's own Joule heating is not computed here.",
};

type Cmd = { kind?: string; id?: string; bodyId?: string; watts?: number; region?: { at: [number, number, number]; radiusMm: number } };

/** A plate solve that takes device watts the way the old field seam did, then solves once. */
export class PlateThermalSolver {
  private readonly nx: number;
  private readonly ny: number;
  private readonly cell: number;
  private readonly x0: number;
  private readonly y0: number;
  private readonly z: number;
  /** The board's faces (mm): the plate's temperature holds through its thickness, so the field covers both. */
  private readonly zLo: number;
  private readonly zHi: number;
  private readonly cover = new Map<string, number[]>();
  private readonly conductance: Float64Array;
  private readonly source: Float64Array;
  private deviceW = 0;
  private readonly declared = new Map<string, number>();

  constructor(
    private readonly bodies: readonly PlateBody[],
    private readonly opts: PlateThermalOptions,
  ) {
    if (!bodies.length) throw new Error("a plate with no body has no material, no source and no boundary");
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity, smallest = Infinity;
    const extents = bodies.map((b) => {
      let a = Infinity, c = Infinity, d = -Infinity, e = -Infinity, f = Infinity, g = -Infinity;
      for (let i = 0; i < b.positions.length; i += 3) {
        const x = b.positions[i]!, y = b.positions[i + 1]!, zz = b.positions[i + 2]!;
        a = Math.min(a, x); d = Math.max(d, x); c = Math.min(c, y); e = Math.max(e, y); f = Math.min(f, zz); g = Math.max(g, zz);
      }
      minX = Math.min(minX, a); maxX = Math.max(maxX, d); minY = Math.min(minY, c); maxY = Math.max(maxY, e); minZ = Math.min(minZ, f); maxZ = Math.max(maxZ, g);
      smallest = Math.min(smallest, Math.max(d - a, 1e-3), Math.max(e - c, 1e-3));
      return { thickness: Math.max(g - f, 1e-3) };
    });
    const margin = opts.marginMm ?? 5;
    minX -= margin; minY -= margin; maxX += margin; maxY += margin;
    let cell = opts.cellMm ?? (opts.cellsAcross ? Math.max(maxX - minX, maxY - minY) / opts.cellsAcross : Math.min(2, Math.max(0.25, smallest / 3)));
    cell = Math.max(cell, (maxX - minX) / 256, (maxY - minY) / 256);
    this.cell = cell;
    this.nx = Math.max(3, Math.ceil((maxX - minX) / cell));
    this.ny = Math.max(3, Math.ceil((maxY - minY) / cell));
    this.x0 = minX;
    this.y0 = minY;
    this.z = (minZ + maxZ) / 2;
    this.zLo = minZ;
    this.zHi = Math.max(maxZ, minZ + 1e-3);
    const n = this.nx * this.ny, boardT = Math.max(maxZ - minZ, 1e-3) / 1000;
    this.conductance = new Float64Array(n).fill((opts.backgroundThermalConductivity ?? 0.026) * boardT);
    this.source = new Float64Array(n);
    bodies.forEach((b, bi) => {
      const cells = this.rasterize(b), t = extents[bi]!.thickness / 1000;
      this.cover.set(b.id, cells);
      for (const k of cells) this.conductance[k]! += b.thermalConductivity * t;
    });
  }

  /** Cells whose centres fall inside the XY projection of any of a body's triangles. */
  private rasterize(b: PlateBody): number[] {
    const hit = new Uint8Array(this.nx * this.ny), P = b.positions, I = b.indices;
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t]! * 3, c = I[t + 1]! * 3, d = I[t + 2]! * 3;
      const ax = P[a]!, ay = P[a + 1]!, bx = P[c]!, by = P[c + 1]!, cx = P[d]!, cy = P[d + 1]!;
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < 1e-12) continue;
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - this.x0) / this.cell)), i1 = Math.min(this.nx - 1, Math.floor((Math.max(ax, bx, cx) - this.x0) / this.cell));
      const j0 = Math.max(0, Math.floor((Math.min(ay, by, cy) - this.y0) / this.cell)), j1 = Math.min(this.ny - 1, Math.floor((Math.max(ay, by, cy) - this.y0) / this.cell));
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const px = this.x0 + (i + 0.5) * this.cell, py = this.y0 + (j + 0.5) * this.cell;
          const w0 = (bx - ax) * (py - ay) - (by - ay) * (px - ax), w1 = (cx - bx) * (py - by) - (cy - by) * (px - bx), w2 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
          if ((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0)) hit[j * this.nx + i] = 1;
        }
    }
    const out: number[] = [];
    hit.forEach((v, k) => { if (v) out.push(k); });
    return out;
  }

  /** The seam: `device-dissipation` puts watts on a body's cells (or its region); anything else is refused. */
  control(command: unknown): boolean {
    const c = command as Cmd;
    if (c?.kind !== "device-dissipation" || typeof c.bodyId !== "string" || !(typeof c.watts === "number" && c.watts >= 0) || !c.id) return false;
    let cells = this.cover.get(c.bodyId);
    if (!cells?.length) return false;
    if (c.region) {
      const { at, radiusMm } = c.region;
      if (!(radiusMm > 0) || !at?.every(Number.isFinite)) return false;
      cells = cells.filter((k) => {
        const i = k % this.nx, j = (k - i) / this.nx, x = this.x0 + (i + 0.5) * this.cell, y = this.y0 + (j + 0.5) * this.cell;
        return Math.hypot(x - at[0], y - at[1]) <= radiusMm;
      });
      if (!cells.length) return false;
    }
    const previous = this.declared.get(c.id);
    if (previous !== undefined) return false;
    this.declared.set(c.id, c.watts);
    const density = c.watts / (cells.length * (this.cell / 1000) ** 2);
    for (const k of cells) this.source[k]! += density;
    this.deviceW += c.watts;
    return true;
  }

  solve(): PlateThermalResult {
    const h = this.opts.faceLoss ?? 20, T0 = this.opts.ambientK, cellM = this.cell / 1000;
    const grid = createGrid({ id: "board", kind: "potential", size: [this.nx, this.ny], cell: cellM, conductivity: 1, cell_conductivity: this.conductance, cell_source: this.source, loss: h, ambient: T0, boundary: "insulated", record: false, iterations: this.opts.maxIterations ?? 20000, tolerance: this.opts.tolerance ?? 1e-9 });
    stepGrid(grid, 1);
    // Two layers, the board's two faces, holding the same temperature: a plate has no gradient through its thickness,
    // and a plane anywhere in the board samples inside the solved domain.
    const T = grid.u, data = new Float32Array(2 * T.length);
    let peak = -Infinity, at = 0, lost = 0;
    for (let k = 0; k < T.length; k++) {
      data[k] = T[k]!;
      data[T.length + k] = T[k]!;
      lost += h * (T[k]! - T0) * cellM * cellM;
      if (T[k]! > peak) { peak = T[k]!; at = k; }
    }
    const i = at % this.nx, j = (at - i) / this.nx;
    const degradations: StepDegradation[] = [PLATE_MODEL];
    const residual = grid.residual ?? 0;
    if (!(residual < 1e-6))
      degradations.push({ code: "solve-not-converged", severity: "approximation", detail: `the plate solve stopped at a relative residual of ${residual.toExponential(2)} after ${grid.sweeps} iterations` });
    return {
      volume: { dims: [this.nx, this.ny, 2], origin: [this.x0 + this.cell / 2, this.y0 + this.cell / 2, this.zLo], spacing: [this.cell, this.cell, this.zHi - this.zLo], data },
      peakK: peak,
      hotSpotMm: [this.x0 + (i + 0.5) * this.cell, this.y0 + (j + 0.5) * this.cell, this.z],
      deviceW: this.deviceW,
      lostW: lost,
      iterations: grid.sweeps ?? 0,
      residual,
      degradations,
    };
  }
}
