declare module "*.ttf" {
  const bytes: ArrayBuffer;
  export default bytes;
}

declare module "@resvg/resvg-wasm/index_bg.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
