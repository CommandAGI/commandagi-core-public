/**
 * SPARSE LU — the named upgrade behind {@link LinearSystem}, for the boards the dense solver stops
 * being able to simulate.
 *
 * ── WHY, AND WHERE THE LINE ACTUALLY IS ─────────────────────────────────────────────────────────────
 *
 * `DenseSystem` in ./mna.ts is O(n³) with a tiny constant and no heuristics that can be wrong, and its
 * header names the point where that stops paying: somewhere past ~500 unknowns. The reason is not that
 * n³ is large — it is that an MNA matrix is EMPTY. A resistor touches four entries, a voltage source
 * five; a node's row has as many entries as the node has components on it, which on a real board is
 * three or four regardless of how big the board gets. So a 5000-unknown MNA matrix holds ~25,000
 * nonzeros out of 25,000,000 cells, and the dense factorization spends 99.9% of its arithmetic
 * multiplying zeros by zeros.
 *
 * This module factorizes only the nonzeros. It is a drop-in for `DenseSystem` — same {@link
 * LinearSystem} contract, same `null` on singularity, same `lastPivotRatio` — so a caller swaps the
 * constructor and nothing else.
 *
 * ── WHERE THIS IS SLOWER THAN DENSE, STATED RATHER THAN DISCOVERED ──────────────────────────────────
 *
 * At small n this is SLOWER, and it is worth measuring rather than implying the sparse path is free.
 * Dense LU is three nested loops over a contiguous Float64Array: no indirection, no branches, and the
 * whole matrix fits in L1. This walks linked lists, hashes a (row,col) key on every stamp, runs a pivot
 * search that reads counts and column maxima, and pays a full symbolic analysis before the first solve.
 *
 * Measured here (Node 22, this box, ms per operation, both solvers doing the same work):
 *
 *   ONE-SHOT — construct, stamp, solve once, as a single DC operating point does:
 *     MNA chain     n=300  dense 0.38  sparse 0.41  (0.9×)   n=500 → 1.8×   n=5000 → 21×
 *     2-D mesh      n=901  dense 11.3  sparse 12.7  (0.9×)   n=2026 → 1.4×
 *   INNER LOOP — reset, re-stamp, solve, as every Newton iteration and every timestep does:
 *     MNA chain     n=60   dense 0.012 sparse 0.006 (1.9×)   n=200 → 5.1×   n=5000 → 135×
 *     2-D mesh      n=50   dense 0.014 sparse 0.007 (2.0×)   n=197 → 7.0×   n=2026 → 64×
 *
 * So there are two crossovers and they are far apart. On the ONE-SHOT path the symbolic analysis has to
 * amortize against nothing and sparse does not pay until ~350 unknowns on a chain and ~1500 on a mesh —
 * a single DC solve of a small circuit is genuinely better off dense. On the INNER LOOP path, which is
 * where a simulator spends essentially all of its time, the crossover is around 50 unknowns and the
 * advantage grows without bound. Refactorization is 12–55× cheaper than the analysis it replays,
 * measured on those same two families, which is the entire reason the symbolic phase is separated.
 *
 * A caller that knows it is doing one solve of a 20-node circuit should keep using `DenseSystem`. That
 * is a real recommendation, not a hedge: this is the wrong tool there, and pretending otherwise is how a
 * "faster" solver ends up slower on every circuit anybody actually opens.
 *
 * ── FILL-IN IS THE WHOLE PROBLEM, AND ORDERING IS THE WHOLE ANSWER ──────────────────────────────────
 *
 * Gaussian elimination creates nonzeros where there were none. Eliminating a pivot at (p,q) subtracts a
 * multiple of row p from every row holding a nonzero in column q, so every (row-in-column-q ×
 * column-in-row-p) pair that was structurally zero becomes a stored value. Get the order wrong and a
 * sparse matrix becomes dense partway through the factorization, at which point this is strictly worse
 * than `DenseSystem`: same arithmetic, plus the bookkeeping.
 *
 * The canonical disaster is the ARROWHEAD — a dense first row and column, a diagonal everywhere else.
 * Eliminate the corner first and the very first step fills the entire remaining (n−1)² block. Eliminate
 * the diagonal entries first and the corner absorbs them one at a time with ZERO fill. Same matrix,
 * same answer, O(n³) versus O(n). `sparse.test.ts` asserts exactly that count, because "the ordering
 * works" is a claim about a number and not a thing to be assumed.
 *
 * MARKOWITZ is the greedy estimate: a candidate pivot at (i,j) costs (r_i − 1)(c_j − 1), where r and c
 * are the nonzero counts of that row and column WITHIN the not-yet-eliminated submatrix. That product
 * is an exact upper bound on the fill that pivot creates, and picking the smallest of them each step is
 * within a small factor of optimal on the matrices this sees. It is a heuristic — minimum fill is
 * NP-hard — and that is fine, because it is a heuristic about SPEED. It cannot make the answer wrong.
 *
 * ── WHAT THE PRODUCT ACTUALLY BUYS, MEASURED ────────────────────────────────────────────────────────
 *
 * Worth stating because the obvious assumption is wrong. On a STRUCTURALLY SYMMETRIC matrix — which an
 * MNA matrix essentially is, since a conductance stamps (a,b) and (b,a) together — diagonal Markowitz
 * reduces exactly to MINIMUM DEGREE: r_i = c_i for every diagonal candidate, so the product is the same
 * number for all candidates of the same degree and the ranking is decided entirely by the shortest-first
 * scan. Deliberately breaking the cost comparison here (first-acceptable, or inverting it to MAXIMIZE
 * the product) leaves the fill on the arrowhead, on a 30×30 resistor mesh and on a banded matrix
 * BIT-IDENTICAL. The product earns its keep only where the structure is asymmetric — on random
 * asymmetric patterns it is worth 8–19% fewer nonzeros in L+U. Both claims are asserted in the tests,
 * the second against an independent symbolic elimination.
 *
 * ── THE DIAGONAL IS SEARCHED FIRST, AND THAT IS NOT A PREFERENCE ────────────────────────────────────
 *
 * Each step searches the DIAGONAL for an acceptable minimum-Markowitz pivot, and searches the whole
 * active submatrix only when the diagonal offers nothing. This is Sparse1.3's strategy and it is the
 * single most important line in this file, for a reason that is invisible until it is measured.
 *
 * An MNA matrix is diagonally dominant almost everywhere: a node's diagonal is the SUM of the
 * conductances on it and each off-diagonal is ONE of them. Gaussian elimination preserves that dominance
 * when it pivots on the diagonal, which bounds element growth at 2 no matter how many steps run. Pivot
 * OFF the diagonal and the dominance is destroyed immediately — a four-neighbour grid node offers an
 * off-diagonal that is a quarter of its column's largest entry, which the τ = 1e-3 threshold accepts
 * happily, and a multiplier of 4 per step compounds.
 *
 * Measured, on the 30×30 resistor mesh in the tests (901 unknowns, condition number ~10³): searching the
 * whole matrix from the start gave element growth of 1.8e13, a backward error of 2.5e-2, and node
 * voltages spanning −17.8 V to +35.7 V in a circuit whose only source is 5 V — a physically impossible
 * answer, returned with no error, no `null`, and an unremarkable pivot ratio. Diagonal-first on the same
 * circuit: growth 5.0e2, backward error 2.0e-18, and 30% LESS fill (21,169 nonzeros against 30,098). It
 * is better on every axis at once, which is unusual enough to be worth writing down.
 *
 * This is also the answer to "why is SPICE's τ = 1e-3 not reckless". It is reckless without the diagonal
 * preference; the two are one mechanism and neither number means anything alone.
 *
 * ── THRESHOLD PIVOTING IS WHAT KEEPS IT FROM BEING WRONG ────────────────────────────────────────────
 *
 * Markowitz alone WILL make the answer wrong, and quietly. It ranks pivots by structure and is entirely
 * blind to magnitude, so it will happily pick a 1e-18 entry that happens to sit in a short row, producing
 * a multiplier of 1e18 that annihilates every significant digit in the rows it touches. The result is a
 * beautifully sparse factorization of a matrix that is no longer the one that was stamped.
 *
 * So a candidate is acceptable only when |a_ij| ≥ τ · max_i|a_ij| over the ACTIVE rows of its column —
 * the same quantity partial pivoting maximizes, relaxed to a threshold so the ordering still has room to
 * choose. τ = {@link PIVOT_THRESHOLD} = 1e-3, which is SPICE's value: it bounds every multiplier by
 * 1/τ = 1000, so element growth per step is bounded by a factor of 1001, while leaving essentially all
 * of the structural freedom. τ = 1 degenerates to partial pivoting with a Markowitz tie-break; τ = 0 is
 * pure Markowitz and is UNSAFE — it exists only as a constructor option so the test suite can
 * demonstrate that this paragraph is load-bearing rather than decorative.
 *
 * With the diagonal preference in place, τ between 1e-3 and 1 makes almost no difference on real MNA
 * matrices — measured worst-case disagreement with the dense solver over ~200 generated systems moves
 * only from 2.6e-13 to 2.8e-13 — while the fill grows steadily as τ rises (mean 2.81× the stamped
 * nonzeros at τ = 1e-3, 3.62× at τ = 1). So the low value is kept, and it costs nothing.
 *
 * ── SYMBOLIC ONCE, NUMERIC MANY TIMES — THE ENTIRE PERFORMANCE ARGUMENT ─────────────────────────────
 *
 * The sparsity pattern of an MNA matrix is FIXED for a whole analysis: the same devices stamp the same
 * (row, col) pairs on every Newton iteration and every timestep, and only the values move. A transient
 * run factorizes thousands of times against one pattern.
 *
 * So the pivot search, the fill-in structure, and the elimination itself are compiled ONCE into a flat
 * operation tape — "divide slot 41 by slot 12, then subtract that multiple of slots 13,14 from slots
 * 42,57" — and every subsequent solve replays the tape with new numbers. No search, no allocation, no
 * hashing, no branches on structure. Measured at 12–55× faster than the analysing factorization, and it
 * is why this is worth building at all: without it, sparse LU pays its ordering cost on every timestep
 * and, per the numbers above, loses to dense on every circuit below a couple of thousand unknowns.
 *
 * The tape is invalidated in exactly two situations, both of which are correctness requirements:
 *
 *   • A STAMP LANDS ON A (row, col) THAT WAS NOT IN THE PATTERN. A new device, a different branch of a
 *     nonlinear model, a switch closing. The tape describes a structure that no longer covers the
 *     matrix, so it is discarded and re-analysed. Silently reusing it would drop the new entry.
 *   • THE OLD ORDER HAS BECOME NUMERICALLY STALE. Threshold pivoting guarantees |multiplier| ≤ 1/τ, and
 *     that guarantee was established against the values present at analysis time. The replay checks
 *     every multiplier against that same bound, so if new values have made an old pivot unacceptable it
 *     is caught on the operation that would have been damaged, and the matrix is re-analysed from
 *     scratch. This is not a fallback to a weaker method — it is the same method, re-run, because its
 *     precondition stopped holding. Both events are counted ({@link SparseSystem.analyses}) so a caller
 *     or a test can see reuse actually happening instead of trusting that it does.
 *
 * ── SINGULARITY IS A STATEMENT ABOUT THE CIRCUIT ────────────────────────────────────────────────────
 *
 * `solve()` returns `null` for the same reasons `DenseSystem` does and no others. Structurally: at some
 * step every remaining row and column of the active submatrix is entirely zero, so no pivot exists — a
 * floating node, a subcircuit with no path to ground, an unreferenced unknown. Numerically: two
 * dependent rows cancel exactly during elimination and leave the same empty submatrix. There is no
 * regularization, no pseudo-inverse, and no "nearly singular" verdict; `lastPivotRatio` reports how
 * close it came and the caller decides what that means.
 *
 * PURE: arithmetic only. No DOM, no IO, no wasm. Deterministic — no `Math.random`, and the pivot search
 * is a fixed scan order, so the same stamps give the same factorization and the same bits on every
 * machine. A regression here must be a code change and can never be a platform difference.
 */

