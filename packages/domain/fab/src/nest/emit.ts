/**
 * THE LAYOUT LEAVING THE DOCUMENT — one sheet, as G-code a machine cuts or as SVG a person checks.
 *
 * ## The G-code dialect is not a new one
 *
 * `packages/applets/3d-design/src/ui/ui/planarCam.ts` already emits laser G-code from 2D loops, and its
 * conventions are reproduced here exactly: `G21` millimetres, `G90` absolute, rapid to the loop start
 * at {@link NestCutParams.safeZMm}, `M3 S<power>` to arm the beam, `G1 … F<feed>` to trace, `M5` to
 * disarm, `M2` to end, and a part's HOLES cut before its outer boundary so the part is not freed from
 * the sheet before the holes are in it. Inventing a second dialect for the same machines would be two
 * things to keep in step, and the one that gets tested is never the one on the bench.
 *
 * The single deliberate difference is ORDERING. planarCam sorts every loop by area ascending, which is
 * exactly right for ONE face: the small loops in it are that face's holes. A sheet holds forty parts,
 * and sorting globally would cut every hole on the bed before any outline — the same rule, applied to
 * the wrong scope, producing a program that crosses the bed hundreds of times. So the rule is applied
 * PER PART: holes then outline, parts in placement order.
 *
 * ## OPERATIONS RUN IN ONE ORDER AND THE DOCUMENT DOES NOT GET A VOTE
 *
 * A sheet is not one operation. The same program engraves a logo, scores a fold line and cuts a
 * profile, and it must do them in that order — see `OPERATION_ORDER` in `./materials`. Cutting frees
 * the part: it can shift, tip into the honeycomb, or be moved by the air assist, so anything done to it
 * afterwards lands somewhere else. On a decorative face that is the whole part.
 *
 * So this emitter walks `OPERATION_ORDER` at the OUTER level and the parts inside it, rather than
 * walking the parts and doing each one's operations as it goes. That costs some head travel and buys
 * the only ordering that is correct. It also means an operation with no paths emits nothing at all,
 * rather than an armed beam and a `M5`.
 *
 * ## Every path carries its own beam
 *
 * Feed, power and pass count are resolved per PATH through the cascade in `./params` — stock, then
 * layer, then part, then path. So one program can hold a 900 mm/min cut, a 3000 mm/min score and an
 * engrave at a third power, and the `M3 S…` / `F…` pair is written per path rather than once at the
 * top. The old emitter read one `doc.cut` block for the whole sheet, which is why the document could
 * not express a job anybody actually runs.
 *
 * ## Why a sheet at a time
 *
 * A `NestResult` may span several sheets. A machine cuts one piece of stock; a program addressing four
 * of them is a program that is wrong three times out of four. So both emitters take a sheet index, and
 * the editor offers one export per sheet.
 */
import { docKerfMm, engraveSection, partPaths, pathLayer, type NestDoc } from "./doc";
import type { GrayImage } from "./raster";
import { OPERATION_ORDER, type LaserOperation } from "./materials";
import { placePolygon, type NestResult, type Polygon } from "./nest";
import { resolveBeam, type PathAddress, type ResolvedBeam } from "./params";

/** One path of a placed part, in sheet coordinates, with the address the cascade addresses it by. */
export interface PlacedPath {
  address: PathAddress;
  points: Polygon;
  /** The layer this path was drawn on, if any — what `resolveBeam` looks the overrides up under. */
  layer?: string;
}

/** Every path of one placed part, in sheet coordinates — holes, then the outline, then the marks. */
export interface PlacedPart {
  partId: string;
  label: string;
  outline: Polygon;
  holes: Polygon[];
  /** Geometry drawn ON the part and never cut through. Has no interior; see `NestDocPart.marks`. */
  marks: Polygon[];
  /** Every path with its address and layer, which is what the emitter walks. */
  paths: PlacedPath[];
}

/**
 * The placements on one sheet, resolved against the document's source geometry.
 *
 * The join is here rather than in the nester because `NestResult` deliberately returns a TRANSFORM per
 * placement rather than baked geometry — that is what lets a caller apply it to the original outlines
 * (and to the holes, which the nester never returns) without knowing a raster existed.
 */
