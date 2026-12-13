/**
 * occt-wasm's binding hands every pointer into the kernel's memory to JavaScript as a signed 32-bit number (embind's
 * `int`). Past 2 GiB of kernel memory a pointer is negative, and every view of the heap at it is wrong: a typed array
 * at a negative offset throws ("Start offset -53005336 is outside the bounds of the buffer", a `makeCompound` of a
 * hall's 6,000 bodies), and `buffer.slice(negative, …)` silently reads from the end of the heap. Each method of the
 * module's classes that answers a pointer (`allocBytes`, `dataPtr`, `get…Ptr`) is wrapped once to answer it unsigned.
 */
const POINTER = /^(allocBytes|dataPtr|get\w*Ptr)$/;
const done = new WeakSet<object>();

export function unsignedPointers(module: Record<string, unknown>): number {
  let wrapped = 0;
  for (const name of Object.keys(module)) {
    const ctor = module[name];
    const proto = typeof ctor === "function" ? ((ctor as { prototype?: Record<string, unknown> }).prototype ?? undefined) : undefined;
    if (!proto || done.has(proto)) continue;
    done.add(proto);
    for (const key of Object.getOwnPropertyNames(proto)) {
      if (!POINTER.test(key)) continue;
      const method = proto[key];
      if (typeof method !== "function") continue;
      proto[key] = function (this: unknown, ...args: unknown[]) {
        const p = (method as (...a: unknown[]) => unknown).apply(this, args);
        return typeof p === "number" ? p >>> 0 : p;
      };
      wrapped++;
    }
  }
  return wrapped;
}
