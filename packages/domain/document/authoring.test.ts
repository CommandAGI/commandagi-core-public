// AUTHORING + PARAM SPECS. What these pin is the behaviour the API's shape depends on:
//
//   • ops are LAZY — calling one adds a node and computes nothing;
//   • handles carry their own subgraph, so free functions compose without any ambient document;
//   • identical subtrees MERGE rather than duplicating, because node ids are content-derived;
//   • `execute` forces a value, and THROWS on a failed node rather than resolving to undefined;
//   • a spec REJECTS a misspelled input, which previously did nothing at all.
//
// Run:  cd packages/domain/document && node --import tsx --test authoring.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  defineModifier,
  defineOp,
  execute,
  graphOf,
  node,
  problems,
} from "./authoring.js";
import {
  defaultsOf,
  resolveInputs,
  validateInputs,
  type InputSpec,
} from "./graph/input-spec.js";
import { createOpRegistry, type OpRegistry } from "./graph/registry.js";

// ── a tiny domain ──────────────────────────────────────────────────────────────────────────────────

const RECT = {
  w: { type: "number", default: 200, dimension: "length" },
  h: { type: "number", default: 120, dimension: "length" },
  fill: { type: "color", default: "#d4d4d8" },
  mode: {
    type: "enum",
    default: "fill",
    options: [
      { value: "fill", label: "Fill" },
      { value: "stroke", label: "Stroke" },
    ],
  },
} as const satisfies InputSpec;

const BLUR = { radius: { type: "number", default: 2, min: 0, max: 100 } } as const satisfies InputSpec;

interface Ctx {
  runs: string[];
}

function registry(): OpRegistry<Ctx> {
  const reg = createOpRegistry<Ctx>();
  reg.register({
    type: "rect",
    inputSpec: RECT,
    inputs: [],
    outputs: [{ id: "out", name: "Shape", type: "vector2d" }],
    evaluate(n, _in, ctx) {
      ctx.runs.push(n.id);
      return { out: { kind: "rect", w: _in.w, h: _in.h } };
    },
  });
  reg.register({
    type: "blur",
    inputSpec: BLUR,
    inputs: [{ id: "in", name: "In", type: "vector2d" }],
    outputs: [{ id: "out", name: "Out", type: "raster2d" }],
    evaluate(n, resolved, ctx) {
      ctx.runs.push(n.id);
      return { out: { kind: "blurred", of: resolved.in, radius: resolved.radius } };
    },
  });
  reg.register({
    type: "boom",
    inputSpec: {},
    inputs: [],
    outputs: [{ id: "out", name: "Out", type: "any" }],
    evaluate() {
      throw new Error("kaboom");
    },
  });
  return reg;
}

const rect = defineOp("rect", RECT);
const blur = defineModifier("blur", BLUR, "in");

// ── laziness ───────────────────────────────────────────────────────────────────────────────────────

test("calling an op ADDS A NODE and computes nothing", () => {
  // The invariant the whole design rests on: the graph IS the document, so an op that eagerly returned
  // pixels would leave `save()` with an output and no design.
  const ctx: Ctx = { runs: [] };
  const a = rect({ w: 300 });
  const b = blur(a, { radius: 4 });
  assert.equal(ctx.runs.length, 0, "nothing evaluated");
  assert.equal(b.nodes.size, 2, "but the subgraph is complete");
  assert.equal(graphOf(b).outputs?.[0], b.id);
});

test("a handle carries its OWN subgraph — no ambient document anywhere", () => {
  const a = rect({ w: 10 });
  const b = blur(a);
  assert.ok(a.nodes.has(a.id));
  assert.equal(a.nodes.size, 1, "the source knows only itself");
  assert.ok(b.nodes.has(a.id) && b.nodes.has(b.id), "the modifier carries its input too");
});

// ── the property that makes free functions work ────────────────────────────────────────────────────

test("identical subtrees MERGE — content-derived ids, so composition never duplicates", () => {
  // Built twice, independently. Under address-based ids these would be two nodes and a document
  // assembled from both branches would carry the work twice.
  const one = rect({ w: 200 });
  const two = rect({ w: 200 });
  assert.equal(one.id, two.id, "same content, same identity");

  const merged = graphOf([blur(one, { radius: 1 }), blur(two, { radius: 1 })]);
  assert.equal(Object.keys(merged.nodes).length, 2, "one rect + one blur, not four nodes");
});

