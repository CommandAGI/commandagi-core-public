// AN ELEMENT A SHARED HELPER MAKES, TRACED TO THE CALL IN THE EDITED FILE THAT FEEDS IT (docs/formats.md § code as the
// source of truth: elements a helper makes). A product's CAD calls helpers of a module it imports by a relative path
// (`C.features(C.rod(2, [0, 0, 5], 10, 6), "pin", "Pin")`, csg.tsx): the elements are written in the helper, not in the
// file. An edit to a number of such an element is written into the literal of the call that sets it, when there is one.
//
//   scan        `helperCalls` lists each call of an imported binding in the file (sucrase's tokenizer, as `scanJsx`):
//               the callee, its module, each argument, and in each argument its leaves: a number written as a literal
//               (also inside an array or object literal: `[0, 0, 5]`, `{ shift: [0, -120, 0] }`), or an expression;
//   instrument  `instrumentHelperCalls` wraps each call as `__commandagiCall(k, self, callee, …args)` (same lines), and
//               the run (`./declare.ts` `helperTrace`) marks each element a call's helper makes, then calls the helper
//               again with each leaf moved a little and records which props of which elements move with it, and at
//               what rate;
//   place       `helperSource` turns that record into what an editor writes with: the call, and for each prop the
//               leaves that set it (a literal's span and rate, or an expression's text).
//
// What it cannot trace is refused by name by the editor: a value no argument of the call sets (the helper computes it:
// change the helper's module), a value an expression of the file computes, a call that runs more than once, a literal
// that sets other values too. TSX and JSX only; Python and Rust helpers are not traced.
//
// PURE: text in, data out.

/// <reference path="./virtual.d.ts" />
import { parse } from "sucrase/dist/parser/index.js";
import { TokenType as tt } from "sucrase/dist/parser/tokenizer/types.js";
import { lineColumn, literal } from "./jsx-source.js";
import { HELPER_MODULE, leafKey, type HelperRecord, type HelperTable, type LeafPath } from "./helper-record.js";
import type { FileNumber } from "./file-numbers.js";

export { isHelperMarker, type HelperRecord, type LeafPath } from "./helper-record.js";

/** A leaf of an argument: a number written as a literal, or an expression. */
export interface HelperLeaf {
  path: LeafPath;
  start: number;
  end: number;
  line: number;
  /** The literal's number, when the leaf is one. */
  value?: number;
  /** The expression's text, when it is not a literal. */
  expr?: string;
}

/** One call of an imported binding in the file. */
export interface HelperCall {
  index: number;
  /** As written: `C.features`, `printedElements`. */
  callee: string;
  /** The binding's object (`C` of `C.features`), or null for a binding called by its name. */
  object: string | null;
  /** The module it imports, as written (`./csg.tsx`). */
  module: string;
  start: number;
  /** The `(` of the call and its `)`. */
  open: number;
  close: number;
  end: number;
  line: number;
  /** Each argument's text and span. */
  args: { start: number; end: number; text: string }[];
  /** Each argument that is itself a call of this list (by index), by its index. */
  nested: Record<number, number>;
  leaves: HelperLeaf[];
}

interface Token {
  type: number;
  start: number;
  end: number;
}

