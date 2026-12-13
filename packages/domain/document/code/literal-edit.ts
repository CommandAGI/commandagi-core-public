// AN EDIT OF ONE NUMBER, WITHOUT A RUN — the graph a `.tsx` / `.jsx` file declares after an edit that changed only one
// number written as an element's literal attribute (`distance={6}` → `distance={7}`, `position={[0, 5, 0]}` →
// `position={[0, 6, 0]}`), made from the graph its last run declared (docs/code-sandbox.md § an edit of one number).
//
// A run in the page's sandbox is 4 to 8 times slower than in V8 (QuickJS is an interpreter; docs/research/
// 3d-performance.md § the code-run gap), and a drag writes one number per tick. So the write is answered from the
// graph in hand: the number is set at the one place of its node that holds it, and every span after the edit moves by
// the length the text changed. The caller still runs the file, after the answer, and takes the run's graph when it is
// not this one (`./session.ts` speculate). This module answers only where it can say the graph exactly; else null.
//
// The edit is said exactly when:
//   - the two texts differ inside one attribute's span, and both attributes read as literals of the same shape that
//     differ in one number (`./jsx-source.ts` literal);
//   - the attribute is in the source map of exactly one node (its `meta.source`, or one entry of its `meta.sources`), of
//     an element that ran once, and was read there as a literal;
//   - the node's inputs hold the old number at exactly one place whose path ends with the attribute's name and the
//     number's place inside it (`x`, `position.1`); an entry of `meta.sources` (`point:p1`) narrows it to the places
//     under its id. A number the SDK converts (degrees to radians), copies or computes from is not found once there, so
//     nothing is said.
//
// PURE: text and data in, a graph or null out.

import type { OpGraph } from "../graph/types.js";
import { literal } from "./jsx-source.js";
import { canonical } from "../graph/hash.js";
import { boundGraph, CODE_LIMITS, placedHelpers, placeSources } from "./runner.js";
import type { ElementStep } from "./declare.js";
import type { FileNumber } from "./file-numbers.js";
import { endsWith, named, placesOf, setAt, sharedInto } from "./element-changes.js";

type Prop = { start: number; end: number; literal?: boolean; value?: unknown };
type Src = { element?: number; evaluations?: number; props?: Record<string, Prop> };
type Path = (string | number)[];

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object";
const isSrc = (v: unknown): v is Src => isObject(v) && typeof v.element === "number";

/** An attribute's value as written: the expression inside `{…}`, or a quoted string. */
function attributeValue(text: string): { ok: true; value: unknown } | { ok: false } {
  const t = text.trim();
  return literal(t.startsWith("{") && t.endsWith("}") ? t.slice(1, -1) : t);
}

/** The one place where two literals of the same shape differ, when it is a number in both; else null. */
function oneNumber(a: unknown, b: unknown, at: Path = []): { path: Path; was: number; now: number } | null | false {
  if (typeof a === "number" && typeof b === "number") return Object.is(a, b) ? null : { path: at, was: a, now: b };
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    let found: { path: Path; was: number; now: number } | null = null;
    for (let i = 0; i < a.length; i++) {
      const d = oneNumber(a[i], b[i], [...at, i]);
      if (d === false || (d && found)) return false;
      if (d) found = d;
    }
    return found;
  }
  if (isObject(a) && isObject(b) && !Array.isArray(a) && !Array.isArray(b)) {
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length || keys.some((k, i) => Object.keys(b)[i] !== k)) return false;
    let found: { path: Path; was: number; now: number } | null = null;
    for (const k of keys) {
      const d = oneNumber(a[k], b[k], [...at, k]);
      if (d === false || (d && found)) return false;
      if (d) found = d;
    }
    return found;
  }
  return Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b) ? null : false;
}

/**
 * Move every span of a source map at or after `from` by `delta` (the spans are `{ start, end }` objects), and the column
 * of one that starts after the edit on the edit's line (`line`, from 1).
 */
