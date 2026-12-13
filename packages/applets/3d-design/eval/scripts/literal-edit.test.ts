// AN EDIT OF ONE NUMBER, SAID WITHOUT A RUN, IS THE RUN'S GRAPH (docs/code-sandbox.md § an edit of one number). Over every
// seed `.3d.tsx` of the Drive inputs (working/home+*), each literal number an element writes is changed as the write-back
// writes it (`keptLiteralText`), the file is run again, and the graph `literalEditGraph` made from the last run's graph is
// held to it: equal wherever it is made. A graph it cannot say is null, and the file runs.
//
// Run:  cd packages/applets/3d-design/eval && npx tsx --test scripts/literal-edit.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { appendFileSync, readdirSync, readFileSync, existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { canonical } from "@commandagi/document/graph";
import { compileImport, compileNumbered, runCodeSource } from "@commandagi/document/code/runner";
import { elementSession, type CodeFactory } from "@commandagi/document/code/declare";
import { fileNumbers, type FileNumber } from "@commandagi/document/code/file-numbers";
import { gatherImports } from "@commandagi/document/code/imports";
import { keptLiteralText, literal } from "@commandagi/document/code/jsx-source";
import { elementEditGraph, literalEditGraph, numbersAfter, shapeEditGraph } from "@commandagi/document/code/literal-edit";
import type { OpGraph } from "@commandagi/document/graph";

const repo = resolve(import.meta.dirname, "../../../../..");
const working = join(repo, "working");
/** Numbers changed per file, spread over its literals: enough to meet every kind of element, bounded for the gate. */
const PER_FILE = 4;

function seeds(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".3d.tsx")) out.push(p);
    }
  };
  for (const d of readdirSync(working)) if (d.startsWith("home+")) walk(join(working, d));
  return out.sort();
}

type Site = { start: number; end: number };
/** Every literal attribute of an element that ran once and holds a number, from a run's source map. */
function numberSites(graph: OpGraph): Site[] {
  const sites: Site[] = [];
  const hasNumber = (v: unknown): boolean => typeof v === "number" || (!!v && typeof v === "object" && Object.values(v).some(hasNumber));
  const look = (src: any) => {
    if (!src?.props || src.evaluations !== 1) return;
    for (const p of Object.values(src.props) as any[]) if (p?.literal && hasNumber(p.value)) sites.push({ start: p.start, end: p.end });
  };
  for (const n of Object.values(graph.nodes)) {
    const meta = n.meta as any;
    look(meta?.source);
    for (const s of Object.values(meta?.sources ?? {})) look(s);
  }
  return sites.sort((a, b) => a.start - b.start);
}

const numbersIn = (v: unknown): number => (typeof v === "number" ? 1 : v && typeof v === "object" ? Object.values(v).reduce((n: number, x) => n + numbersIn(x), 0) : 0);
const literalOf = (text: string): unknown => {
  const r = literal(text);
  return r.ok ? r.value : undefined;
};

/** The value with its `k`-th number moved (k counted over its numbers in order). */
function moved(value: unknown, k: number): unknown {
  let i = 0;
  const go = (v: unknown): unknown => {
    if (typeof v === "number") return i++ === k ? (v === 0 ? 1.5 : Math.round(v * 1.37 * 1000) / 1000 + 0.25) : v;
    if (Array.isArray(v)) return v.map(go);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([key, x]) => [key, go(x)]));
    return v;
  };
  return go(value);
}

