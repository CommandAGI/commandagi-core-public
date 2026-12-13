/**
 * The RADIAL lens as a `Scene2D` — a fixed set of nodes on a circumference, arc-chords for their
 * cross-correlation, and a slowly turning wireframe hub in the middle.
 *
 * The hub is the interesting part of this migration. It was a `requestAnimationFrame` loop mutating
 * `ctx` in place, which is why it existed only in a browser; here it is a pure function of
 * `interaction.phase`, so the same hub can be rasterized headlessly at any angle and a thumbnail is
 * simply the frame at phase 0.
 */

import { emptyScene, group, pathNode, type Scene2D, type SceneNode } from "@commandagi/2d-core/2d/scene";
import { pathFromEllipse, type Vec2 } from "@commandagi/2d-core/2d/geometry";
import {
  clipChars,
  label,
  labelsOf,
  markedIndices,
  mixPaint,
  onCircle,
  paint,
  polyline,
  quadSegment,
  squareMatrix,
} from "./internal.js";
import type { LensCompileInput, LensPalette } from "./contract.js";

export interface RadialData {
  labels: string[];
  matrix: number[][];
}

const LABEL = { sizePx: 11 } as const;
/** Past this the ring is a texture; names only make it unreadable. */
const MAX_LABELLED = 48;
/** Below this |correlation| the chord is noise and is not drawn. Overridable by `spec.threshold`. */
export const DEFAULT_THRESHOLD = 0.15;

/**
 * Read the several shapes callers actually send: `matrix`/`values`/`correlation` for the grid,
 * `labels`/`nodes`/`regions`/`names` for the names. Verbatim from the renderer this replaces.
 *
 * Signs are KEPT (unlike the chord lens, which clamps): a correlation of −0.8 is not a correlation of
 * +0.8, and the lens draws the two differently.
 */
export function parseRadial(data: unknown): RadialData | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const matrix = squareMatrix(d.matrix ?? d.values ?? d.correlation, false);
  if (!matrix) return null;
  return { labels: labelsOf(d.labels ?? d.nodes ?? d.regions ?? d.names, matrix.length), matrix };
}

/** The ring radius for a box, floored so a small box cannot invert it. */
export function radialRadius(width: number, height: number): number {
  return Math.max(20, Math.min(width, height) / 2 - 44);
}

/** Where node `i` of `n` sits on the ring: clockwise from twelve o'clock. */
export function radialAngle(i: number, n: number): number {
  return -Math.PI / 2 + (i / n) * Math.PI * 2;
}

/**
 * The centre hub: a unit sphere's meridians and parallels, projected orthographically and spun about
 * the vertical axis by `phase`.
 *
 * DEFECT FIXED HERE. The renderer set `ctx.globalAlpha` per SAMPLE while building one path and then
 * stroked it once — and a canvas applies the alpha in force at `stroke()` to the whole path, so the
 * "front brighter" depth cue it was written to produce never rendered at all; every meridian came out
 * at the single alpha of its last sample. A scene has no such ambiguity: depth is per SEGMENT, so each
 * piece of a meridian carries its own opacity and the sphere reads as a sphere.
 */
function hubNodes(cx: number, cy: number, r: number, phase: number, pal: LensPalette): SceneNode[] {
  const project = (theta: number, phi: number): { p: Vec2; z: number } => {
    const x0 = Math.cos(phi) * Math.sin(theta);
    const y0 = Math.cos(theta);
    const z0 = Math.sin(phi) * Math.sin(theta);
    const x = x0 * Math.cos(phase) + z0 * Math.sin(phase);
    const z = -x0 * Math.sin(phase) + z0 * Math.cos(phase);
    return { p: { x: cx + x * r, y: cy + y0 * r }, z };
  };
  const out: SceneNode[] = [];
  const MERIDIANS = 8;
  const STEPS = 24;
  for (let m = 0; m < MERIDIANS; m++) {
    const phi = (m / MERIDIANS) * Math.PI * 2;
    let prev = project(0, phi);
    for (let t = 1; t <= STEPS; t++) {
      const cur = project((t / STEPS) * Math.PI, phi);
      // The depth cue the original meant: the nearer half of the sphere is brighter.
      const z = (prev.z + cur.z) / 2;
      out.push(
        pathNode(`hub-mer-${m}-${t}`, polyline([prev.p, cur.p]), {
          stroke: { paint: paint(pal, "lineStrong"), width: 1 },
          opacity: 0.15 + (z + 1) * 0.22,
        }),
      );
      prev = cur;
    }
  }
  const PARALLELS = 5;
  for (let pr = 1; pr < PARALLELS; pr++) {
    const theta = (pr / PARALLELS) * Math.PI;
    const pts: Vec2[] = [];
    for (let s = 0; s <= 40; s++) pts.push(project((s / 40) * Math.PI * 2, theta).p);
    out.push(
      pathNode(`hub-par-${pr}`, polyline(pts), {
        stroke: { paint: paint(pal, "lineStrong"), width: 1 },
        opacity: 0.28,
      }),
    );
  }
  out.push(pathNode("hub-core", pathFromEllipse(cx, cy, 2.5, 2.5), { fill: paint(pal, "accent"), opacity: 0.9 }));
  return out;
}

