/**
 * Tests for the sparse LU solver.
 *
 * ── WHAT COUNTS AS EVIDENCE HERE ────────────────────────────────────────────────────────────────────
 *
 * A linear solver is one of the few things that can be tested to the bit, so nothing in this file
 * asserts against output that this code produced. Every claim is anchored to something outside it:
 *
 *   • CRAMER'S RULE, worked by hand, on systems small enough to check by eye. A determinant computed on
 *     paper cannot share a bug with the factorization.
 *   • `DenseSystem` from ./mna.ts — an independent factorization (dense, partial pivoting, natural
 *     order) of the same matrix. Two unrelated eliminations agreeing to 1e-10 relative over hundreds of
 *     structurally different systems is the strongest statement available, and it is the one that would
 *     break first if the permutation bookkeeping were wrong.
 *   • CLOSED-FORM CIRCUIT ANSWERS. A resistive ladder whose node voltages halve at every stage has an
 *     exactly known solution derived from KCL, not from a simulation, and it exercises what random
 *     matrices do not: a real MNA matrix, indefinite, with a voltage-source row that has NO diagonal
 *     entry at all.
 *   • A CONSERVATION LAW. A passive resistor network driven by one 5 V source cannot have a node outside
 *     [0, 5] — the discrete maximum principle. It needs no reference solver at all, which is what makes
 *     it the right instrument at a size where running the dense solver is expensive.
 *   • COUNTED FILL-IN. "The ordering works" is a claim about an integer, so the arrowhead test asserts
 *     the integer, against a natural-order symbolic elimination computed independently in this file, and
 *     the asymmetric-structure test asserts it against an independent Markowitz elimination.
 *
 * ── MUST-FAIL CONTROLS ──────────────────────────────────────────────────────────────────────────────
 *
 * Two implementations that are wrong in ways every other test in this file would pass:
 *
 *   1. MARKOWITZ WITHOUT THE THRESHOLD. `threshold pivoting is load-bearing` builds a matrix where the
 *      minimum-fill pivot is uniquely the 1e-18 entry, so pure Markowitz MUST select it, and then
 *      asserts that the answer is wrong by 100% while the thresholded solver is right. Delete the
 *      threshold test from sparse.ts and the accuracy half of that test fails immediately.
 *   2. A SYMBOLIC PHASE REUSED WHEN IT SHOULD NOT BE. `a stale pivot order is detected and redone`
 *      solves the same pattern twice with values that make the first factorization's pivot order
 *      numerically invalid. A solver that replays the tape regardless returns a plausible, wrong vector.
 *      Its mirror, `the symbolic phase is reused across a whole run`, asserts the analysis count stays
 *      at 1 over 40 refactorizations — which is what fails if reuse is quietly abandoned and the answers
 *      stay right while the performance argument evaporates.
 *
 * ── WHAT THESE TESTS ARE MEASURED TO CATCH ──────────────────────────────────────────────────────────
 *
 * Each guard in sparse.ts was deleted in turn and this suite re-run, because a green tick that means
 * "not examined" is worse than no tick. Removing the threshold test fails 3 tests; removing the
 * staleness check on refactorization fails 1 (its dedicated control); not invalidating the tape on a new
 * (row, col) fails 1; searching the whole matrix instead of the diagonal first fails 5; dropping the
 * column permutation fails 13; not reloading values before a replay fails 4; accepting a zero pivot
 * fails 2; never creating fill-in fails 10.
 *
 * That exercise found a real blind spot, which is why `on ASYMMETRIC structure the Markowitz product
 * tracks an independent symbolic ordering` exists — see its comment. Three different mutilations of the
 * Markowitz cost comparison were caught by NOTHING, because on symmetric structure the product is inert.
 * Two of the three are now caught by that test.
 *
 * ONE IS STILL NOT, and saying so is more useful than pretending otherwise. Replacing the search's
 * completeness bound (`bestCost <= (len−1)²`) with "stop at the first bucket that yields a candidate"
 * changes no test in this file, and produced bit-identical fill on every family tried — the arrowhead,
 * a 30×30 mesh, a banded matrix and the twelve asymmetric patterns. The reason is structural rather than
 * lucky: the search walks ROWS and COLUMNS shortest-first, so a cheap pivot sitting in a long row is
 * still reached through its short column, and the first bucket to yield anything has almost always
 * already yielded the best. The bound is kept because it is what makes the search provably complete, but
 * no evidence here says it changes an outcome, and a test asserting that it does would be a test written
 * to pass.
 *
 * Deterministic throughout: no `Math.random`. Every "random" matrix comes from an integer hash of its
 * own indices, so a failure is reproducible on any machine and a regression is never a platform
 * difference.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { DenseSystem, GROUND, stampConductance, stampVoltageSource, type StampTarget } from "./mna";
import { ComplexSparseSystem, SparseSystem } from "./sparse";
import { ComplexSystem } from "./ac";

// ── Deterministic pseudo-randomness ─────────────────────────────────────────────────────────────────
//
// A finalizer-style integer hash of the indices. Not cryptography and not trying to be — it just has to
// decorrelate neighbouring (i, j) so the generated structures are not accidentally banded, and it has to
// give the same bits everywhere. `Math.random` would make a failure unreproducible, which for a solver
// is the difference between a bug report and a ghost story.

function hash(a: number, b: number, c: number): number {
  let h =
    (Math.imul(a + 1, 0x9e3779b1) ^ Math.imul(b + 1, 0x85ebca6b) ^ Math.imul(c + 1, 0xc2b2ae35)) |
    0;
  h = Math.imul(h ^ (h >>> 15), 0x2545f491);
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 0x27d4eb2f);
  return (h ^ (h >>> 16)) >>> 0;
}

/** A deterministic value in [0, 1). */
function unit(a: number, b: number, c: number): number {
  return hash(a, b, c) / 4294967296;
}

// ── Comparison helpers ──────────────────────────────────────────────────────────────────────────────

function relativeError(x: Float64Array, reference: Float64Array): number {
  assert.equal(x.length, reference.length);
  let num = 0;
  let den = 0;
  for (let i = 0; i < x.length; i++) {
    const d = x[i]! - reference[i]!;
    num += d * d;
    den += reference[i]! * reference[i]!;
  }
  if (den === 0) return Math.sqrt(num);
  return Math.sqrt(num / den);
}

/** A builder writes one specific matrix + rhs into any {@link StampTarget}. */
type Build = (t: StampTarget) => void;

function solveDense(size: number, build: Build): Float64Array | null {
  const sys = new DenseSystem(size);
  build(sys);
  return sys.solve();
}

function solveSparse(size: number, build: Build, tau?: number): Float64Array | null {
  const sys =
    tau === undefined ? new SparseSystem(size) : new SparseSystem(size, { pivotThreshold: tau });
  build(sys);
  return sys.solve();
}

/**
 * Nonzeros in L + U if the matrix were eliminated in NATURAL diagonal order — the thing Markowitz
 * exists to beat. A boolean symbolic elimination, written here and not imported, so the comparison in
 * the arrowhead test is against an independent computation rather than against the code under test.
 */
function naturalOrderFill(size: number, entries: readonly (readonly [number, number])[]): number {
  const rows: Set<number>[] = Array.from({ length: size }, () => new Set<number>());
  for (const [i, j] of entries) rows[i]!.add(j);
  for (let k = 0; k < size; k++) {
    const pivotRow = rows[k]!;
    if (!pivotRow.has(k)) continue; // natural order has no pivot here; it would have to search
    for (let i = k + 1; i < size; i++) {
      const row = rows[i]!;
      if (!row.has(k)) continue;
      for (const j of pivotRow) if (j > k) row.add(j);
    }
  }
  let total = 0;
  for (const row of rows) total += row.size;
  return total;
}

/**
 * An INDEPENDENT symbolic elimination over the boolean pattern, used to anchor the ordering claim.
 *
 * It implements the same heuristic as sparse.ts and shares none of its machinery: sets instead of linked
 * lists, an O(n) scan of every active row instead of count buckets, no threshold test, no operation tape.
 * Two implementations of one heuristic arriving at the same fill count is evidence; the solver agreeing
 * with itself is not.
 *
 *   • `min-product` — diagonal first, choosing the smallest Markowitz product (r−1)(c−1).
 *   • `first-shortest` — diagonal first, choosing the SHORTEST ROW and ignoring the column count. This is
 *     the plausible-but-weaker strategy, and having it here is what stops the min-product assertion from
 *     being vacuous: if the two agreed, the product would not be doing anything.
 */
