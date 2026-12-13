// Node and the browser read the SVG renderer's WebAssembly another way (raster.ts); only workerd imports it.
export const resvgWasm: WebAssembly.Module = (() => {
  throw new Error("the bundled SVG renderer is available only in workerd");
})();
