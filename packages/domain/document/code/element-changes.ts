// THE ELEMENTS A 3D DOCUMENT IN CODE MAKES, AND WHAT CHANGED BETWEEN TWO RUNS OF IT — the value trace of an edit
// (`./literal-edit.ts` elementEditGraph; docs/code-sandbox.md § an edit of one number). A run of the file's own code
// (`./declare.ts` elementSession) makes its elements; every number that differs between two runs of one shape was
// computed by that code, through any arithmetic, helper or loop. Shared by the sandbox's context (where the runs are
// compared, so only the changes leave it) and the page.
//
// PURE: data in, data out.

export type ChangePath = (string | number)[];
/** One number that differs: the ids (or names) of its element and those above it, its prop's path, its two values. */
export interface ElementChange {
  ids: string[];
  prop: ChangePath;
  was: number;
  now: number;
}
type Element = { $$design: "element"; type: string; props: Record<string, unknown>; key?: unknown };
const isElement = (v: unknown): v is Element => !!v && typeof v === "object" && (v as { $$design?: unknown }).$$design === "element";
const nameOf = (p: Record<string, unknown>) => (typeof p.id === "string" ? p.id : typeof p.name === "string" ? p.name : null);

/**
 * Every number that differs between two element trees a file's runs made (the SDK's elements, as its JSX runtime makes
 * them), with the ids of its element and those above it (an element is named by its id, else by its name: a
 * `<parameter>` is its node by name); null when the shapes differ: another element, type, key, id or name, prop, child,
 * or any value that is not a number. A function is the same function in both (each run makes its own).
 */
export function elementChanges(a: unknown, b: unknown): ElementChange[] | null {
  const out: ElementChange[] = [];
  // The prop path of the value compared now, within its element (kept as one stack: a path is copied only for a change).
  let path: ChangePath = [];
  const value = (x: unknown, y: unknown, owner: string[]): boolean => {
    if (x === y) return true;
    const t = typeof x;
    if (t !== typeof y) return false;
    if (t === "number") {
      if (!Object.is(x, y)) out.push({ ids: owner, prop: path.slice(), was: x as number, now: y as number });
      return true;
    }
    if (t === "function") return true;
    if (t !== "object" || x === null || y === null) return false;
    if (isElement(x) || isElement(y)) return isElement(x) && isElement(y) && element(x, y, owner);
    if (Array.isArray(x) || Array.isArray(y)) {
      if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return false;
      for (let i = 0; i < x.length; i++) {
        path.push(i);
        const same = value(x[i], y[i], owner);
        path.pop();
        if (!same) return false;
      }
      return true;
    }
    if (Object.getPrototypeOf(x) !== Object.getPrototypeOf(y)) return false;
    const ox = x as Record<string, unknown>, oy = y as Record<string, unknown>;
    const kx = Object.keys(ox), ky = Object.keys(oy);
    if (kx.length !== ky.length) return false;
    for (let i = 0; i < kx.length; i++) {
      const k = kx[i]!;
      if (ky[i] !== k) return false;
      path.push(k);
      const same = value(ox[k], oy[k], owner);
      path.pop();
      if (!same) return false;
    }
    return true;
  };
  const element = (x: Element, y: Element, ids: string[]): boolean => {
    const pa = x.props ?? {}, pb = y.props ?? {};
    if (x.type !== y.type || !Object.is(x.key, y.key) || pa.id !== pb.id) return false;
    const name = nameOf(pa);
    if (name !== nameOf(pb)) return false;
    const owner = name !== null ? [...ids, name] : ids;
    const kx = Object.keys(pa), ky = Object.keys(pb);
    if (kx.length !== ky.length) return false;
    const outer = path;
    path = [];
    try {
      for (let i = 0; i < kx.length; i++) {
        const k = kx[i]!;
        if (ky[i] !== k) return false;
        // The children are the element's, not a prop: their numbers have their own elements.
        if (k !== "children") path.push(k);
        const same = value(pa[k], pb[k], owner);
        if (k !== "children") path.pop();
        if (!same) return false;
      }
      return true;
    } finally {
      path = outer;
    }
  };
  return value(a, b, []) ? out : null;
}