import type { Index, LinearSystem } from "./mna";

/**
 * The relative magnitude a Markowitz candidate must reach in its own column to be an acceptable pivot.
 *
 * SPICE's value. It bounds every multiplier by 1/τ = 1000, which bounds element growth per elimination
 * step by 1001 — loose enough that the ordering keeps almost all of its structural freedom, tight enough
 * that the classic tiny-pivot catastrophe cannot happen. See the header on why 0 is not an option in
 * production.
 */
export const PIVOT_THRESHOLD = 1e-3;

export interface SparseOptions {
  /**
   * Threshold-pivoting parameter τ in (0, 1]. Defaults to {@link PIVOT_THRESHOLD}.
   *
   * τ = 0 disables the numerical safety test entirely, leaving pure Markowitz. It is accepted only so
   * the test suite can exhibit the wrong answers that follow; nothing in the simulator should pass it.
   */
  pivotThreshold?: number;
}

/**
 * The compiled elimination. Everything here is an index into {@link SparseSystem}'s value array, so a
 * replay is pointer chasing over flat Int32Arrays with no structural decisions left in it.
 */
interface FactorPlan {
  /** Which original row was the pivot at step k, and which column. */
  pivotRow: Int32Array;
  pivotCol: Int32Array;
  /** Value slot holding the pivot of step k. */
  pivotSlot: Int32Array;
  /** Rows updated at step k occupy `[stepRowStart[k], stepRowStart[k+1])` of `rowLSlot`. */
  stepRowStart: Int32Array;
  /** The slot that becomes the L multiplier for one updated row. */
  rowLSlot: Int32Array;
  /** That row's subtractions occupy `[rowOpStart[r], rowOpStart[r+1])` of `opDst`/`opSrc`. */
  rowOpStart: Int32Array;
  opDst: Int32Array;
  opSrc: Int32Array;
  /** Forward substitution: step k subtracts `lSlot[..] * y[lStep[..]]`. */
  lStart: Int32Array;
  lSlot: Int32Array;
  lStep: Int32Array;
  /** Back substitution: step k subtracts `uSlot[..] * x[uStep[..]]`, then divides by `pivotSlot[k]`. */
  uStart: Int32Array;
  uSlot: Int32Array;
  uStep: Int32Array;
  /** How many value slots the factorization occupies, originals plus fill. */
  slots: number;
}

function growI32(a: Int32Array, need: number): Int32Array {
  if (need <= a.length) return a;
  const next = new Int32Array(Math.max(need, a.length * 2));
  next.set(a);
  return next;
}

