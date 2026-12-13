/**
 * THE G-CODE READER — one parser for every surface that draws or measures a toolpath.
 *
 * This is the parser that used to live inside `deployments/platform/cloudflare/web-app-worker/src/components/GcodeViewer.tsx`. It moved here
 * unchanged in behaviour and grew two accumulators, and the move is the point: a slicing workspace has
 * to MEASURE a program (how long, how much filament) and `deployments/platform/cloudflare/web-app-worker` is not importable by a package, by
 * the api worker, or by an eval Lambda. Leaving it there and writing a second parser beside it is the
 * exact failure `make check-app-layout` exists to prevent — two readers of the same bytes that agree
 * until the day they do not. `GcodeViewer` imports it back from here.
 *
 * It parses the modal motion model — G0 rapid / G1 feed / G2-G3 arcs, G90/G91 absolute-vs-relative XYZ,
 * M82/M83 absolute-vs-relative E, G92 set-position, G17/G18/G19 planes — into two polyline sets grouped
 * by layer: EXTRUDE (deposited material, or the cutting feed on a machine with no extruder) and TRAVEL
 * (rapids).
 *
 * ## The two accumulators, and what each one is honest about
 *
 * **`filamentMm`** is the NET E-axis total: every E delta, positive and negative, across G92 resets. Net
 * rather than "sum of the positive deltas", because a retraction pulls filament back out of the melt
 * zone and the un-retract pushes the SAME millimetre in again — counting both would inflate a
 * retraction-heavy print by the number of travels it makes. It is filament LENGTH, in mm, which is only
 * a length because a normal slicer emits distance-mode E; see {@link ParsedGcode.volumetricE} for the
 * one configuration where it is not, which is detected and reported rather than silently mis-read as
 * millimetres.
 *
 * **`motionSeconds`** integrates distance ÷ commanded feed rate over every move, using the modal F word
 * (mm/min). This is a LOWER BOUND on the real print time and the code will not pretend otherwise: no
 * machine reaches its commanded feed instantly, so acceleration, jerk limits and the planner's
 * look-ahead all add time, and a short segment may never reach F at all. What it is exactly is "how
 * long this program takes if every move runs at the speed it asked for" — a number derived from the
 * file, which is the only kind this module is allowed to produce.
 *
 * A move issued before any F word has been seen has NO commanded speed, so it contributes distance to
 * {@link ParsedGcode.untimedMoveMm} and nothing to `motionSeconds`. That is the difference between an
 * estimate that is low by a known amount and one that is silently wrong, and `estimate.ts` refuses to
 * show a time when it is non-zero.
 */

/** The active arc plane. G17 is the default on every controller; the other two are real on mills. */
export type ArcPlane = "XY" | "ZX" | "YZ";

export interface ParsedGcode {
  extrude: Float32Array;
  travel: Float32Array;
  /** Cumulative extrude vertex count at the end of each layer (index = layer). */
  extrudeLayerEnd: number[];
  travelLayerEnd: number[];
  layerCount: number;
  min: [number, number, number];
  max: [number, number, number];
  /** Total non-travel distance (a rough print/cut length, mm). */
  extrudeLen: number;
  /** NET E-axis travel, mm — filament consumed. See the header for why net and not positive-only. */
  filamentMm: number;
  /** Σ distance ÷ commanded feed, seconds. A lower bound; acceleration is not modelled. */
  motionSeconds: number;
  /** Distance commanded before any F word, mm. Non-zero ⇒ `motionSeconds` is incomplete. */
  untimedMoveMm: number;
  /**
   * The program selected VOLUMETRIC extrusion (`M200 D<x>`), so its E axis is mm³ of filament and not
   * mm of it. Reported rather than converted: the conversion needs the filament diameter the machine
   * was configured with, which is a fact about the machine and not about this file.
   */
  volumetricE: boolean;
  truncated: boolean;
}

const MAX_VERTS = 3_000_000; // ~1.5M segments — guard against pathological files locking the tab.

/** Maximum chord sag when flattening an arc, mm. Well under a kerf, so the picture cannot disagree with
 *  the cut in any way a person could see. */
const ARC_TOLERANCE_MM = 0.05;
/** Hard cap per arc. A huge radius at a tight tolerance would otherwise emit thousands of segments for
 *  one command, and beyond a few hundred nobody can tell. */
const ARC_MAX_SEGMENTS = 256;

type P3 = [number, number, number];

