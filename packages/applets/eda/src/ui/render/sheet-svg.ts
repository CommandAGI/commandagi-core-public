/**
 * ONE DOOR from a `Scene2D` to an SVG string, for the schematic sheet.
 *
 * It is `lib/render/sch-scene.ts`'s `renderSchSvg` tail, taken out of the function that also COMPILES
 * a `SchDocument` — because the native sheet compiles its own scene (`model/schematic/scene.ts`) and
 * needs only the render. Writing the backend call a second time inside the sheet's own module is how a
 * package ends up with two render policies for one picture; this is the same call with the same
 * `FINAL_POLICY` and the same "fill me" rewrite, in one place both callers reach.
 */

import { renderSceneToSvg } from "@commandagi/2d-core/2d/backends/svg";
import { FINAL_POLICY, type RenderReport } from "@commandagi/2d-core/2d/runtime";
import type { Scene2D } from "@commandagi/2d-core/2d/scene";

export function renderSheetSvg(scene: Scene2D): { svg: string; report: RenderReport } {
  const b = scene.bounds;
  const { vector, report } = renderSceneToSvg(
    scene,
    {
      region: { x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height },
      scale: 1,
      target: {
        sampleFormat: "rgba8",
        colorSpace: "srgb",
        alphaMode: "straight",
        storage: "cpu",
        extent: { width: 0, height: 0 },
      },
      policy: FINAL_POLICY,
    },
    { image: () => null },
    { pretty: false },
  );
  // The backend writes the region's own user units as width/height, which for an in-page surface is a
  // fixed size rather than one that fills the tile. The viewBox already carries the aspect ratio, so
  // the surface only has to say "fill me". Two attributes on a string this function just produced.
  const svg = (vector ?? "").replace(
    /^(<svg[^>]*?)\swidth="[^"]*"\sheight="[^"]*"/,
    '$1 width="100%" height="100%"',
  );
  return { svg, report };
}