/**
 * The stamp path's error cases, kept OUT OF LINE.
 *
 * They are three string templates and a throw, and leaving them in the body pushed it past V8's
 * inlining budget: `addA` then paid a real call per stamp, which is per matrix entry per Newton
 * iteration per timestep. Measured at ~15% of a 200-unknown inner-loop solve. The check itself stays
 * on the hot path; only the message construction moves.
 */
function rejectStamp(row: number, col: number, n: number, re: number, im: number, w: 1 | 2): never {
  if (row >= n || col >= n)
    throw new Error(`stamp at (${row}, ${col}) is outside a ${n}×${n} system`);
  throw new Error(
    `stamp at (${row}, ${col}) is ${w === 1 ? re : `${re} + ${im}j`}; a device produced a non-finite value`,
  );
}

function rejectRhsStamp(row: number, n: number, re: number, im: number, w: 1 | 2): never {
  if (row >= n) throw new Error(`rhs stamp at row ${row} is outside a ${n}-unknown system`);
  throw new Error(
    `rhs stamp at row ${row} is ${w === 1 ? re : `${re} + ${im}j`}; a device produced a non-finite value`,
  );
}

function growF64(a: Float64Array, need: number): Float64Array {
  if (need <= a.length) return a;
  const next = new Float64Array(Math.max(need, a.length * 2));
  next.set(a);
  return next;
}

/**
 * Sparse LU with Markowitz ordering and threshold pivoting, and a reusable symbolic phase.
 *
 * Interchangeable with `DenseSystem`: `new SparseSystem(size)` accepts the same stamps in the same
 * arbitrary order, repeated as often as devices repeat them, and `solve()` answers identically to
 * within rounding. See the module header for the crossover and for what invalidates the reuse.
 *//**
 * The compiled elimination, TRANSPOSED — the lists a solve of Aᵀ walks.
 *
 * Aᵀ needs no second factorization and no second pattern. With PAQ = LU, the same L and U answer
 * Aᵀx = b: writing x̃_k = x[pivotRow[k]] and b̃_m = b[pivotCol[m]] turns the system into
 * (LU)ᵀ x̃ = b̃, so it is Uᵀ forward then Lᵀ backward, with the row and column permutations swapping
 * roles. That identity is the whole reason the ADJOINT noise solve is affordable here: one
 * factorization serves both directions, exactly as it does in the dense solver.
 *
 * What it does need is the same entries indexed the other way. `plan.uSlot` is grouped by the row of
 * U; walking Uᵀ wants them grouped by the COLUMN. This is that regrouping, a counting sort over the
 * plan's own arrays, built once per plan and thrown away with it.
 */
interface TransposeLists {
  start: Int32Array;
  slot: Int32Array;
  step: Int32Array;
}

/** Group `(step[t], slot[t])` pairs by their `step` value rather than by the step that owns them. */
function groupByTarget(
  start: Int32Array,
  slot: Int32Array,
  step: Int32Array,
  n: number,
): TransposeLists {
  const counts = new Int32Array(n + 1);
  for (let t = 0; t < slot.length; t++) counts[step[t]! + 1]!++;
  const outStart = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) outStart[i + 1] = outStart[i]! + counts[i + 1]!;
  const cursor = Int32Array.from(outStart.subarray(0, n));
  const outSlot = new Int32Array(slot.length);
  const outStep = new Int32Array(slot.length);
  for (let k = 0; k < n; k++) {
    const end = start[k + 1]!;
    for (let t = start[k]!; t < end; t++) {
      const m = step[t]!;
      const at = cursor[m]!++;
      outSlot[at] = slot[t]!;
      outStep[at] = k;
    }
  }
  return { start: outStart, slot: outSlot, step: outStep };
}

/**
 * Sparse LU with Markowitz ordering and threshold pivoting, over EITHER the reals or the complex
 * numbers, with a reusable symbolic phase.
 *
 * ── ONE IMPLEMENTATION, TWO FIELDS, AND WHY THAT IS NOT A COMPROMISE ────────────────────────────────
 *
 * An AC MNA matrix is the DC one with jωC on the diagonal and jωL in the inductor branches. Every
 * argument in the module header is a statement about its structure and its diagonal dominance, and
 * both survive complex entries unchanged: |a_ii| is still the sum of the admittances on node i and
 * each |a_ij| is still one of them. So the diagonal-first strategy — the single most important line in
 * this file, and the thing that makes τ = 1e-3 safe rather than reckless — transfers verbatim, and a
 * second implementation would be a second place for it to be got wrong.
 *
 * The REAL EMBEDDING was the obvious alternative and it is rejected here on the same grounds. Writing
 * the n×n complex system as a 2n×2n real one is exact and does not degrade conditioning at all (M's
 * singular values are A's, each twice), but its diagonal is Re(A_ii). A node carrying only capacitors
 * has Re(A_ii) = 0, so the diagonal search finds nothing acceptable and falls through to searching the
 * whole matrix — which is precisely the case the header measured at element growth 1.8e13 and node
 * voltages three times the only source in the circuit. The embedding would take a solver that is safe
 * on DC and make it unsafe on exactly the analysis it was added for.
 *
 * So values are stored with a lane count `W`: one Float64 per entry for the reals, an interleaved
 * (re, im) pair for the complex. Every structural decision is shared; the arithmetic branches once per
 * loop rather than once per element wherever the loop shape allows.
 *
 * `SparseSystem` and {@link ComplexSparseSystem} are the two constructors. Both are interchangeable
 * with their dense counterparts — `DenseSystem` in ./mna.ts and `ComplexSystem` in ./ac.ts — accepting
 * the same stamps in the same arbitrary order and answering identically to within rounding.
 */
abstract class SparseCore {
  readonly size: number;
  /** τ, the threshold-pivoting parameter actually in force. */
  readonly pivotThreshold: number;
  /** Float64 lanes per stored entry: 1 for a real system, 2 for an interleaved (re, im) complex one. */
  protected readonly W: 1 | 2;

  // ── The stamped matrix. One slot per DISTINCT (row, col); repeated stamps accumulate into it. ──
  private erow: Int32Array;
  private ecol: Int32Array;
  private evals: Float64Array;
  private ecount = 0;
  /** (row * size + col) → entry slot. The only hash lookup on the stamp path. */
  private readonly slotOf = new Map<number, number>();
  protected readonly b: Float64Array;

  // ── The factorization. `luVal` is indexed by every slot number in the plan. ──
  private luVal: Float64Array = new Float64Array(0);
  private plan: FactorPlan | null = null;
  /** The plan's L and U regrouped by column, for {@link solveTransposedRaw}. Built on first use. */
  private uByCol: TransposeLists | null = null;
  private lByCol: TransposeLists | null = null;

  private _pivotRatio = 0;
  private _analyses = 0;
  private _refactorizations = 0;

  protected constructor(size: number, w: 1 | 2, options: SparseOptions = {}) {
    if (!Number.isInteger(size) || size < 0)
      throw new Error(`MNA system size must be a whole number, got ${size}`);
    const tau = options.pivotThreshold ?? PIVOT_THRESHOLD;
    if (!(tau >= 0 && tau <= 1)) throw new Error(`pivot threshold must lie in [0, 1], got ${tau}`);
    this.size = size;
    this.W = w;
    this.pivotThreshold = tau;
    const cap = Math.max(16, size * 4);
    this.erow = new Int32Array(cap);
    this.ecol = new Int32Array(cap);
    this.evals = new Float64Array(cap * w);
    this.b = new Float64Array(size * w);
  }

