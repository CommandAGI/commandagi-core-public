/**
 * SVG PATH DATA -> `Path`, the inverse of `pathData()` in the SVG backend.
 *
 * The substrate could EMIT `d` and not read it, so two apps each grew a parser: `@commandagi/app-draw`'s
 * `ui/loader.ts` (SVG import) and `@commandagi/app-lasers`'s `svg.ts` (cut-path import). Neither could
 * borrow the other's, and neither round-tripped against the emitter — which is the actual test that a
 * parser and a serializer belong to the same format.
 *
 * Everything becomes a LINE or a CUBIC, because that is all a `Path` holds:
 *
 *   - `H`/`V` are lines with one coordinate carried over.
 *   - `Q`/`T` become cubics by EXACT degree elevation (`C1 = P0 + 2/3(Q-P0)`, `C2 = P2 + 2/3(Q-P2)`),
 *     never by sampling — the same identity `text/truetype.ts` uses to raise TrueType quadratics.
 *   - `S`/`T` reflect the previous control point through the current point, and reflect only when the
 *     PREVIOUS command was of the matching family; otherwise the spec says the handle coincides with
 *     the current point, and getting that wrong bends the curve smoothly in the wrong direction.
 *   - `A` is converted by the endpoint-to-centre parameterisation in SVG 1.1 Appendix F.6.5, then split
 *     into at most four 90-degree cubic arcs with the standard `k = 4/3 tan(theta/4)` handle length.
 *     An arc is the one primitive here that a cubic cannot represent exactly; the error of that
 *     approximation is under 3e-4 of the radius per quarter, which is below a device pixel for any
 *     radius under about 3000px.
 *
 * A `Z` closes the subpath and moves the current point back to its start, which matters for the
 * command that follows: a path whose `Z` is followed by `l` draws relative to the START, not to the
 * last point drawn. Getting that wrong is silent and it is the classic SVG-import bug.
 */

import type { Path, SubPath, Vec2 } from "./geometry.js";

/** What a parse could not do. Empty is the success case; nothing is ever guessed. */
export interface PathParseIssue {
  /** A stable code, not prose: `unknown-command`, `truncated-command`, `bad-number`. */
  code: string;
  detail: string;
  /** Index into `d` where the trouble starts. */
  at: number;
}

export interface ParsedPath {
  path: Path;
  issues: PathParseIssue[];
}

const ARG_COUNT: Record<string, number> = {
  M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0,
};

/**
 * A cursor over path data, because ARC FLAGS ARE NOT NUMBERS.
 *
 * SVG's grammar defines `large-arc-flag` and `sweep-flag` as a single `0` or `1` character, with no
 * requirement of a separator before what follows. So `a20 20 0 1140 0` is radii 20,20, rotation 0,
 * flags 1 and 1, then x=40 — and a tokenizer that scans maximal numbers reads `1140` as one number and
 * silently produces a completely different shape. Real exporters emit the packed form; this is the
 * single most common reason a hand-rolled path parser is wrong.
 *
 * A pre-tokenized array cannot express that, since whether a run of digits is one number or two flags
 * plus a number depends on WHICH ARGUMENT of WHICH COMMAND it is. Hence a cursor the command loop can
 * ask for a number or for a flag.
 */
class Cursor {
  at = 0;
  constructor(readonly d: string) {}

  skipSeparators(): void {
    while (this.at < this.d.length && /[\s,]/.test(this.d[this.at]!)) this.at++;
  }

  /** The next command letter, or null if the next thing is not one. Does not consume on null. */
  command(): string | null {
    this.skipSeparators();
    const c = this.d[this.at];
    if (c && /[A-Za-z]/.test(c)) {
      this.at++;
      return c;
    }
    return null;
  }

  atNumber(): boolean {
    this.skipSeparators();
    const c = this.d[this.at];
    return !!c && /[0-9+.-]/.test(c);
  }

