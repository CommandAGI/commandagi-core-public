/**
 * The CHORD lens as a `Scene2D` — a square flow matrix drawn as arcs around a circle, each node owning
 * an arc proportional to its total outflow, with a ribbon between i and j weighted by their exchange.
 *
 * The layout is where all the meaning is and it is now portable: `chordLayout` is the same angular
 * allocation the renderer did in a `useMemo`, minus the DOM, so a thumbnail, an SVG export and the
 * browser all get the SAME circle rather than three implementations of one.
 */

import { emptyScene, group, pathNode, type Scene2D, type SceneNode } from "@commandagi/2d-core/2d/scene";
import type { Path, Vec2 } from "@commandagi/2d-core/2d/geometry";
import {
  arcSegments,
  clipChars,
  label,
  labelsOf,
  markedIndices,
  mixPaint,
  onCircle,
  paint,
  quadSegment,
  squareMatrix,
} from "./internal.js";
import type { LensCompileInput } from "./contract.js";

export interface ChordData {
  labels: string[];
  matrix: number[][];
}

/** One node's slice of the circle, plus the sub-boundaries that give each partner its ribbon foot. */
export interface ChordGroup {
  start: number;
  end: number;
  /** `n + 1` cumulative angles: `sub[j]`..`sub[j+1]` is the foot of the ribbon to node j. */
  sub: number[];
}

const RING_W = 9;
const LABEL = { sizePx: 11 } as const;
/** Beyond this the ring is a texture, not a set of names, and labels only make it unreadable. */
const MAX_LABELLED = 40;

/**
 * Read the several shapes callers actually send.
 *
 * Kept identical to the renderer this replaces, aliases included — `matrix`/`values`/`flow` for the
 * grid and `labels`/`nodes`/`names` for the names — because narrowing it would silently break saved
 * `.vizx` documents rather than refactoring them. Negative cells are clamped to zero: a chord's arc
 * length IS the flow, and a negative flow has no arc.
 */
export function parseChord(data: unknown): ChordData | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const matrix = squareMatrix(d.matrix ?? d.values ?? d.flow, true);
  if (!matrix) return null;
  return { labels: labelsOf(d.labels ?? d.nodes ?? d.names, matrix.length), matrix };
}

/**
 * The angular allocation: each node gets `rowSum / total` of the circle less the inter-group padding,
 * laid out clockwise from twelve o'clock.
 *
 * Returns null for an ALL-ZERO matrix — there is no circle to divide, and dividing by the total would
 * be a NaN in every coordinate rather than an honest "nothing to show".
 */
export function chordLayout(matrix: readonly (readonly number[])[]): ChordGroup[] | null {
  const n = matrix.length;
  if (n === 0) return null;
  const rowSum = matrix.map((r) => r.reduce((a, b) => a + b, 0));
  const total = rowSum.reduce((a, b) => a + b, 0);
  if (total <= 0) return null;
  const pad = Math.min(0.06, (Math.PI * 2) / (n * 8));
  const usable = Math.PI * 2 - pad * n;
  const groups: ChordGroup[] = [];
  let a = -Math.PI / 2;
  for (let i = 0; i < n; i++) {
    const rowSumI = rowSum[i] ?? 0;
    const row = matrix[i] ?? [];
    const span = (rowSumI / total) * usable;
    const start = a;
    const sub: number[] = [start];
    let cum = start;
    for (let j = 0; j < n; j++) {
      cum += span * (rowSumI > 0 ? (row[j] ?? 0) / rowSumI : 0);
      sub.push(cum);
    }
    groups.push({ start, end: start + span, sub });
    a = start + span + pad;
  }
  return groups;
}

/** The ring radius for a box. Floored at 20px: below that the 46px label gutter would invert the ring
 *  inside out, and a chart drawn at a negative radius is worse than a small one. */
export function chordRadius(width: number, height: number): number {
  return Math.max(20, Math.min(width, height) / 2 - 46);
}

/** A ribbon: out along i's foot, across the middle, back along j's foot, across again — one closed
 *  region, so a fill rule never has to guess. */
function ribbonPath(
  cx: number,
  cy: number,
  r: number,
  si0: number,
  si1: number,
  sj0: number,
  sj1: number,
): Path {
  const centre: Vec2 = { x: cx, y: cy };
  const startI = onCircle(cx, cy, r, si0);
  const endI = onCircle(cx, cy, r, si1);
  const startJ = onCircle(cx, cy, r, sj0);
  const endJ = onCircle(cx, cy, r, sj1);
  return {
    subpaths: [
      {
        start: startI,
        segments: [
          ...arcSegments(cx, cy, r, si0, si1),
          quadSegment(endI, centre, startJ),
          ...arcSegments(cx, cy, r, sj0, sj1),
          quadSegment(endJ, centre, startI),
        ],
        closed: true,
      },
    ],
  };
}

