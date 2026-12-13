/**
 * AN ENGINEERING DRAWING OF A 3D DOCUMENT: a sheet of standard views projected from its bodies, its dimensions and a
 * title block.
 *
 * A sheet is a declaration (`<sheet>` in a `.3d.tsx`, `ThreeDDocument.drawings`). It holds no geometry and no
 * number of the model. Each time it is drawn, the views are projected from the rebuild, the dimensions are measured
 * on it and the title block is read from the document's own data. So a drawing follows its model by construction.
 *
 * What is drawn (`./drawing-render.ts`):
 *   views        front, top, right, left, bottom, back and iso, Z up as in the viewport: the front view stands on the
 *                −Y side, the top view looks down from +Z with +Y up. Visible edges are solid, hidden edges dashed. A section view cuts the
 *                bodies with a plane and hatches the cut face; a detail view enlarges a circle of another view.
 *   dimensions   the document's `annotations` (linear, radial and angular dimensions, notes) that lie on the shown
 *                bodies, in each view they lie in, measured on the rebuilt geometry; the overall size of each view.
 *   holes        a hole table: each hole tagged in the view that looks along it (a section along its axis too),
 *                located from the view's lower left corner, and called out from the hole feature that made it; a hole
 *                no view looks along named in `warnings`; edge breaks (chamfers up to 1 mm) as a general note.
 *   parts list   with `partsList`: a row per kind of body shown, and a balloon on each in a view.
 *   frame        a border with zones (ISO 5457): columns numbered from the left, rows lettered from the top.
 *   title block  the document's name, the body's engineering data (part number, material, finish, mass), the scale,
 *                the sheet and the projection method, and what the sheet's `title` says (drawn by, date, revision).
 *
 * A drawing made here is not checked by anyone: the title block says who drew and who checked it only when the sheet
 * says so, and "checked by" stays empty otherwise.
 */
import type { Id } from "./ids";
import type { Vec3 } from "./kernel/geom";

/**
 * A view: a standard view, named by the side of the model the viewer stands on; a section, cut by a plane; or a
 * detail, an enlarged part of another view.
 */
export type DrawingViewName = "front" | "top" | "right" | "left" | "bottom" | "back" | "iso" | "section" | "detail";

/**
 * A section's cutting plane. The viewer stands on the +normal side; the material on that side is removed. The view
 * shows the cut face, hatched, and the material behind it. Up is +Z; when the normal is within 25° of ±Z, up is as in
 * the top view (for +Z) or the bottom view (for −Z).
 */
export interface DrawingSection {
  /** A point of the cutting plane. @unit mm */
  point: Vec3;
  /** The plane's normal, towards the viewer. */
  normal: Vec3;
  /** The letter of the section (`SECTION A-A`). Absent: the next letter that no other section or detail of the sheet has. */
  label?: string;
}

/** A detail: everything a view of the sheet draws within a circle, enlarged. */
export interface DrawingDetail {
  /** The id of the view it enlarges: a view of the same sheet that is not a detail. */
  of: Id;
  /** The centre of the circle: a point of the model, projected into that view. @unit mm */
  center: Vec3;
  /** The circle's radius, in model millimetres. @unit mm @exclusiveMinimum 0 */
  radius: number;
  /** The letter of the detail (`DETAIL B (2:1)`). Absent: the next letter that no other section or detail of the sheet has. */
  label?: string;
}

/** One view on a sheet. */
export interface DrawingViewSpec {
  id: Id;
  /** The side of the model the viewer stands on, or `section`, or `detail`. */
  view: DrawingViewName;
  /**
   * The centre of the view on the sheet, from the sheet's lower left. Absent: a standard view is placed by the
   * projection method; an iso, section or detail view goes in a column right of them. @unit mm
   */
  at?: [number, number];
  /** The view's own scale. Absent: the sheet's; a detail's is twice the scale of the view it enlarges. @exclusiveMinimum 0 */
  scale?: number;
  /** Draw the edges behind the model's faces, dashed. Absent: the sheet's `hiddenLines`; for a section, off. */
  hiddenLines?: boolean;
  /** Show dimensions in this view. Absent: shown. */
  dimensions?: boolean;
  /** The cutting plane: required on a section view, not read on another. */
  section?: DrawingSection;
  /** The circle it enlarges: required on a detail view, not read on another. */
  detail?: DrawingDetail;
}