  /** A number, or null when what follows is not one. */
  number(): number | null {
    this.skipSeparators();
    const start = this.at;
    const d = this.d;
    if (d[this.at] === "+" || d[this.at] === "-") this.at++;
    while (this.at < d.length && /[0-9]/.test(d[this.at]!)) this.at++;
    if (d[this.at] === ".") {
      this.at++;
      while (this.at < d.length && /[0-9]/.test(d[this.at]!)) this.at++;
    }
    if (d[this.at] === "e" || d[this.at] === "E") {
      const save = this.at;
      this.at++;
      if (d[this.at] === "+" || d[this.at] === "-") this.at++;
      if (this.at < d.length && /[0-9]/.test(d[this.at]!)) {
        while (this.at < d.length && /[0-9]/.test(d[this.at]!)) this.at++;
      } else this.at = save;
    }
    if (this.at === start) return null;
    const v = Number(d.slice(start, this.at));
    return Number.isFinite(v) ? v : null;
  }

  /** ONE character, `0` or `1`. The reason this class exists. */
  flag(): number | null {
    this.skipSeparators();
    const c = this.d[this.at];
    if (c === "0" || c === "1") {
      this.at++;
      return c === "1" ? 1 : 0;
    }
    return null;
  }
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** `Q` -> `C` by exact degree elevation. Not an approximation: the two curves are the same curve. */
function quadToCubic(p0: Vec2, q: Vec2, p2: Vec2): { c1: Vec2; c2: Vec2; to: Vec2 } {
  return {
    c1: { x: lerp(p0.x, q.x, 2 / 3), y: lerp(p0.y, q.y, 2 / 3) },
    c2: { x: lerp(p2.x, q.x, 2 / 3), y: lerp(p2.y, q.y, 2 / 3) },
    to: p2,
  };
}

/**
 * SVG 1.1 F.6.5 — endpoint parameterisation to centre, then up to four cubic quarter-arcs.
 *
 * Out-of-range radii are CORRECTED exactly as F.6.6 requires (negative radii take their absolute
 * value; radii too small to span the chord are scaled up) rather than rejected, because that is the
 * behaviour every renderer the file was authored against implements.
 */
function arcToCubics(
  p0: Vec2,
  rxIn: number,
  ryIn: number,
  xAxisDeg: number,
  largeArc: boolean,
  sweep: boolean,
  p1: Vec2,
): { c1: Vec2; c2: Vec2; to: Vec2 }[] {
  // F.6.2: a degenerate radius makes the arc a straight line, by the spec, not by a fallback.
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx === 0 || ry === 0) return [{ c1: p0, c2: p1, to: p1 }];

  const phi = (xAxisDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  const dx2 = (p0.x - p1.x) / 2;
  const dy2 = (p0.y - p1.y) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  // F.6.6.2: scale the radii up when they cannot span the chord.
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }

  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const co = Math.sqrt(Math.max(0, num / den)) * (largeArc === sweep ? -1 : 1);
  const cxp = (co * rx * y1p) / ry;
  const cyp = (-co * ry * x1p) / rx;
  const cx = cosPhi * cxp - sinPhi * cyp + (p0.x + p1.x) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (p0.y + p1.y) / 2;