test("an edit of one number said without a run is the graph the run declares, on every seed .3d.tsx", async () => {
  const files = seeds();
  assert.ok(files.length > 100, `the Drive inputs hold ${files.length} .3d.tsx files: run node scripts/working-copy/inputs.mjs`);
  let ran = 0, edits = 0, said = 0;
  const wrong: string[] = [];
  for (const file of files) {
    const path = relative(repo, file);
    const source = readFileSync(file, "utf8");
    let filesOf: Record<string, string>;
    try {
      filesOf = await gatherImports(path, source, async (p) => (existsSync(join(repo, p)) ? readFileSync(join(repo, p), "utf8") : null));
    } catch {
      continue;
    }
    const run = (text: string) => runCodeSource({ path, source: text, inputs: {}, ...(Object.keys(filesOf).length ? { files: filesOf } : {}) }).graph;
    let graph: OpGraph;
    try {
      graph = run(source);
    } catch {
      continue;
    }
    ran++;
    const sites = numberSites(graph);
    const step = Math.max(1, Math.floor(sites.length / PER_FILE));
    for (let s = 0; s < sites.length && s / step < PER_FILE; s += step) {
      const site = sites[s]!;
      // Each site moves another of its numbers (a point's y, a position's z), then once more from the graph said
      // without a run: two edits in a row, as a drag writes them.
      let text = source, base: OpGraph | null = graph, end = site.end;
      for (const k of [s, s + 1]) {
        if (!base) break;
        const raw = text.slice(site.start, end);
        const braced = raw.startsWith("{") && raw.endsWith("}");
        const inner = braced ? raw.slice(1, -1) : raw;
        const value = literalOf(inner);
        const written = keptLiteralText(inner, moved(value, k % Math.max(1, numbersIn(value))));
        if (written === null) break;
        const after = text.slice(0, site.start) + (braced ? `{${written}}` : written) + text.slice(end);
        let truth: OpGraph;
        try {
          truth = run(after);
        } catch {
          break;
        }
        edits++;
        const patched = literalEditGraph(path, text, base, after);
        if (patched) {
          said++;
          if (canonical(patched) !== canonical(truth)) wrong.push(`${path}:${site.start} ${raw} → ${written}`);
        }
        end += after.length - text.length;
        text = after;
        base = patched;
      }
    }
  }
  console.log(`literal edits: ${ran} files ran, ${edits} edits, ${said} said without a run (${Math.round((100 * said) / Math.max(1, edits))}%), ${wrong.length} wrong`);
  assert.deepEqual(wrong, []);
  assert.ok(said > edits / 2, `only ${said} of ${edits} edits were said without a run`);
});

// THE VALUE TRACE: ANY NUMBER OF THE FILE, THROUGH ITS HELPERS, LOOPS AND ARITHMETIC. Every number literal of every seed
// `.3d.tsx` the trace of a file's numbers moves (`fileNumbers`; up to PER_FILE_ANY each) is changed, and the edit is said
// as the page says it: `literalEditGraph`, else from the file held open (`elementSession`, compiled once with its
// numbers in a table, the same code the sandbox runs) stepped to the new value, `elementEditGraph`. Each said graph is
// held to the run's. The refusals are counted by kind.
const PER_FILE_ANY = Number(process.env.LITERAL_EDITS_PER_FILE ?? 5);
const require_log = (f: string) => appendFileSync(process.env.TRACE_FILES!, `${Date.now()} ${f}\n`);