function symbolicFill(
  size: number,
  pattern: readonly (readonly [number, number])[],
  strategy: "min-product" | "first-shortest",
): number {
  const rows: Set<number>[] = Array.from({ length: size }, () => new Set<number>());
  const cols: Set<number>[] = Array.from({ length: size }, () => new Set<number>());
  const everCreated = new Set<number>();
  const add = (i: number, j: number): void => {
    if (rows[i]!.has(j)) return;
    rows[i]!.add(j);
    cols[j]!.add(i);
    everCreated.add(i * size + j);
  };
  for (const [i, j] of pattern) add(i, j);

  const rowActive = new Uint8Array(size).fill(1);
  const colActive = new Uint8Array(size).fill(1);
  const activeCount = (set: Set<number>, active: Uint8Array): number => {
    let c = 0;
    for (const v of set) if (active[v]) c++;
    return c;
  };

  for (let k = 0; k < size; k++) {
    let bestRow = -1;
    let bestCol = -1;
    let bestCost = Infinity;
    let bestLen = Infinity;
    const consider = (i: number, j: number, rc: number, cc: number): void => {
      const cost = (rc - 1) * (cc - 1);
      if (strategy === "min-product") {
        if (cost < bestCost) {
          bestCost = cost;
          bestRow = i;
          bestCol = j;
        }
      } else if (rc < bestLen) {
        bestLen = rc;
        bestRow = i;
        bestCol = j;
      }
    };
    for (let i = 0; i < size; i++) {
      if (!rowActive[i] || !colActive[i] || !rows[i]!.has(i)) continue;
      const rc = activeCount(rows[i]!, colActive);
      const cc = activeCount(cols[i]!, rowActive);
      if (rc === 0 || cc === 0) continue;
      consider(i, i, rc, cc);
    }
    if (bestRow === -1) {
      for (let i = 0; i < size; i++) {
        if (!rowActive[i]) continue;
        const rc = activeCount(rows[i]!, colActive);
        if (rc === 0) continue;
        for (const j of rows[i]!) {
          if (!colActive[j]) continue;
          consider(i, j, rc, activeCount(cols[j]!, rowActive));
        }
      }
    }
    if (bestRow === -1) break; // structurally singular; the fill so far is the answer
    rowActive[bestRow] = 0;
    colActive[bestCol] = 0;
    const pivotCols = [...rows[bestRow]!].filter((j) => colActive[j]);
    for (const i of [...cols[bestCol]!]) {
      if (!rowActive[i]) continue;
      for (const j of pivotCols) add(i, j);
    }
  }
  return everCreated.size;
}

// ────────────────────────────────────────────────────────────────────────────────────────────────────
// ANCHOR 1 — hand-solvable systems, by Cramer's rule
// ────────────────────────────────────────────────────────────────────────────────────────────────────

test("2x2 with a ZERO diagonal matches Cramer's rule", () => {
  // A = [[0, 1], [1, 1]], b = [3, 5].  det = 0·1 − 1·1 = −1.
  //   x0 = det[[3,1],[5,1]] / −1 = (3 − 5) / −1 = 2
  //   x1 = det[[0,3],[1,5]] / −1 = (0 − 3) / −1 = 3
  // The zero on the diagonal is the whole point: this is the shape a voltage source's own row has, and
  // any solver that assumes a usable diagonal entry divides by zero right here.
  const build: Build = (t) => {
    t.addA(0, 1, 1);
    t.addA(1, 0, 1);
    t.addA(1, 1, 1);
    t.addB(0, 3);
    t.addB(1, 5);
  };
  const x = solveSparse(2, build);
  assert.ok(x);
  assert.ok(Math.abs(x[0]! - 2) <= 1e-12, `x0 = ${x[0]}`);
  assert.ok(Math.abs(x[1]! - 3) <= 1e-12, `x1 = ${x[1]}`);
});

test("3x3 matches Cramer's rule to 1e-12", () => {
  // A = [[2,−1,0], [−1,3,−1], [0,−1,2]], b = [1,2,3].
  //   det A = 2(3·2 − 1) + 1(−1·2 − 0) = 10 − 2 = 8
  //   x0 = det[[1,−1,0],[2,3,−1],[3,−1,2]] / 8 = (1·5 + 1·7) / 8 = 12/8 = 1.5
  //   x1 = det[[2,1,0],[−1,2,−1],[0,3,2]] / 8 = (2·7 + 2) / 8 = 16/8 = 2
  //   x2 = det[[2,−1,1],[−1,3,2],[0,−1,3]] / 8 = (2·11 − 3 + 1) / 8 = 20/8 = 2.5
  // Verified by substitution: 2(1.5) − 2 = 1 ✓, −1.5 + 6 − 2.5 = 2 ✓, −2 + 5 = 3 ✓.
  const build: Build = (t) => {
    t.addA(0, 0, 2);
    t.addA(0, 1, -1);
    t.addA(1, 0, -1);
    t.addA(1, 1, 3);
    t.addA(1, 2, -1);
    t.addA(2, 1, -1);
    t.addA(2, 2, 2);
    t.addB(0, 1);
    t.addB(1, 2);
    t.addB(2, 3);
  };
  const x = solveSparse(3, build);
  assert.ok(x);
  assert.ok(Math.abs(x[0]! - 1.5) <= 1e-12, `x0 = ${x[0]}`);
  assert.ok(Math.abs(x[1]! - 2) <= 1e-12, `x1 = ${x[1]}`);
  assert.ok(Math.abs(x[2]! - 2.5) <= 1e-12, `x2 = ${x[2]}`);
});