  const angle = (ux: number, uy: number, vx: number, vy: number): number => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const a = Math.acos(Math.min(1, Math.max(-1, len === 0 ? 1 : dot / len)));
    return ux * vy - uy * vx < 0 ? -a : a;
  };
  const theta0 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let sweepAngle = angle(
    (x1p - cxp) / rx,
    (y1p - cyp) / ry,
    (-x1p - cxp) / rx,
    (-y1p - cyp) / ry,
  );
  if (!sweep && sweepAngle > 0) sweepAngle -= 2 * Math.PI;
  if (sweep && sweepAngle < 0) sweepAngle += 2 * Math.PI;

  const segments = Math.max(1, Math.ceil(Math.abs(sweepAngle) / (Math.PI / 2)));
  const delta = sweepAngle / segments;
  // The classic handle length for a cubic approximating a circular arc of `delta` radians.
  const k = (4 / 3) * Math.tan(delta / 4);

  const at = (t: number): Vec2 => {
    const ct = Math.cos(t);
    const st = Math.sin(t);
    return {
      x: cx + rx * ct * cosPhi - ry * st * sinPhi,
      y: cy + rx * ct * sinPhi + ry * st * cosPhi,
    };
  };
  const dAt = (t: number): Vec2 => {
    const ct = Math.cos(t);
    const st = Math.sin(t);
    return {
      x: -rx * st * cosPhi - ry * ct * sinPhi,
      y: -rx * st * sinPhi + ry * ct * cosPhi,
    };
  };

  const out: { c1: Vec2; c2: Vec2; to: Vec2 }[] = [];
  for (let i = 0; i < segments; i++) {
    const t0 = theta0 + i * delta;
    const t1 = t0 + delta;
    const a = at(t0);
    const b = at(t1);
    const da = dAt(t0);
    const db = dAt(t1);
    out.push({
      c1: { x: a.x + k * da.x, y: a.y + k * da.y },
      c2: { x: b.x - k * db.x, y: b.y - k * db.y },
      to: i === segments - 1 ? p1 : b,
    });
  }
  return out;
}

/**
 * Parse SVG path data.
 *
 * Never throws and never guesses: an unreadable command is REPORTED in `issues` and the subpaths built
 * so far are returned, because half an imported drawing plus a named reason is far more useful than an
 * exception, and much more useful than a silently truncated one.
 */
