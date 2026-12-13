// The expression language a `code`/`router` node is written in. Two halves:
//
//   1. IT COMPUTES. Equations, records, lists, higher-order builtins — enough that a body subsystem's
//      logic really can live in a document instead of in a solver family in this repo.
//   2. IT CANNOT REACH ANYTHING. The interesting half. A document is data other people send you, and this
//      evaluates automatically on every keystroke, so every one of these escapes must FAIL — and fail with
//      a message, not by hanging, crashing the process, or quietly returning `undefined`.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_STEPS,
  MAX_CALL_DEPTH,
  MAX_DEPTH,
  MAX_SOURCE,
  createBudget,
  evaluateExpression,
  parseExpression,
  toExprData,
} from "./expr.js";

const run = (src: string, env: Record<string, unknown> = {}) =>
  evaluateExpression(src, toExprData(env) as Record<string, never>);

/** Assert an expression fails, and that the message says something a human can act on. */
function refuses(src: string, match: RegExp, env: Record<string, unknown> = {}): void {
  assert.throws(() => run(src, env), match, `"${src}" did NOT fail`);
}

// ── It computes ─────────────────────────────────────────────────────────────────────────────────────

test("arithmetic, comparison and precedence work the way an author expects", () => {
  assert.equal(run("1 + 2 * 3"), 7);
  assert.equal(run("(1 + 2) * 3"), 9);
  assert.equal(run("2 ^ 3 ^ 2"), 512, "^ is right-associative");
  assert.equal(run("10 % 4"), 2);
  assert.equal(run("1 < 2 && 3 >= 3"), true);
  assert.equal(run("1 == 1.0"), true);
  assert.equal(run("'a' + 'b'"), "ab");
  assert.equal(run("true ? 'yes' : 'no'"), "yes");
  assert.equal(run("-3 + 1"), -2);
});

test("`let` bindings make a handful of equations readable", () => {
  const src = `
    let map = params.meanArterialPressure;
    let cvp = params.centralVenousPressure;
    let dp = map - cvp;
    { perfusion: dp, resistance: dp / params.cardiacOutput }`;
  assert.deepEqual(
    run(src, { params: { meanArterialPressure: 93, centralVenousPressure: 4, cardiacOutput: 5 } }),
    {
      perfusion: 89,
      resistance: 17.8,
    },
  );
});

test("higher-order builtins fold over the members on the wire", () => {
  const env = {
    members: [
      { id: "a", layer: "x", cost: 10 },
      { id: "b", layer: "y", cost: 20 },
      { id: "c", layer: "x", cost: 30 },
    ],
  };
  assert.equal(run("count(filter(members, m -> m.layer == 'x'))", env), 2);
  assert.equal(run("sum(map(members, m -> m.cost))", env), 60);
  assert.equal(run("any(members, m -> m.cost > 25)", env), true);
  assert.equal(run("all(members, m -> m.cost > 25)", env), false);
  assert.deepEqual(run("map(filter(members, m -> m.cost > 15), m -> m.id)", env), ["b", "c"]);
  assert.equal(run("contains(map(members, m -> m.id), 'b')", env), true);
  // A `let`-bound lambda is callable, which is what makes a repeated predicate readable.
  assert.equal(run("let big = m -> m.cost > 15; count(filter(members, big))", env), 2);
});

test("a program is deterministic — the same source and inputs give the same value, always", () => {
  const src = "sum(map(members, m -> m.cost)) / count(members)";
  const env = { members: [{ cost: 1 }, { cost: 2 }, { cost: 6 }] };
  assert.equal(run(src, env), 3);
  assert.equal(run(src, env), 3);
});

// ── It cannot reach anything ────────────────────────────────────────────────────────────────────────

test("SECURITY: the host is not merely hidden — its names do not exist", () => {
  // Every one of these is the SAME error as a typo, because to this interpreter that is all it is: there
  // is no binding for it anywhere, and no syntax that could introduce one.
  for (const name of [
    "globalThis",
    "global",
    "window",
    "self",
    "process",
    "require",
    "fetch",
    "eval",
    "Function",
    "Object",
    "Array",
    "Reflect",
    "Proxy",
    "import",
    "module",
    "exports",
    "Buffer",
    "Deno",
  ]) {
    refuses(name, /is not defined here/);
    refuses(`${name}(1)`, /is not (defined here|a function here)/);
  }
  // `this` and `new` are not even lexable as expressions with meaning.
  refuses("this", /is not defined here/);
  refuses("new Object()", /unexpected "Object" after the expression/);
});