test("1x1 and the empty system", () => {
  const one = new SparseSystem(1);
  one.addA(0, 0, 4);
  one.addB(0, 10);
  const x = one.solve();
  assert.ok(x);
  assert.equal(x[0], 2.5);

  const zero = new SparseSystem(0);
  const e = zero.solve();
  assert.ok(e);
  assert.equal(e.length, 0);

  const singular = new SparseSystem(1);
  singular.addB(0, 1);
  assert.equal(singular.solve(), null);
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────
// ANCHOR 2 — agreement with an independent factorization, over many structures and sizes
// ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A sparse, diagonally dominant system. Dominance is not for the solver's benefit — it is the cheapest
 * way to GUARANTEE the generated matrix is nonsingular, so a `null` from either solver is unambiguously
 * a bug and never an unlucky draw.
 */
function dominantBuilder(n: number, seed: number): Build {
  return (t) => {
    for (let i = 0; i < n; i++) {
      let offDiagonal = 0;
      const degree = 1 + (hash(i, 0, seed) % 5);
      for (let d = 1; d <= degree; d++) {
        const j = hash(i, d, seed) % n;
        if (j === i) continue;
        const v = -10 + 20 * unit(i, d + 100, seed);
        t.addA(i, j, v);
        offDiagonal += Math.abs(v);
      }
      t.addA(i, i, (offDiagonal + 1) * (hash(i, 7, seed) % 2 === 0 ? 1 : -1));
      t.addB(i, -5 + 10 * unit(i, 55, seed));
    }
  };
}

/**
 * A saddle-point / KKT system — the shape MNA actually produces.
 *
 *   A = [ D  B ]      D symmetric positive definite (a resistor network),
 *       [ Bᵀ 0 ]      B one column per voltage-defined element, ZERO block on the diagonal.
 *
 * Nonsingular by construction: D is SPD and B has full column rank because constraint column c owns
 * node c outright (rows 0..k−1 of B are the identity), so no two "sources" can form a loop. That last
 * detail is what stops the generator from occasionally emitting a genuinely singular circuit and
 * calling it a solver bug.
 */
function saddleBuilder(m: number, k: number, seed: number): Build {
  return (t) => {
    for (let i = 0; i < m; i++) {
      t.addA(i, i, 1 + 4 * unit(i, 3, seed));
      const j = hash(i, 11, seed) % m;
      if (j !== i) {
        const g = 0.5 + 3 * unit(i, 12, seed);
        t.addA(i, i, g);
        t.addA(j, j, g);
        t.addA(i, j, -g);
        t.addA(j, i, -g);
      }
      t.addB(i, -2 + 4 * unit(i, 21, seed));
    }
    for (let c = 0; c < k; c++) {
      const branch = m + c;
      t.addA(c, branch, 1);
      t.addA(branch, c, 1);
      const other = k + (hash(c, 31, seed) % Math.max(1, m - k));
      if (other < m) {
        t.addA(other, branch, -1);
        t.addA(branch, other, -1);
      }
      t.addB(branch, -3 + 6 * unit(c, 41, seed));
    }
  };
}

const SIZES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 320];

test("agrees with DenseSystem on diagonally dominant sparse systems, n = 1..320", () => {
  let worst = 0;
  let worstAt = "";
  for (const n of SIZES) {
    for (let seed = 0; seed < 4; seed++) {
      const build = dominantBuilder(n, seed);
      const dense = solveDense(n, build);
      const sparse = solveSparse(n, build);
      assert.ok(
        dense,
        `dense went singular at n=${n} seed=${seed}; the generator is supposed to be dominant`,
      );
      assert.ok(sparse, `sparse went singular at n=${n} seed=${seed}`);
      const err = relativeError(sparse, dense);
      if (err > worst) {
        worst = err;
        worstAt = `n=${n} seed=${seed}`;
      }
      assert.ok(err <= 1e-10, `n=${n} seed=${seed}: relative difference ${err}`);
    }
  }
  assert.ok(worst <= 1e-10, `worst ${worst} at ${worstAt}`);
});

test("agrees with DenseSystem on INDEFINITE saddle-point (MNA-shaped) systems", () => {
  for (const m of SIZES) {
    if (m < 3) continue;
    const k = Math.max(1, Math.floor(m / 4));
    for (let seed = 0; seed < 4; seed++) {
      const n = m + k;
      const build = saddleBuilder(m, k, seed);
      const dense = solveDense(n, build);
      const sparse = solveSparse(n, build);
      assert.ok(dense, `dense singular at m=${m} seed=${seed}`);
      assert.ok(sparse, `sparse singular at m=${m} seed=${seed}`);
      const err = relativeError(sparse, dense);
      assert.ok(err <= 1e-10, `m=${m} k=${k} seed=${seed}: relative difference ${err}`);
    }
  }
});

test("the residual A·x − b is at rounding level, checked against the stamps directly", () => {
  // Agreement with the dense solver rules out a difference; the residual rules out both solvers being
  // wrong the same way. It is computed from a THIRD copy of the matrix, stamped into a plain recorder.
  for (const n of [7, 33, 129, 257]) {
    const build = dominantBuilder(n, 9);
    const rows: Map<number, number>[] = Array.from({ length: n }, () => new Map<number, number>());
    const b = new Float64Array(n);
    build({
      addA(i, j, v) {
        if (i < 0 || j < 0) return;
        rows[i]!.set(j, (rows[i]!.get(j) ?? 0) + v);
      },
      addB(i, v) {
        if (i < 0) return;
        b[i]! += v;
      },
    });
    const x = solveSparse(n, build);
    assert.ok(x);
    let residual = 0;
    let scale = 0;
    for (let i = 0; i < n; i++) {
      let s = -b[i]!;
      for (const [j, v] of rows[i]!) {
        s += v * x[j]!;
        scale = Math.max(scale, Math.abs(v * x[j]!));
      }
      residual = Math.max(residual, Math.abs(s));
    }
    assert.ok(
      residual <= 1e-10 * Math.max(1, scale),
      `n=${n}: residual ${residual} against scale ${scale}`,
    );
  }
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────
// ANCHOR 3 — real MNA matrices with closed-form answers
// ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A resistive ladder whose node voltages HALVE at every stage, built from the real stamps in mna.ts.
 *
 * Derived, not measured. Demand v_j = V/2^j. The series resistor between stage j and j+1 then carries
 * (V/2^j − V/2^(j+1))/R = V/(2^(j+1)·R). Node j+1 passes V/(2^(j+2)·R) onward, so its shunt must sink
 * the difference, V/(2^(j+2)·R), at a voltage of V/2^(j+1) — a conductance of exactly 1/(2R). The final
 * node sinks everything arriving, V/(2^(N−1)·R) at V/2^(N−1), so its terminator is exactly R.
 *
 * Hence: series R throughout, shunt 2R at every interior node, terminator R. And the source branch
 * current is the current through the first series resistor, V/(2R) — carried with a MINUS because
 * `stampVoltageSource` writes `+i` into node a's KCL row, which makes i the current LEAVING node a into
 * the source while the source is in fact driving current out into the ladder.
 */
function halvingLadder(t: StampTarget, stages: number, v: number, r: number): void {
  const branch = stages; // one extra unknown, after the `stages` node voltages
  stampVoltageSource(t, 0, GROUND, branch, v);
  for (let j = 0; j + 1 < stages; j++) stampConductance(t, j, j + 1, 1 / r);
  for (let j = 1; j + 1 < stages; j++) stampConductance(t, j, GROUND, 1 / (2 * r));
  stampConductance(t, stages - 1, GROUND, 1 / r);
}

test("MNA ladder: node voltages match the closed form V/2^j to 1e-12", () => {
  const stages = 12;
  const V = 4;
  const R = 1000;
  const sys = new SparseSystem(stages + 1);
  halvingLadder(sys, stages, V, R);
  const x = sys.solve();
  assert.ok(x, "the ladder is a perfectly ordinary circuit and must not be singular");

  for (let j = 0; j < stages; j++) {
    const expected = V / 2 ** j;
    const err = Math.abs(x[j]! - expected) / expected;
    assert.ok(err <= 1e-12, `node ${j}: got ${x[j]}, closed form ${expected}, relative ${err}`);
  }
  const expectedBranch = -V / (2 * R);
  assert.ok(
    Math.abs(x[stages]! - expectedBranch) / Math.abs(expectedBranch) <= 1e-12,
    `source branch current: got ${x[stages]}, closed form ${expectedBranch}`,
  );
});

test("MNA ladder: a series divider of N equal resistors gives V·(N−k)/N", () => {
  // The other closed form worth having, because it is impossible to get subtly right: N identical
  // resistors in series from a source to ground put node k at exactly V(N−k)/N, and the source branch
  // carries exactly V/(N·R).
  const N = 40;
  const V = 10;
  const R = 220;
  const size = N; // N−1 interior nodes... node 0 is the driven top, nodes 1..N−1 interior, plus 1 branch
  const sys = new SparseSystem(size);
  const branch = N - 1;
  stampVoltageSource(sys, 0, GROUND, branch, V);
  for (let k = 0; k + 1 < N - 1; k++) stampConductance(sys, k, k + 1, 1 / R);
  stampConductance(sys, N - 2, GROUND, 1 / R);

  const x = sys.solve();
  assert.ok(x);
  for (let k = 0; k < N - 1; k++) {
    const expected = (V * (N - 1 - k)) / (N - 1);
    assert.ok(
      Math.abs(x[k]! - expected) <= 1e-12 * V,
      `node ${k}: got ${x[k]}, closed form ${expected}`,
    );
  }
  assert.ok(
    Math.abs(x[branch]! + V / ((N - 1) * R)) <= 1e-15,
    `branch current: got ${x[branch]}, closed form ${-V / ((N - 1) * R)}`,
  );
});

test("a 2-D resistor mesh with a source agrees with DenseSystem", () => {
  // Not a closed form, but the structure a real board has: a grid where fill-in is a genuine threat and
  // the natural order is mediocre. Compared against the dense factorization.
  //
  // The size is chosen, not arbitrary. A resistor grid is diagonally dominant, and dominance is
  // destroyed by OFF-DIAGONAL pivoting: each such pivot can carry a multiplier of 4 (the diagonal is
  // four conductances, the off-diagonal is one), and the growth compounds. At side = 12 a solver that
  // ignores the diagonal is wrong by only 3e-10 and this test would pass it by a whisker; at side = 20
  // it is wrong by 9e-6. The larger grid is what makes this test able to fail.
  const side = 20;
  const nodes = side * side;
  const size = nodes + 1;
  const build: Build = (t) => {
    const at = (r: number, c: number) => r * side + c;
    for (let r = 0; r < side; r++) {
      for (let c = 0; c < side; c++) {
        if (c + 1 < side) stampConductance(t, at(r, c), at(r, c + 1), 1e-3);
        if (r + 1 < side) stampConductance(t, at(r, c), at(r + 1, c), 1e-3);
      }
    }
    stampConductance(t, at(side - 1, side - 1), GROUND, 1e-2);
    stampVoltageSource(t, at(0, 0), GROUND, nodes, 5);
  };
  const dense = solveDense(size, build);
  const sparse = solveSparse(size, build);
  assert.ok(dense);
  assert.ok(sparse);
  assert.ok(
    relativeError(sparse, dense) <= 1e-10,
    `relative difference ${relativeError(sparse, dense)}`,
  );
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────
// ANCHOR 4 — singularity is detected, not approximated
// ────────────────────────────────────────────────────────────────────────────────────────────────────

test("a structurally singular matrix (an empty row) returns null", () => {
  const build: Build = (t) => {
    t.addA(0, 0, 1);
    t.addA(0, 2, 2);
    t.addA(2, 0, 3);
    t.addA(2, 2, 4);
    t.addB(0, 1);
    t.addB(1, 1);
    t.addB(2, 1);
  };
  assert.equal(solveSparse(3, build), null);
  assert.equal(solveDense(3, build), null, "the dense solver must agree it is singular");

  const sys = new SparseSystem(3);
  build(sys);
  sys.solve();
  assert.equal(sys.lastPivotRatio, 0, "a singular solve reports a zero pivot ratio");
});

test("a numerically singular matrix (two identical rows) returns null", () => {
  const build: Build = (t) => {
    for (const row of [0, 1]) {
      t.addA(row, 0, 1);
      t.addA(row, 1, 2);
      t.addA(row, 2, 3);
    }
    t.addA(2, 0, 4);
    t.addA(2, 1, 5);
    t.addA(2, 2, 7);
    t.addB(0, 1);
    t.addB(1, 1);
    t.addB(2, 2);
  };
  assert.equal(solveSparse(3, build), null);
  assert.equal(solveDense(3, build), null);
});

test("a floating subcircuit — the real circuit meaning of singular — returns null", () => {
  // Nodes 0 and 1 are connected to each other and to nothing else. Their voltages are defined only up to
  // a constant, which is exactly what a singular MNA matrix is saying.
  const build: Build = (t) => {
    stampConductance(t, 0, 1, 1e-3);
    stampConductance(t, 2, GROUND, 1e-3);
    t.addB(2, 1e-3);
  };
  assert.equal(solveSparse(3, build), null);
  assert.equal(solveDense(3, build), null);
});

test("a voltage source shorted onto another returns null", () => {
  // Two ideal sources across the same node pair: their two constitutive rows are proportional, so the
  // matrix is singular no matter what values they carry.
  const build: Build = (t) => {
    stampVoltageSource(t, 0, GROUND, 1, 5);
    stampVoltageSource(t, 0, GROUND, 2, 3);
  };
  assert.equal(solveSparse(3, build), null);
  assert.equal(solveDense(3, build), null);
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────
// ANCHOR 5 — fill-in is counted, not assumed
// ────────────────────────────────────────────────────────────────────────────────────────────────────

test("arrowhead: Markowitz produces ZERO fill where the natural order fills the whole matrix", () => {
  const n = 200;
  const entries: [number, number][] = [];
  const build: Build = (t) => {
    t.addA(0, 0, n + 1);
    for (let i = 1; i < n; i++) {
      t.addA(0, i, 1);
      t.addA(i, 0, 1);
      t.addA(i, i, 1);
      t.addB(i, 1);
    }
    t.addB(0, 1);
  };
  entries.push([0, 0]);
  for (let i = 1; i < n; i++) {
    entries.push([0, i], [i, 0], [i, i]);
  }

  const sys = new SparseSystem(n);
  build(sys);
  const x = sys.solve();
  assert.ok(x);

  const stamped = 3 * n - 2;
  assert.equal(sys.nonzeroCount(), stamped);

  // The number the whole ordering strategy exists to produce. Eliminating the n−1 diagonal entries
  // first lets the corner absorb them one at a time, and each absorption lands on an entry that already
  // exists — so L + U holds exactly the stamped nonzeros and nothing else.
  assert.equal(
    sys.factorNonzeroCount(),
    stamped,
    `Markowitz produced ${sys.factorNonzeroCount() - stamped} fill-in entries; it should produce none`,
  );

  // And the contrast, computed independently: taking the corner first fills the entire (n−1)² block.
  const natural = naturalOrderFill(n, entries);
  assert.ok(
    natural >= (n * n) / 2,
    `natural-order elimination should be catastrophic here; it produced only ${natural}`,
  );
  assert.ok(
    natural > 60 * sys.factorNonzeroCount(),
    `natural ${natural} vs ordered ${sys.factorNonzeroCount()} — the ordering is not buying what it claims`,
  );

  // Correctness is not traded for sparsity: by symmetry every off-corner unknown is equal, and the
  // system reduces to a 2×2 that can be solved on paper.
  //   x_i = 1 − x_0 (i ≥ 1);   (n+1)x_0 + Σ x_i = 1  ⇒  (n+1)x_0 + (n−1)(1 − x_0) = 1
  //   ⇒ 2x_0 = 2 − n  ⇒  x_0 = (2 − n)/2
  const x0 = (2 - n) / 2;
  assert.ok(Math.abs(x[0]! - x0) <= 1e-12 * Math.abs(x0), `x0 = ${x[0]}, closed form ${x0}`);
  for (let i = 1; i < n; i++) {
    assert.ok(Math.abs(x[i]! - (1 - x0)) <= 1e-10 * Math.abs(1 - x0), `x${i} = ${x[i]}`);
  }
});

test("a 2-D mesh factorizes to far fewer nonzeros than dense storage", () => {
  // The arrowhead is the extreme case; this is the ordinary one. A 30×30 grid is 900 unknowns, 810,000
  // dense cells, ~4,300 stamped nonzeros. The assertion is that the factorization stays within a small
  // multiple of the stamps rather than drifting toward n².
  const side = 30;
  const nodes = side * side;
  const size = nodes + 1;
  const sys = new SparseSystem(size);
  const at = (r: number, c: number) => r * side + c;
  for (let r = 0; r < side; r++) {
    for (let c = 0; c < side; c++) {
      if (c + 1 < side) stampConductance(sys, at(r, c), at(r, c + 1), 1e-3);
      if (r + 1 < side) stampConductance(sys, at(r, c), at(r + 1, c), 1e-3);
    }
  }
  stampConductance(sys, at(side - 1, side - 1), GROUND, 1e-2);
  stampVoltageSource(sys, at(0, 0), GROUND, nodes, 5);
  assert.ok(sys.solve());

  const dense = size * size;
  assert.ok(
    sys.factorNonzeroCount() < dense / 10,
    `factor holds ${sys.factorNonzeroCount()} nonzeros of ${dense} dense cells — the ordering has lost the plot`,
  );
});

test("on ASYMMETRIC structure the Markowitz product tracks an independent symbolic ordering", () => {
  // The arrowhead proves the ordering avoids catastrophe. This proves the finer claim, and it exists
  // because measuring found the arrowhead could NOT: on a structurally symmetric matrix — which every
  // MNA matrix essentially is — diagonal Markowitz reduces exactly to minimum degree, because r_i = c_i
  // for every candidate and the product is the same number for all of them. Three separate mutilations
  // of the cost comparison in sparse.ts left the fill on the arrowhead, on a 30×30 mesh and on a banded
  // matrix BIT-IDENTICAL. The product only earns its keep when the structure is asymmetric, so that is
  // what is tested here, against the independent symbolic elimination above.
  const n = 300;
  for (let seed = 0; seed < 12; seed++) {
    const pattern: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      pattern.push([i, i]);
      const degree = 1 + (hash(i, 0, seed) % 4);
      for (let d = 1; d <= degree; d++) {
        const j = hash(i, d, seed) % n;
        if (j !== i) pattern.push([i, j]);
      }
    }
    const sys = new SparseSystem(n);
    for (const [i, j] of pattern) sys.addA(i, j, i === j ? 20 : -1);
    for (let i = 0; i < n; i++) sys.addB(i, 1);
    assert.ok(
      sys.solve(),
      `seed ${seed} went singular; the diagonal is 20 against at most 4 unit entries`,
    );

    const minProduct = symbolicFill(n, pattern, "min-product");
    const firstShortest = symbolicFill(n, pattern, "first-shortest");

    // Not vacuous: the two strategies really do diverge on this family, by 60%+.
    assert.ok(
      firstShortest > 1.4 * minProduct,
      `seed ${seed}: the two orderings barely differ (${firstShortest} vs ${minProduct}), so the ` +
        `assertion below would prove nothing`,
    );
    // The solver reaches the same ordering quality as the independent implementation. The 5% is for
    // tie-breaking (the two scan in different orders) and for pivots the threshold test rules out; the
    // measured spread is 0.96–1.02, and an implementation that ranks by row length alone lands at
    // 1.04–1.19 and fails this.
    assert.ok(
      sys.factorNonzeroCount() <= 1.05 * minProduct,
      `seed ${seed}: solver fill ${sys.factorNonzeroCount()} against independent Markowitz ${minProduct} ` +
        `(ratio ${(sys.factorNonzeroCount() / minProduct).toFixed(3)})`,
    );
  }
});

test("a 900-node mesh obeys the discrete maximum principle", () => {
  // The strongest anchor in this file, because it needs no reference solver at all. A passive resistor
  // network driven by ONE 5 V source has no interior extremum: every node voltage is a conductance-
  // weighted average of its neighbours, so all of them must lie in [0, 5]. That is Kirchhoff, not
  // numerics, and no amount of rounding can legitimately violate it.
  //
  // It is here because it is what catches uncontrolled element growth at a size where comparing against
  // the dense solver is expensive. An earlier revision of sparse.ts pivoted off-diagonal freely; on this
  // exact circuit it returned node voltages spanning [−17.8, +35.7] — physically impossible, arrived at
  // with no error, no null, and a perfectly ordinary-looking pivot ratio.
  const side = 30;
  const nodes = side * side;
  const size = nodes + 1;
  const sys = new SparseSystem(size);
  const at = (r: number, c: number) => r * side + c;
  for (let r = 0; r < side; r++) {
    for (let c = 0; c < side; c++) {
      if (c + 1 < side) stampConductance(sys, at(r, c), at(r, c + 1), 1e-3);
      if (r + 1 < side) stampConductance(sys, at(r, c), at(r + 1, c), 1e-3);
    }
  }
  stampConductance(sys, at(side - 1, side - 1), GROUND, 1e-2);
  stampVoltageSource(sys, at(0, 0), GROUND, nodes, 5);
  const x = sys.solve();
  assert.ok(x);

  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < nodes; i++) {
    lo = Math.min(lo, x[i]!);
    hi = Math.max(hi, x[i]!);
  }
  assert.ok(lo >= -1e-9, `a node sits at ${lo} V in a network whose only source is +5 V`);
  assert.ok(hi <= 5 + 1e-9, `a node sits at ${hi} V, above the only source in the circuit`);
  // The driven corner is pinned by the source and the grounded corner is the lowest point in the sheet.
  assert.ok(Math.abs(x[at(0, 0)]! - 5) <= 1e-12, `driven node is at ${x[at(0, 0)]}, not 5 V`);
  assert.ok(x[at(side - 1, side - 1)]! < x[at(0, 0)]!);
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────
// MUST-FAIL CONTROL 1 — Markowitz without the threshold gets the right sparsity and the wrong answer
// ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A 4×4 whose UNIQUE minimum-Markowitz pivot is a 1e-18 entry.
 *
 *     [ ε  1  0  0 ]     row counts   2 3 3 3
 *     [ 1  1  1  0 ]     col counts   2 4 3 2
 *     [ 0  1  1  1 ]
 *     [ 0  2  1  3 ]
 *
 * Costs: (0,0) → (2−1)(2−1) = 1. Everything else is ≥ 2 — (0,1) is 1·3, (1,0) is 2·1, and both entries
 * of the count-2 column 3 are 2·1. So an implementation that ranks by fill alone has no choice: it
 * takes ε, forms a multiplier of 1e18, and destroys row 1.
 *
 * The matrix is nonsingular even at ε = 0 (determinant −2, by expansion along column 0), so the exact
 * answer exists and is O(1): x = [−1/2, 1, 1/2, −1/2] for b = [1,1,1,1], which back-substitution through
 * row 0 recovers as x0 = (1 − x1)/ε. That division is the trap. x1 differs from 1 by only 5e-19, which
 * a double cannot represent next to 1, so the computed x1 is exactly 1 and x0 comes out as 0 instead of
 * −0.5. Perfect sparsity, 100% error, no warning.
 */
const EPSILON_TRAP: Build = (t) => {
  t.addA(0, 0, 1e-18);
  t.addA(0, 1, 1);
  t.addA(1, 0, 1);
  t.addA(1, 1, 1);
  t.addA(1, 2, 1);
  t.addA(2, 1, 1);
  t.addA(2, 2, 1);
  t.addA(2, 3, 1);
  t.addA(3, 1, 2);
  t.addA(3, 2, 1);
  t.addA(3, 3, 3);
  for (let i = 0; i < 4; i++) t.addB(i, 1);
};

/** The ε → 0 limit, worked by hand from the four equations. */
const EPSILON_TRAP_EXACT = Float64Array.from([-0.5, 1, 0.5, -0.5]);

test("threshold pivoting is load-bearing: the same matrix, with and without it", () => {
  const dense = solveDense(4, EPSILON_TRAP);
  assert.ok(dense);
  assert.ok(
    relativeError(dense, EPSILON_TRAP_EXACT) <= 1e-12,
    `the dense reference itself is wrong: ${Array.from(dense)}`,
  );

  // With the threshold (the shipped default): correct.
  const guarded = solveSparse(4, EPSILON_TRAP);
  assert.ok(guarded);
  assert.ok(
    relativeError(guarded, EPSILON_TRAP_EXACT) <= 1e-10,
    `thresholded solve is wrong: ${Array.from(guarded)}`,
  );

  // Without it (pure Markowitz, τ = 0): catastrophically wrong, in the first component, silently.
  const unguarded = solveSparse(4, EPSILON_TRAP, 0);
  assert.ok(unguarded, "pure Markowitz does not FAIL here — that is the whole problem");
  assert.ok(
    Math.abs(unguarded[0]! - EPSILON_TRAP_EXACT[0]!) > 0.4,
    `τ=0 was expected to lose x0 entirely; it returned ${unguarded[0]} against ${EPSILON_TRAP_EXACT[0]}. ` +
      `If this now passes, the pivot search has changed and this control no longer controls anything.`,
  );
});

test("threshold pivoting survives a matrix built to make every diagonal tiny", () => {
  // The general form of the same hazard: an MNA matrix whose diagonal is dominated by its off-diagonal
  // entries, which happens for real whenever a node sits between two much larger conductances.
  const n = 60;
  const build: Build = (t) => {
    for (let i = 0; i < n; i++) {
      t.addA(i, i, 1e-14 * (1 + unit(i, 1, 5)));
      const j = (i + 1) % n;
      t.addA(i, j, 1 + unit(i, 2, 5));
      t.addA(j, i, 1 + unit(i, 3, 5));
      t.addB(i, 1 + unit(i, 4, 5));
    }
  };
  const dense = solveDense(n, build);
  const sparse = solveSparse(n, build);
  assert.ok(dense);
  assert.ok(sparse);
  assert.ok(
    relativeError(sparse, dense) <= 1e-8,
    `relative difference ${relativeError(sparse, dense)}`,
  );
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────
// MUST-FAIL CONTROL 2 — the symbolic phase, reused when it should be and not when it should not
// ────────────────────────────────────────────────────────────────────────────────────────────────────

test("the symbolic phase is reused across a whole run, and every refactorization is exact", () => {
  // A transient run in miniature: one circuit, forty different sets of companion values, one pattern.
  const side = 8;
  const nodes = side * side;
  const size = nodes + 1;
  const at = (r: number, c: number) => r * side + c;

  const buildFor =
    (step: number): Build =>
    (t) => {
      for (let r = 0; r < side; r++) {
        for (let c = 0; c < side; c++) {
          const g = 1e-3 * (1 + unit(r * side + c, step, 77));
          if (c + 1 < side) stampConductance(t, at(r, c), at(r, c + 1), g);
          if (r + 1 < side) stampConductance(t, at(r, c), at(r + 1, c), g);
          // A capacitor's companion conductance: present in EVERY step, changing in every step. This is
          // exactly the "same pattern, new numbers" the reuse claim is about.
          stampConductance(t, at(r, c), GROUND, 1e-9 / (1e-6 + 1e-7 * step));
          t.addB(at(r, c), 1e-6 * unit(r, c + step, 88));
        }
      }
      stampVoltageSource(t, at(0, 0), GROUND, nodes, 5 + step * 0.01);
    };

  const sys = new SparseSystem(size);
  const steps = 40;
  for (let step = 0; step < steps; step++) {
    sys.reset();
    buildFor(step)(sys);
    const x = sys.solve();
    assert.ok(x, `step ${step} went singular`);

    // Against a FRESH sparse system (no tape at all) and against the dense solver. A stale-pattern bug
    // — reloading last step's values, or replaying a tape whose structure no longer matches — shows up
    // here as a plausible vector that is not the answer.
    const fresh = solveSparse(size, buildFor(step));
    const dense = solveDense(size, buildFor(step));
    assert.ok(fresh);
    assert.ok(dense);
    assert.ok(relativeError(x, fresh) <= 1e-12, `step ${step}: refactorized ≠ freshly analysed`);
    assert.ok(relativeError(x, dense) <= 1e-10, `step ${step}: relative difference from dense`);
  }

  // The performance claim, asserted rather than hoped for. One analysis for the whole run; everything
  // after it replayed the tape. A solver that re-analysed each step would return identical answers and
  // deliver none of the speedup this module exists for.
  assert.equal(sys.analyses, 1, `the pattern never changed; ${sys.analyses} analyses were run`);
  assert.equal(sys.refactorizations, steps - 1);
});

test("a NEW (row, col) invalidates the tape and is not silently dropped", () => {
  const sys = new SparseSystem(4);
  const base: Build = (t) => {
    t.addA(0, 0, 4);
    t.addA(1, 1, 4);
    t.addA(2, 2, 4);
    t.addA(3, 3, 4);
    t.addA(0, 1, 1);
    t.addA(1, 0, 1);
    for (let i = 0; i < 4; i++) t.addB(i, 1);
  };
  base(sys);
  const first = sys.solve();
  assert.ok(first);
  assert.equal(sys.analyses, 1);

  // Now a device appears that couples nodes 2 and 3 — a switch closing, a nonlinear model taking a
  // different branch. If the tape were reused, this coupling would simply not exist in the answer.
  const extended: Build = (t) => {
    base(t);
    t.addA(2, 3, 3);
    t.addA(3, 2, 3);
  };
  sys.reset();
  extended(sys);
  const second = sys.solve();
  assert.ok(second);
  assert.equal(sys.analyses, 2, "the pattern grew; a new symbolic analysis was required");

  const dense = solveDense(4, extended);
  assert.ok(dense);
  assert.ok(relativeError(second, dense) <= 1e-12);
  assert.ok(
    relativeError(second, first) > 1e-3,
    "the new coupling must actually change the answer, or this test proves nothing",
  );
});

test("a stale pivot order is detected and redone", () => {
  // Round 1: a healthy (0,0), which Markowitz picks because it is the unique minimum-fill candidate and
  // is numerically fine. Round 2: the same pattern with (0,0) = 1e-18. Replaying the recorded order
  // would divide by it and produce the 100%-wrong answer of the control above. The multiplier bound
  // 1/τ is what catches it — and the only visible evidence that it did is the analysis count.
  const healthy: Build = (t) => {
    EPSILON_TRAP(t);
    t.addA(0, 0, 1 - 1e-18); // cancels the ε and leaves exactly 1
  };
  const sys = new SparseSystem(4);
  healthy(sys);
  const round1 = sys.solve();
  assert.ok(round1);
  assert.equal(sys.analyses, 1);
  const dense1 = solveDense(4, healthy);
  assert.ok(dense1);
  assert.ok(relativeError(round1, dense1) <= 1e-12);

  sys.reset();
  EPSILON_TRAP(sys);
  const round2 = sys.solve();
  assert.ok(round2);
  assert.equal(
    sys.analyses,
    2,
    "the recorded order became numerically invalid and had to be re-analysed; it was not",
  );
  assert.ok(
    relativeError(round2, EPSILON_TRAP_EXACT) <= 1e-10,
    `stale-order round returned ${Array.from(round2)}; the exact answer is ${Array.from(EPSILON_TRAP_EXACT)}`,
  );
});

test("solve() is idempotent and does not consume the stamps", () => {
  const build = dominantBuilder(50, 3);
  const sys = new SparseSystem(50);
  build(sys);
  const first = sys.solve();
  const second = sys.solve();
  const third = sys.solve();
  assert.ok(first && second && third);
  assert.equal(
    relativeError(second, first),
    0,
    "a second solve of an unchanged system must be identical",
  );
  assert.equal(relativeError(third, first), 0);
});

test("repeated stamps on one entry accumulate, exactly as the StampTarget contract says", () => {
  const sys = new SparseSystem(2);
  sys.addA(0, 0, 1);
  sys.addA(0, 0, 2);
  sys.addA(0, 0, 4);
  sys.addA(1, 1, 8);
  sys.addB(0, 1);
  sys.addB(0, 2);
  sys.addB(1, 4);
  assert.equal(sys.peekA(0, 0), 7);
  assert.equal(sys.peekA(0, 1), 0);
  assert.equal(sys.peekB(0), 3);
  assert.equal(sys.nonzeroCount(), 2);
  const x = sys.solve();
  assert.ok(x);
  assert.equal(x[0], 3 / 7);
  assert.equal(x[1], 0.5);
});

test("GROUND stamps are dropped and out-of-range stamps throw", () => {
  const sys = new SparseSystem(2);
  sys.addA(GROUND, 0, 1);
  sys.addA(0, GROUND, 1);
  sys.addB(GROUND, 1);
  assert.equal(sys.nonzeroCount(), 0);
  // Not a fallback: a stamp outside the system is a bug in the caller's index allocation, and a solver
  // that quietly discarded it would return a confident answer to a different circuit.
  assert.throws(() => sys.addA(2, 0, 1), /outside a 2×2 system/);
  assert.throws(() => sys.addA(0, 2, 1), /outside a 2×2 system/);
  assert.throws(() => sys.addB(2, 1), /outside a 2-unknown system/);
  assert.throws(() => sys.addA(0, 0, Number.NaN), /non-finite/);
  assert.throws(() => sys.addB(0, Number.POSITIVE_INFINITY), /non-finite/);
});

test("lastPivotRatio tracks conditioning without pretending to be a condition number", () => {
  const good = new SparseSystem(3);
  good.addA(0, 0, 1);
  good.addA(1, 1, 1);
  good.addA(2, 2, 1);
  for (let i = 0; i < 3; i++) good.addB(i, 1);
  assert.ok(good.solve());
  assert.equal(good.lastPivotRatio, 1, "an identity matrix has every pivot equal");

  const stiff = new SparseSystem(2);
  stiff.addA(0, 0, 1e9);
  stiff.addA(1, 1, 1);
  stiff.addB(0, 1);
  stiff.addB(1, 1);
  assert.ok(stiff.solve());
  assert.ok(stiff.lastPivotRatio <= 1e-9 + 1e-18 && stiff.lastPivotRatio > 0);
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────
// The performance claim in the module header
// ────────────────────────────────────────────────────────────────────────────────────────────────────

test("sparse beats dense decisively at board scale", () => {
  // The header records ~40× on the refactorization path at this size. Wall-clock inside a test is noisy
  // and shared with whatever else the machine is doing, so the assertion is only that sparse is faster
  // at all — an order of magnitude looser than the measurement. It is here to catch the sparse path
  // silently degenerating (re-analysing every solve, or filling in to dense), not to reproduce a
  // benchmark; the numbers in the header come from a standalone run, which is the honest place for them.
  const side = 26;
  const nodes = side * side;
  const size = nodes + 1;
  const at = (r: number, c: number) => r * side + c;
  const build: Build = (t) => {
    for (let r = 0; r < side; r++) {
      for (let c = 0; c < side; c++) {
        if (c + 1 < side) stampConductance(t, at(r, c), at(r, c + 1), 1e-3);
        if (r + 1 < side) stampConductance(t, at(r, c), at(r + 1, c), 1e-3);
      }
    }
    stampConductance(t, at(side - 1, side - 1), GROUND, 1e-2);
    stampVoltageSource(t, at(0, 0), GROUND, nodes, 5);
  };

  const sparse = new SparseSystem(size);
  build(sparse);
  assert.ok(sparse.solve()); // pay the analysis once, as a transient run would
  const t0 = performance.now();
  for (let i = 0; i < 5; i++) assert.ok(sparse.solve());
  const sparseMs = performance.now() - t0;

  const dense = new DenseSystem(size);
  build(dense);
  const t1 = performance.now();
  for (let i = 0; i < 5; i++) assert.ok(dense.solve());
  const denseMs = performance.now() - t1;

  assert.ok(
    sparseMs < denseMs,
    `n=${size}: sparse ${sparseMs.toFixed(1)}ms vs dense ${denseMs.toFixed(1)}ms — the sparse path is not paying off`,
  );
});

// ══ THE COMPLEX SOLVER ══════════════════════════════════════════════════════════════════════════════
//
// `ComplexSparseSystem` is the SAME code with a lane count of two, which is a claim that has to be
// checked rather than asserted. Three instruments, none of which is this code:
//
//   • `ComplexSystem` from ./ac.ts — an independent complex factorization (dense, partial pivoting on
//     magnitude, natural order). Two unrelated eliminations agreeing over hundreds of structurally
//     different systems is the same evidence the real half rests on.
//   • THE RESIDUAL A·x − b, recomputed from the stamps directly. It needs no reference solver at all,
//     which makes it the instrument for the transposed solve, where a second implementation would only
//     be a second chance to make the same mistake about which permutation goes where.
//   • THE PIVOT ORDER of the real solver. Stamping a real matrix into the complex system with im = 0
//     must choose the same pivots, entry for entry — the strongest available statement that the shared
//     structural phase did not drift when the arithmetic was generalized.

/** A builder over the complex stamp surface. */
type ComplexBuild = (t: {
  addAComplex(row: number, col: number, re: number, im: number): void;
  addBComplex(row: number, re: number, im: number): void;
}) => void;

function complexResidual(size: number, build: ComplexBuild, x: Float64Array): number {
  // Re-walk the stamps into a dense accumulator, then form A·x − b. Nothing here consults a solver.
  const a = new Float64Array(size * size * 2);
  const b = new Float64Array(size * 2);
  build({
    addAComplex(row, col, re, im) {
      if (row < 0 || col < 0) return;
      a[(row * size + col) * 2]! += re;
      a[(row * size + col) * 2 + 1]! += im;
    },
    addBComplex(row, re, im) {
      if (row < 0) return;
      b[row * 2]! += re;
      b[row * 2 + 1]! += im;
    },
  });
  let worst = 0;
  let scale = 0;
  for (let i = 0; i < size; i++) {
    let re = -b[i * 2]!;
    let im = -b[i * 2 + 1]!;
    for (let j = 0; j < size; j++) {
      const aRe = a[(i * size + j) * 2]!;
      const aIm = a[(i * size + j) * 2 + 1]!;
      const xRe = x[j * 2]!;
      const xIm = x[j * 2 + 1]!;
      re += aRe * xRe - aIm * xIm;
      im += aRe * xIm + aIm * xRe;
      scale = Math.max(scale, Math.hypot(aRe, aIm) * Math.hypot(xRe, xIm));
    }
    worst = Math.max(worst, Math.hypot(re, im));
  }
  return scale === 0 ? worst : worst / scale;
}

/** The same, for the TRANSPOSED system: the residual of Aᵀ·x − b. */
function complexResidualTransposed(size: number, build: ComplexBuild, x: Float64Array): number {
  const flipped: ComplexBuild = (t) =>
    build({
      addAComplex: (row, col, re, im) => t.addAComplex(col, row, re, im),
      addBComplex: (row, re, im) => t.addBComplex(row, re, im),
    });
  return complexResidual(size, flipped, x);
}

/**
 * An AC-shaped complex system: a node's diagonal is the sum of the admittances on it, each
 * off-diagonal is minus one of them, and every admittance carries both a conductance and a
 * susceptance. That is the structure the diagonal-first argument is about, so it is the structure the
 * agreement is checked on.
 */
function acLikeBuilder(n: number, seed: number, reactiveOnly = false): ComplexBuild {
  return (t) => {
    for (let i = 0; i < n; i++) {
      const neighbours = [i - 1, i + 1, (i * 7 + seed) % n, (i * 13 + 5 + seed) % n].filter(
        (j) => j >= 0 && j < n && j !== i,
      );
      for (const j of neighbours) {
        // Conductance g and susceptance jb between i and j, stamped as a full admittance.
        const g = reactiveOnly ? 0 : 0.5 + unit(i, j, seed);
        const b = (0.2 + unit(j, i, seed + 1)) * (unit(i, j, seed + 2) > 0.5 ? 1 : -1);
        t.addAComplex(i, i, g, b);
        t.addAComplex(j, j, g, b);
        t.addAComplex(i, j, -g, -b);
        t.addAComplex(j, i, -g, -b);
      }
      // A shunt to ground, so the matrix is not singular. On the reactive-only variant this is a pure
      // capacitor: the node's REAL part is then exactly zero, which is the case the real embedding
      // cannot pivot on.
      const gs = reactiveOnly ? 0 : 0.1 + unit(i, i, seed + 3);
      const bs = 0.3 + unit(i, i, seed + 4);
      t.addAComplex(i, i, gs, bs);
      t.addBComplex(i, unit(i, seed, 9) - 0.5, unit(seed, i, 11) - 0.5);
    }
  };
}

test("complex sparse agrees with the dense complex factorization on AC-shaped systems", () => {
  let worst = 0;
  for (const n of [1, 2, 3, 5, 8, 13, 21, 34, 64, 128, 256]) {
    for (const seed of [1, 2, 3]) {
      const build = acLikeBuilder(n, seed);
      const dense = new ComplexSystem(n);
      build(dense);
      const ref = dense.solve();
      assert.ok(ref, `dense solved n=${n}`);
      const sparse = new ComplexSparseSystem(n);
      build(sparse);
      const got = sparse.solve();
      assert.ok(got, `sparse solved n=${n}`);
      worst = Math.max(worst, relativeError(got!, ref!));
    }
  }
  assert.ok(worst < 1e-10, `worst relative disagreement with the dense solver was ${worst}`);
});

test("complex sparse: the residual A·x − b is at rounding level, checked against the stamps", () => {
  for (const n of [4, 17, 64, 200]) {
    const build = acLikeBuilder(n, 7);
    const sys = new ComplexSparseSystem(n);
    build(sys);
    const x = sys.solve();
    assert.ok(x);
    const r = complexResidual(n, build, x!);
    assert.ok(r < 1e-12, `n=${n}: relative residual ${r}`);
  }
});

test("the ADJOINT solve answers Aᵀ·x = b, verified by residual and not by a second solver", () => {
  for (const n of [3, 9, 40, 150]) {
    const build = acLikeBuilder(n, 21);
    const sys = new ComplexSparseSystem(n);
    build(sys);
    const x = sys.solveTransposed();
    assert.ok(x);
    const r = complexResidualTransposed(n, build, x!);
    assert.ok(r < 1e-12, `n=${n}: transposed relative residual ${r}`);

    // MUST-FAIL CONTROL for the direction: on a NON-RECIPROCAL matrix the transposed answer must
    // differ from the forward one. Every R/L/C network is reciprocal and its matrix symmetric, so a
    // transpose is invisible there — that is exactly how a swapped solve survived 37 tests once
    // already, and why the check is on a matrix with a gain element in it.
    const asym = new ComplexSparseSystem(n);
    build(asym);
    asym.addAComplex(n - 1, 0, 3.7, -1.9); // a one-way transconductance
    const fwd = asym.solve();
    const adj = asym.solveTransposed();
    assert.ok(fwd && adj);
    assert.ok(
      relativeError(adj!, fwd!) > 1e-6,
      `n=${n}: the transposed solve of a non-reciprocal matrix must not equal the forward one`,
    );
    assert.ok(complexResidualTransposed(n, (t) => {
      build(t);
      t.addAComplex(n - 1, 0, 3.7, -1.9);
    }, adj!) < 1e-11, `n=${n}: and it must still solve the transposed system`);
  }
});

test("a real matrix stamped as complex chooses the SAME pivot order as the real solver", () => {
  // The structural phase is shared between the two lane counts. If generalizing the arithmetic had
  // disturbed the search — a magnitude computed differently, a bucket updated in the wrong place —
  // this is what would move first, and it would move without any answer becoming wrong enough to see.
  for (const n of [6, 25, 90]) {
    const build: Build = (t) => {
      for (let i = 0; i < n; i++) {
        for (const j of [i - 1, i + 1, (i * 7 + 3) % n]) {
          if (j < 0 || j >= n || j === i) continue;
          stampConductance(t, i, j, 0.5 + unit(i, j, 4));
        }
        stampConductance(t, i, GROUND, 0.1 + unit(i, i, 5));
        t.addB(i, unit(i, 0, 6) - 0.5);
      }
    };
    const real = new SparseSystem(n);
    build(real);
    assert.ok(real.solve());
    const asComplex = new ComplexSparseSystem(n);
    build({
      addA: (r, c, v) => asComplex.addA(r, c, v),
      addB: (r, v) => asComplex.addB(r, v),
    } as StampTarget);
    assert.ok(asComplex.solve());
    assert.deepEqual(
      asComplex.pivotOrder(),
      real.pivotOrder(),
      `n=${n}: the complex lane count changed the ordering`,
    );
    assert.equal(asComplex.factorNonzeroCount(), real.factorNonzeroCount(), `n=${n}: same fill`);
  }
});

test("complex arrowhead: the ordering avoids the fill the natural order cannot", () => {
  // The same disaster as the real case: eliminate the corner first and step one fills the entire
  // remaining block. The claim is an integer, and it is the integer that is asserted.
  const n = 60;
  const build: ComplexBuild = (t) => {
    t.addAComplex(0, 0, 4, 1);
    for (let i = 1; i < n; i++) {
      t.addAComplex(i, i, 2 + i * 0.01, 0.7);
      t.addAComplex(0, i, 0.3, 0.1);
      t.addAComplex(i, 0, 0.3, 0.1);
      t.addBComplex(i, 1, 0);
    }
    t.addBComplex(0, 1, 0);
  };
  const sys = new ComplexSparseSystem(n);
  build(sys);
  assert.ok(sys.solve());
  const stamped = sys.nonzeroCount();
  assert.equal(
    sys.factorNonzeroCount(),
    stamped,
    "an arrowhead eliminated from the spine outward creates ZERO fill",
  );
  const naturalOrder = naturalOrderFill(
    n,
    (() => {
      const es: [number, number][] = [[0, 0]];
      for (let i = 1; i < n; i++) es.push([i, i], [0, i], [i, 0]);
      return es;
    })(),
  );
  assert.ok(
    naturalOrder > 10 * stamped,
    `the natural order should fill catastrophically; it produced ${naturalOrder} against ${stamped}`,
  );
});

test("MEASURED CONTROL: the real 2n embedding is unsafe on a reactive node, which is why it is not used", () => {
  // The rejected alternative, MEASURED rather than argued, and the numbers are milder than the
  // rhetoric would like — which is the reason to write them down.
  //
  // A complex system A = G + jB can be written as the real system [[G, -B], [B, G]]. That is exact and
  // does not degrade conditioning at all: M's singular values are A's, each twice. Its DIAGONAL,
  // though, is Re(A_ii), and a node carrying only capacitors has Re(A_ii) = 0 — so the diagonal-first
  // search finds nothing acceptable on those rows and falls through to searching the whole matrix,
  // which is the strategy the module header measured at element growth 1.8e13 on a resistor mesh.
  //
  // On this all-reactive network (n = 120, 826 stamped nonzeros) it does NOT blow up. Measured:
  // backward error 1.5e-12 against the complex solver's 7.5e-15, and 16,536 nonzeros in L+U against
  // 4,480. So the honest case against the embedding is 200x the backward error and 3.7x the FILL — on
  // top of the 2x arithmetic a 2n real factorization costs over an n complex one — and not a
  // catastrophe. That is still decisive, and it is decided by the fill.
  //
  // If this ever stops holding, the complex lane count in sparse.ts has lost its justification.
  const n = 120;
  const build = acLikeBuilder(n, 5, true); // reactiveOnly: every diagonal is purely imaginary

  const direct = new ComplexSparseSystem(n);
  build(direct);
  const xDirect = direct.solve();
  assert.ok(xDirect, "the complex solver answers");
  const rDirect = complexResidual(n, build, xDirect!);

  // The embedding: unknowns 0..n-1 are Re(x), n..2n-1 are Im(x).
  const embedded = new SparseSystem(2 * n);
  build({
    addAComplex(row, col, re, im) {
      if (row < 0 || col < 0) return;
      embedded.addA(row, col, re);
      embedded.addA(row, col + n, -im);
      embedded.addA(row + n, col, im);
      embedded.addA(row + n, col + n, re);
    },
    addBComplex(row, re, im) {
      if (row < 0) return;
      embedded.addB(row, re);
      embedded.addB(row + n, im);
    },
  });
  const xEmb = embedded.solve();
  assert.ok(xEmb, "the embedding also produces an answer — that is the problem with it");
  const interleaved = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    interleaved[i * 2] = xEmb![i]!;
    interleaved[i * 2 + 1] = xEmb![i + n]!;
  }
  const rEmb = complexResidual(n, build, interleaved);

  assert.ok(rDirect < 1e-13, `the complex solver's residual should be at rounding level, got ${rDirect}`);
  assert.ok(
    rEmb > rDirect * 50,
    `the embedding should be measurably less accurate here; got ${rEmb} against ${rDirect}`,
  );
  // The fill is the sharper claim, because it is a cost paid on EVERY solve of the sweep rather than
  // a digit lost once, and it is an integer.
  assert.ok(
    embedded.factorNonzeroCount() > 3 * direct.factorNonzeroCount(),
    `the embedding should fill far more; got ${embedded.factorNonzeroCount()} against ` +
      `${direct.factorNonzeroCount()} on ${direct.nonzeroCount()} stamped nonzeros`,
  );
});

test("complex sparse reuses one symbolic phase across a frequency sweep", () => {
  // The whole performance argument. A sweep restamps ONE pattern with values that move by decades, so
  // this is also the honest measurement of how often the multiplier bound goes stale — the number is
  // read out rather than hoped for.
  const n = 40;
  const sys = new ComplexSparseSystem(n);
  const stamp = (omega: number) => {
    sys.reset();
    for (let i = 0; i < n; i++) {
      for (const j of [i - 1, i + 1]) {
        if (j < 0 || j >= n) continue;
        const g = 1e-3;
        const b = omega * 1e-9; // a capacitor: its susceptance scales with frequency
        sys.addAComplex(i, i, g, b);
        sys.addAComplex(i, j, -g, -b);
      }
      sys.addAComplex(i, i, 1e-4, omega * 1e-10);
      sys.addBComplex(i, i === 0 ? 1 : 0, 0);
    }
  };
  for (let d = 0; d < 60; d++) {
    stamp(2 * Math.PI * Math.pow(10, 1 + d / 10));
    assert.ok(sys.solve(), `solved decade point ${d}`);
  }
  assert.equal(sys.analyses, 1, "one analysis served the whole sweep");
  assert.equal(sys.refactorizations, 59, "and every later point replayed the tape");
});