/**
 * The number at `prop` of the element named `id` (by its id, else its name) in an element tree a file's run made, or
 * null: no such element holds a number there, or more than one does (a part's `<body>` shares its feature's id, and
 * holds other props). What an edit of one value asks of a run with other numbers (`./declare.ts` ElementSession
 * `values`): only that value is read, so a run that changes other elements' shape still answers.
 */
export function elementValue(tree: unknown, id: string, prop: ChangePath): number | null {
  let found: number | null = null, twice = false;
  const walk = (v: unknown): void => {
    if (twice) return;
    if (Array.isArray(v)) return v.forEach(walk);
    if (!isElement(v)) return;
    if (nameOf(v.props ?? {}) === id) {
      let at: unknown = v.props;
      for (const k of prop) at = at && typeof at === "object" ? (at as Record<string | number, unknown>)[k] : undefined;
      if (typeof at === "number" && Number.isFinite(at)) {
        if (found !== null) twice = true;
        found = at;
      }
    }
    walk(v.props?.children);
  };
  walk(tree);
  return twice ? null : found;
}

// ── Where a number is held in a node's inputs (`./literal-edit.ts`, `./declare-step.ts`) ─────────────────────────────

type Path = (string | number)[];
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object";

/** Every place under `value` that holds `n`, as paths (under `at`). One path stack: a path is copied only for a place. */
export function placesOf(value: unknown, n: number, at: Path, out: Path[]): Path[] {
  const path = at.slice();
  const walk = (v: unknown) => {
    if (typeof v === "number") {
      if (Object.is(v, n)) out.push(path.slice());
    } else if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        path.push(i);
        walk(v[i]);
        path.pop();
      }
    } else if (isObject(v)) {
      for (const k in v) {
        if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
        path.push(k);
        walk(v[k]);
        path.pop();
      }
    }
  };
  walk(value);
  return out;
}

/** Whether `path` ends with `tail`. */
export const endsWith = (path: Path, tail: Path) => tail.length <= path.length && tail.every((p, i) => path[path.length - tail.length + i] === p);

/** Set the value at `path` under `root`. */
export function setAt(root: unknown, path: Path, value: unknown): void {
  let o = root as Record<string | number, unknown>;
  for (const p of path.slice(0, -1)) o = o[p] as Record<string | number, unknown>;
  o[path[path.length - 1]!] = value;
}

/** Whether the path `at` under `root` passes through `name`: a key, or an item of a list whose `id` it is. */
export function named(root: unknown, at: Path, name: string): boolean {
  let v = root;
  for (const k of at) {
    v = (v as Record<string | number, unknown>)?.[k];
    if (k === name || (typeof k === "number" && isObject(v) && v.id === name)) return true;
  }
  return false;
}

/**
 * A shared node's items as a step makes them (a list node's lists, or the bodies' node): each list by its port, its
 * items in order, each kept from the node before by its id (`keep`) or as the part read again made it (`item`); the
 * bodies in order, each with its value read again, or null (kept). A port with no item is no port of the node.
 */
export type SharedItems = { lists?: Record<string, ({ keep: string } | { item: unknown })[]>; bodies?: [string, unknown][] };

/** `inputs` (a copy) with its shared items made as `shared` says (new lists); false when an item kept is not there. */
export function sharedInto(inputs: Record<string, unknown>, shared: SharedItems): boolean {
  if (shared.bodies) {
    const was = { ...inputs };
    for (const k of Object.keys(inputs)) delete inputs[k];
    for (const [id, item] of shared.bodies) {
      if (item === null && !(id in was)) return false;
      inputs[id] = item === null ? was[id] : item;
    }
    return true;
  }
  for (const [port, entries] of Object.entries(shared.lists ?? {})) {
    if (!entries.length) {
      delete inputs[port];
      continue;
    }
    const was = Array.isArray(inputs[port]) ? (inputs[port] as { id?: unknown }[]) : [];
    const list: unknown[] = [];
    for (const e of entries) {
      if ("item" in e) list.push(e.item);
      else {
        const at = was.find((x) => x?.id === e.keep);
        if (at === undefined) return false;
        list.push(at);
      }
    }
    inputs[port] = list;
  }
  return true;
}
