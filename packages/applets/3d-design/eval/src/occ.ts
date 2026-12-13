// The OCCT kernel: our occt-wasm build (OCCT 8.0.1 with IGES, no code made from strings, 16 MiB of initial memory;
// scripts/workbench/occt-wasm/). Its module finds the WASM file beside its JavaScript in Node, in a Web Worker and in a
// page, so the 3D service, the page's kernel worker and a Durable Object run one binary (docs/research/cad-kernels.md §
// our own occt-wasm build). A place that must hand the binary over itself gives its bytes (`wasm`) or, in a Worker,
// whose WebAssembly is uploaded compiled, the compiled module (`module`); a place with less memory than the module's
// 4 GiB maximum gives its own memory (`memory`), whose maximum an allocation cannot pass.
import { OcctKernel } from "occt-wasm";
// @ts-expect-error -- the Emscripten module factory ships without types
import createModule from "occt-wasm/dist/occt-wasm.js";

export interface OcctSource {
  /** The WASM file's bytes, or its URL. */
  wasm?: ArrayBuffer | Uint8Array | string | URL;
  /** The compiled module (a Worker's WebAssembly import). */
  module?: WebAssembly.Module;
  /** The module's memory (it imports one): at least 16 MiB initial, growable, with this place's maximum. */
  memory?: WebAssembly.Memory;
}

/**
 * One kernel: its own WASM instance and heap. Starts in about 0.2 s of CPU. OCCT's own messages (the STEP writer's
 * transfer statistics) go to the module's standard output, which is dropped; its errors go to the console.
 */
export async function loadOcct(source: OcctSource = {}): Promise<OcctKernel> {
  const options: Record<string, unknown> = {
    print: () => {},
    printErr: (text: string) => console.error(`[occt] ${text}`),
  };
  if (source.memory) options.wasmMemory = source.memory;
  if (source.module) {
    const compiled = source.module;
    options.instantiateWasm = (imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) => {
      WebAssembly.instantiate(compiled, imports).then((instance) => done(instance, compiled));
      return {};
    };
  } else if (source.wasm instanceof ArrayBuffer || source.wasm instanceof Uint8Array) {
    const bytes = source.wasm;
    options.wasmBinary = bytes instanceof Uint8Array ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes;
  } else if (source.wasm) {
    const at = source.wasm instanceof URL ? source.wasm.href : source.wasm;
    options.locateFile = (path: string) => (path.endsWith(".wasm") ? at : path);
  }
  const module = await (createModule as (options: Record<string, unknown>) => Promise<unknown>)(options);
  return new (OcctKernel as unknown as new (module: unknown) => OcctKernel)(module);
}