export function compileChordScene(input: LensCompileInput): Scene2D | null {
  const parsed = parseChord(input.data);
  if (!parsed) return null;
  const groups = chordLayout(parsed.matrix);
  if (!groups) return null;

  const { width: w, height: h } = input.extent;
  if (!(w > 0) || !(h > 0)) return null;
  const pal = input.palette;
  const n = groups.length;
  const cx = w / 2;
  const cy = h / 2;
  const R = chordRadius(w, h);
  const inner = R - RING_W;

  const { hover, highlighted } = markedIndices(input.interaction);
  const active = hover;
  const anyHighlight = highlighted.size > 0;

  const scene = emptyScene({ x: 0, y: 0, width: w, height: h });
  const nodes: SceneNode[] = [];

  // ── ribbons, under everything ────────────────────────────────────────────────────────────────────
  const ribbons: SceneNode[] = [];
  for (let i = 0; i < n; i++) {
    const rowI = parsed.matrix[i];
    const gi = groups[i];
    if (!rowI || !gi) continue;
    for (let j = i + 1; j < n; j++) {
      const rowJ = parsed.matrix[j];
      const gj = groups[j];
      if (!rowJ || !gj) continue;
      // Both directions share one ribbon; a self-flow (i === j) has no chord and is already visible as
      // the width of i's own arc.
      if ((rowI[j] ?? 0) + (rowJ[i] ?? 0) <= 0) continue;
      const si0 = gi.sub[j];
      const si1 = gi.sub[j + 1];
      const sj0 = gj.sub[i];
      const sj1 = gj.sub[i + 1];
      if (si0 === undefined || si1 === undefined || sj0 === undefined || sj1 === undefined) continue;
      const lit = active == null || active === i || active === j;
      const emph = highlighted.has(i) || highlighted.has(j);
      let alpha = lit ? 0.24 : 0.05;
      if (emph) alpha = 0.4;
      else if (anyHighlight) alpha = Math.min(alpha, 0.08);
      ribbons.push(
        pathNode(`ribbon-${i}-${j}`, ribbonPath(cx, cy, inner, si0, si1, sj0, sj1), {
          fill: mixPaint(pal, "panel", "accent", 0.85),
          opacity: alpha,
          label: `${parsed.labels[i] ?? i} ↔ ${parsed.labels[j] ?? j}`,
        }),
      );
    }
  }
  if (ribbons.length) nodes.push(group("ribbons", ribbons, { label: "flows" }));

  // ── group arcs and their names ───────────────────────────────────────────────────────────────────
  const arcs: SceneNode[] = [];
  const names: SceneNode[] = [];
  const arcR = R - RING_W / 2;
  for (let i = 0; i < n; i++) {
    const g = groups[i];
    if (!g) continue;
    const lit = active == null || active === i;
    const emph = highlighted.has(i);
    const opacity = lit || emph ? 1 : 0.3;
    arcs.push(
      pathNode(
        `arc-${i}`,
        { subpaths: [{ start: onCircle(cx, cy, arcR, g.start), segments: arcSegments(cx, cy, arcR, g.start, g.end) }] },
        {
          stroke: {
            paint: emph ? paint(pal, "accent") : mixPaint(pal, "lineStrong", "accent", lit ? 0.5 : 0.05),
            width: RING_W,
          },
          opacity,
          label: parsed.labels[i],
        },
      ),
    );
    if (n > MAX_LABELLED) continue;
    const mid = (g.start + g.end) / 2;
    const at = onCircle(cx, cy, R + 6, mid);
    const rightSide = Math.cos(mid) >= 0;
    names.push(
      label(
        `label-${i}`,
        clipChars(parsed.labels[i] ?? "", 14),
        at,
        rightSide ? "left" : "right",
        "middle",
        paint(pal, active === i || emph ? "text" : "textSoft"),
        LABEL,
        // The label carries the arc's own emphasis: it is the same object, seen twice.
        { opacity: lit || emph ? 1 : 0.35 },
      ),
    );
  }
  nodes.push(group("arcs", arcs, { label: "nodes" }));
  if (names.length) nodes.push(group("labels", names, { label: "node names" }));

  scene.nodes = nodes;
  scene.source = { domain: "lens", node: "chord" };
  return scene;
}
