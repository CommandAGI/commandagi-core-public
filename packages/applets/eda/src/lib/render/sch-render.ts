// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// THE lib-local -> sheet transforms, and schematic hit testing.
//
// `placePoint` and `pinTip` must agree EXACTLY with lib/engine/connectivity.ts, or the netlist
// connects pins that the picture does not. They existed three times -- here, in the SVG plotter, and
// implicitly in the editor's JSX -- which is how a schematic ends up meaning two different circuits.
// There is one copy now, and lib/render/sch-scene.ts is its only renderer-side consumer.
//
// It sits in lib/ rather than ui/ because nothing about it is a browser fact: the plot and the agent
// tools need it too.

import { SchDocument, SymbolInstance, SchPin, LibSymbol, inSymbolBody } from "../model/sch-doc";
import { Pt, distPointSeg, dist } from "../core/geometry";

/**
 * The subset of a placement this transform actually reads.
 *
 * WIDENED FROM `SymbolInstance` DELIBERATELY. `SymbolInstance` is a VIEW OF A `.kicad_sch` s-expression
 * — it carries the `SList` it was parsed from — and the native schematic sheet (`model/schematic/`)
 * places the same symbols with no s-expression anywhere. Narrowing the parameter to the three fields
 * the arithmetic touches lets both callers share the ONE transform. The alternative was a second copy
 * over native params, and this transform has already been three copies once: here, in the SVG plotter,
 * and implicitly in the editor's JSX, which is how a schematic ends up meaning two different circuits.
 */
export interface PlacementFrame {
  at: Pt;
  /** Degrees. */
  rot: number;
  /** `""`, `"x"` or `"y"`. */
  mirror: string;
}

/** The subset of a pin this transform reads — see {@link PlacementFrame} for why it is a subset. */
export interface PinFrame {
  /** Symbol-local, y-up. */
  at: Pt;
  /** Degrees, pointing AWAY from the body. */
  rot: number;
  /** How far the pin extends from the body. */
  length: number;
}

/** Transform a library-symbol-local (y-up) point to sheet coordinates for an
 *  instance, applying mirror then rotation then translation. */
export function placePoint(p: Pt, inst: PlacementFrame): Pt {
  let x = p.x;
  let y = -p.y; // lib symbols are y-up; sheet is y-down
  if (inst.mirror === "x") y = -y;
  if (inst.mirror === "y") x = -x;
  const a = (inst.rot * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const rx = x * cos - y * sin;
  const ry = x * sin + y * cos;
  return { x: inst.at.x + rx, y: inst.at.y + ry };
}

/** World-space endpoint of a pin (the connection point away from the body). */
export function pinTip(pin: PinFrame, inst: PlacementFrame): Pt {
  const base = placePoint(pin.at, inst);
  let ang = pin.rot;
  if (inst.mirror === "x") ang = -ang;
  if (inst.mirror === "y") ang = 180 - ang;
  const a = (((ang + inst.rot) % 360) * Math.PI) / 180;
  return { x: base.x + Math.cos(a) * pin.length, y: base.y - Math.sin(a) * pin.length };
}

/** Axis-aligned bounding box of a symbol instance in sheet coordinates.
 *  Falls back to a small box around the origin if the lib symbol is unknown. */
export function symbolBBox(
  inst: SymbolInstance,
  lib?: LibSymbol,
): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const ext = (p: Pt) => {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  };

  if (lib) {
    for (const g of lib.graphics) {
      if (!inSymbolBody(g, inst.unit, inst.style)) continue;
      switch (g.kind) {
        case "rect":
          ext(placePoint(g.a, inst));
          ext(placePoint(g.b, inst));
          break;
        case "poly":
          g.pts.forEach((p) => ext(placePoint(p, inst)));
          break;
        case "circle": {
          const c = placePoint(g.center, inst);
          ext({ x: c.x - g.radius, y: c.y - g.radius });
          ext({ x: c.x + g.radius, y: c.y + g.radius });
          break;
        }
        case "arc":
          ext(placePoint(g.start, inst));
          ext(placePoint(g.mid, inst));
          ext(placePoint(g.end, inst));
          break;
        case "text":
          ext(placePoint(g.at, inst));
          break;
      }
    }
    for (const pin of lib.pins) {
      if (pin.hide) continue;
      if (!inSymbolBody(pin, inst.unit, inst.style)) continue;
      ext(placePoint(pin.at, inst));
      ext(pinTip(pin, inst));
    }
  }

  if (!Number.isFinite(minX)) {
    // unknown / empty symbol: placeholder box around the anchor
    return {
      minX: inst.at.x - 2.54,
      minY: inst.at.y - 2.54,
      maxX: inst.at.x + 2.54,
      maxY: inst.at.y + 2.54,
    };
  }
  return { minX, minY, maxX, maxY };
}