  get lastPivotRatio(): number {
    return this._pivotRatio;
  }

  /**
   * How many times a full symbolic analysis has run. One per pattern, per numerical staleness event —
   * see the header. A transient run over an unchanging circuit should report 1.
   */
  get analyses(): number {
    return this._analyses;
  }

  /** How many solves replayed an existing tape instead of analysing. */
  get refactorizations(): number {
    return this._refactorizations;
  }

  /** Distinct (row, col) pairs stamped so far — the nonzeros of A. */
  nonzeroCount(): number {
    return this.ecount;
  }

  /**
   * Nonzeros in L + U after the last factorization: the stamped pattern plus every fill-in the ordering
   * failed to avoid. This is the number that says whether the ordering worked, which is why it is on the
   * public surface rather than being inferred from a stopwatch.
   */
  factorNonzeroCount(): number {
    if (!this.plan) throw new Error("no factorization yet — call solve() first");
    return this.plan.slots;
  }

  /**
   * Zero the values and the right-hand side, KEEPING the sparsity pattern and the compiled
   * factorization. That retention is the whole point: the next assembly refills the same slots and the
   * next solve replays the same tape. An entry a device stops stamping simply stays zero, which costs a
   * little arithmetic and cannot cost correctness.
   */
  reset(): void {
    this.evals.fill(0, 0, this.ecount * this.W);
    this.b.fill(0);
  }

  /** Zero only the right-hand side. The adjoint noise solve reuses one factorable matrix with a new b. */
  resetB(): void {
    this.b.fill(0);
  }

  /** The magnitude of the value in slot `s` — |a| over the reals, |z| over the complex numbers. */
  private mag(v: Float64Array, s: number): number {
    if (this.W === 1) return Math.abs(v[s]!);
    const k = s * 2;
    return Math.hypot(v[k]!, v[k + 1]!);
  }

  protected addEntry(row: Index, col: Index, re: number, im: number): void {
    if (row < 0 || col < 0) return; // ground has no row and no column — see mna.ts
    const n = this.size;
    if (row >= n || col >= n || !Number.isFinite(re) || !Number.isFinite(im))
      rejectStamp(row, col, n, re, im, this.W);
    const W = this.W;
    const key = row * n + col;
    const found = this.slotOf.get(key);
    if (found !== undefined) {
      this.evals[found * W]! += re;
      if (W === 2) this.evals[found * 2 + 1]! += im;
      return;
    }
    const s = this.ecount++;
    this.erow = growI32(this.erow, this.ecount);
    this.ecol = growI32(this.ecol, this.ecount);
    this.evals = growF64(this.evals, this.ecount * W);
    this.erow[s] = row;
    this.ecol[s] = col;
    this.evals[s * W] = re;
    if (W === 2) this.evals[s * 2 + 1] = im;
    this.slotOf.set(key, s);
    // The pattern grew, so the compiled tape no longer describes this matrix. Re-analyse next solve.
    this.plan = null;
    this.uByCol = null;
    this.lByCol = null;
  }

  /**
   * The real stamp path, written out rather than routed through {@link addEntry}.
   *
   * The generic version costs an extra call, an extra `isFinite`, and two lane multiplies PER STAMP,
   * and a stamp happens once per matrix entry per Newton iteration per timestep — measured at ~13% of
   * the whole inner loop at n = 2000. Everything structural is still shared; this is one arithmetic
   * kernel duplicated for the reason the other two are.
   */
  protected addEntryReal(row: Index, col: Index, value: number): void {
    if (row < 0 || col < 0) return; // ground has no row and no column — see mna.ts
    const n = this.size;
    if (row >= n || col >= n || !Number.isFinite(value)) rejectStamp(row, col, n, value, 0, 1);
    const key = row * n + col;
    const found = this.slotOf.get(key);
    if (found !== undefined) {
      this.evals[found]! += value;
      return;
    }
    const s = this.ecount++;
    this.erow = growI32(this.erow, this.ecount);
    this.ecol = growI32(this.ecol, this.ecount);
    this.evals = growF64(this.evals, this.ecount);
    this.erow[s] = row;
    this.ecol[s] = col;
    this.evals[s] = value;
    this.slotOf.set(key, s);
    // The pattern grew, so the compiled tape no longer describes this matrix. Re-analyse next solve.
    this.plan = null;
    this.uByCol = null;
    this.lByCol = null;
  }

  protected addRhsReal(row: Index, value: number): void {
    if (row < 0) return;
    if (row >= this.size || !Number.isFinite(value)) rejectRhsStamp(row, this.size, value, 0, 1);
    this.b[row]! += value;
  }

  protected addRhs(row: Index, re: number, im: number): void {
    if (row < 0) return;
    if (row >= this.size || !Number.isFinite(re) || !Number.isFinite(im))
      rejectRhsStamp(row, this.size, re, im, this.W);
    const W = this.W;
    this.b[row * W]! += re;
    if (W === 2) this.b[row * 2 + 1]! += im;
  }

  /** The slot holding (row, col), or −1. For tests and diagnostics; the stamp path never reads. */
  protected slotAt(row: number, col: number): number {
    return this.slotOf.get(row * this.size + col) ?? -1;
  }

  protected readEntry(slot: number, lane: 0 | 1): number {
    if (slot < 0) return 0;
    return this.evals[slot * this.W + lane] ?? 0;
  }

  protected solveRaw(): Float64Array | null {
    const n = this.size;
    if (n === 0) return new Float64Array(0);

    if (this.plan) {
      if (this.refactor()) {
        this._refactorizations++;
      } else {
        // The order that was chosen against the old values no longer bounds the multipliers. Same
        // method, re-run — see the header.
        this.plan = null;
        this.uByCol = null;
        this.lByCol = null;
      }
    }
    if (!this.plan) {
      if (!this.analyzeFactor()) {
        this._pivotRatio = 0;
        return null;
      }
    }
    return this.substitute(this.plan!);
  }

  // ────────────────────────────────────────────────────────────────────────────────────────────────
  // The analysing factorization: choose the order, build the fill, and record the tape.
  // ────────────────────────────────────────────────────────────────────────────────────────────────

