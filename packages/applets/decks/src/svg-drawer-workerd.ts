// In workerd (the api worker) no SVG is drawn in the isolate: the caller passes a `rasterise` that reaches the share card's
// worker (raster.ts `Rasterise`; api-worker/src/deck-raster.ts). Without one, an export names the missing drawer.
export async function svgToPng(): Promise<Uint8Array> {
  throw new Error("this Worker draws no SVG itself: the export needs a rasterise that reaches the share card's worker");
}
