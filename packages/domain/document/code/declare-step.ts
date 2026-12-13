// AN EDIT THAT CHANGES WHAT A 3D DOCUMENT MAKES, DECLARED FROM THE RUN BEFORE IT — the graph a file held open
// (`./declare.ts` elementSession) declares after a step whose elements have another shape (a loop's count, a condition:
// elements added, removed or changed), read by the SDK only for the elements that changed (docs/code-sandbox.md § an
// edit that changes the shape).
//
// The SDK reads a 3D document's root children one by one (`declareThreeD`): each element is its node (a parameter, a
// plane, a slot, a feature), or an item of a list node (a fastener, a joint, an annotation) or of the bodies' node. So
// the elements of the two runs are matched by their tag and their id, those equal in both keep the nodes of the run
// before, and only the others are read: in a part of their own (the new root's, so its id, name and built-in planes
// are said again), with the elements of each list node one of them writes. The nodes are then put in the order
// `declareThreeD` puts them, and the left-hand list (`presentation`) is made again from the features' order. Null
// wherever this cannot be said exactly (a part that became an assembly, an element the SDK would refuse, two elements
// that claim one id): the caller declares the whole tree, still without a compile.
//
// PURE: elements and graphs in, a graph or null out. Runs inside the sandbox, where the elements are.

import * as design from "commandagi/src/design/index";
import type { OpGraph } from "../graph/types.js";
import { CODE_OP } from "../graph/code.js";
import { elementChanges, endsWith, placesOf, sharedInto, type ElementChange, type SharedItems } from "./element-changes.js";

type El = design.DesignElement;
type Nodes = Record<string, { id: string; type: string; inputs: Record<string, unknown>; meta?: Record<string, unknown>; [k: string]: unknown }>;
/** A graph as `declareThreeD` makes it: before `boundGraph`, its sources the element indices the run counted. */
export type RawGraph = { id: string; nodes: Nodes; meta?: Record<string, unknown> };

/**
 * What the step changed in the graph: nodes added, removed, and kept under their id but read again or with numbers set
 * (`changed`); and how many elements the SDK read (`read`) and how many had only their numbers set (`set`).
 */
export interface StepPatch {
  added: string[];
  removed: string[];
  changed: string[];
  read: number;
  set: number;
}

const FEATURES = new Set(design.THREED_FEATURES);
const LISTS = design.THREED_LISTS;
const LIST_NODES = new Set(Object.values(LISTS).map((l) => l.node));
const BUILTINS = Object.keys(design.BUILTIN_PLANES);

/**
 * The nodes of the run before a step changed in place: a shared node's items as the step makes them (`shared`), then each
 * number set (`sets`: its path in the node's inputs, and its value).
 */
export type NodeSets = Record<string, { shared?: SharedItems; sets?: { path: (string | number)[]; now: number }[] }>;

/** The root's children as the SDK reads them (`childElements`); null for a child that is not an element (it refuses). */
export function childrenOf(children: unknown): El[] | null {
  const out: El[] = [];
  let bad = false;
  const walk = (c: unknown) => {
    if (c === null || c === undefined || typeof c === "boolean" || typeof c === "string" || typeof c === "number") return;
    if (Array.isArray(c)) return c.forEach(walk);
    if (design.isElement(c)) out.push(c);
    else bad = true;
  };
  walk(children);
  return bad ? null : out;
}

/** What an element is to the declaration: its node's id, whether that node is shared (a list's, the bodies'), its phase. */
function role(el: El): { id: string; group: string | null; phase: "own" | "feature" | "list" | "body" } | null {
  const p = el.props;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  if (el.type === "parameter" || el.type === "slot") {
    const id = str(p.name);
    return id ? { id, group: el.type === "slot" && LIST_NODES.has(id) ? `list:${id}` : null, phase: "own" } : null;
  }
  if (el.type === "plane") {
    const id = str(p.id);
    return id ? { id, group: null, phase: "own" } : null;
  }
  if (el.type === "body") return { id: "bodyMeta", group: "body", phase: "body" };
  const list = LISTS[el.type];
  if (list) return { id: list.node, group: `list:${list.node}`, phase: "list" };
  if (FEATURES.has(el.type) || el.type === "feature") {
    const id = str(p.id);
    return id ? { id, group: null, phase: "feature" } : null;
  }
  return null;
}