/**
 * Flatten one G2/G3 arc into a polyline.
 *
 * Supports both spellings a controller accepts: the CENTRE-OFFSET form (`I`/`J`/`K`, incremental from
 * the start point — the near-universal default, `G91.1`) and the RADIUS form (`R`, where a negative
 * radius selects the major arc, which is the whole reason the sign exists). Honours the active plane so
 * a `G18`/`G19` arc is swept where the machine will actually sweep it.
 *
 * Degenerate inputs return the chord rather than throwing: a viewer that refused to draw a malformed
 * program would show nothing at all, and the chord is at least the endpoints the machine will reach.
 */
function arcPoints(
  from: P3,
  to: P3,
  words: { i?: number; j?: number; k?: number; r?: number },
  plane: ArcPlane,
  clockwise: boolean,
): P3[] {
  // Map the active plane onto (u, v) + the axis the helix advances along.
  const axes =
    plane === "XY"
      ? ([0, 1, 2] as const)
      : plane === "ZX"
        ? ([2, 0, 1] as const)
        : ([1, 2, 0] as const);
  const [ua, va, wa] = axes;
  const u0 = from[ua];
  const v0 = from[va];
  const u1 = to[ua];
  const v1 = to[va];

  const offsetU = plane === "XY" ? words.i : plane === "ZX" ? words.k : words.j;
  const offsetV = plane === "XY" ? words.j : plane === "ZX" ? words.i : words.k;

  let cu: number;
  let cv: number;
  if (offsetU !== undefined || offsetV !== undefined) {
    cu = u0 + (offsetU ?? 0);
    cv = v0 + (offsetV ?? 0);
  } else if (words.r !== undefined && words.r !== 0) {
    // Radius form: the centre is on the perpendicular bisector of the chord. Sign of R picks which of
    // the two candidate centres, i.e. minor vs major arc.
    const du = u1 - u0;
    const dv = v1 - v0;
    const chord = Math.hypot(du, dv);
    const r = Math.abs(words.r);
    if (chord === 0 || chord > 2 * r + 1e-9) return [from, to];
    const h = Math.sqrt(Math.max(0, r * r - (chord / 2) * (chord / 2)));
    // Perpendicular direction. Which of the two candidate centres to take depends on BOTH the sweep
    // direction and the major/minor pick, and the sign of R is what carries the second — that is the
    // whole reason a negative radius is legal G-code. Parenthesised because `a === b > 0` is a
    // precedence trap that reads as a three-way comparison and is not one.
    const sign = clockwise === words.r > 0 ? -1 : 1;
    cu = (u0 + u1) / 2 + (sign * h * -dv) / chord;
    cv = (v0 + v1) / 2 + (sign * h * du) / chord;
  } else {
    return [from, to];
  }

  const radius = Math.hypot(u0 - cu, v0 - cv);
  if (!Number.isFinite(radius) || radius < 1e-9) return [from, to];

  const a0 = Math.atan2(v0 - cv, u0 - cu);
  const a1 = Math.atan2(v1 - cv, u1 - cu);
  let sweep = a1 - a0;
  const TAU = Math.PI * 2;
  if (clockwise) {
    while (sweep >= 0) sweep -= TAU;
    while (sweep < -TAU) sweep += TAU;
  } else {
    while (sweep <= 0) sweep += TAU;
    while (sweep > TAU) sweep -= TAU;
  }
  // A start and end at the same angle is a FULL circle, not a zero-length move — a real and common
  // command (a bore, a circular pocket). Treating it as zero would silently drop the feature.
  if (Math.abs(Math.abs(sweep) - TAU) < 1e-9 || Math.abs(sweep) < 1e-12) {
    sweep = clockwise ? -TAU : TAU;
  }

  // Segments from the sag bound: for a chord subtending angle t, sag = r(1 - cos(t/2)).
  const maxAngle = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - ARC_TOLERANCE_MM / radius)));
  const n = Math.max(
    2,
    Math.min(
      ARC_MAX_SEGMENTS,
      Math.ceil(Math.abs(sweep) / (maxAngle > 1e-6 ? maxAngle : Math.PI / 8)),
    ),
  );

  const out: P3[] = [from];
  for (let s = 1; s <= n; s++) {
    const t = s / n;
    const a = a0 + sweep * t;
    const p: P3 = [0, 0, 0];
    p[ua] = cu + radius * Math.cos(a);
    p[va] = cv + radius * Math.sin(a);
    // Helical interpolation along the third axis: a mill ramping down while it circles is a plunge, and
    // flattening it to a flat circle would hide the depth entirely.
    p[wa] = from[wa] + (to[wa] - from[wa]) * t;
    out.push(p);
  }
  // Land exactly on the commanded endpoint. Accumulated trigonometry would otherwise leave a sub-micron
  // gap at every arc, and a closed profile that does not close reads as a defect in the PART.
  out[out.length - 1] = to;
  return out;
}

/** Parse G-code text into layered extrude/travel polylines plus the two totals. Pure; tolerant of
 *  unknown commands. */