export function placedOnSheet(doc: NestDoc, result: NestResult, sheet: number): PlacedPart[] {
  const byId = new Map(doc.parts.map((p) => [p.id, p]));
  const out: PlacedPart[] = [];
  for (const placement of result.placements) {
    if (placement.sheet !== sheet) continue;
    const part = byId.get(placement.partId);
    // A placement naming a part the document does not have means the result and the document have
    // drifted apart, which is the one thing this editor is built never to allow — so it says so.
    if (!part) throw new Error(`nest: placement references unknown part "${placement.partId}"`);
    // `partPaths` and `pathLayer` come from ./doc rather than being re-derived here. Listing a part's
    // paths inline is how `marks` gets forgotten the next time one is added — and a forgotten mark is
    // silently not cut, which nobody notices until the part comes off the bed without its fold line.
    const paths: PlacedPath[] = partPaths(part).map((p) => ({
      address: p.address,
      points: placePolygon(p.polygon, placement),
      layer: pathLayer(part, p.address),
    }));
    // Holes before the outline within the cut: the part must not be freed before its own holes are in
    // it. Marks last here only for the convenience of a reader — the EMITTER re-groups by operation.
    const order = (a: PlacedPath) =>
      a.address.startsWith("hole:") ? 0 : a.address === "outline" ? 1 : 2;
    paths.sort((a, b) => order(a) - order(b));
    out.push({
      partId: part.id,
      label: part.label,
      outline: paths.find((p) => p.address === "outline")!.points,
      holes: paths.filter((p) => p.address.startsWith("hole:")).map((p) => p.points),
      marks: paths.filter((p) => p.address.startsWith("mark:")).map((p) => p.points),
      paths,
    });
  }
  return out;
}

const f3 = (n: number): string => (Object.is(n, -0) ? 0 : n).toFixed(3);

/** Close a ring for emission — the document stores outlines with the closing edge implicit. */
function closed(poly: Polygon): Polygon {
  const first = poly[0];
  const last = poly[poly.length - 1];
  if (!first || !last) return poly;
  return first[0] === last[0] && first[1] === last[1] ? poly : [...poly, first];
}

/**
 * The points a path is traced through.
 *
 * A hole and an outline are CLOSED regions and their final edge is implicit, so it is added back. A
 * MARK is not: it is a score line with two ends, and joining its last point to its first would cut a
 * line back across the part that nobody drew. This is the one place that distinction reaches the
 * G-code, and getting it wrong is a visible scratch on every finished piece.
 */
function traced(path: PlacedPath): Polygon {
  return path.address.startsWith("mark:") ? path.points : closed(path.points);
}

/** The minimum points a path needs before it means anything. A closed region needs three; a score line
 *  needs two, because two points ARE a straight line. */
function longEnough(path: PlacedPath, points: Polygon): boolean {
  return points.length >= (path.address.startsWith("mark:") ? 2 : 3);
}

/**
 * G-code for one sheet. `header` is the comment line the program opens with — normally the file name,
 * so an operator holding a program can tell what it cuts.
 *
 * `images`: the decoded image of each engrave, by its `src`. Every sheet burns its engraves first, before
 * any part is scored or freed. An engrave whose image is not given is refused, never left out: a program without
 * it looks complete and burns nothing.
 */
export function sheetGcode(
  doc: NestDoc,
  result: NestResult,
  sheet: number,
  header: string,
  images: ReadonlyMap<string, GrayImage> = new Map(),
): string {
  const parts = placedOnSheet(doc, result, sheet);
  const safeZMm = doc.safeZMm;

  // Resolve every path's beam ONCE, then group by operation. Resolving inside the emission loop would
  // recompute the same material recipe for every hole on the sheet, and — worse — would make it
  // possible for two paths that resolve identically to be emitted with different numbers if the
  // cascade were ever made stateful.
  const byOperation = new Map<
    LaserOperation,
    { part: PlacedPart; path: PlacedPath; beam: ResolvedBeam }[]
  >();
  const notes = new Set<string>();
  for (const part of parts) {
    for (const path of part.paths) {
      const beam = resolveBeam(doc.stock, doc.overrides, part.partId, path.address, path.layer);
      for (const n of beam.notes) notes.add(n);
      const bucket = byOperation.get(beam.settings.operation) ?? [];
      bucket.push({ part, path, beam });
      byOperation.set(beam.settings.operation, bucket);
    }
  }

  const lines: string[] = [
    `; ${header}`,
    `; sheet ${sheet + 1} of ${result.sheets} · ${doc.sheet.widthMm} x ${doc.sheet.heightMm} mm` +
      ` · margin ${doc.sheet.marginMm} mm · kerf ${docKerfMm(doc)} mm`,
    `; ${doc.stock.thicknessMm} mm ${doc.stock.materialId} · ${doc.stock.machine.powerW} W`,
    ...[...notes].map((n) => `; note: ${n}`),
    "G21",
    "G90",
    `G0 Z${f3(safeZMm)}`,
  ];

  for (const e of doc.engraves ?? []) {
    const image = images.get(e.src);
    if (!image) throw new Error(`nest: engrave ${e.id} needs its image ${e.src}, which was not read`);
    // A raster is 10^5–10^6 lines: pushed one by one, since a spread of that many arguments overflows the stack.
    lines.push(`; -- engrave ${e.id} --`);
    for (const line of engraveSection(doc, e, image)) lines.push(line);
    lines.push(`G0 Z${f3(safeZMm)}`);
  }

  // OPERATION_ORDER at the outer level. See the header: cutting frees the part, so everything done to
  // it must already be done.
  for (const operation of OPERATION_ORDER) {
    const group = byOperation.get(operation);
    if (!group || group.length === 0) continue;
    lines.push(`; ── ${operation} ──`);
    let lastPartId: string | null = null;
    for (const { part, path, beam } of group) {
      const points = traced(path);
      if (!longEnough(path, points)) continue;
      const start = points[0];
      if (!start) continue;
      if (part.partId !== lastPartId) {
        lines.push(`; part ${part.partId}`);
        lastPartId = part.partId;
      }
      const S = Math.round(beam.settings.powerPct);
      const n = Math.max(1, Math.round(beam.settings.passes));
      const feed = beam.settings.feedMmMin;
      lines.push(`G0 X${f3(start[0])} Y${f3(start[1])}`, "G0 Z0", `M3 S${S}`);
      for (let pass = 0; pass < n; pass++) {
        for (let i = 1; i < points.length; i++) {
          lines.push(`G1 X${f3(points[i]![0])} Y${f3(points[i]![1])} F${f3(feed)}`);
        }
        // A multi-pass MARK has to get back to its start before the next pass, and with the beam on it
        // would burn a second line down the middle of the part. A closed ring ends where it began, so
        // this is only ever needed for an open path.
        if (pass + 1 < n && path.address.startsWith("mark:")) {
          lines.push("M5", `G0 X${f3(start[0])} Y${f3(start[1])}`, `M3 S${S}`);
        }
      }
      lines.push("M5", `G0 Z${f3(safeZMm)}`);
    }
  }
  lines.push("M2");
  return `${lines.join("\n")}\n`;
}