  private analyzeFactor(): boolean {
    const n = this.size;
    const W = this.W;
    const tau = this.pivotThreshold;
    this._analyses++;

    // A doubly-linked sparse matrix: every element belongs to one row list and one column list, both
    // unordered. Unordered is deliberate — fill-in is inserted at a list head in O(1), and the only
    // operation that needs random access within a row (the rank-1 update) scatters that row into a
    // dense workspace first, which is O(row length) rather than O(row length²).
    let cap = Math.max(64, this.ecount * 4);
    let sRow: Int32Array = new Int32Array(cap);
    let sCol: Int32Array = new Int32Array(cap);
    let sNextRow: Int32Array = new Int32Array(cap);
    let sNextCol: Int32Array = new Int32Array(cap);
    let sVal: Float64Array = new Float64Array(cap * W);
    let slots = 0;

    const rowHead = new Int32Array(n).fill(-1);
    const colHead = new Int32Array(n).fill(-1);
    const rowCount = new Int32Array(n);
    const colCount = new Int32Array(n);
    // Where (i, i) lives, or −1. Kept because the pivot search asks for it once per candidate row and a
    // list walk to find one entry would dominate the search. See `searchDiagonal` on why it is asked.
    const diagSlot = new Int32Array(n).fill(-1);

    for (let e = 0; e < this.ecount; e++) {
      const i = this.erow[e]!;
      const j = this.ecol[e]!;
      // Entry slot e and factorization slot e are the same number by construction; fill-in takes the
      // slots above `ecount`. That identity is what makes reloading values a straight array copy.
      const s = slots++;
      sRow[s] = i;
      sCol[s] = j;
      sVal[s * W] = this.evals[e * W]!;
      if (W === 2) sVal[s * 2 + 1] = this.evals[e * 2 + 1]!;
      sNextRow[s] = rowHead[i]!;
      rowHead[i] = s;
      sNextCol[s] = colHead[j]!;
      colHead[j] = s;
      rowCount[i]!++;
      colCount[j]!++;
      if (i === j) diagSlot[i] = s;
    }

    const rowActive = new Uint8Array(n).fill(1);
    const colActive = new Uint8Array(n).fill(1);

    // Candidates are searched shortest-first, so rows and columns are bucketed by their active nonzero
    // count. Buckets hold stale members (a count changes, the old bucket is not touched); the scan
    // evicts them on sight, which keeps total bucket work proportional to the number of count changes
    // rather than to n per step.
    const rowBuckets: number[][] = Array.from({ length: n + 1 }, () => []);
    const colBuckets: number[][] = Array.from({ length: n + 1 }, () => []);
    for (let i = 0; i < n; i++) rowBuckets[rowCount[i]!]!.push(i);
    for (let j = 0; j < n; j++) colBuckets[colCount[j]!]!.push(j);

    // Column maxima are needed only for the columns a search actually looks at, and only within one
    // step, so they are computed lazily and stamped with the step number.
    const colMaxVal = new Float64Array(n);
    const colMaxStamp = new Int32Array(n).fill(-1);

    const work = new Int32Array(n).fill(-1);

    const pivotRow = new Int32Array(n);
    const pivotCol = new Int32Array(n);
    const pivotSlot = new Int32Array(n);

    const stepRowStart = new Int32Array(n + 1);
    const rowLSlot: number[] = [];
    const rowOpStart: number[] = [0];
    const opDst: number[] = [];
    const opSrc: number[] = [];

    const pcols: number[] = [];
    const pslots: number[] = [];

    let maxPivot = 0;
    let minPivot = Infinity;

    for (let k = 0; k < n; k++) {
      // ── Pivot search ─────────────────────────────────────────────────────────────────────────
      let bestSlot = -1;
      let bestCost = Infinity;

      const colMaxOf = (j: number): number => {
        if (colMaxStamp[j] === k) return colMaxVal[j]!;
        let m = 0;
        for (let s = colHead[j]!; s !== -1; s = sNextCol[s]!) {
          if (!rowActive[sRow[s]!]) continue;
          const a = this.mag(sVal, s);
          if (a > m) m = a;
        }
        colMaxStamp[j] = k;
        colMaxVal[j] = m;
        return m;
      };

      /** Consider one candidate, keeping it if it is cheaper than the best so far AND acceptable. */
      const offer = (s: number, cost: number): void => {
        if (cost >= bestCost) return;
        const a = this.mag(sVal, s);
        // A stored value that cancelled to exactly zero is still a stored value; it is never a pivot.
        // Without this guard a fully cancelled column passes `a >= tau * 0` and a zero pivot is
        // accepted, which is singularity reported as an answer.
        if (a === 0) return;
        if (a < tau * colMaxOf(sCol[s]!)) return;
        bestCost = cost;
        bestSlot = s;
      };

      // Both phases walk rows and columns SHORTEST FIRST. Everything in a row or column shorter than
      // `len` has already been examined, so any candidate not yet seen sits in a row of at least `len`
      // AND a column of at least `len` and therefore costs at least (len−1)². Once the best found beats
      // that bound the search is provably complete, which is what keeps it from being O(nnz) per step.
      // Scanning rows alone would break the bound, which is why the column half is not an optimization.
      const searchDiagonal = (): void => {
        for (let len = 1; len <= n; len++) {
          if (bestCost <= (len - 1) * (len - 1)) break;
          const rb = rowBuckets[len]!;
          for (let idx = 0; idx < rb.length; ) {
            const i = rb[idx]!;
            if (!rowActive[i] || rowCount[i] !== len) {
              rb[idx] = rb[rb.length - 1]!;
              rb.pop();
              continue;
            }
            const s = diagSlot[i]!;
            if (s !== -1 && colActive[i]) offer(s, (len - 1) * (colCount[i]! - 1));
            idx++;
          }
          const cb = colBuckets[len]!;
          for (let idx = 0; idx < cb.length; ) {
            const j = cb[idx]!;
            if (!colActive[j] || colCount[j] !== len) {
              cb[idx] = cb[cb.length - 1]!;
              cb.pop();
              continue;
            }
            const s = diagSlot[j]!;
            if (s !== -1 && rowActive[j]) offer(s, (rowCount[j]! - 1) * (len - 1));
            idx++;
          }
        }
      };

      const searchEverywhere = (): void => {
        for (let len = 1; len <= n; len++) {
          if (bestCost <= (len - 1) * (len - 1)) break;
          const rb = rowBuckets[len]!;
          for (let idx = 0; idx < rb.length; ) {
            const i = rb[idx]!;
            if (!rowActive[i] || rowCount[i] !== len) {
              rb[idx] = rb[rb.length - 1]!;
              rb.pop();
              continue;
            }
            for (let s = rowHead[i]!; s !== -1; s = sNextRow[s]!) {
              const j = sCol[s]!;
              if (!colActive[j]) continue;
              offer(s, (len - 1) * (colCount[j]! - 1));
            }
            idx++;
          }
          const cb = colBuckets[len]!;
          for (let idx = 0; idx < cb.length; ) {
            const j = cb[idx]!;
            if (!colActive[j] || colCount[j] !== len) {
              cb[idx] = cb[cb.length - 1]!;
              cb.pop();
              continue;
            }
            for (let s = colHead[j]!; s !== -1; s = sNextCol[s]!) {
              if (!rowActive[sRow[s]!]) continue;
              offer(s, (rowCount[sRow[s]!]! - 1) * (len - 1));
            }
            idx++;
          }
        }
      };

      // THE DIAGONAL FIRST, and the whole matrix only when the diagonal has nothing acceptable. This is
      // Sparse1.3's strategy and it is not a preference, it is what makes τ = 1e-3 safe — see the header
      // section on diagonal preference. An MNA matrix is diagonally dominant everywhere except its
      // voltage-source rows, and diagonal pivots preserve that dominance (so growth stays below 2) while
      // off-diagonal pivots destroy it.
      searchDiagonal();
      if (bestSlot === -1) searchEverywhere();

      if (bestSlot === -1) {
        // No nonzero anywhere in the active submatrix. Structurally or numerically singular — see the
        // header; this is the circuit talking, not the solver giving up.
        this.plan = null;
        return false;
      }

      const p = sRow[bestSlot]!;
      const q = sCol[bestSlot]!;
      const pRe = sVal[bestSlot * W]!;
      const pIm = W === 2 ? sVal[bestSlot * 2 + 1]! : 0;
      // For the complex divide: 1/z = conj(z)/|z|², and |z|² is the denominator every quotient shares.
      const pDen = W === 1 ? pRe : pRe * pRe + pIm * pIm;
      pivotRow[k] = p;
      pivotCol[k] = q;
      pivotSlot[k] = bestSlot;
      const absPivot = this.mag(sVal, bestSlot);
      if (absPivot > maxPivot) maxPivot = absPivot;
      if (absPivot < minPivot) minPivot = absPivot;

      // ── Retire the pivot row and column from the active submatrix ─────────────────────────────
      rowActive[p] = 0;
      colActive[q] = 0;
      for (let s = rowHead[p]!; s !== -1; s = sNextRow[s]!) {
        const j = sCol[s]!;
        if (!colActive[j]) continue;
        colCount[j]!--;
        colBuckets[colCount[j]!]!.push(j);
      }
      for (let s = colHead[q]!; s !== -1; s = sNextCol[s]!) {
        const i = sRow[s]!;
        if (!rowActive[i]) continue;
        rowCount[i]!--;
        rowBuckets[rowCount[i]!]!.push(i);
      }

      // The pivot row's ACTIVE columns are the only thing that propagates. Its entries in already
      // eliminated columns are L multipliers from earlier steps and must not be spread further.
      pcols.length = 0;
      pslots.length = 0;
      for (let s = rowHead[p]!; s !== -1; s = sNextRow[s]!) {
        const j = sCol[s]!;
        if (!colActive[j]) continue;
        pcols.push(j);
        pslots.push(s);
      }

      // ── Rank-1 update of every active row holding a nonzero in the pivot column ───────────────
      stepRowStart[k] = rowLSlot.length;
      for (let s = colHead[q]!; s !== -1; s = sNextCol[s]!) {
        const i = sRow[s]!;
        if (!rowActive[i]) continue;

        // f = a_iq / a_pq, then the multiplier lives in place of the entry it eliminates.
        const aRe = sVal[s * W]!;
        const aIm = W === 2 ? sVal[s * 2 + 1]! : 0;
        const fRe = W === 1 ? aRe / pDen : (aRe * pRe + aIm * pIm) / pDen;
        const fIm = W === 1 ? 0 : (aIm * pRe - aRe * pIm) / pDen;
        sVal[s * W] = fRe;
        if (W === 2) sVal[s * 2 + 1] = fIm;
        rowLSlot.push(s);

        for (let t = rowHead[i]!; t !== -1; t = sNextRow[t]!) work[sCol[t]!] = t;

        for (let m = 0; m < pcols.length; m++) {
          const j = pcols[m]!;
          let d = work[j]!;
          if (d === -1) {
            // Fill-in. Everything Markowitz was trying to avoid, counted here so a test can see it.
            d = slots++;
            if (slots > cap) {
              cap = Math.max(slots, cap * 2);
              sRow = growI32(sRow, cap);
              sCol = growI32(sCol, cap);
              sNextRow = growI32(sNextRow, cap);
              sNextCol = growI32(sNextCol, cap);
              sVal = growF64(sVal, cap * W);
            }
            sRow[d] = i;
            sCol[d] = j;
            sVal[d * W] = 0;
            if (W === 2) sVal[d * 2 + 1] = 0;
            sNextRow[d] = rowHead[i]!;
            rowHead[i] = d;
            sNextCol[d] = colHead[j]!;
            colHead[j] = d;
            rowCount[i]!++;
            colCount[j]!++;
            rowBuckets[rowCount[i]!]!.push(i);
            colBuckets[colCount[j]!]!.push(j);
            if (i === j) diagSlot[i] = d;
            work[j] = d;
          }
          const src = pslots[m]!;
          if (W === 1) {
            sVal[d]! -= fRe * sVal[src]!;
          } else {
            const uRe = sVal[src * 2]!;
            const uIm = sVal[src * 2 + 1]!;
            sVal[d * 2]! -= fRe * uRe - fIm * uIm;
            sVal[d * 2 + 1]! -= fRe * uIm + fIm * uRe;
          }
          opDst.push(d);
          opSrc.push(src);
        }
        rowOpStart.push(opDst.length);

        for (let t = rowHead[i]!; t !== -1; t = sNextRow[t]!) work[sCol[t]!] = -1;
      }
    }
    stepRowStart[n] = rowLSlot.length;

    // ── Compile the substitution lists ────────────────────────────────────────────────────────────
    // A pivot row is frozen from the step it was chosen: later updates only touch active rows. So the
    // final structure of row p_k IS its structure at step k, and one pass over it now splits into the
    // L part (columns eliminated earlier), the diagonal, and the U part (columns eliminated later).
    const colPos = new Int32Array(n).fill(-1);
    for (let k = 0; k < n; k++) colPos[pivotCol[k]!] = k;

    const lStart = new Int32Array(n + 1);
    const uStart = new Int32Array(n + 1);
    const lSlot: number[] = [];
    const lStep: number[] = [];
    const uSlot: number[] = [];
    const uStep: number[] = [];
    for (let k = 0; k < n; k++) {
      const p = pivotRow[k]!;
      lStart[k] = lSlot.length;
      uStart[k] = uSlot.length;
      for (let s = rowHead[p]!; s !== -1; s = sNextRow[s]!) {
        const m = colPos[sCol[s]!]!;
        if (m < k) {
          lSlot.push(s);
          lStep.push(m);
        } else if (m > k) {
          uSlot.push(s);
          uStep.push(m);
        }
      }
    }
    lStart[n] = lSlot.length;
    uStart[n] = uSlot.length;

    this.plan = {
      pivotRow,
      pivotCol,
      pivotSlot,
      stepRowStart,
      rowLSlot: Int32Array.from(rowLSlot),
      rowOpStart: Int32Array.from(rowOpStart),
      opDst: Int32Array.from(opDst),
      opSrc: Int32Array.from(opSrc),
      lStart,
      lSlot: Int32Array.from(lSlot),
      lStep: Int32Array.from(lStep),
      uStart,
      uSlot: Int32Array.from(uSlot),
      uStep: Int32Array.from(uStep),
      slots,
    };
    this.uByCol = null;
    this.lByCol = null;

    // Hand the factored values over verbatim; the analysing pass already computed them.
    this.luVal = sVal.length === slots * W ? sVal : sVal.slice(0, slots * W);
    this._pivotRatio = maxPivot > 0 ? minPivot / maxPivot : 0;
    return true;
  }