function shiftSpans(v: unknown, from: number, delta: number, line: number): void {
  if (Array.isArray(v)) {
    for (const x of v) shiftSpans(x, from, delta, line);
    return;
  }
  if (!isObject(v)) return;
  if (typeof v.start === "number" && typeof v.end === "number") {
    if (v.start >= from) {
      if (v.line === line && typeof v.column === "number") v.column += delta;
      v.start += delta;
    }
    if (v.end >= from) v.end += delta;
  }
  for (const x of Object.values(v)) if (isObject(x)) shiftSpans(x, from, delta, line);
}

/**
 * The graph `after` declares, made from the graph `before` declared (`graph`), when `after` differs from it in one
 * number written as a literal attribute that maps to one place of one node; else null (the caller runs the file).
 */
export function literalEditGraph(path: string, before: string, graph: OpGraph, after: string): OpGraph | null {
  if (!/\.(tsx|jsx)$/i.test(path) || before === after) return null;
  // The one changed range: [at, endBefore) of `before` became [at, endAfter) of `after`.
  let at = 0;
  const shortest = Math.min(before.length, after.length);
  while (at < shortest && before.charCodeAt(at) === after.charCodeAt(at)) at++;
  let tail = 0;
  while (tail < shortest - at && before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)) tail++;
  const endBefore = before.length - tail;
  const delta = after.length - before.length;
  if (/\n/.test(before.slice(at, endBefore)) || /\n/.test(after.slice(at, after.length - tail))) return null;
  // The attribute whose span holds the change, in every node's source map.
  const hits: { node: string; key: string | null; name: string; prop: Prop; src: Src }[] = [];
  for (const [id, node] of Object.entries(graph.nodes)) {
    const meta = node.meta as { source?: unknown; sources?: Record<string, unknown> } | undefined;
    const look = (src: unknown, key: string | null) => {
      if (!isSrc(src) || !src.props) return;
      for (const [name, prop] of Object.entries(src.props))
        if (prop && typeof prop.start === "number" && prop.start <= at && endBefore <= prop.end) hits.push({ node: id, key, name, prop, src });
    };
    look(meta?.source, null);
    if (isObject(meta?.sources)) for (const [key, src] of Object.entries(meta.sources)) look(src, key);
  }
  if (hits.length !== 1) return null;
  const { node: nodeId, key, name, prop, src } = hits[0]!;
  if (!prop.literal || src.evaluations !== 1) return null;
  const was = attributeValue(before.slice(prop.start, prop.end));
  const now = attributeValue(after.slice(prop.start, prop.end + delta));
  if (!was.ok || !now.ok || JSON.stringify(was.value) !== JSON.stringify(prop.value)) return null;
  const changed = oneNumber(was.value, now.value);
  if (!changed) return null;
  const node = graph.nodes[nodeId]!;
  const tailPath: Path = [name, ...changed.path];
  const id = key?.slice(key.indexOf(":") + 1);
  const places = placesOf(node.inputs, changed.was, [], []).filter((p) => endsWith(p, tailPath) && (!id || p.slice(0, -tailPath.length).includes(id)));
  if (places.length !== 1) return null;
  const out = structuredClone(graph);
  const patched = out.nodes[nodeId]!;
  setAt(patched.inputs, places[0]!, changed.now);
  let line = 1;
  for (let i = before.indexOf("\n"); i !== -1 && i < at; i = before.indexOf("\n", i + 1)) line++;
  for (const n of Object.values(out.nodes)) if (n.meta) shiftSpans(n.meta, endBefore, delta, line);
  const meta = patched.meta as { source?: Src; sources?: Record<string, Src> };
  const kept = (key === null ? meta.source : meta.sources![key])!.props![name]!;
  kept.value = now.value;
  return out;
}

// ── An edit of a number that flows through the file's own code (helpers, loops, arithmetic) ───────────────────────
//
// The value trace. The file is held open in the sandbox, compiled once with its numbers read from a table
// (`./declare.ts` elementSession), and its own code runs again with the edited number's new value, without the SDK's
// reading of its elements into a graph (most of a run). The elements of the two runs are compared there
// (`./element-changes.ts`): every number that changed was computed by the file's code itself, through any arithmetic,
// helper or loop, so nothing is recomputed outside it. The edit is said when:
//   - the two element trees have one shape (the same elements, types, keys, ids, names, prop names and children, and
//     every value that is not a number the same): a number that changes a loop's count, a condition, a string or a
//     reference is refused, and the file runs;
//   - each changed number is held at exactly one place of the graph: the node of its element's id or name (or of the
//     nearest above it, under its own id), or an item of a list keyed by that id, at a path that ends with the prop's
//     name and the number's place in it, holding the old number. A number the SDK converts or copies is not found
//     once: refused;
//   - an element a shared helper made has its write-back record placed again from the after run's helper record (the
//     rates its run probed: the same probes run in the value trace).