/**
 * SVG for one sheet, at 1 user unit = 1 mm with the physical size declared — so it round-trips back
 * through this package's own importer at exactly the size it left, and prints to scale.
 *
 * The Y flip is applied here for the same reason `./svg` applies it on the way in: the sheet's origin
 * is its lower-left corner and SVG's is its upper-left.
 */
export function sheetSvg(doc: NestDoc, result: NestResult, sheet: number): string {
  const { widthMm: w, heightMm: h, marginMm: m } = doc.sheet;
  const y = (v: number) => h - v;
  // `<polygon>`, never `<polyline>`: a polygon is closed BY DEFINITION, and a laser driver reads an
  // open contour as an open cut — the part stays attached to the sheet. It is also what makes this
  // file re-importable by `./svg`, which refuses to close an open path on anyone's behalf.
  const ring = (poly: Polygon) => poly.map(([px, py]) => `${f3(px)},${f3(y(py))}`).join(" ");
  const body = placedOnSheet(doc, result, sheet).flatMap((part) => [
    `  <g data-part="${part.partId.replace(/"/g, "&quot;")}">`,
    `    <polygon points="${ring(part.outline)}" />`,
    ...part.holes.map((hole) => `    <polygon points="${ring(hole)}" />`),
    "  </g>",
  ]);
  return `${[
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}">`,
    // Cut lines are hairlines with no fill: that is what every laser driver reads as "cut this", and a
    // filled shape is what they read as "engrave this". The distinction is the whole file.
    `  <g fill="none" stroke="#000000" stroke-width="0.1">`,
    m > 0
      ? `    <rect x="${f3(m)}" y="${f3(m)}" width="${f3(w - 2 * m)}" height="${f3(h - 2 * m)}" stroke-dasharray="2 2" />`
      : "",
    ...body,
    "  </g>",
    "</svg>",
  ]
    .filter((line) => line !== "")
    .join("\n")}\n`;
}

/**
 * The length of beam-on travel on one sheet, in millimetres — every path, every pass.
 *
 * Each path's pass count comes from ITS OWN resolved beam, which is why this cannot be a single length
 * times a single pass count any more: a score at one pass and a cut at three contribute differently,
 * and a sheet whose fold lines were counted at the cut's pass count would report a time nobody waits.
 */
export function cutLengthMm(doc: NestDoc, result: NestResult, sheet: number): number {
  let total = 0;
  for (const part of placedOnSheet(doc, result, sheet)) {
    for (const path of part.paths) {
      const pts = traced(path);
      if (!longEnough(path, pts)) continue;
      const beam = resolveBeam(doc.stock, doc.overrides, part.partId, path.address, path.layer);
      let length = 0;
      for (let i = 1; i < pts.length; i++) {
        length += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
      }
      total += length * Math.max(1, Math.round(beam.settings.passes));
    }
  }
  return total;
}

/**
 * Beam-on length broken out per operation — what a UI shows when it wants to say "4 m of cutting and
 * 40 cm of scoring" rather than one number that hides which is which.
 */
export function lengthByOperation(
  doc: NestDoc,
  result: NestResult,
  sheet: number,
): Record<LaserOperation, number> {
  const out: Record<LaserOperation, number> = { engrave: 0, score: 0, cut: 0 };
  for (const part of placedOnSheet(doc, result, sheet)) {
    for (const path of part.paths) {
      const pts = traced(path);
      if (!longEnough(path, pts)) continue;
      const beam = resolveBeam(doc.stock, doc.overrides, part.partId, path.address, path.layer);
      let length = 0;
      for (let i = 1; i < pts.length; i++) {
        length += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
      }
      out[beam.settings.operation] += length * Math.max(1, Math.round(beam.settings.passes));
    }
  }
  return out;
}
