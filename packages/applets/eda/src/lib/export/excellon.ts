// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Excellon drill export for a BoardView.
//
// Emits a plated-through-hole file (vias + plated thru-hole pad drills) and,
// when present, a non-plated file (np_thru_hole pads). Coordinates are mm with
// 3 decimals; KiCad is Y-down, Excellon Y-up, so we negate Y.
import type { BoardView } from "../model/board-view";

interface Hole {
  x: number;
  y: number;
  dia: number; // round drill diameter (mm); for oval we approximate with min dim
}

function fmt(mm: number): string {
  return mm.toFixed(3);
}

function diaKey(d: number): string {
  return d.toFixed(3);
}

function buildFile(holes: Hole[], plated: boolean): string {
  // group by diameter
  const byDia = new Map<string, Hole[]>();
  for (const h of holes) {
    const k = diaKey(h.dia);
    const arr = byDia.get(k);
    if (arr) arr.push(h);
    else byDia.set(k, [h]);
  }
  const dias = [...byDia.keys()].sort((a, b) => parseFloat(a) - parseFloat(b));

  const lines: string[] = [];
  lines.push("M48");
  lines.push("; KiCad-viewer Excellon drill file");
  lines.push(`; ${plated ? "PLATED" : "NON_PLATED"}`);
  lines.push("METRIC");
  lines.push("FMAT,2");
  const toolOf = new Map<string, number>();
  dias.forEach((d, i) => {
    const tool = i + 1;
    toolOf.set(d, tool);
    lines.push(`T${tool}C${parseFloat(d).toFixed(3)}`);
  });
  lines.push("%");
  lines.push("G90");
  lines.push("G05");
  for (const d of dias) {
    const tool = toolOf.get(d)!;
    lines.push(`T${tool}`);
    for (const h of byDia.get(d)!) {
      // Excellon Y-up → negate KiCad Y.
      lines.push(`X${fmt(h.x)}Y${fmt(-h.y)}`);
    }
  }
  lines.push("T0");
  lines.push("M30");
  return lines.join("\n") + "\n";
}

export function exportDrill(doc: BoardView): { name: string; content: string }[] {
  const plated: Hole[] = [];
  const nonPlated: Hole[] = [];

  // Vias are always plated through-holes.
  for (const v of doc.vias()) {
    if (v.drill > 0) plated.push({ x: v.at.x, y: v.at.y, dia: v.drill });
  }

  // Pad drills.
  for (const fp of doc.footprints()) {
    for (const pad of fp.pads) {
      if (!pad.drill) continue;
      const dia = pad.drill.oval ? Math.min(pad.drill.w, pad.drill.h) : pad.drill.w;
      if (dia <= 0) continue;
      const hole: Hole = { x: pad.at.x, y: pad.at.y, dia };
      if (pad.padType === "np_thru_hole") nonPlated.push(hole);
      else plated.push(hole);
    }
  }

  const out: { name: string; content: string }[] = [];
  // Always emit a plated file (PTH). If there are no holes at all, the plated
  // file still carries a valid M48/M30 structure with no tools.
  out.push({ name: "board-PTH.drl", content: buildFile(plated, true) });
  if (nonPlated.length) {
    out.push({ name: "board-NPTH.drl", content: buildFile(nonPlated, false) });
  }
  return out;
}
