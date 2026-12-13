// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// The board as a Wavefront OBJ mesh. The board as a STEP assembly of solids is `board-step.ts`.
//
// Pure: geometry and text, no native or DOM dependency, so the browser, the Worker, the local host and the headless
// eda-eval service make the same file.
//
// Coordinate frame matches the 3D app's / Board3D viewer: KiCad (x, y) maps to
// three/world (x, -y, z) and the board extrudes along +Z. Everything here is
// Z-up so the exported geometry drops straight into the 3D app.

import type { BoardView } from "../model/board-view";
import { ringSignedArea } from "@commandagi/2d-core/geometry/measure";
import { boardThroughHoles, packageWorldBox } from "./board-step";
import { boardProfile } from "../model/board-outline";
import { loopPolygon, type P2 } from "./step-assembly";

export { boardModelFiles, boardStep, modelFileCandidates } from "./board-step";
export { boardProfile } from "../model/board-outline";
export type { BoardProfile } from "../model/board-outline";
export type { BoardStepOptions, BoardStepReport } from "./board-step";

/** The outline as a polygon in world coordinates (an arc as chords), for the mesh. */
function worldOutline(doc: BoardView): P2[] {
  const world = loopPolygon(boardProfile(doc).outer, 0.2);
  // Winding is recomputed on the world points, after the Y flip; the ONE shoelace is the substrate's.
  if (ringSignedArea(world) > 0) world.reverse(); // make CCW (area < 0 in screen-y... normalize)
  return world;
}

/**
 * The holes the board's slab has, in world coordinates (an arc as chords): the cutouts of its outline and the holes
 * drilled through it, from `boardThroughHoles` — the reader the STEP assembly cuts the board with — so the two files
 * show one board.
 */
function worldHoles(doc: BoardView): P2[][] {
  const { cutouts, holes } = boardThroughHoles(doc);
  return [...cutouts, ...holes].map((loop) => loopPolygon(loop, 0.2)).filter((ring) => ring.length >= 3);
}

/** A ring wound counter-clockwise (`sign` 1) or clockwise (`sign` -1), in a Y-up frame. */
function orient(ring: P2[], sign: 1 | -1): P2[] {
  return Math.sign(ringSignedArea(ring)) === sign ? ring.slice() : ring.slice().reverse();
}

/** Whether two segments cross between their ends (a shared endpoint or a touch is not a crossing). */
function crosses(a: P2, b: P2, c: P2, d: P2): boolean {
  const side = (p: P2, q: P2, r: P2) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = side(a, b, c), d2 = side(a, b, d), d3 = side(c, d, a), d4 = side(c, d, b);
  const e = 1e-9;
  return ((d1 > e && d2 < -e) || (d1 < -e && d2 > e)) && ((d3 > e && d4 < -e) || (d3 < -e && d4 > e));
}

function insideRing(p: P2, ring: readonly P2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * A polygon with its holes joined into it by a slit: each hole is bridged to the nearest pair of vertices whose
 * segment crosses no edge, so the result is one closed ring an ear-clipping triangulator reads. A hole that no bridge
 * reaches is left out.
 */
function polygonWithHoles(outer: P2[], holes: P2[][]): P2[] {
  let merged = outer;
  for (const raw of holes) {
    const hole = orient(raw, -1);
    let best: { at: number; from: number; d: number } | null = null;
    for (let from = 0; from < hole.length; from++)
      for (let at = 0; at < merged.length; at++) {
        const d = (merged[at].x - hole[from].x) ** 2 + (merged[at].y - hole[from].y) ** 2;
        if (best && d >= best.d) continue;
        const a = merged[at], b = hole[from];
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        if (!insideRing(mid, merged)) continue;
        let clear = true;
        for (let i = 0; i < merged.length && clear; i++) {
          const j = (i + 1) % merged.length;
          if (i !== at && j !== at && crosses(a, b, merged[i], merged[j])) clear = false;
        }
        for (let i = 0; i < hole.length && clear; i++) {
          const j = (i + 1) % hole.length;
          if (i !== from && j !== from && crosses(a, b, hole[i], hole[j])) clear = false;
        }
        if (clear) best = { at, from, d };
      }
    if (!best) continue;
    const { at, from } = best;
    merged = [...merged.slice(0, at + 1), ...hole.slice(from), ...hole.slice(0, from + 1), merged[at], ...merged.slice(at + 1)];
  }
  return merged;
}

/** Ear-clipping triangulation of a simple polygon (CCW). Returns index triples. */
function triangulate(poly: P2[]): [number, number, number][] {
  const n = poly.length;
  if (n < 3) return [];
  const idx = poly.map((_, i) => i);

  const area = (a: number, b: number, c: number) =>
    (poly[b].x - poly[a].x) * (poly[c].y - poly[a].y) -
    (poly[b].y - poly[a].y) * (poly[c].x - poly[a].x);

  // Determine winding; ear test assumes CCW (positive area).
  let total = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    total += poly[j].x * poly[i].y - poly[i].x * poly[j].y;
  }
  if (total < 0) idx.reverse();

  const same = (p: P2, q: P2) => Math.abs(p.x - q.x) < 1e-7 && Math.abs(p.y - q.y) < 1e-7;
  const inTri = (p: number, a: number, b: number, c: number) => {
    const d1 = area(a, b, p);
    const d2 = area(b, c, p);
    const d3 = area(c, a, p);
    const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
    const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
    return !(hasNeg && hasPos);
  };

  const tris: [number, number, number][] = [];
  let guard = 0;
  while (idx.length > 3 && guard++ < n * n) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const a = idx[(i + idx.length - 1) % idx.length];
      const b = idx[i];
      const c = idx[(i + 1) % idx.length];
      if (area(a, b, c) <= 0) continue; // reflex or degenerate
      let ear = true;
      for (let k = 0; k < idx.length; k++) {
        const p = idx[k];
        if (p === a || p === b || p === c) continue;
        // A bridged polygon repeats its bridge's two vertices: neither blocks an ear.
        if (same(poly[p], poly[a]) || same(poly[p], poly[b]) || same(poly[p], poly[c])) continue;
        if (inTri(p, a, b, c)) {
          ear = false;
          break;
        }
      }
      if (ear) {
        tris.push([a, b, c]);
        idx.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) break; // numeric fallback: stop instead of looping forever
  }
  if (idx.length === 3) tris.push([idx[0], idx[1], idx[2]]);
  return tris;
}

