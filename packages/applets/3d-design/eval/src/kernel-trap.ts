// A trap of the 3D kernel's WebAssembly: an allocation OCCT could not make (`std::bad_alloc`, a memory that cannot grow
// past its maximum), or a WebAssembly trap after it (`unreachable`, `memory access out of bounds`). occt-wasm wraps each
// call's error as an OcctError with the trap's words, and the rebuild records it as the failure of one feature, so a
// trap looks like a refused feature. It is not: the kernel's heap may be damaged, and every later call on it can be
// wrong or fail (2026-11-13: after a fuse trapped at its memory's maximum, a 10 × 20 × 30 box failed with "makeBox:
// memory access out of bounds"). So the kernel is watched at its boundary (`watchTraps`), and a kernel that trapped is
// replaced by a fresh WebAssembly instance before the next call (./kernel.ts `getKernel`; ./engine.ts answers
// `restart`, and its host starts another).
import type { OcctKernel } from "occt-wasm";

/** The words of a WebAssembly trap or an out-of-memory, as V8, Emscripten and OCCT say them. */
const TRAP_WORDS = /\bunreachable\b|memory access out of bounds|bad_alloc|out of memory|cannot enlarge memory|Aborted\(|divide by zero|integer overflow|invalid conversion to integer|function signature mismatch|table index is out of bounds|call stack/i;

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Whether an error is a trap of the kernel (or names one: a feature's failure that carries its words). */
export const isKernelTrap = (e: unknown): boolean => e instanceof WebAssembly.RuntimeError || TRAP_WORDS.test(messageOf(e));

/** Whether a text (a feature's failure, a build's refusal) names a trap of the kernel. */
export const namesKernelTrap = (text: string): boolean => TRAP_WORDS.test(text);

export interface WatchedKernel {
  /** The kernel, each call of it watched: use it in place of the kernel given. */
  occt: OcctKernel;
  /** The first trap a call of the kernel threw (its operation and words), or null while it has not trapped. */
  trap(): string | null;
}

/**
 * The kernel with every method call watched: the first call that throws a trap is recorded, and the error is thrown on
 * as it was (the caller's handling is unchanged). A trap is never cleared: the kernel is replaced instead.
 */
export function watchTraps(occt: OcctKernel): WatchedKernel {
  let trapped: string | null = null;
  const wrapped = new Map<PropertyKey, unknown>();
  const proxy = new Proxy(occt, {
    get(target, key) {
      // The target as `this`: occt-wasm's kernel keeps its module in a private field, which a proxy does not have.
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      let fn = wrapped.get(key) as ((...args: unknown[]) => unknown) | undefined;
      if (!fn) {
        const seen = (e: unknown) => {
          if (!trapped && isKernelTrap(e)) trapped = `${String(key)}: ${messageOf(e)}`.slice(0, 300);
        };
        fn = (...args: unknown[]) => {
          try {
            const out = (value as (...a: unknown[]) => unknown).apply(target, args);
            // An async call (a STEP read) rejects instead of throwing: watched the same, its rejection left to the caller.
            if (out instanceof Promise) out.catch(seen);
            return out;
          } catch (e) {
            seen(e);
            throw e;
          }
        };
        wrapped.set(key, fn);
      }
      return fn;
    },
  });
  return { occt: proxy, trap: () => trapped };
}