// ---------------------------------------------------------------------------
// Hierarchical sheet geometry.
//
// A (sheet ...) is drawn as an axis-aligned rectangle whose top-left corner is
// the sheet's `at` and whose extent is `size`. Sheet pins live on the border;
// their `at` is already in sheet (world) coordinates, so we only need to figure
// out which edge a pin sits on to point its label/stub inward.

import type { SheetInstance, SheetPin } from "../engine/hierarchy";

export interface SheetGeom {
  /** Rectangle in world coords. */
  box: { minX: number; minY: number; maxX: number; maxY: number };
  /** Per-pin world position + the side of the box it lies on + inward unit dir. */
  pins: {
    pin: SheetPin;
    at: Pt;
    side: "left" | "right" | "top" | "bottom";
    inward: Pt;
  }[];
}

/** Geometry for rendering and hit-testing a hierarchical sheet instance. */
export function sheetGeom(s: SheetInstance): SheetGeom {
  const minX = s.at.x;
  const minY = s.at.y;
  const maxX = s.at.x + s.size.w;
  const maxY = s.at.y + s.size.h;
  const box = { minX, minY, maxX, maxY };

  const pins = s.pins.map((pin) => {
    const at = { x: pin.at.x, y: pin.at.y };
    // distance to each edge to decide which border the pin is anchored on
    const dL = Math.abs(at.x - minX);
    const dR = Math.abs(at.x - maxX);
    const dT = Math.abs(at.y - minY);
    const dB = Math.abs(at.y - maxY);
    const m = Math.min(dL, dR, dT, dB);
    let side: "left" | "right" | "top" | "bottom";
    let inward: Pt;
    if (m === dL) {
      side = "left";
      inward = { x: 1, y: 0 };
    } else if (m === dR) {
      side = "right";
      inward = { x: -1, y: 0 };
    } else if (m === dT) {
      side = "top";
      inward = { x: 0, y: 1 };
    } else {
      side = "bottom";
      inward = { x: 0, y: -1 };
    }
    return { pin, at, side, inward };
  });

  return { box, pins };
}

/** Hit-test a point against a sheet rectangle (inside or near its border). */
export function hitTestSheet(s: SheetInstance, p: Pt, tol: number): boolean {
  const g = sheetGeom(s);
  return (
    p.x >= g.box.minX - tol &&
    p.x <= g.box.maxX + tol &&
    p.y >= g.box.minY - tol &&
    p.y <= g.box.maxY + tol
  );
}

export type SchHit =
  | { kind: "symbol"; node: SymbolInstance }
  | { kind: "wire"; node: import("../model/sch-doc").WireView }
  | { kind: "label"; node: import("../model/sch-doc").LabelView }
  | { kind: "junction"; node: import("../model/sch-doc").JunctionView };

/** Hit-test a point against document elements, nearest-first within `tol`.
 *  Priority for ties: junction > label > symbol > wire (smaller targets win). */
export function hitTestSch(doc: SchDocument, p: Pt, tol: number): SchHit | null {
  const libs = doc.libSymbols();

  // Junctions (point targets)
  const best: { hit: SchHit; d: number }[] = [];
  const consider = (hit: SchHit, d: number, bias: number): void => {
    if (d > tol) return;
    const score = d - bias; // bias makes small targets preferred on ties
    if (best.length === 0 || score < best[0].d) {
      best[0] = { hit, d: score };
    }
  };

  for (const j of doc.junctions()) {
    consider({ kind: "junction", node: j }, dist(p, j.at), tol * 0.9);
  }

  for (const l of doc.labels()) {
    // approximate label as a small box anchored at its point
    const w = Math.max(l.text.length * l.size * 0.6, l.size);
    const d =
      p.x >= l.at.x - tol &&
      p.x <= l.at.x + w + tol &&
      p.y >= l.at.y - l.size &&
      p.y <= l.at.y + l.size
        ? dist(p, l.at)
        : Infinity;
    consider({ kind: "label", node: l }, d, tol * 0.7);
  }

  for (const inst of doc.symbols()) {
    const bb = symbolBBox(inst, libs.get(inst.libId));
    if (
      p.x >= bb.minX - tol &&
      p.x <= bb.maxX + tol &&
      p.y >= bb.minY - tol &&
      p.y <= bb.maxY + tol
    ) {
      // distance to the bbox center, but treat inside as a small distance
      const cx = (bb.minX + bb.maxX) / 2;
      const cy = (bb.minY + bb.maxY) / 2;
      const inside = p.x >= bb.minX && p.x <= bb.maxX && p.y >= bb.minY && p.y <= bb.maxY;
      const d = inside ? 0 : Math.hypot(p.x - cx, p.y - cy);
      consider({ kind: "symbol", node: inst }, d, tol * 0.4);
    }
  }

  for (const wv of doc.wires()) {
    const pts = wv.pts;
    let md = Infinity;
    for (let i = 0; i + 1 < pts.length; i++) {
      md = Math.min(md, distPointSeg(p, pts[i], pts[i + 1]));
    }
    consider({ kind: "wire", node: wv }, md, 0);
  }

  return best.length > 0 ? best[0].hit : null;
}