/** An element's place among its run's children: its tag and its id (or name), the key of its match in the other run. */
const keyOf = (el: El) => described(el).key;

/**
 * Each element's role and key, kept with the element: a drag steps from each run to the next, so the run before's
 * elements are described once (an element is the run's own object and never changes).
 */
const descriptions = new WeakMap<object, { role: ReturnType<typeof role>; key: string }>();
function described(el: El): { role: ReturnType<typeof role>; key: string } {
  let d = descriptions.get(el);
  if (!d) descriptions.set(el, (d = { role: role(el), key: `${el.type}\0${String(el.props.id ?? el.props.name ?? "")}` }));
  return d;
}

/**
 * Whether the elements inside two runs' element of one shape say the same places (`source`): a helper's elements are
 * marked by their number in its record, which moves when an element of another shape before them made more or fewer.
 */
function sameSources(a: unknown, b: unknown): boolean {
  if (Array.isArray(a)) return Array.isArray(b) && a.every((x, i) => sameSources(x, b[i]));
  if (!design.isElement(a)) return true;
  // An element holds elements only as its children (the SDK refuses one in any other prop: it is no plain data).
  return design.isElement(b) && same(a.source, b.source) && sameSources(a.props.children, b.props.children);
}

/** Whether two values two runs made are the same (functions are: each run makes its own). */
function same(x: unknown, y: unknown): boolean {
  if (x === y) return true;
  const t = typeof x;
  if (t !== typeof y) return false;
  if (t === "number") return Object.is(x, y);
  if (t === "function") return true;
  if (t !== "object" || x === null || y === null) return false;
  if (Array.isArray(x) || Array.isArray(y)) {
    if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) if (!same(x[i], y[i])) return false;
    return true;
  }
  if (Object.getPrototypeOf(x) !== Object.getPrototypeOf(y)) return false;
  const ox = x as Record<string, unknown>, oy = y as Record<string, unknown>;
  const kx = Object.keys(ox), ky = Object.keys(oy);
  if (kx.length !== ky.length) return false;
  for (let i = 0; i < kx.length; i++) if (ky[i] !== kx[i] || !same(ox[kx[i]!], oy[kx[i]!])) return false;
  return true;
}

/** The left-hand list `declareThreeD` makes (`presentationOf`): the features' order, the root's groups and rollback. */
function presentationOf(root: El, order: string[]): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  if (order.length) out.order = order;
  const features = new Set(order);
  const groups = root.props.groups;
  // `declareStep` takes only a root whose groups are well formed.
  if (Array.isArray(groups)) {
    out.groups = groups.map((g: { id: string; name: string; members: string[]; collapsed?: boolean }) => {
      for (const m of g.members) if (!features.has(m)) throw new Error("a group names no feature");
      return { id: g.id, name: g.name, members: [...g.members], ...(g.collapsed === true ? { collapsed: true } : {}) };
    });
  }
  const rollback = root.props.rollback;
  if (rollback !== undefined) {
    if (typeof rollback !== "string" || !features.has(rollback)) throw new Error("the rollback names no feature");
    out.rollback = rollback;
  }
  return Object.keys(out).length ? out : null;
}

/** What each element of a run's root made, compared with the element of the same tag and id in the run before. */
export type Compared = Map<El, ElementChange[] | null>;

/**
 * The numbers that differ between two runs of a 3D document (`./element-changes.ts` elementChanges, as the SDK reads the
 * root: its props, then its children flattened), or null when they have another shape; and each child's own comparison
 * with its match by tag and id (`known`), so a step of another shape compares each element once (`declareStep`).
 * `markersMoved`: whether the elements helpers made may be numbered otherwise in the two runs (each is marked by its
 * number in its helper's record); false when the records made the same elements in the same order.
 */
