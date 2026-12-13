// The 3D kernel's Worker (deployments/platform/cloudflare/cad-kernel-worker): the Durable Object class `CadKernel`,
// one object per document text (./kernel-object.ts). scripts/workbench/cad-kernel-worker.mjs bundles this file beside
// the two binaries, which Cloudflare compiles at upload (a Worker cannot compile WebAssembly from bytes). The api
// worker reaches the objects through its `CAD_KERNEL` binding; this Worker has no route of its own.
// @ts-expect-error -- a Worker's WebAssembly module, compiled at upload
import occtModule from "./occt-wasm.wasm";
// @ts-expect-error -- the same
import planegcsModule from "./planegcs.wasm";
import { GcsApiImpl } from "@commandagi/gcs-core";
import { GcsWrapper, init_planegcs_module } from "@salusoft89/planegcs";
import { loadOcct } from "./occ.js";
import { KernelObject } from "./kernel-object.js";

/** This bundle's build id (`ran.build`): the bundler writes the hash of the bundle and both binaries here. */
const BUILD = "cad-kernel-build-unset";
/** The kernel memory's initial size and maximum, in MiB (the bundler's MIN_MIB and `--max-mib`). */
declare const CAD_KERNEL_MIN_MIB: number;
declare const CAD_KERNEL_MAX_MIB: number;

async function load() {
  let gcsMemory: WebAssembly.Memory | null = null;
  const [occt, planegcs] = await Promise.all([
    // The kernel's own memory, so that an allocation past this Worker's share fails inside the kernel (a 503
    // `kernel_unavailable`) instead of the isolate passing 128 MB.
    loadOcct({ module: occtModule as WebAssembly.Module, memory: new WebAssembly.Memory({ initial: CAD_KERNEL_MIN_MIB * 16, maximum: CAD_KERNEL_MAX_MIB * 16 }) }),
    init_planegcs_module({
      instantiateWasm: (imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) => {
        WebAssembly.instantiate(planegcsModule as WebAssembly.Module, imports).then((instance) => {
          gcsMemory = Object.values(instance.exports).find((e): e is WebAssembly.Memory => e instanceof WebAssembly.Memory) ?? null;
          done(instance, planegcsModule as WebAssembly.Module);
        });
        return {};
      },
    } as never) as Promise<{ GcsSystem: new () => unknown }>,
  ]);
  const gcs = new GcsApiImpl(() => new GcsWrapper(new planegcs.GcsSystem() as never));
  return { occt, gcs, gcsMemoryBytes: () => (gcsMemory as WebAssembly.Memory | null)?.buffer.byteLength ?? 0 };
}

export class CadKernel {
  private readonly object: KernelObject;

  constructor(state: { storage: { get<T>(key: string): Promise<T | undefined>; put<T>(key: string, value: T): Promise<void> } }) {
    this.object = new KernelObject(state.storage, { load, build: BUILD, maxMemoryBytes: CAD_KERNEL_MAX_MIB * 2 ** 20 });
  }

  fetch(request: Request): Promise<Response> {
    return this.object.fetch(request);
  }
}

export default {
  fetch: () => new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "content-type": "application/json" } }),
};