  // ────────────────────────────────────────────────────────────────────────────────────────────────
  // Replay: the same elimination with new numbers, and the check that says when it must not be.
  // ────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * @returns false when the recorded order no longer bounds the multipliers and must be redone.
   *
   * SPECIALIZED PER FIELD, and that is a measurement rather than a preference. A single kernel
   * branching on the lane count cost 40% on the real inner loop at n = 2000 — the per-ROW overhead is
   * what dominates on a banded matrix, so a branch there is paid once per row against two or three
   * multiply-adds of actual work. Dispatching once per solve puts it back: 0.186 ms/solve, which is
   * the number the module header's table was measured at.
   */
  private refactor(): boolean {
    return this.W === 1 ? this.refactorReal() : this.refactorComplex();
  }

  private refactorReal(): boolean {
    const plan = this.plan!;
    const n = this.size;
    const lu = this.luVal;

    lu.fill(0);
    lu.set(this.evals.subarray(0, this.ecount));

    const mulLimit = this.pivotThreshold > 0 ? 1 / this.pivotThreshold : Infinity;
    const { pivotSlot, stepRowStart, rowLSlot, rowOpStart, opDst, opSrc } = plan;
    let maxPivot = 0;
    let minPivot = Infinity;

    for (let k = 0; k < n; k++) {
      const pv = lu[pivotSlot[k]!]!;
      if (pv === 0) return false;
      const absPivot = Math.abs(pv);
      if (absPivot > maxPivot) maxPivot = absPivot;
      if (absPivot < minPivot) minPivot = absPivot;

      const rEnd = stepRowStart[k + 1]!;
      for (let r = stepRowStart[k]!; r < rEnd; r++) {
        const ls = rowLSlot[r]!;
        const f = lu[ls]! / pv;
        // Written as a negated `<=` so a NaN multiplier (which no comparison accepts) also fails.
        if (!(Math.abs(f) <= mulLimit)) return false;
        lu[ls] = f;
        const oEnd = rowOpStart[r + 1]!;
        for (let o = rowOpStart[r]!; o < oEnd; o++) lu[opDst[o]!]! -= f * lu[opSrc[o]!]!;
      }
    }

    this._pivotRatio = maxPivot > 0 ? minPivot / maxPivot : 0;
    return true;
  }