export function compareRuns(a: El, b: El, markersMoved = true): { changes: ElementChange[] | null; known: Compared } {
  const known: Compared = new Map();
  const root = elementChanges({ ...a, props: { ...a.props, children: null } }, { ...b, props: { ...b.props, children: null } });
  const was = childrenOf(a.props.children), is = childrenOf(b.props.children);
  if (!was || !is) return { changes: null, known };
  const by = new Map<string, El | null>();
  for (const el of was) by.set(keyOf(el), by.has(keyOf(el)) ? null : el);
  // One shape: the same children in the same places, each of one shape (its helpers' elements then have the same numbers).
  let aligned = root !== null && was.length === is.length;
  const out: ElementChange[] = root ? [...root] : [];
  const name = typeof b.props.id === "string" ? b.props.id : typeof b.props.name === "string" ? b.props.name : null;
  for (let i = 0; i < is.length; i++) {
    const el = is[i]!, old = by.get(keyOf(el));
    const changes = old ? elementChanges(old, el) : null;
    known.set(el, changes);
    if (!aligned) continue;
    if (!changes || old !== was[i]) aligned = false;
    // As one comparison of the whole tree names them: under the root's id or name.
    else for (const c of changes) out.push(name === null ? c : { ...c, ids: [name, ...c.ids] });
  }
  if (aligned) return { changes: out, known };
  // Another shape: an element whose own shape is the same may hold a helper's elements under other numbers
  // (`markersMoved`: the helpers made other elements, or in another order).
  if (markersMoved) {
    const back = new Map(is.map((el) => [el, by.get(keyOf(el))]));
    for (const [el, changes] of known) if (changes && !sameSources(back.get(el), el)) known.set(el, null);
  }
  return { changes: null, known };
}


/**
 * Where each number that changed between an element's two runs is set in its node (the run before's), when its
 * elements have one shape and each number is held at exactly one place: the node of its id (or the list item, or the
 * body, of its id), at a path ending with its prop, under the ids of the elements inside it (a sketch's points), holding
 * the old number. Null else: the SDK reads it again (a number it converts, copies or computes from).
 */
function numbersOf(changes: ElementChange[], el: El, r: { id: string; group: string | null; phase: string }, kept: Nodes): { node: string; path: (string | number)[]; now: number }[] | null {
  const node = kept[r.id];
  if (!node) return null;
  const own = String(el.props.id ?? el.props.name ?? "");
  // Where the element's own value is in its node: the node's inputs, or (a list's or the bodies') its item there.
  let scope: unknown = node.inputs, prefix: (string | number)[] = [];
  if (r.phase === "body") [scope, prefix] = [node.inputs[own], [own]];
  else if (r.phase === "list") {
    const port = LISTS[el.type]!.port, list = node.inputs[port];
    const i = Array.isArray(list) ? list.findIndex((x) => (x as { id?: unknown })?.id === own) : -1;
    if (i < 0) return null;
    [scope, prefix] = [(list as unknown[])[i], [port, i]];
  }
  const out: { node: string; path: (string | number)[]; now: number }[] = [];
  const at = new Set<string>();
  for (const c of changes) {
    if (c.ids[0] !== own || !c.prop.length) return null;
    const under = c.ids.slice(1);
    // A slot's `value` is its node's inputs when it is an object (`<slot name value>`).
    const tails = c.prop[0] === "value" && c.prop.length > 1 ? [c.prop, c.prop.slice(1)] : [c.prop];
    const places = placesOf(scope, c.was, prefix, []).filter((p) => tails.some((t) => endsWith(p, t) && under.every((id) => p.slice(0, -t.length).includes(id))));
    if (places.length !== 1) return null;
    const key = JSON.stringify(places[0]);
    if (at.has(key)) return null;
    at.add(key);
    out.push({ node: r.id, path: places[0]!, now: c.now });
  }
  return out;
}

/**
 * Why a step is not declared from the run before (the measurements): a part that became an assembly, the root's groups, a child that is not an
 * element, an element the SDK does not read, two with one tag and id, an id claimed twice, the SDK refused the elements
 * read, a node not found, a built-in plane, the left-hand list, a wire to no node.
 */
export type StepRefusal = "root" | "groups" | "children" | "element" | "twice" | "claimed" | "refused" | "node" | "plane" | "presentation" | "wires";

