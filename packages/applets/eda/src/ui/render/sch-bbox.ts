// Render-accurate bounding box of a schematic sheet. SchDocument.bbox() only unions symbol *anchor*
// points (plus wire/label/text anchors), so symbol bodies/pins and the absolute Reference/Value field
// text fall outside it — fitting a viewport to it leaves the sheet rendered off to one side. This
// mirrors every drawn glyph (symbol extents via symbolBBox, their fields, wires, junctions,
// no-connects, labels, texts) so previews and the editor's initial/Fit view are centered and complete.

import type { SchDocument } from "../../lib/model/sch-doc";
import { symbolBBox } from "../../lib/render/sch-render";

export interface SchBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function sheetBBox(doc: SchDocument): SchBox {
  const libs = doc.libSymbols();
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
  doc.wires().forEach((w) => w.pts.forEach((p) => ext(p.x, p.y)));
  doc.symbols().forEach((inst) => {
    const sb = symbolBBox(inst, libs.get(inst.libId));
    ext(sb.minX, sb.minY);
    ext(sb.maxX, sb.maxY);
    inst.fields
      .filter((f) => !f.hide && (f.name === "Reference" || f.name === "Value"))
      .forEach((f) => ext(f.at.x, f.at.y));
  });
  doc.junctions().forEach((j) => ext(j.at.x, j.at.y));
  doc.noConnects().forEach((nc) => ext(nc.at.x, nc.at.y));
  doc.labels().forEach((l) => ext(l.at.x, l.at.y));
  doc.texts().forEach((t) => ext(t.at.x, t.at.y));
  if (!Number.isFinite(minX)) return doc.bbox();
  return { minX, minY, maxX, maxY };
}