/** What the title block says that the document does not: who drew it, when, and its number. */
export interface DrawingTitle {
  /** The drawing's title. Absent: the document's name. */
  title?: string;
  /** The drawing's number. Absent: the part number. */
  drawingNumber?: string;
  revision?: string;
  drawnBy?: string;
  checkedBy?: string;
  /** The day it was drawn, YYYY-MM-DD. */
  date?: string;
  company?: string;
  /** The general tolerance note ("ISO 2768-mK"). */
  tolerance?: string;
  /**
   * The standard the geometric tolerances are read by ("ISO 1101:2017", "ASME Y14.5-2018"). A sheet that draws a
   * feature control frame and names none warns: a frame means different things under each.
   */
  standard?: string;
}

/** An engineering drawing sheet of the document: views, dimensions and a title block. `<sheet>` in code. */
export interface DrawingSheet {
  id: Id;
  /** The sheet's name in the list of drawings. */
  name?: string;
  /** The paper, landscape: ISO 216 (A4 … A0) or ANSI/ASME Y14.1 (ANSI A, 11 × 8.5 in, … ANSI E, 44 × 34 in). @default "A3" */
  size: "A4" | "A3" | "A2" | "A1" | "A0" | "ANSI A" | "ANSI B" | "ANSI C" | "ANSI D" | "ANSI E";
  /** Sheet millimetres per model millimetre: 1 is 1:1, 0.5 is 1:2, 2 is 2:1. @exclusiveMinimum 0 @default 1 */
  scale: number;
  /**
   * Where the views sit around the front view (ISO 128-3): first-angle puts the top view below it and the right view
   * on its left; third-angle puts the top view above it and the right view on its right.
   * @default "first-angle"
   */
  projection: "first-angle" | "third-angle";
  /** The views. @minItems 1 */
  views: DrawingViewSpec[];
  /**
   * Draw only these bodies, named as a check names them (a body's id, name or part number; `*` matches any text), or by
   * the id of a feature that made one. The sheet then draws only the annotations that lie on them. Absent: every body.
   */
  bodies?: string[];
  /** Draw the edges behind the model's faces, dashed. @default true */
  hiddenLines: boolean;
  /**
   * A hole table: each hole tagged in the view that looks along it, located from that view's lower left corner, and
   * called out from its hole feature (count, diameter, tolerance, depth or THRU, head, FAR SIDE, standard size).
   * @default true
   */
  holeCallouts: boolean;
  /** The overall width and height of each view. @default true */
  overallDimensions: boolean;
  /**
   * A parts list (ISO 7573) on the title block: one row per kind of body shown (item, part number, name, material,
   * quantity), and a balloon with the item's number on a leader to each kind, in the sheet's iso view, else its
   * first view.
   */
  partsList?: boolean;
  /** What the title block says that the document does not. */
  title?: DrawingTitle;
}

/**
 * What is wrong with a sheet's section and detail views, one sentence each. The SDKs refuse a `<sheet>` with these
 * same sentences (sdk/typescript, sdk/python, sdk/rust: `sheetViewProblems`); the renderer leaves such a view out
 * and warns.
 */
export function sheetViewProblems(views: readonly DrawingViewSpec[]): string[] {
  const out: string[] = [];
  for (const v of views) {
    if (v.view === "section" && !v.section) out.push(`view ${v.id} is a section view with no section: give its cutting plane (point and normal)`);
    if (v.view !== "detail") continue;
    if (!v.detail) {
      out.push(`view ${v.id} is a detail view with no detail: give the view it enlarges, its centre and its radius`);
      continue;
    }
    const of = views.find((w) => w.id === v.detail!.of);
    if (!of) out.push(`view ${v.id} is a detail of ${v.detail.of}, which is no view of this sheet`);
    else if (of.view === "detail") out.push(`view ${v.id} is a detail of ${v.detail.of}, which is a detail itself`);
  }
  return out;
}