export function parseGcode(text: string): ParsedGcode {
  let x = 0,
    y = 0,
    z = 0,
    e = 0;
  let relXYZ = false;
  let relE = false;
  // The plane an arc is swept in. G17 (XY) is the default on every controller and covers ~all real
  // programs; G18/G19 exist and a mill program that uses them would otherwise draw its arcs in the
  // wrong plane, which is worse than drawing them as chords.
  let plane: ArcPlane = "XY";
  let curLayer = 0;
  let lastZ = -Infinity;
  let extrudeLen = 0;
  let filamentMm = 0;
  let motionSeconds = 0;
  let untimedMoveMm = 0;
  let volumetricE = false;
  // The MODAL feed rate, mm/min. `null` until an F word has been seen — which is a different state from
  // zero and is what `untimedMoveMm` counts.
  let feedMmMin: number | null = null;
  let truncated = false;

  const extrude: number[] = [];
  const travel: number[] = [];
  const extrudeLayerEnd: number[] = [];
  const travelLayerEnd: number[] = [];
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

  const setLayer = (l: number) => {
    if (l <= curLayer) return;
    for (let k = curLayer; k < l; k++) {
      extrudeLayerEnd[k] = extrude.length / 3;
      travelLayerEnd[k] = travel.length / 3;
    }
    curLayer = l;
  };
  const grow = (px: number, py: number, pz: number) => {
    if (px < min[0]) min[0] = px;
    if (px > max[0]) max[0] = px;
    if (py < min[1]) min[1] = py;
    if (py > max[1]) max[1] = py;
    if (pz < min[2]) min[2] = pz;
    if (pz > max[2]) max[2] = pz;
  };

  const lines = text.split("\n");
  for (let li = 0; li < lines.length; li++) {
    let line = lines[li]!;
    // Explicit slicer layer markers (Cura `;LAYER:n`, PrusaSlicer `;LAYER_CHANGE`) win over Z-inference.
    const semi = line.indexOf(";");
    if (semi >= 0) {
      const comment = line.slice(semi + 1);
      const m = /LAYER:\s*(\d+)/i.exec(comment);
      if (m) setLayer(parseInt(m[1]!, 10));
      line = line.slice(0, semi);
    }
    line = line.trim();
    if (!line) continue;

    const parts = line.split(/\s+/);
    const cmd = parts[0]!.toUpperCase();

    if (cmd === "G17") {
      plane = "XY";
      continue;
    }
    if (cmd === "G18") {
      plane = "ZX";
      continue;
    }
    if (cmd === "G19") {
      plane = "YZ";
      continue;
    }
    if (cmd === "G90") {
      relXYZ = false;
      continue;
    }
    if (cmd === "G91") {
      relXYZ = true;
      continue;
    }
    if (cmd === "M82") {
      relE = false;
      continue;
    }
    if (cmd === "M83") {
      relE = true;
      continue;
    }
    if (cmd === "M200") {
      // Volumetric extrusion. `M200 D0` turns it back OFF (a zero diameter is the documented disable),
      // so the flag tracks the last statement rather than latching on the first.
      for (let i = 1; i < parts.length; i++) {
        const a = parts[i]!.toUpperCase();
        if (a[0] !== "D") continue;
        const v = parseFloat(a.slice(1));
        if (Number.isFinite(v)) volumetricE = v > 0;
      }
      continue;
    }
    if (cmd === "G92") {
      // Set-position (commonly `G92 E0` to reset the extruder origin) — no motion emitted, and no
      // filament consumed: the axis is being renumbered, not moved.
      for (let i = 1; i < parts.length; i++) {
        const a = parts[i]!.toUpperCase();
        const v = parseFloat(a.slice(1));
        if (Number.isNaN(v)) continue;
        if (a[0] === "X") x = v;
        else if (a[0] === "Y") y = v;
        else if (a[0] === "Z") z = v;
        else if (a[0] === "E") e = v;
      }
      continue;
    }

    // A bare `F<rate>` line sets the modal feed with no motion — legal, and emitted by real slicers.
    if (cmd[0] === "F") {
      const v = parseFloat(cmd.slice(1));
      if (Number.isFinite(v) && v > 0) feedMmMin = v;
      continue;
    }

    if (
      cmd !== "G0" &&
      cmd !== "G1" &&
      cmd !== "G00" &&
      cmd !== "G01" &&
      cmd !== "G2" &&
      cmd !== "G3"
    )
      continue;

    const from: [number, number, number] = [x, y, z];
    let nx = x,
      ny = y,
      nz = z;
    let ne = e;
    let sawE = false;
    let arcI: number | undefined;
    let arcJ: number | undefined;
    let arcK: number | undefined;
    let arcR: number | undefined;
    for (let i = 1; i < parts.length; i++) {
      const a = parts[i]!.toUpperCase();
      const axis = a[0];
      const v = parseFloat(a.slice(1));
      if (Number.isNaN(v)) continue;
      if (axis === "X") nx = relXYZ ? x + v : v;
      else if (axis === "Y") ny = relXYZ ? y + v : v;
      else if (axis === "Z") nz = relXYZ ? z + v : v;
      else if (axis === "E") {
        ne = relE ? e + v : v;
        sawE = true;
      } else if (axis === "F") {
        if (v > 0) feedMmMin = v;
      } else if (axis === "I") arcI = v;
      else if (axis === "J") arcJ = v;
      else if (axis === "K") arcK = v;
      else if (axis === "R") arcR = v;
    }

    // A raised Z with no explicit slicer marker → infer a new layer (printing convention).
    if (nz > lastZ + 1e-4 && Number.isFinite(lastZ)) setLayer(curLayer + 1);
    if (Number.isFinite(nz)) lastZ = Math.max(lastZ, nz);

    const to: [number, number, number] = [nx, ny, nz];
    // Classify by COMMAND, not the E axis: G0 = rapid/travel (dim), G1/G2/G3 = the WORKING move —
    // deposited filament (FDM) or the cut (CNC/laser/plasma, which carry no E). Keeps cut/mill toolpaths
    // prominent instead of mis-read as travel.
    const isWork = cmd !== "G0" && cmd !== "G00";
    const target = isWork ? extrude : travel;

    // ARCS ARE INTERPOLATED, not chorded. A CNC or laser program is mostly G2/G3, and a straight line
    // drawn across a half-turn is not a slightly-wrong picture — it is a picture of a different part,
    // and the viewer is the only place anyone looks before committing material. Cost is bounded by
    // ARC_MAX_SEGMENTS; sag is bounded by ARC_TOLERANCE_MM.
    const points =
      (cmd === "G2" || cmd === "G3") &&
      (arcI !== undefined || arcJ !== undefined || arcK !== undefined || arcR !== undefined)
        ? arcPoints(from, to, { i: arcI, j: arcJ, k: arcK, r: arcR }, plane, cmd === "G2")
        : [from, to];

    // Distance is measured on the flattened polyline (so an arc's time is its arc length, not its
    // chord's) and is accumulated whether or not the geometry fits in the vertex budget — a truncated
    // PICTURE must not silently truncate the ESTIMATE too.
    let moveMm = 0;
    for (let p = 0; p + 1 < points.length; p++) {
      const a = points[p]!;
      const b = points[p + 1]!;
      moveMm += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    }
    if (isWork) extrudeLen += moveMm;
    if (feedMmMin !== null) motionSeconds += (moveMm / feedMmMin) * 60;
    else untimedMoveMm += moveMm;

    // Filament: the NET delta, so a retract/un-retract pair costs nothing. `sawE` matters because a
    // move with no E word does not reset the axis — it simply does not touch it.
    if (sawE) {
      filamentMm += ne - e;
      e = ne;
    }

    if (target.length + (points.length - 1) * 6 <= MAX_VERTS * 3) {
      for (let p = 0; p + 1 < points.length; p++) {
        const a = points[p]!;
        const b = points[p + 1]!;
        target.push(a[0], a[1], a[2], b[0], b[1], b[2]);
        grow(a[0], a[1], a[2]);
        grow(b[0], b[1], b[2]);
      }
    } else {
      truncated = true;
    }
    x = nx;
    y = ny;
    z = nz;
  }

  // Close the final layer.
  extrudeLayerEnd[curLayer] = extrude.length / 3;
  travelLayerEnd[curLayer] = travel.length / 3;
  const layerCount = curLayer + 1;
  // Backfill any gaps (layers with no geometry) so the scrubber index is always valid.
  for (let k = 0; k < layerCount; k++) {
    if (extrudeLayerEnd[k] === undefined) extrudeLayerEnd[k] = k > 0 ? extrudeLayerEnd[k - 1]! : 0;
    if (travelLayerEnd[k] === undefined) travelLayerEnd[k] = k > 0 ? travelLayerEnd[k - 1]! : 0;
  }

  if (!Number.isFinite(min[0])) {
    min[0] = min[1] = min[2] = 0;
    max[0] = max[1] = max[2] = 0;
  }
  return {
    extrude: new Float32Array(extrude),
    travel: new Float32Array(travel),
    extrudeLayerEnd,
    travelLayerEnd,
    layerCount,
    min,
    max,
    extrudeLen,
    filamentMm,
    motionSeconds,
    untimedMoveMm,
    volumetricE,
    truncated,
  };
}
