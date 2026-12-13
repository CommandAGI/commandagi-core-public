// Render-accurate bounding box of a PCB. BoardView.bbox() prefers the Edge.Cuts board outline, but
// footprints / silk / tracks can extend past it, and a mid-design board often has no outline at all
// (so bbox() falls back to a tiny default). Fitting a viewport to it then leaves the board off-screen
// or wildly mis-scaled. This unions the board bbox with every visible drawn primitive so nothing sits
// outside the fit. An empty `visible` set means "all layers" (used before layer state is populated).

import type { BoardView } from "../../lib/model/board-view";

export interface PcbBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function boardBBox(doc: BoardView, visible: Set<string>): PcbBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const ext = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  const onLayer = (layer: string) => visible.size === 0 || visible.has(layer);
  const consume = (g: {
    kind?: string;
    layer: string;
    points: readonly { x: number; y: number }[];
  }) => {
    if (!onLayer(g.layer)) return;
    if (g.kind === "circle") {
      const [centre, rim] = g.points;
      if (!centre || !rim) return;
      const r = Math.hypot(rim.x - centre.x, rim.y - centre.y);
      ext(centre.x - r, centre.y - r);
      ext(centre.x + r, centre.y + r);
      return;
    }
    for (const p of g.points) ext(p.x, p.y);
  };
  doc.graphics().forEach(consume);
  doc.footprintGraphics().forEach(consume);
  doc.tracks().forEach((t) => {
    if (!onLayer(t.layer)) return;
    for (const p of t.points) ext(p.x, p.y);
  });
  doc.arcs().forEach(consume);
  doc.vias().forEach((v) => {
    ext(v.at.x - v.size / 2, v.at.y - v.size / 2);
    ext(v.at.x + v.size / 2, v.at.y + v.size / 2);
  });
  doc.footprints().forEach((f) => {
    ext(f.at.x, f.at.y);
    f.pads.forEach((p) => {
      if (!p.layers.some(onLayer)) return;
      const hw = Math.max(p.size.w, p.size.h) / 2;
      ext(p.at.x - hw, p.at.y - hw);
      ext(p.at.x + hw, p.at.y + hw);
    });
  });
  doc
    .zones()
    .forEach((z) =>
      z.filledPolygons.forEach((fp) => onLayer(fp.layer) && fp.pts.forEach((p) => ext(p.x, p.y))),
    );
  // Union with the board outline (and fall back to it if nothing visible was found).
  const board = doc.bbox();
  if (Number.isFinite(minX)) {
    ext(board.minX, board.minY);
    ext(board.maxX, board.maxY);
    return { minX, minY, maxX, maxY };
  }
  return board;
}