test("an edit of any number of a seed .3d.tsx, through its helpers, loops and arithmetic, is said exactly or refused", async () => {
  const files = seeds();
  const factory = (js: string) => new Function("require", "module", "exports", "console", js) as CodeFactory;
  const counts: Record<string, number> = { edits: 0, attribute: 0, elements: 0, "shape step": 0, shape: 0, unplaced: 0, helper: 0, text: 0, "no session": 0, "not its number": 0 };
  const wrong: string[] = [];
  for (const file of files) {
    if (process.env.TRACE_FILES) require_log(file);
    const path = relative(repo, file);
    const source = readFileSync(file, "utf8");
    let filesOf: Record<string, string>;
    try {
      filesOf = await gatherImports(path, source, async (p) => (existsSync(join(repo, p)) ? readFileSync(join(repo, p), "utf8") : null));
    } catch {
      continue;
    }
    const input = (text: string) => ({ path, source: text, inputs: {}, ...(Object.keys(filesOf).length ? { files: filesOf } : {}) });
    const imports = Object.fromEntries(Object.entries(filesOf).map(([p, t]) => {
      const c = compileImport(p, t);
      return [p, "js" in c ? factory(c.js) : c];
    }));
    let graph: OpGraph;
    try {
      graph = runCodeSource(input(source)).graph;
    } catch {
      continue;
    }
    let session: ReturnType<typeof elementSession> = null;
    let held: FileNumber[] = [];
    try {
      const compiled = compileNumbered(path, source);
      held = compiled.numbers;
      session = elementSession(input(source), factory(compiled.js), imports);
    } catch {
      session = null;
    }
    const numbers = fileNumbers(source);
    const step = Math.max(1, Math.floor(numbers.length / PER_FILE_ANY));
    for (let i = 0; i < numbers.length && i / step < PER_FILE_ANY; i += step) {
      const n = numbers[i]!;
      const after = source.slice(0, n.start) + String(n.value === 0 ? 1.5 : Math.round(n.value * 1.37 * 1000) / 1000 + 0.25) + source.slice(n.end);
      let truth: OpGraph;
      try {
        truth = runCodeSource(input(after)).graph;
      } catch {
        continue;
      }
      counts.edits!++;
      let said: OpGraph | string | null = literalEditGraph(path, source, graph, after);
      let how = "attribute";
      if (!said) {
        how = "elements";
        const moved = session && numbersAfter(held, source, after);
        const traced = moved ? session!.step(held.map((x) => x.value), moved.map((x) => x.value)) : null;
        said = !session ? "no session" : !moved ? "not its number" : !traced ? "no session" : traced.changes ? elementEditGraph(path, source, graph, after, traced) : shapeEditGraph(path, after, JSON.parse(JSON.stringify(traced)), false, graph);
        // Another shape: declared from the run before (`declareStep`), as the page says it.
        if (traced && !traced.changes) how = "shape step";
      }
      if (typeof said === "string") {
        counts[said] = (counts[said] ?? 0) + 1;
        continue;
      }
      counts[how]!++;
      if (canonical(said) !== canonical(truth)) wrong.push(`${path}:${n.line} ${source.slice(n.start, n.end)} (${how})`);
    }
  }
  const pct = (k: string) => `${counts[k]} (${Math.round((1000 * counts[k]!) / Math.max(1, counts.edits!)) / 10} %)`;
  console.log(`any number: ${counts.edits} edits; said by its attribute ${pct("attribute")}, by the value trace ${pct("elements")}, of another shape ${pct("shape step")}; refused: shape ${pct("shape")}, unplaced ${pct("unplaced")}, a helper's record ${pct("helper")}, no session ${pct("no session")}, not its number ${pct("not its number")}, text ${pct("text")}; ${wrong.length} wrong`);
  assert.deepEqual(wrong, []);
});

// AN EDIT THAT CHANGES WHAT THE FILE MAKES. Every whole number of every seed `.3d.tsx` the file held open moves (a loop's
// count, an index, a condition's bound; up to PER_FILE_SHAPE each) is moved by one, up and then down, as a drag writes
// them: each step from the one before. A step whose elements have another shape is declared in the session from the run
// before (`declareStep`: only the elements that changed read by the SDK, else the whole tree) and placed in the new text
// (`shapeEditGraph`). Each graph is held to the run's.
const PER_FILE_SHAPE = Number(process.env.SHAPE_EDITS_PER_FILE ?? 4);

