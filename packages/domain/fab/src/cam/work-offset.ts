/**
 * The work offset of a part from a CAM service. The service writes its program in the frame of the STEP it was given, and a
 * part placed in an assembly (the lamp plate at Z 533 mm in `Body.3d.tsx`) carries that place into every move. The one
 * rule: the program's zero is the stock's low corner, so a program is the part's own, wherever the part sits.
 * `holdPlace` then holds the program to the machine's envelope.
 */
import { gcodeMoves } from "./job";

export type Corner = [number, number, number];

/**
 * The low and high corners of the STEP's vertices, in the STEP's units (mm from our kernel). Read by the STEP grammar
 * (a `CARTESIAN_POINT` named by a `VERTEX_POINT`). Placement points of axes are not vertices and do not count.
 */
export function stepBounds(step: string | Uint8Array): { low: Corner; high: Corner } {
  const text = typeof step === "string" ? step : new TextDecoder().decode(step);
  const points = new Map<string, Corner>();
  for (const m of text.matchAll(/#(\d+)\s*=\s*CARTESIAN_POINT\s*\(\s*'[^']*'\s*,\s*\(([^)]*)\)\s*\)/gi)) {
    const c = m[2]!.split(",").map(Number);
    if (c.length === 3 && c.every(Number.isFinite)) points.set(m[1]!, c as Corner);
  }
  const low: Corner = [Infinity, Infinity, Infinity];
  const high: Corner = [-Infinity, -Infinity, -Infinity];
  for (const m of text.matchAll(/VERTEX_POINT\s*\(\s*'[^']*'\s*,\s*#(\d+)\s*\)/gi)) {
    const p = points.get(m[1]!);
    if (!p) continue;
    p.forEach((v, i) => {
      low[i] = Math.min(low[i]!, v);
      high[i] = Math.max(high[i]!, v);
    });
  }
  if (!Number.isFinite(low[0]!)) throw new Error("work offset: the STEP has no vertex to take the stock's corner from");
  return { low, high };
}

/**
 * The stock's low corner when the stock extends `marginMm` past the part on each side in X and Y. A contour that cuts the
 * part free runs the tool's centre one radius outside the part, so a stock of the part's own size has no place for it. The
 * bottom is the part's bottom.
 */
export function stockCorner(low: Corner, marginMm: number): Corner {
  if (!(Number.isFinite(marginMm) && marginMm >= 0)) throw new Error(`work offset: the stock's margin must be 0 or more mm, not ${marginMm}`);
  return [low[0] - marginMm, low[1] - marginMm, low[2]];
}

const f3 = (n: number): string => (Object.is(n, -0) || Math.abs(n) < 0.0005 ? 0 : n).toFixed(3);

/**
 * Moves the program so the stock's low corner is X0 Y0 Z0, and says so in its header. Only absolute words move: an
 * incremental move (G91) and an arc centre (I J K, incremental by default) are differences and stay. G90.1 makes the arc
 * centres absolute, and they move with the points. Inches (G20) shift by the corner in inches.
 */
export function moveToStockOrigin(program: string, corner: Corner): string {
  let relative = false;
  let arcAbsolute = false;
  let scale = 1;
  const out = program.split("\n").map((raw) => {
    const code = raw.replace(/\(.*?\)|;.*$/g, "").toUpperCase();
    for (const [, g, dot] of code.matchAll(/G0*(\d+)(\.\d)?(?!\d)/g)) {
      const n = Number(g);
      if (dot === ".1" && n === 90) arcAbsolute = true;
      else if (dot === ".1" && n === 91) arcAbsolute = false;
      else if (dot) continue;
      else if (n === 90) relative = false;
      else if (n === 91) relative = true;
      else if (n === 20) scale = 25.4;
      else if (n === 21) scale = 1;
    }
    return raw.replace(/(\([^)]*\)|;.*$)|([XYZIJK])(\s*)(-?\d*\.?\d+)/gi, (all, comment, axis, gap, value) => {
      if (comment) return comment;
      const a = (axis as string).toUpperCase();
      const arcWord = "IJK".includes(a);
      if (arcWord ? !arcAbsolute : relative) return all;
      const i = arcWord ? "IJK".indexOf(a) : "XYZ".indexOf(a);
      const dec = (value as string).split(".")[1]?.length ?? 3;
      return `${axis}${gap}${(Number(value) - corner[i]! / scale).toFixed(Math.max(dec, 3))}`;
    });
  });
  const header = `(work offset: X0 Y0 Z0 is the stock's low corner, at X${f3(corner[0])} Y${f3(corner[1])} Z${f3(corner[2])} mm of the part's frame)`;
  out.splice(out[0]?.trim() === "%" ? 1 : 0, 0, header);
  return out.join("\n");
}

/** A through cut may go this far below the stock's bottom, into the spoilboard (FreeCAD's contour goes 1 mm below). */
export const THROUGH_CUT_MM = 2;

/**
 * Throws when a move of the program lies outside the machine's envelope: X, Y and Z each 0..travel, the program having
 * its zero at the stock's low corner, and Z down to {@link THROUGH_CUT_MM} below it. `holdTravel` holds the span; this holds the place.
 */
export function holdPlace(program: string, travel: [number, number, number]): void {
  const moves = gcodeMoves(program);
  const tol = 0.0005;
  for (let axis = 0; axis < 3; axis++) {
    const values = moves.map((m) => [m.x, m.y, m.z][axis]!);
    if (!values.length) continue;
    const low = Math.min(...values);
    const high = Math.max(...values);
    const floor = axis === 2 ? -THROUGH_CUT_MM : 0;
    if (low < floor - tol || high > travel[axis]! + tol)
      throw new Error(`job: the program reaches ${"XYZ"[axis]} ${f3(low)} to ${f3(high)} mm, and the machine's envelope is ${"XYZ"[axis]} ${floor} to ${travel[axis]} mm`);
  }
}