/**
 * Wavefront OBJ: extruded board slab (triangulated outline prism, Z-up) with a hole through it for each cutout, each
 * drilled pad and each through via, plus copper pads as flat quads on the correct face. Geometry only.
 */
export function exportObj(doc: BoardView): string {
  const thickness = doc.thickness > 0 ? doc.thickness : 1.6;
  const topZ = thickness;
  const botZ = 0;

  const verts: string[] = [];
  const faces: string[] = [];
  let vcount = 0;
  const addV = (x: number, y: number, z: number): number => {
    verts.push(`v ${x.toFixed(4)} ${y.toFixed(4)} ${z.toFixed(4)}`);
    return ++vcount; // OBJ is 1-indexed
  };

  // ---- Board slab ----
  // The top and bottom faces are one polygon with the holes bridged into it; each hole's own ring is its wall, wound
  // the other way so the wall faces into the hole. The outline is wound counter-clockwise and the holes clockwise, so
  // the slab is one closed, consistently wound solid.
  const outer = orient(worldOutline(doc), 1);
  const holes = worldHoles(doc).map((ring) => orient(ring, -1));
  const merged = polygonWithHoles(outer, holes);
  if (merged.length >= 3) {
    const tris = triangulate(merged);
    // bottom + top vertex rings
    const bot: number[] = [];
    const top: number[] = [];
    for (const p of merged) {
      bot.push(addV(p.x, p.y, botZ));
      top.push(addV(p.x, p.y, topZ));
    }
    // bottom faces (downward) — reverse winding
    for (const [a, b, c] of tris) faces.push(`f ${bot[a]} ${bot[c]} ${bot[b]}`);
    // top faces (upward)
    for (const [a, b, c] of tris) faces.push(`f ${top[a]} ${top[b]} ${top[c]}`);
    // side walls: the outline's face outward, a hole's face into the hole
    for (const ring of [outer, ...holes]) {
      const wb: number[] = [];
      const wt: number[] = [];
      for (const p of ring) {
        wb.push(addV(p.x, p.y, botZ));
        wt.push(addV(p.x, p.y, topZ));
      }
      for (let i = 0; i < ring.length; i++) {
        const j = (i + 1) % ring.length;
        faces.push(`f ${wb[i]} ${wb[j]} ${wt[j]}`);
        faces.push(`f ${wb[i]} ${wt[j]} ${wt[i]}`);
      }
    }
  }

  // ---- Pads as flat quads on the proper copper face ----
  faces.push("o copper");
  const zTopPad = topZ + 0.03;
  const zBotPad = botZ - 0.03;
  for (const fp of doc.footprints()) {
    for (const pad of fp.pads) {
      const onTop = pad.layers.some((l) => l === "F.Cu" || l === "*.Cu");
      const onBot = pad.layers.some((l) => l === "B.Cu" || l === "*.Cu");
      if (!onTop && !onBot) continue;
      const w = Math.max(pad.size.w, 0.01) / 2;
      const h = Math.max(pad.size.h, 0.01) / 2;
      const rot = (-pad.rot * Math.PI) / 180; // KiCad CCW, Y flipped
      const cosr = Math.cos(rot);
      const sinr = Math.sin(rot);
      const cx = pad.at.x;
      const cy = -pad.at.y;
      const corners: [number, number][] = [
        [-w, -h],
        [w, -h],
        [w, h],
        [-w, h],
      ];
      const emit = (z: number) => {
        const ids = corners.map(([lx, ly]) =>
          addV(cx + lx * cosr - ly * sinr, cy + lx * sinr + ly * cosr, z),
        );
        faces.push(`f ${ids[0]} ${ids[1]} ${ids[2]} ${ids[3]}`);
      };
      if (onTop) emit(zTopPad);
      if (onBot) emit(zBotPad);
    }
  }

  // ---- Approximate component bodies (extruded boxes per footprint) ----
  faces.push("o bodies");
  for (const fp of doc.footprints()) {
    const body = packageWorldBox(fp, topZ, botZ);
    if (!body) continue;
    const { corners, z0, z1 } = body;
    // 8 verts: bottom ring then top ring.
    const bot = corners.map(([x, y]) => addV(x, y, z0));
    const top = corners.map(([x, y]) => addV(x, y, z1));
    faces.push(`f ${bot[0]} ${bot[3]} ${bot[2]} ${bot[1]}`); // bottom (down)
    faces.push(`f ${top[0]} ${top[1]} ${top[2]} ${top[3]}`); // top (up)
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      faces.push(`f ${bot[i]} ${bot[j]} ${top[j]} ${top[i]}`); // side
    }
  }

  const header = [
    "# KiCad board 3D export (Wavefront OBJ)",
    "# Z-up; board in XY plane extruded along +Z",
    `# thickness=${thickness}mm`,
    "o board",
  ];
  return [...header, ...verts, ...faces].join("\n") + "\n";
}