  private refactorComplex(): boolean {
    const plan = this.plan!;
    const n = this.size;
    const lu = this.luVal;

    lu.fill(0);
    lu.set(this.evals.subarray(0, this.ecount * 2));

    // Exactly the bound threshold pivoting was chosen to provide. Checking it here is what makes reuse
    // safe rather than merely fast: an order selected against last timestep's values is only valid
    // while it still holds, and it costs one comparison per multiplier to know.
    const mulLimit = this.pivotThreshold > 0 ? 1 / this.pivotThreshold : Infinity;

    const { pivotSlot, stepRowStart, rowLSlot, rowOpStart, opDst, opSrc } = plan;
    let maxPivot = 0;
    let minPivot = Infinity;

    for (let k = 0; k < n; k++) {
      const ps = pivotSlot[k]! * 2;
      const pRe = lu[ps]!;
      const pIm = lu[ps + 1]!;
      const absPivot = Math.hypot(pRe, pIm);
      if (absPivot === 0) return false;
      // 1/z = conj(z)/|z|², and |z|² is the denominator every quotient of this step shares.
      const pDen = pRe * pRe + pIm * pIm;
      if (absPivot > maxPivot) maxPivot = absPivot;
      if (absPivot < minPivot) minPivot = absPivot;

      const rEnd = stepRowStart[k + 1]!;
      for (let r = stepRowStart[k]!; r < rEnd; r++) {
        const ls = rowLSlot[r]! * 2;
        const aRe = lu[ls]!;
        const aIm = lu[ls + 1]!;
        const fRe = (aRe * pRe + aIm * pIm) / pDen;
        const fIm = (aIm * pRe - aRe * pIm) / pDen;
        // Written as a negated `<=` so a NaN multiplier (which no comparison accepts) also fails.
        if (!(Math.hypot(fRe, fIm) <= mulLimit)) return false;
        lu[ls] = fRe;
        lu[ls + 1] = fIm;
        const oEnd = rowOpStart[r + 1]!;
        for (let o = rowOpStart[r]!; o < oEnd; o++) {
          const d = opDst[o]! * 2;
          const src = opSrc[o]! * 2;
          const uRe = lu[src]!;
          const uIm = lu[src + 1]!;
          lu[d]! -= fRe * uRe - fIm * uIm;
          lu[d + 1]! -= fRe * uIm + fIm * uRe;
        }
      }
    }

    this._pivotRatio = maxPivot > 0 ? minPivot / maxPivot : 0;
    return true;
  }

  /** Specialized per field for the same reason {@link refactor} is — see the note there. */
  private substitute(plan: FactorPlan): Float64Array {
    return this.W === 1 ? this.substituteReal(plan) : this.substituteComplex(plan);
  }

  private substituteReal(plan: FactorPlan): Float64Array {
    const n = this.size;
    const lu = this.luVal;
    const { pivotRow, pivotCol, pivotSlot, lStart, lSlot, lStep, uStart, uSlot, uStep } = plan;
    const b = this.b;

    // L y = P b, in elimination order.
    const y = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      let s = b[pivotRow[k]!]!;
      const end = lStart[k + 1]!;
      for (let t = lStart[k]!; t < end; t++) s -= lu[lSlot[t]!]! * y[lStep[t]!]!;
      y[k] = s;
    }

