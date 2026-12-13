/** KiCad graphic geometry lowered once for the attached renderer and native Draw import. */
import { pathFromEllipse, pathFromPolygon, type Path } from "@commandagi/2d-core/2d/geometry";
import type { SymGraphic } from "../model/sch-doc";
import { arcToPolyline } from "../core/geometry";
import { placePoint, type PlacementFrame } from "./sch-render";

export function symbolGraphicPath(
  g: Exclude<SymGraphic, { kind: "text" }>,
  frame: PlacementFrame,
): Path {
  switch (g.kind) {
    case "rect": {
      return pathFromPolygon(
        [g.a, { x: g.b.x, y: g.a.y }, g.b, { x: g.a.x, y: g.b.y }].map((p) => placePoint(p, frame)),
        true,
      );
    }
    case "poly":
      return pathFromPolygon(
        g.pts.map((p) => placePoint(p, frame)),
        false,
      );
    case "circle": {
      const c = placePoint(g.center, frame);
      return pathFromEllipse(c.x, c.y, g.radius, g.radius);
    }
    case "arc":
      return pathFromPolygon(
        arcToPolyline(
          placePoint(g.start, frame),
          placePoint(g.mid, frame),
          placePoint(g.end, frame),
        ),
        false,
      );
  }
}