test("an edit that changes the shape of what a seed .3d.tsx makes is declared from the run before it, exactly", async () => {
  const files = seeds();
  const factory = (js: string) => new Function("require", "module", "exports", "console", js) as CodeFactory;
  const counts = { edits: 0, shape: 0, patched: 0, whole: 0, refused: 0, unheld: 0, added: 0, removed: 0, changed: 0 };
  const wholeWhy: Record<string, number> = {};
  let sent = 0;
  const wrong: string[] = [];
  for (const file of files) {
    const path = relative(repo, file);
    const source = readFileSync(file, "utf8");
    let filesOf: Record<string, string>;
    try {
      filesOf = await gatherImports(path, source, async (p) => (existsSync(join(repo, p)) ? readFileSync(join(repo, p), "utf8") : null));
    } catch {
      continue;
    }
    const input = (text: string) => ({ path, source: text, inputs: {}, ...(Object.keys(filesOf).length ? { files: filesOf } : {}) });
    const imports = Object.fromEntries(Object.entries(filesOf).map(([p, t]) => {
      const c = compileImport(p, t);
      return [p, "js" in c ? factory(c.js) : c];
    }));
    let session: ReturnType<typeof elementSession> = null;
    let held: FileNumber[] = [];
    // The graph the page holds of the text a step starts from: the said graph of the step before, else the text's run.
    let inHand: { text: string; graph: OpGraph };
    try {
      inHand = { text: source, graph: runCodeSource(input(source)).graph };
      const compiled = compileNumbered(path, source);
      held = compiled.numbers;
      session = elementSession(input(source), factory(compiled.js), imports);
    } catch {
      continue;
    }
    if (!session) continue;
    session.prime();
    const whole = held.map((n, i) => ({ n, i })).filter(({ n }) => Number.isInteger(n.value) && Math.abs(n.value) < 1000);
    const every = Math.max(1, Math.floor(whole.length / PER_FILE_SHAPE));
    for (let w = 0; w < whole.length && w / every < PER_FILE_SHAPE; w += every) {
      const { i } = whole[w]!;
      let text = source, numbers = held;
      for (const by of [1, -1, -1]) {
        const n = numbers[i]!;
        const after = text.slice(0, n.start) + String(n.value + by) + text.slice(n.end);
        const moved = numbersAfter(numbers, text, after);
        if (!moved) break;
        counts.edits++;
        let step: ReturnType<NonNullable<typeof session>["step"]> = null;
        try {
          step = session.step(numbers.map((x) => x.value), moved.map((x) => x.value));
        } catch {
          // The file's own code throws with this number (the sandbox answers null): the file runs, and says why.
        }
        if (step && !step.changes) {
          counts.shape++;
          let truth: OpGraph | null;
          try {
            truth = runCodeSource(input(after)).graph;
          } catch {
            truth = null;
          }
          // The step's graph shares the session's nodes: placed as the page places a copy of it.
          const copy = step.declared ? { ...step, declared: JSON.parse(JSON.stringify(step.declared)) as typeof step.declared } : step;
          if (inHand.text !== text) {
            try {
              inHand = { text, graph: runCodeSource(input(text)).graph };
            } catch {
              // The text before does not run: the page holds no graph of it, and its edit runs the file.
              counts.unheld++;
              text = after;
              numbers = moved;
              continue;
            }
          }
          const said = shapeEditGraph(path, after, copy, false, inHand.graph);
          if (typeof said !== "string") inHand = { text: after, graph: said };
          if (typeof said === "string") {
            counts.refused++;
            if (truth) wrong.push(`${path}:${n.line} ${n.value} → ${n.value + by}: refused (${said}) where the file runs`);
          } else {
            counts[copy.declared!.whole ? "whole" : "patched"]++;
            sent += JSON.stringify(copy.declared).length;
            if (copy.declared!.whole) wholeWhy[copy.declared!.whole] = (wholeWhy[copy.declared!.whole] ?? 0) + 1;
            counts.added += copy.declared!.patch.added.length;
            counts.removed += copy.declared!.patch.removed.length;
            counts.changed += copy.declared!.patch.changed.length;
            if (!truth) wrong.push(`${path}:${n.line} ${n.value} → ${n.value + by}: declared where the file fails`);
            else if (canonical(said) !== canonical(truth)) wrong.push(`${path}:${n.line} ${n.value} → ${n.value + by}`);
          }
        }
        text = after;
        numbers = moved;
      }
    }
  }
  console.log(`shape edits: ${counts.edits} edits of a whole number, ${counts.shape} changed the shape: declared from the run before ${counts.patched}, read whole ${counts.whole} (${JSON.stringify(wholeWhy)}), refused ${counts.refused}, the text before not run ${counts.unheld}; nodes added ${counts.added}, removed ${counts.removed}, read again ${counts.changed}; ${Math.round(sent / 1024)} kB sent; ${wrong.length} wrong`);
  assert.deepEqual(wrong.slice(0, 20), []);
  assert.ok(counts.shape > 50, `only ${counts.shape} edits changed the shape`);
});