    // U z = y, backwards, then undo the column permutation.
    const z = new Float64Array(n);
    const x = new Float64Array(n);
    for (let k = n - 1; k >= 0; k--) {
      let s = y[k]!;
      const end = uStart[k + 1]!;
      for (let t = uStart[k]!; t < end; t++) s -= lu[uSlot[t]!]! * z[uStep[t]!]!;
      z[k] = s / lu[pivotSlot[k]!]!;
      x[pivotCol[k]!] = z[k]!;
    }
    return x;
  }

  private substituteComplex(plan: FactorPlan): Float64Array {
    const n = this.size;
    const lu = this.luVal;
    const { pivotRow, pivotCol, pivotSlot, lStart, lSlot, lStep, uStart, uSlot, uStep } = plan;
    const b = this.b;

    const y = new Float64Array(n * 2);
    for (let k = 0; k < n; k++) {
      const src = pivotRow[k]! * 2;
      let sRe = b[src]!;
      let sIm = b[src + 1]!;
      const end = lStart[k + 1]!;
      for (let t = lStart[k]!; t < end; t++) {
        const ls = lSlot[t]! * 2;
        const ys = lStep[t]! * 2;
        const lRe = lu[ls]!;
        const lIm = lu[ls + 1]!;
        const yRe = y[ys]!;
        const yIm = y[ys + 1]!;
        sRe -= lRe * yRe - lIm * yIm;
        sIm -= lRe * yIm + lIm * yRe;
      }
      y[k * 2] = sRe;
      y[k * 2 + 1] = sIm;
    }

    const z = new Float64Array(n * 2);
    const x = new Float64Array(n * 2);
    for (let k = n - 1; k >= 0; k--) {
      let sRe = y[k * 2]!;
      let sIm = y[k * 2 + 1]!;
      const end = uStart[k + 1]!;
      for (let t = uStart[k]!; t < end; t++) {
        const us = uSlot[t]! * 2;
        const zs = uStep[t]! * 2;
        const uRe = lu[us]!;
        const uIm = lu[us + 1]!;
        const zRe = z[zs]!;
        const zIm = z[zs + 1]!;
        sRe -= uRe * zRe - uIm * zIm;
        sIm -= uRe * zIm + uIm * zRe;
      }
      const ps = pivotSlot[k]! * 2;
      const dst = pivotCol[k]! * 2;
      const dRe = lu[ps]!;
      const dIm = lu[ps + 1]!;
      const den = dRe * dRe + dIm * dIm;
      const vRe = (sRe * dRe + sIm * dIm) / den;
      const vIm = (sIm * dRe - sRe * dIm) / den;
      z[k * 2] = vRe;
      z[k * 2 + 1] = vIm;
      x[dst] = vRe;
      x[dst + 1] = vIm;
    }
    return x;
  }

  /**
   * Solve Aᵀ·x̂ = b using the factorization of A, with no second analysis and no second pattern.
   *
   * TRANSPOSE, NOT CONJUGATE TRANSPOSE — the same distinction the dense complex solver documents. The
   * adjoint identity being used is v_out = eᵀA⁻¹b = x̂ᵀb, which is bilinear; conjugating would compute
   * a different and wrong functional.
   */
  protected solveTransposedRaw(): Float64Array | null {
    const n = this.size;
    if (n === 0) return new Float64Array(0);
    // The factorization must exist and must be current, which is what an ordinary solve establishes.
    // Doing it this way rather than duplicating the staleness logic means the transposed path can
    // never run against a tape the forward path would have rejected.
    if (this.plan) {
      if (this.refactor()) this._refactorizations++;
      else {
        this.plan = null;
        this.uByCol = null;
        this.lByCol = null;
      }
    }
    if (!this.plan) {
      if (!this.analyzeFactor()) {
        this._pivotRatio = 0;
        return null;
      }
    }
    const plan = this.plan!;
    if (!this.uByCol) this.uByCol = groupByTarget(plan.uStart, plan.uSlot, plan.uStep, n);
    if (!this.lByCol) this.lByCol = groupByTarget(plan.lStart, plan.lSlot, plan.lStep, n);

    const W = this.W;
    const lu = this.luVal;
    const b = this.b;
    const { pivotRow, pivotCol, pivotSlot } = plan;
    const u = this.uByCol;
    const l = this.lByCol;

    // Uᵀ w = b̃ with b̃_m = b[pivotCol[m]] — forward, because Uᵀ is lower triangular in the
    // elimination order.
    const w = new Float64Array(n * W);
    for (let m = 0; m < n; m++) {
      const src = pivotCol[m]! * W;
      let sRe = b[src]!;
      let sIm = W === 2 ? b[src + 1]! : 0;
      const end = u.start[m + 1]!;
      for (let t = u.start[m]!; t < end; t++) {
        const us = u.slot[t]! * W;
        const ws = u.step[t]! * W;
        if (W === 1) {
          sRe -= lu[us]! * w[ws]!;
        } else {
          const uRe = lu[us]!;
          const uIm = lu[us + 1]!;
          const wRe = w[ws]!;
          const wIm = w[ws + 1]!;
          sRe -= uRe * wRe - uIm * wIm;
          sIm -= uRe * wIm + uIm * wRe;
        }
      }
      const ps = pivotSlot[m]! * W;
      if (W === 1) {
        w[m] = sRe / lu[ps]!;
      } else {
        const dRe = lu[ps]!;
        const dIm = lu[ps + 1]!;
        const den = dRe * dRe + dIm * dIm;
        w[m * 2] = (sRe * dRe + sIm * dIm) / den;
        w[m * 2 + 1] = (sIm * dRe - sRe * dIm) / den;
      }
    }

    // Lᵀ x̃ = w — backward, and L has a unit diagonal so there is nothing to divide by.
    const x = new Float64Array(n * W);
    const v = new Float64Array(n * W);
    for (let m = n - 1; m >= 0; m--) {
      let sRe = w[m * W]!;
      let sIm = W === 2 ? w[m * 2 + 1]! : 0;
      const end = l.start[m + 1]!;
      for (let t = l.start[m]!; t < end; t++) {
        const ls = l.slot[t]! * W;
        const vs = l.step[t]! * W;
        if (W === 1) {
          sRe -= lu[ls]! * v[vs]!;
        } else {
          const lRe = lu[ls]!;
          const lIm = lu[ls + 1]!;
          const vRe = v[vs]!;
          const vIm = v[vs + 1]!;
          sRe -= lRe * vRe - lIm * vIm;
          sIm -= lRe * vIm + lIm * vRe;
        }
      }
      const dst = pivotRow[m]! * W;
      v[m * W] = sRe;
      x[dst] = sRe;
      if (W === 2) {
        v[m * 2 + 1] = sIm;
        x[dst + 1] = sIm;
      }
    }
    return x;
  }

  /** The pivot ORDER the last analysis chose, as (row, col) pairs. For tests and diagnostics. */
  pivotOrder(): { row: number; col: number }[] {
    if (!this.plan) throw new Error("no factorization yet — call solve() first");
    const out: { row: number; col: number }[] = [];
    for (let k = 0; k < this.size; k++)
      out.push({ row: this.plan.pivotRow[k]!, col: this.plan.pivotCol[k]! });
    return out;
  }
}

/**
 * Sparse LU over the reals. Interchangeable with `DenseSystem`: same {@link LinearSystem} contract,
 * same `null` on singularity, same `lastPivotRatio`. See the module header for the crossover.
 */
export class SparseSystem extends SparseCore implements LinearSystem {
  constructor(size: number, options: SparseOptions = {}) {
    super(size, 1, options);
  }

  addA(row: Index, col: Index, value: number): void {
    this.addEntryReal(row, col, value);
  }

  addB(row: Index, value: number): void {
    this.addRhsReal(row, value);
  }

  /** Read one matrix entry. For tests and for diagnostics; the stamp path never reads. */
  peekA(row: number, col: number): number {
    return this.readEntry(this.slotAt(row, col), 0);
  }

  peekB(row: number): number {
    return this.b[row]!;
  }

  solve(): Float64Array | null {
    return this.solveRaw();
  }
}

/**
 * Sparse LU over the complex numbers — the AC and noise analogue, and the same code.
 *
 * Interchangeable with `ComplexSystem` in ./ac.ts: it accepts the same stamps, returns the same
 * interleaved (re, im) vector of length 2·size, and answers `null` for the same reasons. What it adds
 * over the dense one is that a board-sized AC sweep becomes affordable — and the sweep is where the
 * compiled tape pays best, because every frequency restamps ONE pattern.
 */
export class ComplexSparseSystem extends SparseCore {
  constructor(size: number, options: SparseOptions = {}) {
    super(size, 2, options);
  }

  addA(row: Index, col: Index, value: number): void {
    this.addEntry(row, col, value, 0);
  }

  addB(row: Index, value: number): void {
    this.addRhs(row, value, 0);
  }

  /** A[row][col] += (re + j·im). Rows/cols equal to GROUND are dropped. */
  addAComplex(row: Index, col: Index, re: number, im: number): void {
    this.addEntry(row, col, re, im);
  }

  /** b[row] += (re + j·im). A row equal to GROUND is dropped. */
  addBComplex(row: Index, re: number, im: number): void {
    this.addRhs(row, re, im);
  }

  peekA(row: number, col: number): { re: number; im: number } {
    const s = this.slotAt(row, col);
    return { re: this.readEntry(s, 0), im: this.readEntry(s, 1) };
  }

  peekB(row: number): { re: number; im: number } {
    return { re: this.b[row * 2]!, im: this.b[row * 2 + 1]! };
  }

  solve(): Float64Array | null {
    return this.solveRaw();
  }

  solveTransposed(): Float64Array | null {
    return this.solveTransposedRaw();
  }
}