/** Why an edit of the file's elements is not said (`elementEditGraph`): the kinds the measurements count. */
export type ElementRefusal = "text" | "shape" | "unplaced" | "helper";

/** The changed range of two texts with one edit: [at, endBefore) became [at, endBefore + delta); null if it holds a line break. */
function changedRange(before: string, after: string): { at: number; endBefore: number; delta: number; line: number } | null {
  let at = 0;
  const shortest = Math.min(before.length, after.length);
  while (at < shortest && before.charCodeAt(at) === after.charCodeAt(at)) at++;
  let tail = 0;
  while (tail < shortest - at && before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)) tail++;
  const endBefore = before.length - tail;
  if (/\n/.test(before.slice(at, endBefore)) || /\n/.test(after.slice(at, after.length - tail))) return null;
  let line = 1;
  for (let i = before.indexOf("\n"); i !== -1 && i < at; i = before.indexOf("\n", i + 1)) line++;
  return { at, endBefore, delta: after.length - before.length, line };
}

const NUMBER_TEXT = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/**
 * The numbers of a file held open (`./declare.ts` elementSession) as `after` writes them, when `after` is `before` with
 * one of them written anew: their places in `after` and their values. Null when the edit is anywhere else (a number the
 * session does not move, another word): the file is opened again, or runs.
 */
export function numbersAfter(numbers: readonly FileNumber[], before: string, after: string): FileNumber[] | null {
  const range = changedRange(before, after);
  if (!range) return null;
  const at = numbers.findIndex((n) => n.start <= range.at && range.endBefore <= n.end);
  if (at < 0) return null;
  const n = numbers[at]!;
  const text = after.slice(n.start, n.end + range.delta);
  if (!NUMBER_TEXT.test(text) || !Number.isFinite(Number(text))) return null;
  return numbers.map((m, i) => (i < at ? m : i === at ? { ...m, end: m.end + range.delta, value: Number(text) } : { ...m, start: m.start + range.delta, end: m.end + range.delta }));
}

/**
 * The graph `after` declares, made from the graph `before` declared (`graph`) and the value trace of the edit (`step`:
 * the numbers of the elements that changed, and each run's helper record), when every number the edit changed is held
 * at one place of the graph; else why not (`ElementRefusal`), and the file runs.
 */