/**
 * The graph the tree `now` declares, from the graph `before` declared and its tree: only the elements that differ are
 * read by the SDK. Null where that is not exactly what `declareThreeD(now)` makes: the caller then reads the whole tree.
 */
export function declareStep(before: { tree: El; graph: RawGraph }, now: El, name: string, why?: (reason: StepRefusal) => void, known?: Compared): { graph: RawGraph; patch: StepPatch; sets: NodeSets } | null {
  const no = (reason: StepRefusal) => {
    why?.(reason);
    return null;
  };
  const a = before.tree;
  if (a.type !== now.type) return no("root");
  // A root whose groups or rollback are not what `declareThreeD` takes is refused there: it is read whole.
  if (now.props.groups !== undefined && (!Array.isArray(now.props.groups) || now.props.groups.some((g: unknown) => !g || typeof g !== "object" || typeof (g as { id?: unknown }).id !== "string" || !(g as { id: string }).id || typeof (g as { name?: unknown }).name !== "string" || !Array.isArray((g as { members?: unknown }).members)))) return no("groups");
  const was = childrenOf(a.props.children), is = childrenOf(now.props.children);
  if (!was || !is) return no("children");
  const roles = new Map<El, NonNullable<ReturnType<typeof role>>>();
  const index = (els: El[]) => {
    const by = new Map<string, El>();
    for (const el of els) {
      const r = described(el).role;
      if (!r) return no("element");
      roles.set(el, r);
      const k = keyOf(el);
      if (by.has(k)) return no("twice");
      by.set(k, el);
    }
    return by;
  };
  const wasBy = index(was), isBy = index(is);
  if (!wasBy || !isBy) return no("element");
  // What each run claims: an id written by two elements (but a shared list's or the bodies') the SDK refuses.
  const claims = (els: El[]) => {
    const own = new Set<string>();
    for (const el of els) {
      const r = roles.get(el)!;
      if (r.group && r.phase !== "own") continue;
      if (own.has(r.id)) return no("claimed");
      own.add(r.id);
    }
    return own;
  };
  const wasOwn = claims(was), isOwn = claims(is);
  if (!wasOwn || !isOwn) return no("claimed");
  // A list node's or the bodies' id claimed by an element of another kind is refused by the SDK.
  for (const el of is) {
    const r = roles.get(el)!;
    if (r.phase === "list" && isOwn.has(r.id) && !is.some((s) => s.type === "slot" && s.props.name === r.id)) return no("claimed");
    if (r.phase === "body" && isOwn.has("bodyMeta")) return no("claimed");
  }
  // The elements read again: each not in the run before, or not the same there, but one whose numbers alone changed and
  // each is held at one place of its node (set there, as an edit of one number is: `./literal-edit.ts`). A shared node
  // (a list, the bodies) whose items are the same ones in the same order takes the items read again in their places
  // (`parts`); one with an item added, removed or moved, or whose slot changed, is read whole (`groups`).
  const kept = before.graph.nodes;
  const dirty = new Set<El>();
  const groups = new Set<string>();
  const parts = new Set<string>();
  const plans = new Map<El, { node: string; path: (string | number)[]; now: number }[]>();
  for (const el of is) {
    const old = wasBy.get(keyOf(el));
    // The numbers that differ between its two runs (none: the same element), or null: another shape, or written elsewhere.
    const changes = known?.has(el) ? known.get(el)! : old && sameSources(old, el) ? elementChanges(old, el) : null;
    if (changes && !changes.length) continue;
    const r = roles.get(el)!;
    const plan = changes ? numbersOf(changes, el, r, kept) : null;
    if (plan) {
      plans.set(el, plan);
      continue;
    }
    dirty.add(el);
    if (r.group) (r.phase === "own" ? groups : parts).add(r.group);
  }
  for (const el of was) {
    if (isBy.has(keyOf(el))) continue;
    const g = roles.get(el)!.group;
    if (g) parts.add(g);
  }
  // Each shared node's items, in order, in each run: one pass over each.
  const membersOf = (els: El[]) => {
    const by = new Map<string, string[]>();
    for (const el of els) {
      const g = roles.get(el)!.group;
      if (g) (by.get(g) ?? by.set(g, []).get(g)!).push(keyOf(el));
    }
    return by;
  };
  const wasMembers = membersOf(was), isMembers = membersOf(is);
  const nodeOf = (g: string) => (g === "body" ? "bodyMeta" : g.slice("list:".length));
  for (const g of new Set([...wasMembers.keys(), ...isMembers.keys()])) {
    const a = wasMembers.get(g) ?? [], b = isMembers.get(g) ?? [];
    if (a.length === b.length && a.every((k, i) => k === b[i])) continue;
    // Items added, removed or moved: their node is made again from its items, so a number set at an item's old place
    // is set by reading the item again. A node that is new, or has no item left, is read whole.
    parts.add(g);
    if (!a.length || !b.length || !kept[nodeOf(g)]) groups.add(g);
    for (const [el, plan] of plans) if (roles.get(el)!.group === g && roles.get(el)!.phase !== "body") {
      plans.delete(el);
      dirty.add(el);
    }
  }
  const sets = [...plans.values()].flat();
  const numbered = plans.size;
  const read = is.filter((el) => dirty.has(el) || (roles.get(el)!.group !== null && groups.has(roles.get(el)!.group!)));
  let sub: RawGraph;
  try {
    const { groups: _g, rollback: _r, ...props } = now.props;
    sub = design.declareThreeD({ ...now, props: { ...props, children: read } }, name) as RawGraph;
  } catch {
    return no("refused");
  }
  const nodes: Nodes = {};
  const changed: string[] = [];
  // The nodes whose numbers are set: a copy of the run before's, each number at its place.
  const setIn = new Map<string, typeof sets>();
  for (const x of sets) setIn.set(x.node, [...(setIn.get(x.node) ?? []), x]);
  // A shared node read in part: its items as the step makes them, kept ones from the node before.
  const partOf = new Map<string, SharedItems>();
  for (const g of parts) {
    if (groups.has(g)) continue;
    const members = is.filter((el) => roles.get(el)!.group === g && roles.get(el)!.phase !== "own");
    const id = nodeOf(g), read = sub.nodes[id];
    if (g === "body") {
      partOf.set(id, { bodies: members.map((el) => [String(el.props.id), dirty.has(el) ? (read?.inputs[String(el.props.id)] ?? null) : null]) });
      continue;
    }
    const lists: NonNullable<SharedItems["lists"]> = {};
    for (const [, l] of Object.entries(LISTS)) if (l.node === id) lists[l.port] ??= [];
    for (const el of members) {
      const port = LISTS[el.type]!.port, own = String(el.props.id);
      const item = dirty.has(el) ? (read?.inputs[port] as { id?: unknown }[] | undefined)?.find((x) => x?.id === own) : undefined;
      if (dirty.has(el) && item === undefined) return no("node");
      lists[port]!.push(item !== undefined ? { item } : { keep: own });
    }
    partOf.set(id, { lists });
  }
  // A shared node's sources as the step makes them: each item's, read again or kept.
  const sourcesOf = (id: string, g: SharedItems): Record<string, unknown> | undefined => {
    const was = kept[id]?.meta?.sources as Record<string, unknown> | undefined, now = sub.nodes[id]?.meta?.sources as Record<string, unknown> | undefined;
    const out: Record<string, unknown> = {};
    const add = (key: string, fresh: boolean) => {
      const v = fresh ? now?.[key] : was?.[key];
      if (v !== undefined) out[key] = v;
    };
    if (g.bodies) for (const [bodyId, item] of g.bodies) add(bodyId, item !== null);
    else
      for (const el of is) {
        const l = LISTS[el.type];
        if (l?.node === id) add(`${l.kind ?? el.type}:${String(el.props.id)}`, dirty.has(el));
      }
    return Object.keys(out).length ? out : undefined;
  };
  const setOnly: NodeSets = {};
  const take = (id: string, fresh: boolean): boolean => {
    let n = fresh ? sub.nodes[id] : kept[id];
    if (!n) return false;
    const set = fresh ? undefined : setIn.get(id);
    const part = fresh ? undefined : partOf.get(id);
    if (set || part) {
      // A copy of what the edit writes in, and only that: the run before's node stays as it was.
      const copies = new Set<object>();
      const own = <T>(o: T): T => {
        if (copies.has(o as object)) return o;
        const c = (Array.isArray(o) ? o.slice() : { ...(o as object) }) as T;
        copies.add(c as object);
        return c;
      };
      n = own(n);
      n.inputs = own(n.inputs);
      if (part) {
        if (!sharedInto(n.inputs, part)) return false;
        const { sources: _s, ...meta } = n.meta ?? {};
        const sources = sourcesOf(id, part);
        n.meta = { ...meta, ...(sources ? { sources } : {}) };
        if (!Object.keys(n.meta).length) delete n.meta;
      }
      for (const x of set ?? []) {
        let o = n.inputs as Record<string | number, unknown>;
        for (const k of x.path.slice(0, -1)) o = o[k] = own(o[k] as Record<string | number, unknown>);
        o[x.path[x.path.length - 1]!] = x.now;
      }
    }
    nodes[id] = n;
    if ((fresh || set || part) && kept[id]) changed.push(id);
    if ((set || part) && kept[id])
      setOnly[id] = {
        ...(part ? { shared: part } : {}),
        ...(set ? { sets: set.map(({ path, now }) => ({ path, now })) } : {}),
      };
    return true;
  };
  const freshGroup = (r: { group: string | null }) => r.group !== null && groups.has(r.group);
  // The order `declareThreeD` puts them in: parameters, planes and slots as written; features as written; the built-in
  // planes no element claims; each list node no slot made, by its first item; the bodies.
  for (const el of is) {
    const r = roles.get(el)!;
    if (r.phase === "own" && !take(r.id, dirty.has(el) || freshGroup(r))) return no("node");
  }
  const order: string[] = [];
  for (const el of is) {
    const r = roles.get(el)!;
    if (r.phase !== "feature") continue;
    if (!take(r.id, dirty.has(el))) return no("node");
    order.push(r.id);
  }
  const builtins = now.props.builtinPlanes === undefined ? new Set(BUILTINS) : new Set(now.props.builtinPlanes as string[]);
  for (const id of BUILTINS) {
    if (isOwn.has(id) || !builtins.has(id)) continue;
    // A built-in plane no element claims: the part read again holds it (the root's `builtinPlanes` may have changed).
    if (!sub.nodes[id]) return no("plane");
    nodes[id] = sub.nodes[id];
  }
  for (const el of is) {
    const r = roles.get(el)!;
    if (r.phase === "list" && !nodes[r.id] && !take(r.id, freshGroup(r))) return no("node");
  }
  if (is.some((el) => roles.get(el)!.phase === "body") && !take("bodyMeta", groups.has("body"))) return no("node");
  let presentation: Record<string, unknown> | null;
  try {
    presentation = presentationOf(now, order);
  } catch {
    return no("presentation");
  }
  // The root's own (its id, name and view fields) as the part read again says them: the root's props may have changed.
  const { presentation: _p, ...view } = sub.meta ?? {};
  const graph: RawGraph = { id: sub.id, nodes, meta: { ...view, ...(presentation ? { presentation } : {}) } };
  if (design.checkIR(graph as never).length) return no("wires");
  return {
    graph,
    patch: { added: Object.keys(nodes).filter((id) => !kept[id]), removed: Object.keys(kept).filter((id) => !nodes[id]), changed, read: read.length, set: numbered },
    sets: setOnly,
  };
}

/** The whole tree read by the SDK, as `declarationOf` reads a 3D document (`declareThreeD`, then `checkIR`). */
export function declareWhole(tree: El, name: string): RawGraph {
  const graph = design.declareThreeD(tree, name) as RawGraph;
  const problems = design.checkIR(graph as never);
  if (problems.length) throw new Error(`the declared graph is not well formed: ${problems.slice(0, 5).join("; ")}`);
  return graph;
}

/** A copy of a raw graph `boundGraph` may change (it resolves a code node's source), the rest shared. */
export function boundable(graph: RawGraph): OpGraph {
  const nodes: Nodes = {};
  for (const [id, n] of Object.entries(graph.nodes)) nodes[id] = n.type === CODE_OP ? { ...n, inputs: { ...n.inputs } } : n;
  return { ...graph, nodes } as unknown as OpGraph;
}
