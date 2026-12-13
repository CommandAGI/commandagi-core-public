declare module "diff3" {
  interface Diff3Conflict<T> {
    a: T[];
    aIndex: number;
    o: T[];
    oIndex: number;
    b: T[];
    bIndex: number;
  }

  type Diff3Block<T> = { ok: T[] } | { conflict: Diff3Conflict<T> };

  export default function diff3Merge<T>(local: T[], base: T[], remote: T[]): Diff3Block<T>[];
}