export function elementEditGraph(path: string, before: string, graph: OpGraph, after: string, step: ElementStep): OpGraph | ElementRefusal {
  if (!/\.(tsx|jsx|ts|js)$/i.test(path) || before === after) return "text";
  const range = changedRange(before, after);
  if (!range) return "text";
  if (!step.changes) return "shape";
  const out = structuredClone(graph);
  for (const c of step.changes) {
    // The node of the element's id, else of the nearest id above it, under the element's own ids.
    let places: { node: string; path: Path }[] = [];
    for (let k = c.ids.length - 1; k >= 0 && !places.length; k--) {
      const node = graph.nodes[c.ids[k]!];
      if (!node) continue;
      const under = c.ids.slice(k + 1);
      // A slot's `value` is its node's inputs (`<slot name value>`): the path under it, in the element's own node.
      const tails = k === c.ids.length - 1 && c.prop[0] === "value" && c.prop.length > 1 ? [c.prop, c.prop.slice(1)] : [c.prop];
      places = placesOf(node.inputs, c.was, [], [])
        .filter((p) => tails.some((t) => endsWith(p, t) && under.every((id) => p.slice(0, -t.length).includes(id))))
        .map((p) => ({ node: c.ids[k]!, path: p }));
    }
    // Else anywhere in the graph, under the element's own name: a list of a document's parts keyed by name
    // (`bodyMeta`), or a list of items each with its id (`fasteners`).
    const own = c.ids.at(-1);
    if (!places.length && own !== undefined)
      for (const [id, node] of Object.entries(graph.nodes))
        for (const p of placesOf(node.inputs, c.was, [], []))
          if (endsWith(p, c.prop) && named(node.inputs, p.slice(0, -c.prop.length), own)) places.push({ node: id, path: p });
    if (!c.prop.length || places.length !== 1) return "unplaced";
    setAt(out.nodes[places[0]!.node]!.inputs, places[0]!.path, c.now);
  }
  // A source map's text of an expression the edit is in (`expr`) is the new text there.
  let unsaid = false;
  // `within`: the span of the nearest object above that has one, for an object that has none (a helper's feed).
  const retext = (v: unknown, within: { start: number; span: string } | null = null): void => {
    if (Array.isArray(v)) return v.forEach((x) => retext(x, within));
    if (!isObject(v)) return;
    const own = typeof v.start === "number" && typeof v.end === "number";
    const holds = own ? (v.start as number) <= range.at && range.endBefore <= (v.end as number) : !!within;
    const here = own ? (holds ? { start: v.start as number, span: before.slice(v.start as number, v.end as number) } : null) : within;
    if (holds && here) {
      // A text of the span (or one of a list of them, a helper's `computed`) that holds the edit.
      const said = (x: string): string => {
        const o = x ? here.span.indexOf(x) : -1;
        const from = here.start + o;
        if (o < 0 || from > range.at || range.endBefore > from + x.length) return x;
        if (here.span.indexOf(x, o + 1) >= 0) unsaid = true;
        return after.slice(from, from + x.length + range.delta);
      };
      for (const [k, x] of Object.entries(v)) {
        if (typeof x === "string") v[k] = said(x);
        else if (Array.isArray(x) && x.every((y) => typeof y === "string")) v[k] = x.map(said);
      }
    }
    for (const x of Object.values(v)) if (isObject(x)) retext(x, here);
  };
  for (const n of Object.values(out.nodes)) if (n.meta) retext(n.meta);
  if (unsaid) return "unplaced";
  for (const n of Object.values(out.nodes)) if (n.meta) shiftSpans(n.meta, range.endBefore, range.delta, range.line);
  // A literal whose text held the edit (an attribute, a helper call's literal it feeds) says its new value.
  let unread = false;
  const reread = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(reread);
    if (!isObject(v)) return;
    if (v.literal === true && typeof v.start === "number" && typeof v.end === "number" && v.start <= range.at && range.endBefore + range.delta <= v.end && "value" in v) {
      const now = attributeValue(after.slice(v.start, v.end));
      if (now.ok) v.value = now.value;
      else unread = true;
    }
    for (const x of Object.values(v)) if (isObject(x)) reread(x);
  };
  for (const n of Object.values(out.nodes)) if (n.meta) reread(n.meta);
  if (unread) return "unplaced";
  // An element a shared helper made carries the write-back's record of it (`meta.helper`, `meta.helperSources`), placed
  // from the run's helper record (its probed rates) and the text: it is placed again from the after run's record. Each
  // is found in the before run's record by what it says; one that is not, or two that say the same and differ after, is
  // refused (a traced run's record says more than the value trace's).
  // A helper record the edit did not change (no rate moved) leaves them as the spans' move and the literals' values say.
  const helpers = Object.values(graph.nodes).some((n) => n.meta?.helper || n.meta?.helperSources);
  if (helpers && JSON.stringify(step.before) !== JSON.stringify(step.after)) {
    const was = placedHelpers(path, before, step.before), placeAfter = placedHelpers(path, after, step.after);
    const memo = new Map<number, string | undefined>();
    const now = (n: number): string | undefined => {
      if (!memo.has(n)) {
        const x = placeAfter(n);
        memo.set(n, x === undefined ? undefined : JSON.stringify(x));
      }
      return memo.get(n);
    };
    const index = new Map<string, number[]>();
    step.before.made.forEach((_m, n) => {
      const k = canonical(was(n) ?? null);
      index.set(k, [...(index.get(k) ?? []), n]);
    });
    const again = (placed: unknown): unknown => {
      const ns = index.get(canonical(placed ?? null));
      if (!ns) return undefined;
      const said = ns.map((n) => now(n));
      return said.every((x) => x !== undefined && x === said[0]) ? JSON.parse(said[0]!) : undefined;
    };
    for (const [id, n] of Object.entries(graph.nodes)) {
      const meta = n.meta as { helper?: unknown; helperSources?: Record<string, unknown> } | undefined;
      const into = out.nodes[id]!.meta as typeof meta;
      if (meta?.helper) {
        const h = again(meta.helper);
        if (h === undefined) return "helper";
        into!.helper = h;
      }
      for (const [key, placed] of Object.entries(meta?.helperSources ?? {})) {
        const h = again(placed);
        if (h === undefined) return "helper";
        into!.helperSources![key] = h;
      }
    }
  }
  return out;
}

