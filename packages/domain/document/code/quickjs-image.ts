// A QUICKJS RUN WITHOUT PARSING THE SDK — parsing the context script is most of a short run (54 of 74 ms, 784 KB of
// script, docs/code-sandbox.md § in the browser). So the script is evaluated once, the WebAssembly memory that holds the
// result is kept as an image, and each run gets a new WebAssembly instance over wiped memory with the image copied in.
//
// A run shares nothing with the run before it: not an instance, not a byte of memory. A file that corrupts QuickJS from
// inside reaches only its own run's memory, which is wiped before the next run.
//
// The runtime and context objects hold pointers into the memory, so a run makes its own first, by the same calls as the
// image's. Those calls allocate the same addresses, and `restore` refuses when they did not.

import type { QuickJSContext, QuickJSRuntime, QuickJSWASMModule } from "quickjs-emscripten-core";
import { QUICKJS_LIMITS, type QuickJSSandbox } from "./quickjs-limits.js";

/** 16 MB. A run past it grows its memory, up to 2 GB; the heap's own bound stops the file first. */
const INITIAL_PAGES = 256;
const MAXIMUM_PAGES = 32768;

/** A new QuickJS instance over `memory`: the caller's, because the WebAssembly reaches each place differently. */
export type QuickJSInstantiate = (memory: WebAssembly.Memory) => Promise<QuickJSWASMModule>;

const newMemory = () => new WebAssembly.Memory({ initial: INITIAL_PAGES, maximum: MAXIMUM_PAGES });
const pointers = (runtime: QuickJSRuntime, context: QuickJSContext) => {
  const r = runtime as unknown as { rt: { value: number } }, c = context as unknown as { ctx: { value: number } };
  return { runtime: r.rt.value, context: c.ctx.value };
};

export interface QuickJSImages {
  /** The sandbox of one run. One at a time: the next call wipes the memory this one's run used. */
  next(): Promise<QuickJSSandbox>;
  /** A sandbox over memory of its own, which `next` never wipes: a file held open while other files run. */
  own(): Promise<QuickJSSandbox>;
}

/** Evaluate `context` once and keep the memory. Throws when the script does not evaluate. */
export async function quickJSImages(instantiate: QuickJSInstantiate, context: string): Promise<QuickJSImages> {
  const made = newMemory();
  const quickjs = await instantiate(made);
  const runtime = quickjs.newRuntime({ memoryLimitBytes: QUICKJS_LIMITS.memoryBytes, maxStackSizeBytes: QUICKJS_LIMITS.stackBytes, interruptHandler: () => false });
  const vm = runtime.newContext();
  vm.unwrapResult(vm.evalCode(context, "commandagi-context.js")).dispose();
  const at = pointers(runtime, vm);
  const whole = new Uint8Array(made.buffer);
  let end = whole.length;
  while (end > 0 && whole[end - 1] === 0) end--;
  const image = whole.slice(0, end);
  let memory = newMemory();
  const over = async (target: WebAssembly.Memory): Promise<QuickJSSandbox> => ({
    quickjs: await instantiate(target),
    context,
    image: {
      restore(r, c) {
        const now = pointers(r, c);
        if (now.runtime !== at.runtime || now.context !== at.context) return false;
        new Uint8Array(target.buffer).set(image);
        return true;
      },
      seed: () => crypto.getRandomValues(new Uint32Array(1))[0]!,
    },
  });
  return {
    async next() {
      // A run that grew its memory leaves a size the image's allocator never saw.
      if (memory.buffer.byteLength !== INITIAL_PAGES * 65536) memory = newMemory();
      else new Uint8Array(memory.buffer).fill(0);
      return over(memory);
    },
    own: () => over(newMemory()),
  };
}
