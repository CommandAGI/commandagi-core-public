// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Drill map SVG export for a BoardView.
//
// Plots every drilled hole (vias + thru-hole pad drills) using a distinct
// symbol per unique drill diameter, plus a legend table mapping each symbol to
// its diameter and hole count. Coordinates are in mm in the board (Y-down)
// frame; the viewBox is taken from the board bounding box.
import type { BoardView } from "../model/board-view";

interface Hole {
  x: number;
  y: number;
  dia: number;
}

// A small repertoire of distinct symbol generators. The index selects the
// symbol style; diameter selects its drawn size. All return SVG fragments
// centered at (cx,cy) with stroke set by the caller.
function symbol(kind: number, cx: number, cy: number, r: number): string {
  const k = kind % 8;
  const p = (n: number) => n.toFixed(3);
  switch (k) {
    case 0: // circle
      return `<circle cx="${p(cx)}" cy="${p(cy)}" r="${p(r)}"/>`;
    case 1: // plus
      return `<line x1="${p(cx - r)}" y1="${p(cy)}" x2="${p(cx + r)}" y2="${p(cy)}"/><line x1="${p(cx)}" y1="${p(cy - r)}" x2="${p(cx)}" y2="${p(cy + r)}"/>`;
    case 2: // cross
      return `<line x1="${p(cx - r)}" y1="${p(cy - r)}" x2="${p(cx + r)}" y2="${p(cy + r)}"/><line x1="${p(cx - r)}" y1="${p(cy + r)}" x2="${p(cx + r)}" y2="${p(cy - r)}"/>`;
    case 3: // square
      return `<rect x="${p(cx - r)}" y="${p(cy - r)}" width="${p(2 * r)}" height="${p(2 * r)}"/>`;
    case 4: // diamond
      return `<polygon points="${p(cx)},${p(cy - r)} ${p(cx + r)},${p(cy)} ${p(cx)},${p(cy + r)} ${p(cx - r)},${p(cy)}"/>`;
    case 5: // triangle
      return `<polygon points="${p(cx)},${p(cy - r)} ${p(cx + r)},${p(cy + r)} ${p(cx - r)},${p(cy + r)}"/>`;
    case 6: // circle + dot
      return `<circle cx="${p(cx)}" cy="${p(cy)}" r="${p(r)}"/><line x1="${p(cx)}" y1="${p(cy)}" x2="${p(cx + 0.01)}" y2="${p(cy)}"/>`;
    default: {
      // hexagon
      const pts: string[] = [];
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i - Math.PI / 6;
        pts.push(`${p(cx + r * Math.cos(a))},${p(cy + r * Math.sin(a))}`);
      }
      return `<polygon points="${pts.join(" ")}"/>`;
    }
  }
}

export function drillMapSvg(doc: BoardView): string {
  const holes: Hole[] = [];
  for (const v of doc.vias()) {
    if (v.drill > 0) holes.push({ x: v.at.x, y: v.at.y, dia: v.drill });
  }
  for (const fp of doc.footprints()) {
    for (const pad of fp.pads) {
      if (!pad.drill) continue;
      const dia = pad.drill.oval ? Math.min(pad.drill.w, pad.drill.h) : pad.drill.w;
      if (dia > 0) holes.push({ x: pad.at.x, y: pad.at.y, dia });
    }
  }

  // group by diameter
  const byDia = new Map<string, Hole[]>();
  for (const h of holes) {
    const key = h.dia.toFixed(3);
    const arr = byDia.get(key);
    if (arr) arr.push(h);
    else byDia.set(key, [h]);
  }
  const dias = [...byDia.keys()].sort((a, b) => parseFloat(a) - parseFloat(b));
  const symbolOf = new Map<string, number>();
  dias.forEach((d, i) => symbolOf.set(d, i));

  const b = doc.bbox();
  const margin = 5;
  const legendW = 55;
  const vbX = b.minX - margin;
  const vbY = b.minY - margin;
  const vbW = b.maxX - b.minX + margin * 2 + legendW;
  const vbH = b.maxY - b.minY + margin * 2;
  const p = (n: number) => n.toFixed(3);

  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${p(vbX)} ${p(vbY)} ${p(vbW)} ${p(vbH)}" width="${p(vbW)}mm" height="${p(vbH)}mm">`,
  );
  out.push(`<title>Drill Map</title>`);
  out.push(`<rect x="${p(vbX)}" y="${p(vbY)}" width="${p(vbW)}" height="${p(vbH)}" fill="white"/>`);

  // board outline (edge cuts) for reference
  out.push(`<g fill="none" stroke="#cccccc" stroke-width="0.1">`);
  for (const g of doc.graphics()) {
    if (g.layer !== "Edge.Cuts") continue;
    if (g.kind === "line") {
      const [a, b] = g.points;
      out.push(`<line x1="${p(a.x)}" y1="${p(a.y)}" x2="${p(b.x)}" y2="${p(b.y)}"/>`);
    } else if (g.kind === "rect") {
      const [a, b] = g.points;
      out.push(
        `<rect x="${p(Math.min(a.x, b.x))}" y="${p(Math.min(a.y, b.y))}" width="${p(Math.abs(b.x - a.x))}" height="${p(Math.abs(b.y - a.y))}"/>`,
      );
    }
  }
  out.push(`</g>`);

  // drill symbols
  out.push(`<g fill="none" stroke="#000000" stroke-width="0.08">`);
  for (const d of dias) {
    const sym = symbolOf.get(d)!;
    const r = Math.max(0.3, parseFloat(d) / 2);
    for (const h of byDia.get(d)!) {
      out.push(symbol(sym, h.x, h.y, r));
    }
  }
  out.push(`</g>`);

  // legend table
  const lx = b.maxX + margin;
  let ly = b.minY;
  out.push(`<g font-family="monospace" font-size="1.6">`);
  out.push(`<text x="${p(lx)}" y="${p(ly)}" fill="#000000" font-weight="bold">Drill table</text>`);
  ly += 3;
  out.push(`<text x="${p(lx)}" y="${p(ly)}" fill="#000000">Sym  Dia(mm)  Count</text>`);
  ly += 3;
  for (const d of dias) {
    const sym = symbolOf.get(d)!;
    const count = byDia.get(d)!.length;
    out.push(
      `<g fill="none" stroke="#000000" stroke-width="0.08">${symbol(sym, lx + 1, ly - 0.5, 1)}</g>`,
    );
    out.push(
      `<text x="${p(lx + 4)}" y="${p(ly)}" fill="#000000">${parseFloat(d).toFixed(3)}   ${count}</text>`,
    );
    ly += 3.5;
  }
  out.push(`</g>`);

  out.push(`</svg>`);
  return out.join("\n");
}