export function compileRadialScene(input: LensCompileInput): Scene2D | null {
  const parsed = parseRadial(input.data);
  if (!parsed) return null;
  const { width: w, height: h } = input.extent;
  if (!(w > 0) || !(h > 0)) return null;

  const pal = input.palette;
  const { labels, matrix } = parsed;
  const n = labels.length;
  if (n === 0) return null;
  const threshold = input.spec?.threshold != null ? Number(input.spec.threshold) : DEFAULT_THRESHOLD;
  const cx = w / 2;
  const cy = h / 2;
  const R = radialRadius(w, h);
  const { hover: active, highlighted } = markedIndices(input.interaction);
  const phase = input.interaction?.phase ?? 0;

  const scene = emptyScene({ x: 0, y: 0, width: w, height: h });
  const nodes: SceneNode[] = [];
  const at = (i: number): Vec2 => onCircle(cx, cy, R, radialAngle(i, n));

  // ── chords, under everything ─────────────────────────────────────────────────────────────────────
  // Only the UPPER triangle is read: an asymmetric matrix's lower half never reaches the picture. That
  // is the renderer's behaviour and the lens's documented input is a cross-correlation, which is
  // symmetric by construction.
  const chords: SceneNode[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const v = matrix[i]?.[j] ?? 0;
      if (Math.abs(v) < threshold) continue;
      const pi = at(i);
      const pj = at(j);
      const lit = active == null || active === i || active === j;
      const emph = highlighted.has(i) || highlighted.has(j);
      chords.push(
        pathNode(
          `chord-${i}-${j}`,
          { subpaths: [{ start: pi, segments: [quadSegment(pi, { x: cx, y: cy }, pj)] }] },
          {
            stroke: {
              // A negative correlation is the one place this lens leaves the monochrome ramp: it is
              // semantic status, which is what `--bad` is for.
              paint: v >= 0 ? mixPaint(pal, "panel", "accent", 0.9) : paint(pal, "bad"),
              width: 0.5 + Math.min(3, Math.abs(v) * 3),
            },
            opacity: emph ? 0.7 : lit ? 0.2 + Math.min(0.5, Math.abs(v) * 0.5) : 0.05,
            label: `${labels[i] ?? i} ↔ ${labels[j] ?? j}`,
          },
        ),
      );
    }
  }
  if (chords.length) nodes.push(group("chords", chords, { label: "correlations" }));

  // ── the turning hub ──────────────────────────────────────────────────────────────────────────────
  nodes.push(group("hub", hubNodes(cx, cy, R * 0.4, phase, pal), { label: "centre" }));

  // ── ring nodes and their names ───────────────────────────────────────────────────────────────────
  const ring: SceneNode[] = [];
  for (let i = 0; i < n; i++) {
    const p = at(i);
    const angle = radialAngle(i, n);
    const lit = active == null || active === i;
    const emph = highlighted.has(i);
    const on = emph || active === i;
    const opacity = lit || emph ? 1 : 0.35;
    const r = on ? 6 : 4.5;
    ring.push(
      pathNode(`node-${i}`, pathFromEllipse(p.x, p.y, r, r), {
        fill: on ? paint(pal, "accent") : mixPaint(pal, "panel", "accent", lit ? 0.7 : 0.2),
        opacity,
        label: labels[i],
      }),
    );
    if (n > MAX_LABELLED) continue;
    ring.push(
      label(
        `label-${i}`,
        clipChars(labels[i] ?? "", 12),
        onCircle(cx, cy, R + 8, angle),
        Math.cos(angle) >= 0 ? "left" : "right",
        "middle",
        paint(pal, on ? "text" : "textSoft"),
        LABEL,
        { opacity },
      ),
    );
  }
  nodes.push(group("ring", ring, { label: "nodes" }));

  scene.nodes = nodes;
  scene.source = { domain: "lens", node: "radial" };
  return scene;
}