test("SECURITY: there is no prototype path — inherited properties are not a thing this language has", () => {
  const env = { member: { id: "organ:heart" }, list: [1, 2] };
  // Field access is an OWN-property read. `constructor` is the classic first step of a sandbox escape
  // (`x.constructor.constructor("return process")()`); here it does not resolve at all.
  refuses("member.constructor", /no field "constructor"/, env);
  refuses("member.__proto__", /no field "__proto__"/, env);
  refuses("member.prototype", /no field "prototype"/, env);
  refuses("member.constructor.constructor('return process')()", /no field "constructor"/, env);
  refuses("member.toString", /no field "toString"/, env);
  refuses("member.valueOf", /no field "valueOf"/, env);
  refuses("member.hasOwnProperty", /no field "hasOwnProperty"/, env);
  refuses("member['constructor']", /no field "constructor"/, env);
  // Same for values the program builds itself, and for lists and strings.
  refuses("{ a: 1 }.constructor", /no field "constructor"/);
  refuses("list.constructor", /only records have fields/, env);
  refuses("'abc'.constructor", /only records have fields/, env);
});

test("SECURITY: an authored `__proto__` cannot reassign a prototype — the key is refused outright", () => {
  refuses("{ __proto__: 1 }", /"__proto__" is not a usable record key/);
  refuses("{ 'constructor': 1 }", /"constructor" is not a usable record key/);
  refuses("let __proto__ = 1; __proto__", /is not a usable name/);
  // …and the global Object prototype is untouched by anything above.
  assert.equal(({} as Record<string, unknown>)["polluted"], undefined);
});

test("SECURITY: the token stream is CLOSED — unknown syntax is a positioned error, not a silent read", () => {
  for (const src of ["`x`", "$x", "a\\b", "a @ b", "\u0000", "a ~ b", "#{x}"]) {
    assert.throws(
      () => run(src),
      /unexpected character|expression ended early|is not defined here/,
      `"${src}" was accepted`,
    );
  }
  // A template literal, a regex literal and a semicolon-chained statement list all fail to parse rather
  // than being partially interpreted.
  refuses("1; 2", /unexpected ";"/);
  refuses("a = 1", /unexpected "="/, { a: 1 });
});

test("SECURITY: the environment can only ever hold data — a host function is dropped, not passed through", () => {
  const smuggled = toExprData({
    fn: () => "escaped",
    nested: { deeper: { fn: function named() {} } },
    sym: Symbol("s"),
    ok: 42,
  }) as Record<string, unknown>;
  // The key is DROPPED, not nulled: a field that is present-but-null reads as "there was something here",
  // which is exactly the wrong impression to leave about a function that was refused entry.
  assert.deepEqual(Object.keys(smuggled), ["nested", "ok"]);
  assert.deepEqual(Object.keys((smuggled.nested as { deeper: object }).deeper), []);
  assert.equal(smuggled.ok, 42);
  // …so even a caller that tried to hand one in gives the program nothing to call.
  refuses("fn(1)", /"fn" is not a function here/, { fn: () => "escaped" });
  refuses("fn", /"fn" is not defined here/, { fn: () => "escaped" });
});

test("SECURITY: a class instance's methods do not survive into the environment", () => {
  class Doc {
    secret = "s3cret";
    reveal(): string {
      return this.secret;
    }
  }
  const env = { doc: new Doc() };
  // The own data field crosses (it is data); the method does not exist on the converted value at all.
  assert.equal(run("doc.secret", env), "s3cret");
  refuses("doc.reveal", /no field "reveal"/, env);
});

test("SECURITY: runaway work hits a hard step budget instead of hanging the editor", () => {
  const members = Array.from({ length: 200 }, (_, i) => ({ id: `m${i}`, cost: i }));
  // 200 × 200 × 200 nested fan-out. Nothing here is a loop keyword; the cap does not care.
  refuses(
    "sum(map(members, a -> sum(map(members, b -> sum(map(members, c -> c.cost))))))",
    /exceeded its evaluation budget/,
    { members },
  );
  // The budget is per NODE and SHARED across every run of it, so a member-scope node's total cost is
  // bounded by the node rather than multiplied by the size of the scene.
  const budget = createBudget(200);
  assert.throws(
    () => {
      for (let i = 0; i < 500; i++) evaluateExpression("1 + 1", {}, budget);
    },
    /exceeded its evaluation budget/,
    "a shared budget was not being spent across successive runs",
  );
});

test("SECURITY: recursion cannot be written at all, and a deep call chain is capped anyway", () => {
  // A lambda captures the scope BEFORE its own binding, and a lambda cannot be stored in a list or record,
  // so there is no expression that names itself. Runaway recursion is not merely bounded — it is unsayable.
  refuses("let f = x -> f(x); f(1)", /"f" is not a function here/);
  // Nor can a lambda be smuggled to itself through a container — neither holds one.
  refuses("let f = x -> x; map([f], g -> 1)", /a list cannot hold a function/);
  refuses("let f = x -> x; { g: f }", /cannot hold a function/);
  assert.ok(MAX_CALL_DEPTH > 0);
});

test("SECURITY: source length, token count and nesting are capped at parse", () => {
  assert.throws(() => parseExpression("1 +".repeat(MAX_SOURCE) + "1"), /characters; the limit is/);
  assert.throws(
    () => parseExpression("(".repeat(MAX_DEPTH + 5) + "1" + ")".repeat(MAX_DEPTH + 5)),
    /nests deeper than/,
  );
});