export function parseSvgPath(d: string): ParsedPath {
  const subpaths: SubPath[] = [];
  const issues: PathParseIssue[] = [];
  let sp: SubPath | null = null;
  let cur: Vec2 = { x: 0, y: 0 };
  let startPt: Vec2 = { x: 0, y: 0 };
  // The reflected handle for `S`/`T`, and which family produced it.
  let lastCubicC2: Vec2 | null = null;
  let lastQuadQ: Vec2 | null = null;

  const cur$ = new Cursor(d);
  let cmd = "";
  let at = 0;

  const flush = (): void => {
    if (sp && sp.segments.length > 0) subpaths.push(sp);
    sp = null;
  };
  const push = (seg: { to: Vec2; c1?: Vec2; c2?: Vec2 }): void => {
    if (!sp) {
      // A drawing command before any `M`: the spec says the path is in error. Start at the current
      // point rather than dropping the geometry, and say so.
      sp = { start: { ...cur }, segments: [] };
      issues.push({ code: "implicit-moveto", detail: `"${cmd}" before any moveto`, at });
    }
    sp.segments.push(seg);
    cur = seg.to;
  };

  for (;;) {
    cur$.skipSeparators();
    if (cur$.at >= d.length) break;

    const next = cur$.command();
    if (next !== null) {
      cmd = next;
      at = cur$.at - 1;
    } else if (!cmd) {
      issues.push({ code: "leading-number", detail: "path data starts with a number", at: cur$.at });
      break;
    } else if (!cur$.atNumber()) {
      issues.push({ code: "bad-number", detail: "unreadable character in path data", at: cur$.at });
      cur$.at++;
      continue;
    }
    // else: an IMPLICIT repeat of the previous command, which is legal and common.

    const upper = cmd.toUpperCase();
    const rel = cmd !== upper;
    const need = ARG_COUNT[upper];
    if (need === undefined) {
      issues.push({ code: "unknown-command", detail: `"${cmd}" is not an SVG path command`, at });
      // Skip its arguments so one bad letter does not poison the rest of the path.
      while (cur$.atNumber()) cur$.number();
      cmd = "";
      continue;
    }

    // `A`'s 4th and 5th arguments are FLAGS — single characters, which may run straight into the
    // number after them. Every other argument is a number.
    const args: number[] = [];
    let truncatedAt: number | null = null;
    for (let k = 0; k < need; k++) {
      const isFlag = upper === "A" && (k === 3 || k === 4);
      const v = isFlag ? cur$.flag() : cur$.number();
      if (v === null) {
        truncatedAt = cur$.at;
        break;
      }
      args.push(v);
    }
    if (truncatedAt !== null) {
      issues.push({
        code: "truncated-command",
        detail: `"${cmd}" needs ${need} number(s), found ${args.length}`,
        at,
      });
      break;
    }

    const rx = (v: number): number => (rel ? cur.x + v : v);
    const ry = (v: number): number => (rel ? cur.y + v : v);

    switch (upper) {
      case "M": {
        flush();
        cur = { x: rx(args[0]!), y: ry(args[1]!) };
        startPt = { ...cur };
        sp = { start: { ...cur }, segments: [] };
        // Per the spec, extra coordinate pairs after a moveto are LINES, not more movetos.
        cmd = rel ? "l" : "L";
        lastCubicC2 = lastQuadQ = null;
        break;
      }
      case "L":
        push({ to: { x: rx(args[0]!), y: ry(args[1]!) } });
        lastCubicC2 = lastQuadQ = null;
        break;
      case "H":
        push({ to: { x: rx(args[0]!), y: cur.y } });
        lastCubicC2 = lastQuadQ = null;
        break;
      case "V":
        push({ to: { x: cur.x, y: ry(args[0]!) } });
        lastCubicC2 = lastQuadQ = null;
        break;
      case "C": {
        const c1 = { x: rx(args[0]!), y: ry(args[1]!) };
        const c2 = { x: rx(args[2]!), y: ry(args[3]!) };
        push({ c1, c2, to: { x: rx(args[4]!), y: ry(args[5]!) } });
        lastCubicC2 = c2;
        lastQuadQ = null;
        break;
      }
      case "S": {
        // Reflect ONLY after a cubic; otherwise the first handle is the current point (spec 8.3.6).
        const c1 = lastCubicC2
          ? { x: 2 * cur.x - lastCubicC2.x, y: 2 * cur.y - lastCubicC2.y }
          : { ...cur };
        const c2 = { x: rx(args[0]!), y: ry(args[1]!) };
        push({ c1, c2, to: { x: rx(args[2]!), y: ry(args[3]!) } });
        lastCubicC2 = c2;
        lastQuadQ = null;
        break;
      }
      case "Q": {
        const q = { x: rx(args[0]!), y: ry(args[1]!) };
        const end = { x: rx(args[2]!), y: ry(args[3]!) };
        push(quadToCubic(cur, q, end));
        lastQuadQ = q;
        lastCubicC2 = null;
        break;
      }
      case "T": {
        const q: Vec2 = lastQuadQ
          ? { x: 2 * cur.x - lastQuadQ.x, y: 2 * cur.y - lastQuadQ.y }
          : { ...cur };
        const end = { x: rx(args[0]!), y: ry(args[1]!) };
        push(quadToCubic(cur, q, end));
        lastQuadQ = q;
        lastCubicC2 = null;
        break;
      }
      case "A": {
        const end = { x: rx(args[5]!), y: ry(args[6]!) };
        for (const c of arcToCubics(cur, args[0]!, args[1]!, args[2]!, !!args[3], !!args[4], end))
          push(c);
        lastCubicC2 = lastQuadQ = null;
        break;
      }
      case "Z": {
        if (sp) {
          sp.closed = true;
          subpaths.push(sp);
          sp = null;
        }
        // The current point returns to the subpath's START — the command after a `Z` draws from there.
        cur = { ...startPt };
        lastCubicC2 = lastQuadQ = null;
        break;
      }
    }
  }
  flush();
  return { path: { subpaths }, issues };
}