/** The bindings a file imports from a relative module: `name` (called by name) or `object` (`N.f`), with the module. */
function importedBindings(source: string): { names: Map<string, string>; objects: Map<string, string> } {
  const names = new Map<string, string>();
  const objects = new Map<string, string>();
  const re = /\bimport\s+(?!type\b)([^;'"]*?)\s+from\s*(["'])(\.{1,2}\/[^"'\n]*)\2/g;
  for (const m of source.matchAll(re)) {
    const clause = m[1]!, module = m[3]!;
    const star = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(clause);
    if (star) objects.set(star[1]!, module);
    const def = /^\s*([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(clause);
    if (def) names.set(def[1]!, module);
    const braces = /\{([^}]*)\}/.exec(clause);
    if (braces)
      for (const item of braces[1]!.split(",")) {
        const n = /^\s*(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*$/.exec(item);
        if (n && !/^\s*type\s/.test(item)) names.set(n[2] ?? n[1]!, module);
      }
  }
  return { names, objects };
}

const OPEN = new Set<number>([tt.parenL, tt.bracketL, tt.braceL, tt.dollarBraceL, tt.braceBarL]);
const CLOSE = new Set<number>([tt.parenR, tt.bracketR, tt.braceR, tt.braceBarR]);

/** Every call of an imported binding in a `.tsx` / `.jsx` file, in source order. A file sucrase cannot parse has none. */
export function helperCalls(source: string, typescript = true): HelperCall[] {
  const { names, objects } = importedBindings(source);
  if (!names.size && !objects.size) return [];
  let tokens: Token[];
  try {
    tokens = parse(source, true, typescript, false).tokens as unknown as Token[];
  } catch {
    return [];
  }
  const text = (t: Token) => source.slice(t.start, t.end);
  /** The index of the token that closes the bracket opened at k. */
  const closing = (k: number): number => {
    let depth = 0;
    for (; k < tokens.length; k++) {
      if (OPEN.has(tokens[k]!.type)) depth++;
      else if (CLOSE.has(tokens[k]!.type) && --depth === 0) return k;
    }
    return -1;
  };
  /** The top-level items between the bracket at `open` and its `close` (token ranges, `[first, last]`). */
  const items = (open: number, close: number): [number, number][] => {
    const out: [number, number][] = [];
    let first = open + 1, depth = 0;
    for (let k = open + 1; k < close; k++) {
      const t = tokens[k]!.type;
      if (OPEN.has(t)) depth++;
      else if (CLOSE.has(t)) depth--;
      else if (t === tt.comma && depth === 0) {
        if (k > first) out.push([first, k - 1]);
        first = k + 1;
      }
    }
    if (close > first) out.push([first, close - 1]);
    return out;
  };
  const lines = (at: number) => lineColumn(source, at).line;
  const span = (a: number, b: number) => ({ start: tokens[a]!.start, end: tokens[b]!.end });
  /** The leaves of the expression in tokens a..b, at `path`. */
  const leavesOf = (a: number, b: number, path: LeafPath, out: HelperLeaf[]) => {
    const { start, end } = span(a, b);
    const whole = source.slice(start, end);
    const lit = literal(whole);
    if (lit.ok && typeof lit.value === "number") return void out.push({ path, start, end, line: lines(start), value: lit.value });
    if (lit.ok && typeof lit.value !== "object") return; // text, true, false, null: no number to set
    const first = tokens[a]!.type;
    if ((first === tt.bracketL || first === tt.braceL) && closing(a) === b) {
      const array = first === tt.bracketL;
      for (const [[x, y], i] of items(a, b).map((r, i) => [r, i] as const)) {
        if (tokens[x]!.type === tt.ellipsis) return void out.push({ path, start, end, line: lines(start), expr: whole });
        if (array) {
          leavesOf(x, y, [...path, i], out);
          continue;
        }
        // `key: value` (a name or a string key); a shorthand, a method or a computed key is the code's.
        const key = tokens[x]!;
        if ((key.type === tt.name || key.type === tt.string) && tokens[x + 1]?.type === tt.colon && x + 2 <= y)
          leavesOf(x + 2, y, [...path, key.type === tt.string ? source.slice(key.start + 1, key.end - 1) : text(key)], out);
        else out.push({ path: [...path, `${source.slice(tokens[x]!.start, tokens[y]!.end)}`], ...span(x, y), line: lines(tokens[x]!.start), expr: source.slice(tokens[x]!.start, tokens[y]!.end) });
      }
      return;
    }
    out.push({ path, start, end, line: lines(start), expr: whole });
  };
  const calls: HelperCall[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.type !== tt.name) continue;
    const before = tokens[i - 1]?.type;
    if (before === tt.dot || before === tt.questionDot || before === tt._new) continue;
    let object: string | null = null, module: string | undefined, paren = i + 1;
    const name = text(t);
    if (objects.has(name) && tokens[i + 1]?.type === tt.dot && tokens[i + 2]?.type === tt.name && tokens[i + 3]?.type === tt.parenL) {
      object = name;
      module = objects.get(name);
      paren = i + 3;
    } else if (names.has(name) && tokens[i + 1]?.type === tt.parenL) module = names.get(name);
    if (!module) continue;
    const close = closing(paren);
    if (close < 0) continue;
    const call: HelperCall = {
      index: calls.length,
      callee: source.slice(t.start, tokens[paren - 1]!.end),
      object,
      module,
      start: t.start,
      open: tokens[paren]!.start,
      close: tokens[close]!.start,
      end: tokens[close]!.end,
      line: lines(t.start),
      args: [],
      nested: {},
      leaves: [],
    };
    for (const [[a, b], k] of items(paren, close).map((r, k) => [r, k] as const)) {
      const s = span(a, b);
      call.args.push({ ...s, text: source.slice(s.start, s.end) });
      // A spread moves every argument after it: none of them is traced.
      if (tokens[a]!.type === tt.ellipsis) break;
      leavesOf(a, b, [k], call.leaves);
    }
    calls.push(call);
  }
  // An argument that is exactly another call of the list: the run traces its leaves through it.
  for (const c of calls)
    c.args.forEach((arg, k) => {
      const inner = calls.find((d) => d.start === arg.start && d.end === arg.end);
      if (inner) {
        c.nested[k] = inner.index;
        c.leaves = c.leaves.filter((l) => l.path[0] !== k);
      }
    });
  return calls;
}

export function helperTable(calls: readonly HelperCall[]): HelperTable {
  return calls.map((c) => ({
    lits: c.leaves.filter((l) => l.value !== undefined).map((l) => l.path),
    comp: c.leaves.filter((l) => l.value === undefined).map((l) => l.path),
    nested: c.nested,
  }));
}

/** The file with each call wrapped as `__commandagiCall(k, self, callee, …args)` (same lines, so errors keep their line). */
export function helperEdits(calls: readonly HelperCall[]): { start: number; end: number; text: string }[] {
  if (!calls.length) return [];
  const table = JSON.stringify(helperTable(calls));
  return [
    { start: 0, end: 0, text: `import { trace as __commandagiTrace } from "${HELPER_MODULE}"; const __commandagiCall = __commandagiTrace(${table}); ` },
    ...calls.flatMap((c) => [
      { start: c.start, end: c.start, text: `__commandagiCall(${c.index}, ${c.object ?? "undefined"}, ` },
      { start: c.open, end: c.open + 1, text: ", " },
    ]),
  ];
}

// ── What the run records, and where it is in the file ──────────────────────────────────────────────────────────

/**
 * A prop's source: a literal (its span and how the prop moves with it), an expression the file computes, or numbers of
 * the file that set it together. A literal the file's numbers' trace found (`own`) names the elements it moves (`moves`,
 * by id: the first 24).
 */
export type HelperFeed =
  | { literal: true; start: number; end: number; line: number; value: number; rate: number | null; alone: boolean; touches: number; own?: boolean; moves?: string[] }
  | { literal: false; expr: string; line: number; together?: undefined }
  | { literal: false; together: { value: number; line: number }[]; count: number; line: number };

/**
 * A number of the file an edit of this element may solve with (`./number-probe.ts` solvableRates: it moves at most 64
 * elements, each value in proportion and as a sum with the others): its span, the markers of the elements it moves,
 * and its rate on each value of this one. The editor solves an edit over these (`./number-solve.ts`).
 */
export interface LocalNumber {
  start: number;
  end: number;
  line: number;
  value: number;
  /** The markers of the elements it moves (a number of `far`: only when it moves at most 64). */
  made: number[];
  rates: Record<string, number>;
  /** A number of `far`: how many elements it moves, and whether its two ways differ (a turn's angle). */
  count?: number;
  curved?: boolean;
  /** A curved number: the starts of the numbers of its elements that act inside its turn, and after it (`./number-probe.ts` turnPairs). */
  inside?: number[];
  after?: number[];
}

/** Where an element a helper made comes from: `meta.helper` of its node (`meta.helperSources` by key). */
export interface HelperSource {
  callee: string;
  module: string;
  line: number;
  start: number;
  end: number;
  /** How often the call ran: more than once, an edit of its literal changes every run's elements. */
  evaluations: number;
  /** The call's arguments the file computes whose values are not text (what to name when no leaf sets a prop). */
  computed: string[];
  /** The run traced the file's own numbers (`./file-numbers.ts`): its feeds of a number prop are theirs. */
  numbers?: boolean;
  feeds: Record<string, HelperFeed[]>;
  /** The element's marker, and the run of the call that made it (`<call>:<run>`: the elements of one part share it). */
  marker?: number;
  group?: string;
  /** The traced numbers an edit of this element may solve with, and their rates on it. */
  local?: LocalNumber[];
  /**
   * Every other traced number that moves this element, and its rates on it (`./number-probe.ts` farRates): a number
   * other parts share (a link's length), an angle. The editor fits a part's move and turn to them (`./part-motion.ts`).
   */
  far?: LocalNumber[];
  /** The call's argument that names this run's part (a text that differs between runs: `id`), as written and its value now. */
  key?: { arg: number; expr: string; value: string };
}

/** The source of the element a run marked `n`; `numbers` are the file's numbers a traced run moved (`./file-numbers.ts`). */
export function helperSource(calls: readonly HelperCall[], record: HelperRecord, n: number, numbers: readonly FileNumber[] = []): HelperSource | undefined {
  const made = record.made[n];
  const call = made && calls[made.call];
  if (!made || !call) return undefined;
  const ran = record.calls[made.call];
  const leafOf = new Map<string, HelperLeaf>();
  const collect = (c: HelperCall) => {
    for (const l of c.leaves) leafOf.set(leafKey(c.index, l.path), l);
    for (const k of Object.values(c.nested)) collect(calls[k]!);
  };
  collect(call);
  const feeds: Record<string, HelperFeed[]> = {};
  for (const [prop, list] of Object.entries(made.feeds)) {
    feeds[prop] = list.flatMap(([key, rate]): HelperFeed[] => {
      const leaf = leafOf.get(key);
      if (!leaf) return [];
      if (leaf.value === undefined) return [{ literal: false, expr: leaf.expr ?? "", line: leaf.line }];
      const seen = record.leaves[key];
      const touches = seen?.touches ?? 0;
      return [{ literal: true, start: leaf.start, end: leaf.end, line: leaf.line, value: leaf.value, rate, alone: touches === 1 && !seen?.shapes, touches }];
    });
  }
  // The file's numbers' trace is exact where it found a number prop's source: it replaces the call's own leaves.
  const traced = record.numbers;
  if (traced)
    for (const [prop, set] of Object.entries(traced.sets[n] ?? {})) {
      if ("one" in set) {
        const lit = numbers[set.one], moved = traced.moves[set.one];
        if (!lit || !moved) continue;
        const moves = moved.made.slice(0, 24).flatMap((m) => (record.made[m]?.id ? [record.made[m]!.id!] : []));
        feeds[prop] = [{ literal: true, own: true, start: lit.start, end: lit.end, line: lit.line, value: lit.value, rate: set.rate, alone: moved.touches === 1, touches: moved.touches, moves }];
      } else {
        const together = set.together.flatMap((i) => (numbers[i] ? [{ value: numbers[i]!.value, line: numbers[i]!.line }] : []));
        if (together.length) feeds[prop] = [{ literal: false, together, count: set.count, line: together[0]!.line }];
      }
    }
  const local: LocalNumber[] = [];
  if (traced?.rates)
    for (const [i, rates] of Object.entries(traced.rates[n] ?? {})) {
      const lit = numbers[Number(i)], moved = traced.moves[Number(i)];
      if (lit && moved) local.push({ start: lit.start, end: lit.end, line: lit.line, value: lit.value, made: moved.made, rates });
    }
  const far: LocalNumber[] = [];
  const curved = new Set(traced?.curved ?? []);
  if (traced?.far)
    for (const [i, rates] of Object.entries(traced.far[n] ?? {})) {
      const lit = numbers[Number(i)], moved = traced.moves[Number(i)];
      const pairs = traced.turns?.[Number(i)];
      const starts = (list: number[]) => list.flatMap((j) => (numbers[j] ? [numbers[j]!.start] : []));
      if (lit && moved)
        far.push({
          start: lit.start, end: lit.end, line: lit.line, value: lit.value, made: moved.made.length <= 64 ? moved.made : [], rates, count: moved.made.length,
          ...(curved.has(Number(i)) ? { curved: true } : {}),
          ...(pairs ? { inside: starts(pairs.inside), after: starts(pairs.after) } : {}),
        });
    }
  // The argument that names the part this run makes: a text that differs between the call's runs.
  // (A run's elements are made while it runs: `made.run` counts it from 1.)
  const texts = ran?.texts, mine = texts?.[(made.run ?? 1) - 1];
  const keyArg = texts && mine && texts.length > 1 ? call.args.findIndex((_, k) => typeof mine[k] === "string" && new Set(texts.map((t) => t[k])).size === texts.length) : -1;
  const key = keyArg >= 0 ? { arg: keyArg, expr: call.args[keyArg]!.text, value: mine![keyArg] as string } : undefined;
  const computed = (c: HelperCall, values: number[] | undefined): string[] =>
    c.args.flatMap((a, k) => (c.nested[k] !== undefined ? computed(calls[c.nested[k]!]!, record.calls[c.nested[k]!]?.values) : values?.includes(k) && literal(a.text).ok === false ? [a.text] : []));
  return {
    callee: call.callee,
    module: call.module,
    line: call.line,
    start: call.start,
    end: call.end,
    evaluations: ran?.count ?? 0,
    computed: computed(call, ran?.values),
    ...(traced ? { numbers: true, marker: n, group: `${made.call}:${made.run ?? 0}`, ...(local.length ? { local } : {}), ...(far.length ? { far } : {}), ...(key ? { key } : {}) } : {}),
    feeds,
  };
}
