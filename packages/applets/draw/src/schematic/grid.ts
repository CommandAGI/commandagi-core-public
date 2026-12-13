/**
 * THE SCHEMATIC SHEET GRID — 1.27 mm / 50 mil, and it is not a preference.
 *
 * Every schematic tool in the industry fixes this pitch, and library symbols are drawn to it: a pin
 * whose connection point is not on the grid is a pin a wire drawn on the grid cannot reach. In a
 * geometry-derived tool that failure is SILENT — the wire looks attached and the netlist omits it,
 * which is the exact class of defect this arc exists to delete.
 *
 * Here connectivity is structural, so an off-grid pin does not silently fail to connect; it is a
 * DRAWING defect rather than an electrical one. That is a better outcome and it is not a reason to
 * stop reporting it: a sheet whose pins wander off the pitch cannot be edited by anyone else's tool,
 * and half a millimetre of drift is invisible on screen. So {@link offGrid} states it as a named
 * error carrying the coordinate and the nearest grid point, and never as a nudge — snapping a pin
 * the author placed deliberately would hide the library bug that produced it.
 *
 * This module is DOMAIN-NEUTRAL and deliberately so. A sheet pitch is a property of the SURFACE, not
 * of electricity: it knows nothing about pins, nets, copper or units. The electrical half lives in
 * `@commandagi/app-eda`.
 *
 * PURE: arithmetic and strings. No DOM, no graph, no IO.
 */

/** Millimetres per mil (thousandth of an inch), exactly. An inch is exactly 25.4 mm by definition. */
export const MM_PER_MIL = 0.0254;

/**
 * The sheet pitch, in millimetres. 50 mil = 1.27 mm EXACTLY — the two spellings are the same number,
 * which is why this is written as the product rather than as a rounded decimal.
 */
export const SHEET_GRID_MM = 50 * MM_PER_MIL;

/**
 * How far off the pitch a coordinate may sit and still count as on it, in millimetres.
 *
 * This is a REPRESENTATION tolerance, not a connection tolerance, and the difference is the whole
 * point of this package: nothing anywhere decides whether two things are connected by comparing
 * positions. This number only answers "did the author mean 12.7, or did they mean 12.699999?" for a
 * value that has been through a float round trip — 1 nanometre, which is four orders of magnitude
 * below any feature a schematic carries and far above `Number.EPSILON` at sheet magnitudes.
 */
export const GRID_EPSILON_MM = 1e-6;

/** The nearest grid coordinate to `v`, in millimetres. */
export function snapToSheetGrid(v: number): number {
  return Math.round(v / SHEET_GRID_MM) * SHEET_GRID_MM;
}

/** Is this coordinate on the sheet pitch? A non-finite coordinate is never on it. */
export function isOnSheetGrid(v: number): boolean {
  if (!Number.isFinite(v)) return false;
  return Math.abs(v - snapToSheetGrid(v)) <= GRID_EPSILON_MM;
}

/** A coordinate in millimetres. Structural so callers need not import a point type. */
export interface SheetPoint {
  readonly x: number;
  readonly y: number;
}

/** Is this point on the sheet pitch in BOTH axes? */
export function isPointOnSheetGrid(p: SheetPoint): boolean {
  return isOnSheetGrid(p.x) && isOnSheetGrid(p.y);
}

/** The nearest grid point. */
export function snapPointToSheetGrid(p: SheetPoint): SheetPoint {
  return { x: snapToSheetGrid(p.x), y: snapToSheetGrid(p.y) };
}

/**
 * The sentence an off-grid coordinate earns, or `null` when it is on the grid.
 *
 * `what` names the thing so the message can be acted on ("pin 3 of U1"). The nearest grid point is
 * included because the useful next action is almost always to move the LIBRARY symbol onto the
 * pitch, and the author needs to know by how much.
 */
export function offGrid(what: string, p: SheetPoint): string | null {
  if (isPointOnSheetGrid(p)) return null;
  const near = snapPointToSheetGrid(p);
  const dx = p.x - near.x;
  const dy = p.y - near.y;
  return (
    `${what} sits at (${fmt(p.x)}, ${fmt(p.y)}) mm, which is not on the ${fmt(SHEET_GRID_MM)} mm ` +
    `(50 mil) sheet grid — it is off by (${fmt(dx)}, ${fmt(dy)}) mm from (${fmt(near.x)}, ` +
    `${fmt(near.y)}). Every schematic tool fixes this pitch, so a symbol drawn off it cannot be ` +
    `wired on the grid by anyone else's editor.`
  );
}

/** Millimetres, short and stable: up to 6 decimals, no trailing zeros, no exponent for sheet sizes. */
function fmt(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  const s = v.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  return s === "-0" ? "0" : s;
}