// ── An edit that changes what the file makes (a loop's count, a condition) ─────────────────────────────────────────
//
// The value trace's step found elements of another shape, and the sandbox declared them from the run before
// (`./declare-step.ts`: only the elements that changed read by the SDK). Here the step's graph is placed in the new
// text as a run's is (`placeSources`: each node's element, its spans, how often it ran).

/**
 * The graph `after` declares when the edit changed the shape of what the file makes, from the step's declaration and the
 * graph in hand (`before`, of the text the step started from); else why not: "shape" (the step declared nothing: the SDK
 * refused the elements; or the graph past the run's bounds), "helper" (a traced run's helper record says more than the
 * step's: `traced`), "unplaced" (a node the step kept is not in `before`).
 *
 * A step read from the run before sends only the nodes it added or read again, the numbers it set in others (`sets`),
 * and each kept node's own `meta` as the SDK made it (`parts`): a kept node is `before`'s with those numbers and that
 * `meta`, so the graph is the one the sandbox holds, and it is
 * placed whole, as a run's is. The fresh nodes are bounded as a run's (a code node's source made a path), the whole by
 * the run's limits.
 */
export function shapeEditGraph(path: string, after: string, step: ElementStep, traced = false, before?: OpGraph): OpGraph | ElementRefusal {
  const d = step.declared;
  if (!d) return "shape";
  if (traced && d.helpers) return "helper";
  const placed = (graph: OpGraph) => placeSources({ path, source: after }, { graph, params: {}, logs: [], evaluations: d.evaluations, ...(d.helpers ? { helpers: d.helpers } : {}) }).graph;
  if (d.graph) return placed(boundGraph(path, d.graph));
  const p = d.parts;
  if (!p || !before) return "unplaced";
  boundGraph(path, { id: p.id, nodes: p.fresh } as OpGraph);
  const nodes: OpGraph["nodes"] = {};
  for (const id of p.order) {
    if (p.fresh[id]) {
      nodes[id] = p.fresh[id]!;
      continue;
    }
    const was = before.nodes[id];
    if (!was || !(id in p.kept)) return "unplaced";
    const { meta: _placed, ...node } = was;
    const meta = p.kept[id];
    // The items the step read again and the numbers it set: a copy of each object on the way to one, the node in hand
    // left as it is.
    const edits = p.sets[id];
    if (edits) {
      const copies = new Set<unknown>();
      const own = <V>(o: V): V => {
        if (copies.has(o)) return o;
        const c = (Array.isArray(o) ? o.slice() : { ...(o as object) }) as V;
        copies.add(c);
        return c;
      };
      node.inputs = own(node.inputs);
      if (edits.shared && !sharedInto(node.inputs as Record<string, unknown>, edits.shared)) return "unplaced";
      for (const { path: at, now } of edits.sets ?? []) {
        let o = node.inputs as Record<string | number, unknown>;
        for (const k of at.slice(0, -1)) {
          if (!o || typeof o[k] !== "object") return "unplaced";
          o = o[k] = own(o[k] as Record<string | number, unknown>);
        }
        o[at[at.length - 1]!] = now;
      }
    }
    nodes[id] = (meta ? { ...node, meta } : node) as OpGraph["nodes"][string];
  }
  const graph = { id: p.id, nodes, ...(p.meta ? { meta: p.meta } : {}) } as OpGraph;
  if (p.order.length > CODE_LIMITS.maxNodes || JSON.stringify(graph).length > CODE_LIMITS.maxGraphBytes) return "shape";
  return placed(graph);
}