// ── It GENERATES ────────────────────────────────────────────────────────────────────────────────────
//
// Everything above transforms a list the caller handed in. These three are the only builtins whose output
// is bigger than their input, and they exist so a node can DEFINE objects rather than only describe the
// ones it received — a language with no loop, no fold and no terminating recursion otherwise has no
// expression at all that yields n things.

test("range() builds a counted series, inclusive at BOTH ends and only counting up", () => {
  assert.deepEqual(run("range(1, 4)"), [1, 2, 3, 4]);
  assert.deepEqual(run("range(0, 0)"), [0]);
  assert.deepEqual(run("range(-2, 1)"), [-2, -1, 0, 1]);
  // Two arguments, always. A one-argument form would have to pick between `[0…n-1]` and `[1…n]`, and
  // either choice is a silent off-by-one for the other reader — so neither is offered.
  refuses("range(4)", /range\(\) takes 2 arguments/);
  // Counting backwards is a mistake far more often than an intent, so it is refused rather than reversed.
  refuses("range(4, 1)", /counts backwards/);
  refuses("range(1.5, 3)", /needs whole numbers/);
  refuses("range(1, 100000)", /the limit is/);
});

test("str() is the explicit conversion an id built from a counter needs", () => {
  assert.equal(run("'rib_left_' + str(3)"), "rib_left_3");
  assert.equal(run("str(2.5)"), "2.5");
  assert.equal(run("str(true)"), "true");
  assert.equal(run("str('already')"), "already");
  // `+` still refuses to mix, which is why the conversion has to be written down.
  refuses("'n=' + 3", /needs a finite number/);
  // `null` is refused rather than stringified: "null" baked into a member id looks deliberate.
  refuses("str(null)", /has no single obvious text form/);
  refuses("str([1])", /has no single obvious text form/);
});

test("flatten() folds nested generation into one list, and refuses a half-flat one", () => {
  assert.deepEqual(run("flatten([[1, 2], [3]])"), [1, 2, 3]);
  assert.deepEqual(run("flatten([])"), []);
  assert.deepEqual(run("flatten([[], [1]])"), [1]);
  // A "flattened" list that is half elements and half lists is a mess whose failure surfaces much later,
  // in whatever consumes it.
  refuses("flatten([[1], 2])", /needs a list OF LISTS/);
  refuses("flatten(1)", /needs a list/);
});

test("the three of them compose into the definition of a parameterised series", () => {
  // Exactly the shape a `produce` node runs: regions → elements → one flat list of definitions.
  const src = `
    let element = tag -> n -> { key: tag + str(n), name: 'Element ' + tag + str(n) };
    flatten(map(params.regions, r -> map(range(1, r.count), n -> element(r.tag)(n))))`;
  const out = run(src, {
    params: {
      regions: [
        { tag: "C", count: 2 },
        { tag: "T", count: 3 },
      ],
    },
  }) as {
    key: string;
  }[];
  assert.deepEqual(
    out.map((x) => x.key),
    ["C1", "C2", "T1", "T2", "T3"],
  );
});

test("SECURITY: generation is bounded by fuel AND by length, so neither escapes the other", () => {
  // Fuel bounds the TIME (both burn a step per element); the length cap bounds the PEAK MEMORY of one
  // call, which fuel cannot — a hundred-million-element list would otherwise exist before the budget
  // noticed. Nested generation multiplies, and the budget catches that too.
  // One big-but-legal list: inside both caps, and it costs fuel proportional to its length.
  assert.equal(run("count(range(1, 20000))"), 20000);
  // Past the LENGTH cap, and no amount of remaining fuel buys it — the allocation is what is refused.
  refuses("range(1, 20001)", /the limit is 20000/);
  // Past the FUEL cap: three legal-sized lists in one program is more work than a node may do, which is
  // the bound the length cap alone would miss.
  refuses(
    "count(range(1, 20000)) + count(range(1, 20000)) + count(range(1, 20000))",
    /evaluation budget/,
  );
  // Nested generation MULTIPLIES, and both caps are there to catch it depending on which way it grows:
  // collecting 200 × 200 trips the length cap before the fuel…
  refuses("flatten(map(range(1, 200), i -> range(1, 200)))", /more than 20000 elements/);
  // …while doing 400 × 150 units of work and keeping none of it trips the fuel, which the length cap
  // would never see.
  refuses("count(map(range(1, 400), i -> count(range(1, 150))))", /evaluation budget/);
});

test("failures name what is wrong instead of producing a plausible number", () => {
  refuses("1 / 0", /division by zero/);
  refuses("1 + 'a'", /needs a finite number/);
  refuses("'a' && true", /needs true\/false/);
  refuses("[1, 2][5]", /outside a list of 2/);
  refuses("log(0)", /needs a positive number/);
  refuses("x -> x", /must produce a value, not a function/);
  refuses("{ a: 1 }.b", /no field "b" — this record has: a/);
  refuses("map([1], 3)", /needs a function like/);
  assert.ok(DEFAULT_STEPS > 1000);
});
