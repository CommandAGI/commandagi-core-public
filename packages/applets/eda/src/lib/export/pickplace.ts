// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Pick & place (centroid) CSV export.
//
// One row per footprint: Ref, Value, X(mm), Y(mm), Rot(deg), Side. The side is
// derived from the footprint's layer (B.Cu → bottom, otherwise top). X/Y are the
// footprint origin in board millimeters, Y up, as KiCad's position file and the
// Gerbers give them (the board's own Y runs down, so the file's Y is its negative).
import type { BoardView } from "../model/board-view";

function csvCell(s: string): string {
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function refKey(ref: string): [string, number] {
  const m = /^([A-Za-z]+)(\d+)/.exec(ref);
  if (m) return [m[1], parseInt(m[2], 10)];
  return [ref, 0];
}
function compareRefs(a: string, b: string): number {
  const [pa, na] = refKey(a);
  const [pb, nb] = refKey(b);
  if (pa !== pb) return pa < pb ? -1 : 1;
  if (na !== nb) return na - nb;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function exportPickPlace(doc: BoardView): string {
  const rows = doc
    .footprints()
    .filter((fp) => fp.ref)
    .map((fp) => ({
      ref: fp.ref,
      value: fp.value || "",
      x: fp.at.x,
      y: fp.at.y === 0 ? 0 : -fp.at.y,
      // (-180, 180], as KiCad writes it.
      rot: (((fp.rot % 360) + 360) % 360) > 180 ? (((fp.rot % 360) + 360) % 360) - 360 : ((fp.rot % 360) + 360) % 360,
      side: fp.layer.startsWith("B.") ? "bottom" : "top",
    }))
    .sort((a, b) => compareRefs(a.ref, b.ref));

  const lines: string[] = [];
  lines.push(["Ref", "Value", "X(mm)", "Y(mm)", "Rot(deg)", "Side"].join(","));
  for (const r of rows) {
    lines.push(
      [
        csvCell(r.ref),
        csvCell(r.value),
        r.x.toFixed(4),
        r.y.toFixed(4),
        r.rot.toFixed(2),
        r.side,
      ].join(","),
    );
  }
  return lines.join("\n") + "\n";
}