test("differing params produce DIFFERENT nodes — the merge is not over-eager", () => {
  assert.notEqual(rect({ w: 200 }).id, rect({ w: 201 }).id);
  assert.notEqual(blur(rect({}), { radius: 1 }).id, blur(rect({}), { radius: 2 }).id);
});

test("a diamond keeps ONE copy of the shared source", () => {
  const src = rect({ w: 50 });
  const g = graphOf([blur(src, { radius: 1 }), blur(src, { radius: 2 })]);
  assert.equal(Object.keys(g.nodes).length, 3, "src + two blurs");
  assert.equal(g.outputs?.length, 2);
});

// ── eager on demand ────────────────────────────────────────────────────────────────────────────────

test("execute FORCES the value — the 'just do the thing' verb", async () => {
  const ctx: Ctx = { runs: [] };
  const value = await execute(blur(rect({ w: 7 }), { radius: 3 }), registry(), ctx);
  assert.deepEqual(value, {
    kind: "blurred",
    of: { kind: "rect", w: 7, h: 120 },
    radius: 3,
  });
  assert.equal(ctx.runs.length, 2, "both nodes ran, once each");
});

test("execute reuses a shared cache — forcing twice costs once", async () => {
  const reg = registry();
  const ctx: Ctx = { runs: [] };
  const cache = new Map();
  const h = blur(rect({ w: 9 }), { radius: 1 });
  await execute(h, reg, ctx, { cache });
  const first = ctx.runs.length;
  await execute(h, reg, ctx, { cache });
  assert.equal(ctx.runs.length, first, "the second force recomputed nothing");
});

test("execute THROWS on a failed node instead of resolving to undefined", async () => {
  // evaluateGraph collects errors because a document rebuild must not stop at the first bad node. A
  // caller who asked for ONE value needs to know it could not be produced.
  const boom = node("boom", {}, {});
  await assert.rejects(() => execute(boom, registry(), { runs: [] }), /kaboom/);
});

test("problems reports the whole subgraph's errors without throwing", () => {
  const errs = problems(node("nope", {}, {}), registry(), { runs: [] });
  assert.match(Object.values(errs)[0]!, /unknown op type/);
});

// ── input specs ────────────────────────────────────────────────────────────────────────────────────

test("defaults come from the spec — defaultInputs is derivable, not a second declaration", () => {
  assert.deepEqual(defaultsOf(RECT), { w: 200, h: 120, fill: "#d4d4d8", mode: "fill" });
});

test("authored params merge OVER the defaults", () => {
  assert.deepEqual(resolveInputs(RECT, { w: 5 }), {
    w: 5,
    h: 120,
    fill: "#d4d4d8",
    mode: "fill",
  });
});

test("a MISSPELLED input is rejected — it previously did nothing at all", () => {
  // The old failure mode: `evaluate` read the name it expected, did not find it, used its fallback.
  // A misspelled setting was indistinguishable from a setting that did not work.
  assert.throws(() => resolveInputs(RECT, { wdith: 5 } as never), /unknown input "wdith"/);
});

test("MUST-FAIL CONTROLS: the wrong kind of value is rejected, with the input named", () => {
  assert.throws(() => resolveInputs(RECT, { w: "200" } as never), /w: expected a number/);
  assert.throws(() => resolveInputs(RECT, { fill: 3 } as never), /fill: expected a string/);
  assert.throws(() => resolveInputs(RECT, { mode: "outline" } as never), /mode: expected one of/);
  assert.throws(() => resolveInputs(BLUR, { radius: -1 }), /below the minimum 0/);
  assert.throws(() => resolveInputs(BLUR, { radius: 1000 }), /above the maximum 100/);
});

test("validateInputs reports EVERY issue, not just the first", () => {
  const issues = validateInputs(RECT, { w: "x", fill: 1, nope: true });
  assert.equal(issues.length, 3);
  assert.deepEqual(issues.map((i) => i.input).sort(), ["fill", "nope", "w"]);
});

test("an op function REJECTS a bad input at the call site, before any graph exists", () => {
  assert.throws(() => rect({ w: "wide" } as never), /expected a number/);
});
