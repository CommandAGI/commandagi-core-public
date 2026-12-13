// The binding law, refuted rather than demonstrated.
//
// THE ANCHOR IS NOT THIS CODE. Every claim below is either (a) a shape claim checked against the
// module's own SOURCE TEXT, so it survives a reimplementation, or (b) the behaviour a KiCad user
// would recognise from a real part — and where the two tools differ, the difference is asserted as
// the difference, not smoothed over.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  bindSchematicEndpoint,
  type SchematicEndpoint,
  type TerminalCatalog,
} from "./binding.js";

const SOURCE = readFileSync(fileURLToPath(new URL("./binding.ts", import.meta.url)), "utf8");

/** A sheet with one dual-unit holder and one junction. Terminals are what the UNIT offers. */
function catalog(offers: Record<string, readonly string[]>, vertices: string[] = []): TerminalCatalog {
  return {
    terminalsOf: (holder) => offers[holder] ?? null,
    hasVertex: (v) => vertices.includes(v),
  };
}

test("a snap onto a terminal the holder offers BINDS", () => {
  const out = bindSchematicEndpoint(catalog({ u1a: ["1", "2", "3"] }), {
    kind: "terminal",
    ref: { holder: "u1a", terminal: "2" },
  });
  assert.equal(out.kind, "bound");
  if (out.kind !== "bound") return;
  assert.deepEqual(out.endpoint, { kind: "terminal", ref: { holder: "u1a", terminal: "2" } });
});

test("a bound endpoint carries NO coordinate — the third state has nowhere to live", () => {
  const out = bindSchematicEndpoint(catalog({ u1a: ["1"] }, []), {
    kind: "terminal",
    ref: { holder: "u1a", terminal: "1" },
  });
  assert.equal(out.kind, "bound");
  if (out.kind !== "bound") return;
  // Every key reachable from the endpoint, to any depth.
  const keys: string[] = [];
  const walk = (v: unknown) => {
    if (!v || typeof v !== "object") return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      keys.push(k);
      walk(x);
    }
  };
  walk(out.endpoint);
  for (const forbidden of ["x", "y", "at", "point", "position", "dx", "dy"]) {
    assert.ok(!keys.includes(forbidden), `endpoint must not carry "${forbidden}"; keys were ${keys}`);
  }
});

test("the endpoint TYPE has exactly two arms, and neither is a coordinate", () => {
  // A type is not observable at runtime, so this asserts the declaration itself. A third arm — or a
  // coordinate added to either — changes this text, which is the point: the shape IS the guard.
  const decl = /export type SchematicEndpoint =([\s\S]*?);\n/.exec(SOURCE)?.[1];
  assert.ok(decl, "SchematicEndpoint declaration not found");
  const arms = decl!.split("|").filter((a) => a.trim().length);
  assert.equal(arms.length, 2, `expected two arms, got ${arms.length}: ${decl}`);
  assert.match(arms[0]!, /kind: "terminal"/);
  assert.match(arms[1]!, /kind: "vertex"/);
  assert.ok(!/\bx\b\s*:|\by\b\s*:|\bat\b\s*:/.test(decl!), `an arm carries a coordinate: ${decl}`);
});

test("NO COINCIDENCE TEST: the module names no distance, tolerance, quantization or rounding", () => {
  // Comments and strings are where the words legitimately appear (the header argues about them and
  // the refusals quote a point), so strip both before matching. This is the same shape as
  // check-graphics-substrate's rules: what the CODE says, not what the file mentions.
  const code = SOURCE.replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/[^\n]*/g, " ")
    .replace(/`(?:[^`\\]|\\.)*`/g, " ")
    .replace(/"(?:[^"\\]|\\.)*"/g, " ")
    .replace(/'(?:[^'\\]|\\.)*'/g, " ");
  for (const banned of [
    "Math.hypot",
    "Math.sqrt",
    "Math.abs",
    "Math.round",
    "Math.floor",
    "distance",
    "tolerance",
    "epsilon",
    "EPSILON",
    "quantize",
    "nearest",
    "snap(",
  ]) {
    assert.ok(!code.includes(banned), `binding.ts must not contain \`${banned}\` in code`);
  }
});

