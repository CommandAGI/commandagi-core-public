/**
 * AN EQUATION CURVE: x(t) and y(t), arithmetic of `t` in the document's expression grammar (`@commandagi/3d-core/
 * expressions`: + - * / ^, sin, cos, sqrt, pi …), sampled at `points` even steps of t from `from` to `to` and drawn as a
 * spline through those points. A curve whose last point meets its first is closed, so it is a profile. The sketch keeps
 * the equation (`SketchEquation`); the spline is made from it on every rebuild (./makers.ts).
 */
import { evaluateExpression } from "@commandagi/3d-core/expressions";
import type { Sketch } from "@commandagi/3d-core/sketch/types";
import type { Vec2 } from "../../kernel/geom";
import { newSketchId } from "@commandagi/2d-core/sketch";
import { makeSketchRecords } from "./makers";

export interface EquationCurve {
  x: string;
  y: string;
  from: number;
  to: number;
  points: number;
}

/** The curve's points, or throws naming the expression and the t it fails at. */
export function equationCurvePoints(eq: EquationCurve): Vec2[] {
  const n = Math.max(3, Math.min(500, Math.round(eq.points)));
  if (!Number.isFinite(eq.from) || !Number.isFinite(eq.to) || eq.from === eq.to) throw new Error("t runs from one number to another");
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const t = eq.from + ((eq.to - eq.from) * i) / (n - 1);
    const at = (text: string, axis: string) => {
      let v: number;
      try {
        v = evaluateExpression(text, { t });
      } catch (err) {
        throw new Error(`${axis}(t) = ${text} at t = ${Number(t.toFixed(6))}: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!Number.isFinite(v)) throw new Error(`${axis}(t) = ${text} has no value at t = ${Number(t.toFixed(6))}`);
      return v;
    };
    out.push([at(eq.x, "x"), at(eq.y, "y")]);
  }
  return out;
}

/**
 * The equation curve as a record of the sketch (its x(t), y(t), t range and samples), new or, given the id of one the
 * sketch has, changed; the spline is made from it (./makers.ts). Checked first, so a bad expression changes nothing.
 * Returns the record's id.
 */
export function putEquationCurve(s: Sketch, eq: EquationCurve & { id?: string; construction?: boolean }): string {
  equationCurvePoints(eq);
  const id = eq.id && s.equations?.[eq.id] ? eq.id : newSketchId("eq");
  s.equations = { ...(s.equations ?? {}), [id]: { id, x: eq.x, y: eq.y, from: eq.from, to: eq.to, points: Math.round(eq.points), ...(eq.construction ? { construction: true } : {}) } };
  if (!(s.equationOrder ?? []).includes(id)) s.equationOrder = [...(s.equationOrder ?? []), id];
  makeSketchRecords(s);
  return id;
}
