// A schema built on first use. Nearly every module of the api worker imports this package's barrel, and building
// its zod schemas at import cost about 50 ms of the worker's startup CPU (docs/deploy.md § startup CPU). A schema
// declared through `lazySchema` is built the first time any property of it is read (a parse, `.shape`, `.extend`,
// a schema that holds it being built), so a request pays only for the schemas it uses.
//
// The value stands in for the schema everywhere: `instanceof`, property reads and method calls reach the built
// schema, and methods run with the built schema as `this`. Only identity differs (`lazy === built` is false).

export function lazySchema<T extends object>(build: () => T): T {
  let built: T | undefined;
  const real = (): T => (built ??= build());
  const bound = new Map<PropertyKey, unknown>();
  return new Proxy({} as T, {
    get(_, key) {
      const target = real();
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      let fn = bound.get(key);
      if (fn === undefined || (fn as { raw?: unknown }).raw !== value) {
        const wrapped = (value as (...args: unknown[]) => unknown).bind(target) as ((
          ...args: unknown[]
        ) => unknown) & {
          raw?: unknown;
        };
        wrapped.raw = value;
        bound.set(key, (fn = wrapped));
      }
      return fn;
    },
    set: (_, key, value) => Reflect.set(real(), key, value),
    has: (_, key) => Reflect.has(real(), key),
    ownKeys: () => Reflect.ownKeys(real()),
    getOwnPropertyDescriptor(_, key) {
      const d = Reflect.getOwnPropertyDescriptor(real(), key);
      return d && { ...d, configurable: true };
    },
    getPrototypeOf: () => Reflect.getPrototypeOf(real()),
    defineProperty: (_, key, d) => Reflect.defineProperty(real(), key, d),
    deleteProperty: (_, key) => Reflect.deleteProperty(real(), key),
  });
}