test("a snap onto EMPTY SHEET SPACE is refused, and the refusal says why there is no third state", () => {
  const out = bindSchematicEndpoint(catalog({}), { kind: "empty", at: { x: 12.7, y: 25.4 } });
  assert.equal(out.kind, "refused");
  if (out.kind !== "refused") return;
  assert.equal(out.code, "snap-target-is-not-a-terminal");
  assert.match(out.detail, /visually coincident but unbound/);
  assert.match(out.detail, /12\.7/);
});

test("a snap onto the SYMBOL BODY is refused, naming every terminal it does offer", () => {
  const out = bindSchematicEndpoint(catalog({ u1a: ["1", "2", "3", "8", "4"] }), {
    kind: "holder",
    holder: "u1a",
  });
  assert.equal(out.kind, "refused");
  if (out.kind !== "refused") return;
  assert.equal(out.code, "snap-holder-not-a-terminal");
  for (const t of ["1", "2", "3", "8", "4"]) assert.match(out.detail, new RegExp(`"${t}"`));
  assert.match(out.detail, /would join every terminal/);
});

test("a terminal the holder does not offer is refused, NAMING THE ONES IT SAW", () => {
  // The LM358's second amplifier: a placement showing unit 2 offers 5/6/7 and the rails, never 1.
  const out = bindSchematicEndpoint(catalog({ u1b: ["5", "6", "7", "8", "4"] }), {
    kind: "terminal",
    ref: { holder: "u1b", terminal: "1" },
  });
  assert.equal(out.kind, "refused");
  if (out.kind !== "refused") return;
  assert.equal(out.code, "snap-terminal-unknown");
  assert.match(out.detail, /"5", "6", "7", "8", "4"/);
  assert.ok(!/"1"/.test(out.detail.split("It offers")[1] ?? ""), "must not offer the missing pin back");
});

test("a holder that is not on the sheet is refused as MISSING, not as an empty terminal list", () => {
  const out = bindSchematicEndpoint(catalog({}), {
    kind: "terminal",
    ref: { holder: "ghost", terminal: "1" },
  });
  assert.equal(out.kind, "refused");
  if (out.kind !== "refused") return;
  assert.equal(out.code, "snap-holder-unknown");
});

test("a holder that offers NOTHING is a different refusal from one that is missing", () => {
  const out = bindSchematicEndpoint(catalog({ frame: [] }), { kind: "holder", holder: "frame" });
  assert.equal(out.kind, "refused");
  if (out.kind !== "refused") return;
  assert.equal(out.code, "snap-holder-offers-no-terminals");
});

test("a vertex binds when it exists and is refused when it does not", () => {
  const c = catalog({}, ["j1"]);
  const ok = bindSchematicEndpoint(c, { kind: "vertex", vertex: "j1" });
  assert.equal(ok.kind, "bound");
  assert.deepEqual((ok as { endpoint: SchematicEndpoint }).endpoint, { kind: "vertex", vertex: "j1" });
  const bad = bindSchematicEndpoint(c, { kind: "vertex", vertex: "j2" });
  assert.equal(bad.kind, "refused");
  if (bad.kind !== "refused") return;
  assert.equal(bad.code, "snap-vertex-unknown");
});

test("a long terminal list elides rather than printing a 144-pin BGA into a sentence", () => {
  const many = Array.from({ length: 144 }, (_, i) => `A${i + 1}`);
  const out = bindSchematicEndpoint(catalog({ u9: many }), { kind: "holder", holder: "u9" });
  assert.equal(out.kind, "refused");
  if (out.kind !== "refused") return;
  assert.match(out.detail, /\(144 in all\)/);
  assert.ok(!out.detail.includes('"A100"'), "must not print every pin");
});
