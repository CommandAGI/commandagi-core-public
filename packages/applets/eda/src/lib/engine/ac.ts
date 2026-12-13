/**
 * AC SMALL-SIGNAL ANALYSIS — the same MNA matrix over the complex field, and the reason a whole second
 * solver exists beside the transient one.
 *
 * ── WHY A SECOND SOLVER AT ALL ──────────────────────────────────────────────────────────────────────
 *
 * In the time domain a capacitor has no conductance and must be replaced by a COMPANION MODEL whose
 * value depends on the integration formula and the step size (see ../engine/mna.ts). Nothing about that
 * is wrong, and it is the only way to carry a transient. But it means that answering "what is the gain
 * at 10 kHz" costs a simulation: pick a step small enough to resolve 10 kHz, run long enough for the
 * transient to die, then fit a sinusoid to what is left. The answer is contaminated by the integration
 * error, by the startup transient, and by the fit.
 *
 * Substituting v(t) = Re{V e^{jωt}} into the constitutive relations makes every reactive element an
 * ORDINARY ADMITTANCE — a capacitor is jωC, an inductor is 1/(jωL) — and the differential equations
 * collapse into one complex linear system per frequency. There is no time stepping, no integration
 * error, and no transient to wait out. The gain at 10 kHz is one LU factorization, exact to machine
 * precision. That is the entire trade, and it is why every filter, every stability margin and every
 * impedance plot in the world is computed this way.
 *
 * ── WHAT THIS ANALYSIS CANNOT TELL YOU, STATED UP FRONT ─────────────────────────────────────────────
 *
 * AC analysis is a LINEARIZATION about a fixed operating point, and the honest limits follow directly
 * from that word rather than from any implementation shortcut here:
 *
 *  - **No large-signal behaviour.** Slew limiting, clipping, saturation, latch-up and crossover
 *    distortion are all consequences of the response depending on amplitude. In this analysis it does
 *    not: doubling the source doubles every node voltage, exactly, at every frequency. An amplifier
 *    that slews at 1 V/µs shows a perfectly flat 20 MHz response here, and that number is a lie about
 *    the real circuit while being the correct answer to the question actually asked.
 *  - **No harmonics, no intermodulation, no mixing.** A linear system driven at ω responds only at ω.
 *    Distortion analysis needs harmonic balance or a transient run with an FFT; neither is here.
 *  - **No transients.** There is no startup, no step response, no settling time. Those are the time
 *    domain's questions and the companion models in mna.ts are their answer.
 *  - **No operating point of its own.** The linearization needs a DC solution and this file will not
 *    invent one — {@link AcDevice} implementations marked `nonlinear` THROW when no operating point is
 *    supplied, because linearizing about an unstated point produces a plausible number with no circuit
 *    behind it, which is worse than an error.
 *
 * See docs/records/decisions/2026-08-20-the-electromagnetic-ladder.md, "Time domain or frequency domain".
 * The split argued there is the one implemented here: time domain where transients and nonlinearity ARE
 * the question, frequency domain where they are not — and the constant-phase element is the case that
 * makes the split concrete. `Z(ω) = 1/(Q(jω)^n)` with fractional n is a FRACTIONAL DERIVATIVE in time,
 * with infinite memory, approximated in practice by a ladder of five to ten RC sections per four
 * decades. Here it is {@link cpeAdmittance}: one line, exact, no approximation to defend. An
 * electrode–skin interface is a CPE, which is why this file will eventually matter well beyond filters.
 *
 * ── COMPLEX ARITHMETIC ON INTERLEAVED ARRAYS ────────────────────────────────────────────────────────
 *
 * {@link ComplexSystem} stores (re, im) adjacent in one `Float64Array`. The obvious alternative — a
 * `{re, im}` object per matrix entry — allocates on every multiply-subtract in the innermost LU loop,
 * which is O(n³) allocations per factorization and per frequency. That is not a micro-optimization; it
 * is the difference between a sweep being interactive and being a progress bar. `Complex` objects
 * appear only at the API boundary, where there is one per RESULT rather than one per operation.
 *
 * Pivoting is on complex MAGNITUDE, and singularity returns `null` for exactly the reason
 * {@link DenseSystem} does: a singular AC matrix is a real statement about the circuit — a floating
 * node, a loop of ideal voltage sources, an LC tank at its exact resonance with no loss anywhere — and
 * papering over it with a pseudo-inverse would return one of infinitely many answers as though it were
 * the answer.
 *
 * NOISE ANALYSIS IS PRESENT (see the bottom of this file): thermal, shot and flicker sources propagated
 * to an output by the adjoint method, giving output spectral density and total integrated noise.
 *
 * PURE: arithmetic only. No DOM, no IO, no wasm. Deterministic — no `Math.random` anywhere.
 */

import {
  GROUND,
  stampConductance,
  stampVoltageSource,
  stampVccs,
  allocate,
  type Device,
  type Index,
  type StampTarget,
} from "./mna";

export { GROUND } from "./mna";
export type { Index } from "./mna";
import { ComplexSparseSystem } from "./sparse";

import { literals } from "@commandagi/document/graph";
// ── Complex numbers at the API boundary ─────────────────────────────────────────────────────────────

/** A complex value. Used for RESULTS and parameters only — never inside a loop. See the header. */
export interface Complex {
  readonly re: number;
  readonly im: number;
}

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const HALF_PI = Math.PI / 2;

export function complex(re: number, im = 0): Complex {
  return { re, im };
}

/** |z|. Uses `Math.hypot` so a value near the double range does not overflow on the way to its own norm. */
export function complexAbs(z: Complex): number {
  return Math.hypot(z.re, z.im);
}

/**
 * 20·log₁₀|z| — the voltage decibel.
 *
 * Twenty, not ten, because a decibel is a POWER ratio and power goes as voltage squared. Getting this
 * wrong halves every slope on the plot, which is why the roll-off tests assert −20 dB/decade rather
 * than any single magnitude.
 *
 * An exactly zero value returns `-Infinity`, which is the true answer and not an error: a node that is
 * genuinely undriven has no decibel value.
 */
export function magnitudeDb(z: Complex): number {
  return 20 * Math.log10(Math.hypot(z.re, z.im));
}

/** arg(z) in degrees, on (−180, 180]. See {@link unwrapPhaseDeg} before differentiating this. */
export function phaseDegrees(z: Complex): number {
  return Math.atan2(z.im, z.re) * RAD_TO_DEG;
}

export function complexAdd(a: Complex, b: Complex): Complex {
  return { re: a.re + b.re, im: a.im + b.im };
}

export function complexSub(a: Complex, b: Complex): Complex {
  return { re: a.re - b.re, im: a.im - b.im };
}

export function complexMul(a: Complex, b: Complex): Complex {
  return { re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re };
}

/** a/b. Throws on a zero divisor rather than returning NaN in a shape that reads like a number. */
export function complexDiv(a: Complex, b: Complex): Complex {
  const den = b.re * b.re + b.im * b.im;
  if (den === 0) throw new Error("complex division by exactly zero");
  return { re: (a.re * b.re + a.im * b.im) / den, im: (a.im * b.re - a.re * b.im) / den };
}

/** 1/z. */
export function complexInv(z: Complex): Complex {
  return complexDiv({ re: 1, im: 0 }, z);
}

/** m·e^{jθ}, θ in DEGREES — the form a source amplitude and phase arrive in. */
export function polar(magnitude: number, phaseDeg: number): Complex {
  const t = phaseDeg * DEG_TO_RAD;
  return { re: magnitude * Math.cos(t), im: magnitude * Math.sin(t) };
}

// ── The complex system ──────────────────────────────────────────────────────────────────────────────

/**
 * What an AC device writes into.
 *
 * It extends the REAL {@link StampTarget} deliberately, so that every elementary stamp in mna.ts —
 * `stampConductance`, `stampVoltageSource`, `stampVccs` — works unchanged on a complex system, writing
 * into the real part. A resistor's stamp is the same matrix entries whether or not the system it lands
 * in has an imaginary half, and duplicating it here would be a second implementation of KCL waiting to
 * drift from the first.
 */
export interface ComplexStampTarget extends StampTarget {
  /** A[row][col] += (re + j·im). Rows/cols equal to {@link GROUND} are dropped. */
  addAComplex(row: Index, col: Index, re: number, im: number): void;
  /** b[row] += (re + j·im). A row equal to {@link GROUND} is dropped. */
  addBComplex(row: Index, re: number, im: number): void;
}

/**
 * Dense complex LU with partial pivoting on magnitude.
 *
 * The real analogue and its reasoning are in mna.ts: MNA matrices are indefinite and routinely carry a
 * structural zero on the diagonal (a voltage source's own row has no diagonal entry at all), so
 * pivoting here is a CORRECTNESS requirement and not merely a stability one. Complex arithmetic changes
 * none of that; it only changes what "largest" means, which is why the pivot search compares squared
 * magnitudes.
 */
export class ComplexSystem implements ComplexStampTarget {
  readonly size: number;
  private a: Float64Array;
  private b: Float64Array;
  private lu: Float64Array;
  private piv: Int32Array;
  private _pivotRatio = 0;

  constructor(size: number) {
    if (!Number.isInteger(size) || size < 0)
      throw new Error(`AC system size must be a whole number, got ${size}`);
    this.size = size;
    this.a = new Float64Array(size * size * 2);
    this.b = new Float64Array(size * 2);
    this.lu = new Float64Array(size * size * 2);
    this.piv = new Int32Array(size);
  }

  /** The last solve's min/max pivot magnitude ratio. Small means the answer is not trustworthy. */
  get lastPivotRatio(): number {
    return this._pivotRatio;
  }

  /** Zero the matrix and the right-hand side, keeping the allocation. */
  reset(): void {
    this.a.fill(0);
    this.b.fill(0);
  }

  /** Zero only the right-hand side. The adjoint noise solve reuses one factorable matrix with a new b. */
  resetB(): void {
    this.b.fill(0);
  }

  addA(row: Index, col: Index, value: number): void {
    this.addAComplex(row, col, value, 0);
  }

  addB(row: Index, value: number): void {
    this.addBComplex(row, value, 0);
  }

  addAComplex(row: Index, col: Index, re: number, im: number): void {
    if (row < 0 || col < 0) return; // ground has no row and no column
    const k = (row * this.size + col) * 2;
    this.a[k]! += re;
    this.a[k + 1]! += im;
  }

  addBComplex(row: Index, re: number, im: number): void {
    if (row < 0) return;
    const k = row * 2;
    this.b[k]! += re;
    this.b[k + 1]! += im;
  }

  /** Read one matrix entry. For tests and diagnostics; the stamp path never reads. */
  peekA(row: number, col: number): Complex {
    const k = (row * this.size + col) * 2;
    return { re: this.a[k]!, im: this.a[k + 1]! };
  }

  peekB(row: number): Complex {
    return { re: this.b[row * 2]!, im: this.b[row * 2 + 1]! };
  }

  /**
   * Solve A·x = b in place. Returns an interleaved (re, im) vector of length 2·size, or `null` when the
   * matrix is SINGULAR — see the header on why that is a statement about the circuit.
   */
  solve(): Float64Array | null {
    return this.factorAndSolve(false);
  }

  /**
   * Solve Aᵀ·x̂ = b — the ADJOINT system, and the whole reason noise analysis costs one solve instead
   * of one per noise source.
   *
   * Transpose, not conjugate transpose. The identity being used is v_out = eᵀA⁻¹b = x̂ᵀb, which is
   * bilinear; conjugating would compute a different (and wrong) functional.
   */
  solveTransposed(): Float64Array | null {
    return this.factorAndSolve(true);
  }

  private factorAndSolve(transposed: boolean): Float64Array | null {
    const n = this.size;
    if (n === 0) return new Float64Array(0);
    const lu = this.lu;
    const a = this.a;
    if (transposed) {
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          const dst = (r * n + c) * 2;
          const src = (c * n + r) * 2;
          lu[dst] = a[src]!;
          lu[dst + 1] = a[src + 1]!;
        }
      }
    } else {
      lu.set(a);
    }
    const piv = this.piv;
    for (let i = 0; i < n; i++) piv[i] = i;

    let maxPivot = 0;
    let minPivot = Infinity;

    for (let k = 0; k < n; k++) {
      // Pivot on squared magnitude: monotone in |z| and free of the square root.
      let p = k;
      let best = 0;
      for (let i = k; i < n; i++) {
        const idx = (i * n + k) * 2;
        const re = lu[idx]!;
        const im = lu[idx + 1]!;
        const m = re * re + im * im;
        if (m > best) {
          best = m;
          p = i;
        }
      }
      if (best === 0) {
        this._pivotRatio = 0;
        return null; // structurally singular: a floating subcircuit, a source loop, or no ground
      }
      if (p !== k) {
        const rowK = k * n * 2;
        const rowP = p * n * 2;
        for (let j = 0; j < n * 2; j++) {
          const t = lu[rowK + j]!;
          lu[rowK + j] = lu[rowP + j]!;
          lu[rowP + j] = t;
        }
        const t = piv[k]!;
        piv[k] = piv[p]!;
        piv[p] = t;
      }
      const pk = (k * n + k) * 2;
      const pre = lu[pk]!;
      const pim = lu[pk + 1]!;
      const pmag = Math.hypot(pre, pim);
      if (pmag > maxPivot) maxPivot = pmag;
      if (pmag < minPivot) minPivot = pmag;
      const den = pre * pre + pim * pim;

      for (let i = k + 1; i < n; i++) {
        const ik = (i * n + k) * 2;
        const are = lu[ik]!;
        const aim = lu[ik + 1]!;
        if (are === 0 && aim === 0) continue;
        // f = a_ik / a_kk
        const fre = (are * pre + aim * pim) / den;
        const fim = (aim * pre - are * pim) / den;
        lu[ik] = fre;
        lu[ik + 1] = fim;
        for (let j = k + 1; j < n; j++) {
          const kj = (k * n + j) * 2;
          const kre = lu[kj]!;
          const kim = lu[kj + 1]!;
          const ij = (i * n + j) * 2;
          lu[ij]! -= fre * kre - fim * kim;
          lu[ij + 1]! -= fre * kim + fim * kre;
        }
      }
    }

    // Not a condition number, and calling it one would overstate it — a cheap lower-bound signal only.
    this._pivotRatio = maxPivot > 0 ? minPivot / maxPivot : 0;

    const x = new Float64Array(n * 2);
    for (let i = 0; i < n; i++) {
      const src = piv[i]! * 2;
      x[i * 2] = this.b[src]!;
      x[i * 2 + 1] = this.b[src + 1]!;
    }
    // Forward substitution through the unit-lower triangle.
    for (let i = 1; i < n; i++) {
      let sre = x[i * 2]!;
      let sim = x[i * 2 + 1]!;
      for (let j = 0; j < i; j++) {
        const ij = (i * n + j) * 2;
        const lre = lu[ij]!;
        const lim = lu[ij + 1]!;
        const xre = x[j * 2]!;
        const xim = x[j * 2 + 1]!;
        sre -= lre * xre - lim * xim;
        sim -= lre * xim + lim * xre;
      }
      x[i * 2] = sre;
      x[i * 2 + 1] = sim;
    }
    // Back substitution through the upper triangle.
    for (let i = n - 1; i >= 0; i--) {
      let sre = x[i * 2]!;
      let sim = x[i * 2 + 1]!;
      for (let j = i + 1; j < n; j++) {
        const ij = (i * n + j) * 2;
        const ure = lu[ij]!;
        const uim = lu[ij + 1]!;
        const xre = x[j * 2]!;
        const xim = x[j * 2 + 1]!;
        sre -= ure * xre - uim * xim;
        sim -= ure * xim + uim * xre;
      }
      const dd = (i * n + i) * 2;
      const dre = lu[dd]!;
      const dim = lu[dd + 1]!;
      const den = dre * dre + dim * dim;
      x[i * 2] = (sre * dre + sim * dim) / den;
      x[i * 2 + 1] = (sim * dre - sre * dim) / den;
    }
    return x;
  }
}

/** Read entry `i` out of an interleaved COMPLEX solution vector. */
export function entry(x: Float64Array, i: Index): Complex {
  if (i === GROUND) return { re: 0, im: 0 }; // ground is the reference; its phasor is exactly zero
  return { re: x[i * 2]!, im: x[i * 2 + 1]! };
}

/**
 * Read entry `i` out of a REAL DC operating-point vector.
 *
 * Separate from {@link entry} because the two vectors share an index space and NOT a layout: a DC
 * solution is what mna.ts's `DenseSystem.solve()` returns — one double per unknown — while an AC
 * solution interleaves (re, im) and is twice as long. Reading one with the other's accessor is silent:
 * every index lands on a real neighbour's value, every device gets a plausible wrong bias, and the
 * result is a filter response that looks fine. It cost this file one debugging round, which is why the
 * length is checked here and again in {@link assembleAc} rather than assumed.
 */
export function operatingPoint(op: Float64Array, i: Index): number {
  if (i === GROUND) return 0;
  const v = op[i];
  if (v === undefined)
    throw new Error(
      `operating point has no entry for unknown ${i} (its length is ${op.length}) — a DC vector has ` +
        `one entry per unknown, not two`,
    );
  return v;
}

// ── AC stamps ───────────────────────────────────────────────────────────────────────────────────────
//
// Every one of these is the SAME KCL contribution as `stampConductance` in mna.ts with a complex
// admittance in place of a real conductance. That is the whole content of AC analysis and it is worth
// seeing written down that plainly: nothing about the matrix structure changes, only the field.

/** A complex admittance `g = gRe + j·gIm` between two nodes. */
export function stampAdmittance(
  t: ComplexStampTarget,
  a: Index,
  b: Index,
  gRe: number,
  gIm: number,
): void {
  t.addAComplex(a, a, gRe, gIm);
  t.addAComplex(b, b, gRe, gIm);
  t.addAComplex(a, b, -gRe, -gIm);
  t.addAComplex(b, a, -gRe, -gIm);
}

/** A resistor. Frequency-independent, so this is literally mna.ts's real conductance stamp. */
export function stampResistorAc(t: ComplexStampTarget, a: Index, b: Index, r: number): void {
  if (!(r > 0)) throw new Error(`resistance must be positive, got ${r}`);
  stampConductance(t, a, b, 1 / r);
}

/** A capacitor: `Y = jωC`. No companion model, no step size, no integration error. */
export function stampCapacitorAc(
  t: ComplexStampTarget,
  a: Index,
  b: Index,
  c: number,
  omega: number,
): void {
  if (!(c > 0)) throw new Error(`capacitance must be positive, got ${c}`);
  stampAdmittance(t, a, b, 0, omega * c);
}

/**
 * An inductor: `Y = 1/(jωL) = −j/(ωL)`.
 *
 * The MINUS is the entire content of this function and it is the sign that is always got wrong. An
 * inductor's admittance is NEGATIVE imaginary and a capacitor's is positive; that opposition is what
 * makes resonance exist. Stamped with the wrong sign the magnitude response of a series RLC still looks
 * like a plausible curve — it simply never resonates, and its phase is the mirror image of the truth.
 * ac.test.ts builds the wrong version on purpose and shows what it costs.
 *
 * ω = 0 THROWS. At DC an ideal inductor is a short, which has no finite admittance and needs the
 * branch-unknown formulation of {@link stampVoltageSource}, not an entry in the conductance matrix.
 * Returning a huge number instead would silently turn a short into a 10 GΩ… wire.
 */
export function stampInductorAc(
  t: ComplexStampTarget,
  a: Index,
  b: Index,
  l: number,
  omega: number,
): void {
  if (!(l > 0)) throw new Error(`inductance must be positive, got ${l}`);
  if (omega === 0)
    throw new Error(
      "an ideal inductor has no admittance at DC (it is a short) — sweep from a positive frequency, " +
        "or model the DC point with a voltage source branch",
    );
  stampAdmittance(t, a, b, 0, -1 / (omega * l));
}

/**
 * The admittance of a CONSTANT-PHASE ELEMENT: `Z(ω) = 1/(Q(jω)^n)`, so `Y(ω) = Q(jω)^n`.
 *
 * Expanded, `Y = Qω^n·(cos(nπ/2) + j·sin(nπ/2))` — a magnitude that scales as ω^n and a phase that does
 * not depend on ω AT ALL. That frequency-independent phase is what the name means, and it is a property
 * no combination of R, L and C can produce for fractional n.
 *
 * It exists because real interfaces behave this way. An electrode against skin, an electrode in an
 * electrolyte, a rough or porous surface: all measure as a CPE with n ≈ 0.7–0.9, and the deviation from
 * n = 1 is the physical fact being modelled rather than a fitting fudge. In the TIME domain this is a
 * fractional derivative with infinite memory and costs a Foster ladder of five to ten RC sections per
 * four decades of bandwidth; here it is one expression, exact.
 *
 * Written as `sin((1−n)π/2)` rather than `cos(nπ/2)` so that the two limits are exact in floating
 * point, not merely close: at n = 1 that factor is `Math.sin(0)`, which is exactly 0, so the element
 * IS `jωQ` — a capacitor of Q farads — bit for bit. At n = 0 it is `Math.sin(π/2)`, exactly 1, so the
 * element IS a conductance of Q siemens. Those two reductions are the check that the fractional power
 * is right, and they need no measured data to state.
 */
export function cpeAdmittance(q: number, n: number, omega: number): Complex {
  if (!(q > 0)) throw new Error(`CPE magnitude Q must be positive, got ${q}`);
  if (!(n >= 0 && n <= 1)) throw new Error(`CPE exponent n must lie in [0, 1], got ${n}`);
  if (!(omega >= 0)) throw new Error(`CPE needs a non-negative frequency, got ω = ${omega}`);
  const mag = q * Math.pow(omega, n);
  return { re: mag * Math.sin((1 - n) * HALF_PI), im: mag * Math.sin(n * HALF_PI) };
}

export function stampCpeAc(
  t: ComplexStampTarget,
  a: Index,
  b: Index,
  q: number,
  n: number,
  omega: number,
): void {
  const y = cpeAdmittance(q, n, omega);
  stampAdmittance(t, a, b, y.re, y.im);
}

/**
 * An independent AC voltage source of `magnitude` volts at `phaseDeg`, `a` positive relative to `b`.
 *
 * The four incidence entries and the constitutive row are exactly mna.ts's real stamp — reused rather
 * than rewritten — and only the right-hand side gains an imaginary part.
 */
export function stampAcVoltageSource(
  t: ComplexStampTarget,
  a: Index,
  b: Index,
  branch: Index,
  magnitude: number,
  phaseDeg = 0,
): void {
  stampVoltageSource(t, a, b, branch, 0);
  const v = polar(magnitude, phaseDeg);
  t.addBComplex(branch, v.re, v.im);
}

/**
 * An independent AC current source pushing `magnitude` amps at `phaseDeg` OUT OF `a` and INTO `b` —
 * mna.ts's `stampCurrentSource` convention, restated in complex form.
 */
export function stampAcCurrentSource(
  t: ComplexStampTarget,
  a: Index,
  b: Index,
  magnitude: number,
  phaseDeg = 0,
): void {
  const i = polar(magnitude, phaseDeg);
  t.addBComplex(a, -i.re, -i.im);
  t.addBComplex(b, i.re, i.im);
}

/**
 * A voltage-controlled current source with a COMPLEX transconductance — the general small-signal
 * two-port element, and what an opamp macromodel, a transistor's gₘ and a feedback network are all
 * built out of. A real gₘ is the common case and goes through mna.ts's `stampVccs` untouched.
 */
export function stampVccsAc(
  t: ComplexStampTarget,
  a: Index,
  b: Index,
  c: Index,
  d: Index,
  gmRe: number,
  gmIm = 0,
): void {
  if (gmIm === 0) {
    stampVccs(t, a, b, c, d, gmRe);
    return;
  }
  t.addAComplex(a, c, gmRe, gmIm);
  t.addAComplex(a, d, -gmRe, -gmIm);
  t.addAComplex(b, c, -gmRe, -gmIm);
  t.addAComplex(b, d, gmRe, gmIm);
}

// ── Physical constants ──────────────────────────────────────────────────────────────────────────────
//
// The 2019 SI redefinition made both of these EXACT by definition rather than measured, so these are
// full-precision values and not a rounding of somebody's experiment.

/** Boltzmann constant, J/K. Exact by SI definition since 2019. */
export const BOLTZMANN = 1.380649e-23;
/** Elementary charge, C. Exact by SI definition since 2019. */
export const ELEMENTARY_CHARGE = 1.602176634e-19;
/**
 * The IEEE/IRE standard noise reference temperature, 290 K (16.85 °C).
 *
 * Not 300 K and not 25 °C. It is the temperature every published noise figure is referred to, chosen
 * because it makes kT₀ = 4.00×10⁻²¹ J — so a 50 Ω source is 0.9 nV/√Hz and −174 dBm/Hz on the nose.
 * A datasheet noise figure compared against a simulation run at 300 K is off by 0.15 dB for no reason.
 */
export const NOISE_REFERENCE_TEMPERATURE = 290;

/** Thermal voltage kT/q in volts. ~25.85 mV at 300 K. */
export function thermalVoltage(temperatureK: number): number {
  if (!(temperatureK > 0))
    throw new Error(`temperature must be positive kelvin, got ${temperatureK}`);
  return (BOLTZMANN * temperatureK) / ELEMENTARY_CHARGE;
}

// ── The AC device contract ──────────────────────────────────────────────────────────────────────────

/** What a device is told about the frequency it is being stamped at. */
export interface AcContext {
  /** Frequency in hertz. */
  freq: number;
  /** Angular frequency, 2πf, in rad/s. Precomputed because every reactive stamp wants it. */
  omega: number;
  /**
   * The DC OPERATING POINT this analysis linearizes about, or `null` when none was supplied.
   *
   * REAL and one entry per unknown — exactly what mna.ts's `DenseSystem.solve()` returns — in the same
   * index space as the AC unknowns but NOT the same layout. Read it with {@link operatingPoint}, never
   * with {@link entry}.
   *
   * A linear device ignores it entirely. A nonlinear device MUST throw when it is null — see the header.
   */
  op: Float64Array | null;
  /** Absolute temperature, kelvin. Sets the thermal voltage and every thermal noise density. */
  temperature: number;
}

/**
 * One element, as seen by AC analysis.
 *
 * Deliberately a SEPARATE interface from mna.ts's `Device` rather than an extension of it. A device's
 * time-domain stamp and its small-signal stamp are different functions of different arguments, and a
 * capacitor is the proof: in the time domain it is a conductance plus a current source whose values
 * depend on the integration formula, and here it is one admittance that depends on neither. Merging
 * them would mean every AC stamp carried a step size it must never use.
 */
export interface AcDevice {
  /** Reference designator — R1, C3, V1. Used in errors and in noise contribution tables. */
  readonly ref: string;
  /** Node indices this device touches. */
  readonly nodes: readonly Index[];
  /** Extra unknowns needed. Default 0. */
  readonly branches?: number;
  /** True when this device is a linearization and therefore requires an operating point. */
  readonly nonlinear?: boolean;
  /** Receive the branch indices the assembler allocated. Called once, before any stamp. */
  bind?(branches: readonly Index[]): void;
  /** Write this device into the system at the given frequency. */
  stampAc(t: ComplexStampTarget, ctx: AcContext): void;
  /** Intrinsic noise generators, if any. See {@link noiseAnalysis}. */
  noiseSources?(ctx: AcContext): NoiseSource[];
}

/**
 * An independent source, which is the only kind of device a small-signal analysis ever needs to switch
 * OFF — for an impedance or a noise measurement, the network is probed with its own drives removed.
 *
 * `zeroed()` returns a copy at zero amplitude rather than mutating, because a device list is shared
 * across analyses and a "temporarily zeroed" source that someone forgets to restore is a silent wrong
 * answer. Zeroing works out to exactly the textbook rule with no special case: a voltage source at zero
 * volts still asserts v_a − v_b = 0, which IS a short, and a current source at zero amps injects
 * nothing, which IS an open.
 */
export interface IndependentAcSource extends AcDevice {
  readonly independent: true;
  zeroed(): AcDevice;
}

export function isIndependentAcSource(d: AcDevice): d is IndependentAcSource {
  return (d as Partial<IndependentAcSource>).independent === true;
}

/** Every independent source replaced by a zero-amplitude copy; everything else passed through. */
export function zeroIndependentSources(devices: readonly AcDevice[]): AcDevice[] {
  return devices.map((d) => (isIndependentAcSource(d) ? d.zeroed() : d));
}

// ── Elements ────────────────────────────────────────────────────────────────────────────────────────

export class AcResistor implements AcDevice {
  readonly nodes: readonly Index[];
  constructor(
    readonly ref: string,
    private readonly a: Index,
    private readonly b: Index,
    private readonly r: number,
  ) {
    if (!(r > 0)) throw new Error(`${ref}: resistance must be positive, got ${r}`);
    this.nodes = [a, b];
  }
  stampAc(t: ComplexStampTarget): void {
    stampResistorAc(t, this.a, this.b, this.r);
  }
  noiseSources(ctx: AcContext): NoiseSource[] {
    return [
      {
        kind: "thermal",
        ref: this.ref,
        a: this.a,
        b: this.b,
        resistance: this.r,
        temperature: ctx.temperature,
      },
    ];
  }
}

export class AcCapacitor implements AcDevice {
  readonly nodes: readonly Index[];
  constructor(
    readonly ref: string,
    private readonly a: Index,
    private readonly b: Index,
    private readonly c: number,
  ) {
    if (!(c > 0)) throw new Error(`${ref}: capacitance must be positive, got ${c}`);
    this.nodes = [a, b];
  }
  stampAc(t: ComplexStampTarget, ctx: AcContext): void {
    stampCapacitorAc(t, this.a, this.b, this.c, ctx.omega);
  }
}

export class AcInductor implements AcDevice {
  readonly nodes: readonly Index[];
  constructor(
    readonly ref: string,
    private readonly a: Index,
    private readonly b: Index,
    private readonly l: number,
  ) {
    if (!(l > 0)) throw new Error(`${ref}: inductance must be positive, got ${l}`);
    this.nodes = [a, b];
  }
  stampAc(t: ComplexStampTarget, ctx: AcContext): void {
    stampInductorAc(t, this.a, this.b, this.l, ctx.omega);
  }
}

/**
 * Two magnetically coupled inductors, small-signal: v₁ = jωL₁i₁ + jωMi₂, v₂ = jωMi₁ + jωL₂i₂.
 *
 * ── WHY THIS CANNOT BE AN ADMITTANCE, AND {@link AcInductor} CAN ────────────────────────────────────
 *
 * A lone inductor stamps 1/(jωL) straight into the node equations and needs no unknown of its own. A
 * coupled PAIR cannot: mutual coupling is a 2×2 inductance matrix, and inverting it to get an
 * admittance pair is only legal while the matrix is invertible — which it stops being exactly as
 * |k| → 1, where the coupling is strongest and therefore where anyone asking about crosstalk is
 * looking. So this carries two BRANCH CURRENTS and stamps the matrix equation directly, the same
 * structure `CoupledInductors` uses in the time domain and for the same reason.
 *
 * |k| = 1 is refused for the reason stated there: det(L) = L₁L₂(1 − k²), so perfect coupling makes the
 * currents dependent and the system singular. That is a different element, not a numerical difficulty
 * to be nudged past with 0.999999.
 *
 * ── THE SIGN OF k IS THE GEOMETRY, NOT A CONVENTION ─────────────────────────────────────────────────
 *
 * A negative coupling coefficient reverses the secondary's polarity, which is what two runs carrying
 * current in OPPOSITE directions physically do. Extraction has to decide it from the segments' own
 * direction vectors; there is no default that is right half the time, and getting it wrong flips the
 * sign of every crosstalk number while leaving every magnitude correct.
 */
export class AcCoupledInductors implements AcDevice {
  readonly nodes: readonly Index[];
  readonly branches = 2;
  readonly mutual: number;
  private k1: Index = GROUND;
  private k2: Index = GROUND;

  constructor(
    readonly ref: string,
    private readonly a1: Index,
    private readonly b1: Index,
    private readonly a2: Index,
    private readonly b2: Index,
    readonly l1: number,
    readonly l2: number,
    readonly coupling: number,
  ) {
    if (!(l1 > 0) || !(l2 > 0))
      throw new Error(`${ref}: both inductances must be positive, got ${l1} and ${l2}`);
    if (!Number.isFinite(coupling) || Math.abs(coupling) >= 1)
      throw new Error(
        `${ref}: coupling coefficient must satisfy |k| < 1, got ${coupling} — a perfectly coupled ` +
          `pair has a singular inductance matrix and is an ideal transformer, not a coupled pair`,
      );
    this.nodes = [a1, b1, a2, b2];
    this.mutual = coupling * Math.sqrt(l1 * l2);
  }

  bind(branches: readonly Index[]): void {
    const [k1, k2] = [branches[0], branches[1]];
    if (k1 === undefined || k2 === undefined)
      throw new Error(`${this.ref}: expected two branch unknowns (one current per winding)`);
    this.k1 = k1;
    this.k2 = k2;
  }

  /** The unknown holding winding 1's current, positive from a1 to b1. */
  primaryCurrentIndex(): Index {
    if (this.k1 === GROUND) throw new Error(`${this.ref}: bind() has not been called`);
    return this.k1;
  }
  /** The unknown holding winding 2's current. */
  secondaryCurrentIndex(): Index {
    if (this.k2 === GROUND) throw new Error(`${this.ref}: bind() has not been called`);
    return this.k2;
  }

  stampAc(t: ComplexStampTarget, ctx: AcContext): void {
    const k1 = this.primaryCurrentIndex();
    const k2 = this.secondaryCurrentIndex();
    // KCL: each winding's current leaves its own two nodes.
    t.addA(this.a1, k1, 1);
    t.addA(this.b1, k1, -1);
    t.addA(this.a2, k2, 1);
    t.addA(this.b2, k2, -1);
    // The two constitutive rows, v_w − Σ jωL_ww' i_w' = 0.
    t.addA(k1, this.a1, 1);
    t.addA(k1, this.b1, -1);
    t.addA(k2, this.a2, 1);
    t.addA(k2, this.b2, -1);
    const w = ctx.omega;
    t.addAComplex(k1, k1, 0, -w * this.l1);
    t.addAComplex(k1, k2, 0, -w * this.mutual);
    t.addAComplex(k2, k1, 0, -w * this.mutual);
    t.addAComplex(k2, k2, 0, -w * this.l2);
  }
}

/** A constant-phase element. See {@link cpeAdmittance} for what it is and why it is here. */
export class AcCpe implements AcDevice {
  readonly nodes: readonly Index[];
  constructor(
    readonly ref: string,
    private readonly a: Index,
    private readonly b: Index,
    private readonly q: number,
    private readonly n: number,
  ) {
    if (!(q > 0)) throw new Error(`${ref}: CPE magnitude Q must be positive, got ${q}`);
    if (!(n >= 0 && n <= 1)) throw new Error(`${ref}: CPE exponent n must lie in [0, 1], got ${n}`);
    this.nodes = [a, b];
  }
  stampAc(t: ComplexStampTarget, ctx: AcContext): void {
    stampCpeAc(t, this.a, this.b, this.q, this.n, ctx.omega);
  }
}

export class AcVoltageSource implements IndependentAcSource {
  readonly independent = true as const;
  readonly nodes: readonly Index[];
  readonly branches = 1;
  private branch: Index = GROUND;
  constructor(
    readonly ref: string,
    private readonly a: Index,
    private readonly b: Index,
    readonly magnitude: number,
    readonly phaseDeg = 0,
  ) {
    this.nodes = [a, b];
  }
  bind(branches: readonly Index[]): void {
    const br = branches[0];
    if (br === undefined) throw new Error(`${this.ref}: expected one branch unknown, got none`);
    this.branch = br;
  }
  /** The unknown holding this source's branch current, positive from a to b. */
  currentIndex(): Index {
    if (this.branch === GROUND) throw new Error(`${this.ref}: bind() has not been called`);
    return this.branch;
  }
  stampAc(t: ComplexStampTarget): void {
    stampAcVoltageSource(t, this.a, this.b, this.branch, this.magnitude, this.phaseDeg);
  }
  zeroed(): AcDevice {
    return new AcVoltageSource(this.ref, this.a, this.b, 0, 0);
  }
}

export class AcCurrentSource implements IndependentAcSource {
  readonly independent = true as const;
  readonly nodes: readonly Index[];
  constructor(
    readonly ref: string,
    private readonly a: Index,
    private readonly b: Index,
    readonly magnitude: number,
    readonly phaseDeg = 0,
  ) {
    this.nodes = [a, b];
  }
  stampAc(t: ComplexStampTarget): void {
    stampAcCurrentSource(t, this.a, this.b, this.magnitude, this.phaseDeg);
  }
  zeroed(): AcDevice {
    return new AcCurrentSource(this.ref, this.a, this.b, 0, 0);
  }
}

/**
 * A device whose branch current another AC device may sense, for the CCVS and CCCS.
 *
 * The AC network's branch layout is NOT the DC one — a capacitor carries an unknown in the time domain
 * and none here, an inductor the same — so a current-controlled source cannot be handed a DC sensor
 * and must be rebuilt against its AC counterpart. {@link AcInductor} deliberately does not implement
 * this: it stamps 1/(jωL) as an admittance and has no branch to sense, which is a refusal the bridge
 * makes by name rather than a hole.
 */
export interface AcCurrentSensor {
  readonly ref: string;
  currentIndex(): Index;
}

/**
 * A voltage-controlled VOLTAGE source (SPICE E): v(a,b) = gain · v(c,d).
 *
 * One extra unknown, the branch current, exactly as in the time domain — the constraint is a ROW, not
 * an admittance, and there is no admittance form of an ideal voltage source at any frequency.
 */
export class AcVcvs implements AcDevice {
  readonly nodes: readonly Index[];
  readonly branches = 1;
  private branch: Index = GROUND;
  constructor(
    readonly ref: string,
    private readonly a: Index,
    private readonly b: Index,
    private readonly c: Index,
    private readonly d: Index,
    readonly gain: number,
  ) {
    if (!Number.isFinite(gain)) throw new Error(`${ref}: gain must be finite, got ${gain}`);
    this.nodes = [a, b, c, d];
  }
  bind(branches: readonly Index[]): void {
    const br = branches[0];
    if (br === undefined) throw new Error(`${this.ref}: expected one branch unknown, got none`);
    this.branch = br;
  }
  currentIndex(): Index {
    if (this.branch === GROUND) throw new Error(`${this.ref}: bind() has not been called`);
    return this.branch;
  }
  stampAc(t: ComplexStampTarget): void {
    const k = this.currentIndex();
    t.addA(this.a, k, 1);
    t.addA(this.b, k, -1);
    t.addA(k, this.a, 1);
    t.addA(k, this.b, -1);
    t.addA(k, this.c, -this.gain);
    t.addA(k, this.d, this.gain);
  }
}

/** A current-controlled VOLTAGE source (SPICE H): v(a,b) = transresistance · i(control). */
export class AcCcvs implements AcDevice {
  readonly nodes: readonly Index[];
  readonly branches = 1;
  private branch: Index = GROUND;
  constructor(
    readonly ref: string,
    private readonly a: Index,
    private readonly b: Index,
    private readonly control: AcCurrentSensor,
    readonly transresistance: number,
  ) {
    if (!Number.isFinite(transresistance))
      throw new Error(`${ref}: transresistance must be finite, got ${transresistance}`);
    this.nodes = [a, b];
  }
  bind(branches: readonly Index[]): void {
    const br = branches[0];
    if (br === undefined) throw new Error(`${this.ref}: expected one branch unknown, got none`);
    this.branch = br;
  }
  currentIndex(): Index {
    if (this.branch === GROUND) throw new Error(`${this.ref}: bind() has not been called`);
    return this.branch;
  }
  stampAc(t: ComplexStampTarget): void {
    const k = this.currentIndex();
    const kc = this.control.currentIndex();
    t.addA(this.a, k, 1);
    t.addA(this.b, k, -1);
    t.addA(k, this.a, 1);
    t.addA(k, this.b, -1);
    t.addA(k, kc, -this.transresistance);
  }
}

/** A current-controlled CURRENT source (SPICE F): i(a→b) = gain · i(control). */
export class AcCccs implements AcDevice {
  readonly nodes: readonly Index[];
  constructor(
    readonly ref: string,
    private readonly a: Index,
    private readonly b: Index,
    private readonly control: AcCurrentSensor,
    readonly gain: number,
  ) {
    if (!Number.isFinite(gain)) throw new Error(`${ref}: gain must be finite, got ${gain}`);
    this.nodes = [a, b];
  }
  stampAc(t: ComplexStampTarget): void {
    const kc = this.control.currentIndex();
    t.addA(this.a, kc, this.gain);
    t.addA(this.b, kc, -this.gain);
  }
}

/** A voltage-controlled current source: `gm` amps into (a,b) per volt across (c,d). */
export class AcVccs implements AcDevice {
  readonly nodes: readonly Index[];
  constructor(
    readonly ref: string,
    private readonly a: Index,
    private readonly b: Index,
    private readonly c: Index,
    private readonly d: Index,
    private readonly gmRe: number,
    private readonly gmIm = 0,
  ) {
    this.nodes = [a, b, c, d];
  }
  stampAc(t: ComplexStampTarget): void {
    stampVccsAc(t, this.a, this.b, this.c, this.d, this.gmRe, this.gmIm);
  }
}

// ── Small-signal linearization of nonlinear devices ─────────────────────────────────────────────────

/** A p-n junction's DC parameters. `is` is the saturation current, `emission` the ideality factor N. */
export interface JunctionParams {
  is: number;
  emission?: number;
  /** Depletion capacitance at the operating point, farads. */
  cj?: number;
  /** Transit time, seconds; contributes a diffusion capacitance of tt·g. */
  tt?: number;
  /** Flicker noise coefficient (SPICE KF), and its current and frequency exponents. */
  kf?: number;
  af?: number;
  ef?: number;
}

/**
 * The small-signal admittance of a p-n junction biased at `vd`.
 *
 * `g = dI/dV = (Id + Is)/(N·V_T)`, which at 1 mA and room temperature is the famous ~26 Ω. The
 * capacitance is the depletion term plus the diffusion term `tt·g`. This is the ONLY thing AC analysis
 * knows about a diode: it is a resistor and a capacitor whose values were chosen by a DC solve that
 * happened elsewhere.
 */
export function junctionSmallSignal(
  vd: number,
  p: JunctionParams,
  temperature: number,
): { current: number; conductance: number; capacitance: number } {
  if (!(p.is > 0)) throw new Error(`junction saturation current must be positive, got ${p.is}`);
  const n = p.emission ?? 1;
  const vt = n * thermalVoltage(temperature);
  const current = p.is * (Math.exp(vd / vt) - 1);
  const conductance = (current + p.is) / vt;
  const capacitance = (p.cj ?? 0) + (p.tt ?? 0) * conductance;
  return { current, conductance, capacitance };
}

/**
 * A diode as its small-signal linearization.
 *
 * `nonlinear` is true, so {@link assembleAc} refuses to stamp it without an operating point. That
 * refusal is the point of the flag: a diode has no impedance, only a slope at a bias, and a "default"
 * bias would be a number invented by this file and attributed to the user's circuit.
 */
export class AcDiode implements AcDevice {
  readonly nodes: readonly Index[];
  readonly nonlinear = true as const;
  constructor(
    readonly ref: string,
    private readonly a: Index,
    private readonly b: Index,
    private readonly params: JunctionParams,
  ) {
    this.nodes = [a, b];
  }
  private operatingVoltage(ctx: AcContext): number {
    const op = ctx.op;
    if (op === null)
      throw new Error(
        `${this.ref}: AC analysis of a nonlinear device needs a DC operating point, and none was ` +
          `supplied. A diode has no impedance — only a slope at a bias — so linearizing about an ` +
          `unstated point would invent the answer.`,
      );
    return operatingPoint(op, this.a) - operatingPoint(op, this.b);
  }
  stampAc(t: ComplexStampTarget, ctx: AcContext): void {
    const ss = junctionSmallSignal(this.operatingVoltage(ctx), this.params, ctx.temperature);
    stampAdmittance(t, this.a, this.b, ss.conductance, ctx.omega * ss.capacitance);
  }
  noiseSources(ctx: AcContext): NoiseSource[] {
    const ss = junctionSmallSignal(this.operatingVoltage(ctx), this.params, ctx.temperature);
    const out: NoiseSource[] = [
      { kind: "shot", ref: this.ref, a: this.a, b: this.b, current: Math.abs(ss.current) },
    ];
    if (this.params.kf !== undefined && this.params.kf > 0)
      out.push({
        kind: "flicker",
        ref: `${this.ref}:1/f`,
        a: this.a,
        b: this.b,
        kf: this.params.kf,
        current: Math.abs(ss.current),
        af: this.params.af,
        ef: this.params.ef,
      });
    return out;
  }
}

// ── Assembly and the sweep ──────────────────────────────────────────────────────────────────────────

/**
 * Assign matrix indices to an AC device list and report the system size.
 *
 * Delegates to mna.ts's {@link allocate} through a shim rather than reimplementing the same ten lines,
 * so a device's branch lands in the SAME row in DC, transient and AC analysis by construction and not
 * by a test that someone remembers to write. That identity is what makes it legitimate to feed a DC
 * operating-point vector straight into {@link AcContext.op} and index it with the same node numbers.
 */
export function allocateAc(devices: readonly AcDevice[], nodeCount: number): number {
  const shim: Device[] = devices.map((d) => ({
    ref: d.ref,
    nodes: d.nodes,
    branches: d.branches,
    bind: (branches: readonly Index[]) => d.bind?.(branches),
    stamp: () => {
      throw new Error(`${d.ref}: the allocation shim is never stamped`);
    },
  }));
  return allocate(shim, nodeCount);
}

/** Stamp every device at one frequency. Throws when a nonlinear device has no operating point. */
export function assembleAc(
  system: ComplexLinearSystem,
  devices: readonly AcDevice[],
  ctx: AcContext,
): void {
  if (ctx.op !== null && ctx.op.length !== system.size)
    throw new Error(
      `operating point has ${ctx.op.length} entries but the system has ${system.size} unknowns — a DC ` +
        `solution is REAL (one double per unknown); an interleaved AC vector is twice as long and ` +
        `would bias every device off a neighbour's value`,
    );
  system.reset();
  for (const d of devices) d.stampAc(system, ctx);
}

/** How a frequency range is walked. */
export type SweepKind = "linear" | "decade" | "octave";

export interface AcSweepSpec {
  kind: SweepKind;
  /** First frequency, Hz. Must be positive for a log sweep (log 0 does not exist). */
  start: number;
  /** Last frequency, Hz. Included exactly. */
  stop: number;
  /**
   * Point count. For `linear` this is the TOTAL number of points; for `decade` and `octave` it is the
   * number of points PER decade or per octave, which is the convention every SPICE `.ac` card uses and
   * the only one under which two sweeps of different spans are comparable.
   */
  points: number;
}

/**
 * The frequencies a spec visits.
 *
 * The endpoint is forced to be exactly `stop` rather than whatever `start·10^(k/points)` rounds to,
 * because a test or a measurement that asks for the response "at 1 kHz" and silently gets 999.9999997 Hz
 * has an error nobody can see and everybody has to allow for.
 */
export function sweepFrequencies(spec: AcSweepSpec): number[] {
  const { kind, start, stop, points } = spec;
  if (!Number.isFinite(start) || !Number.isFinite(stop))
    throw new Error(`sweep bounds must be finite, got ${start}..${stop}`);
  if (!(stop >= start)) throw new Error(`sweep stop (${stop}) must not be below start (${start})`);
  if (!Number.isInteger(points) || points < 1)
    throw new Error(`sweep point count must be a positive whole number, got ${points}`);

  if (kind === "linear") {
    if (points === 1) {
      if (start !== stop)
        throw new Error(`a one-point linear sweep needs start === stop, got ${start}..${stop}`);
      return [start];
    }
    const out: number[] = [];
    for (let i = 0; i < points; i++) out.push(start + ((stop - start) * i) / (points - 1));
    out[points - 1] = stop;
    return out;
  }

  if (!(start > 0))
    throw new Error(`a ${kind} sweep needs a positive start frequency, got ${start}`);
  const base = kind === "decade" ? 10 : 2;
  const spans = Math.log(stop / start) / Math.log(base);
  const total = Math.max(1, Math.round(spans * points));
  const out: number[] = [];
  for (let i = 0; i <= total; i++) out.push(start * Math.pow(base, i / points));
  out[total] = stop;
  return out;
}

/**
 * What an AC analysis needs from a linear system, which is the dense {@link ComplexSystem} and the
 * sparse `ComplexSparseSystem` and nothing else. Declaring it means neither of them is named in the
 * analysis code, so {@link makeComplexSystem} is the ONLY place the two are distinguished.
 */
export interface ComplexLinearSystem extends ComplexStampTarget {
  readonly size: number;
  readonly lastPivotRatio: number;
  reset(): void;
  resetB(): void;
  solve(): Float64Array | null;
  solveTransposed(): Float64Array | null;
}

/**
 * The size past which an AC analysis is better off sparse.
 *
 * It is the DC threshold, and deliberately the same number, because it is the same matrix: an AC MNA
 * matrix is the DC one with jωC on the diagonal and jωL in the inductor branches — same pattern, same
 * emptiness, same diagonal dominance. A separate number here would be a second claim about one
 * structure.
 *
 * A SWEEP is where the compiled tape pays best. Every frequency restamps the SAME pattern with new
 * values, which is exactly the situation the symbolic phase was separated for: one analysis, one
 * replay per point, and a replay is 12–55× cheaper than the analysis it replaces. Measured on an RC
 * ladder, ten points per decade over five decades (Node 22, this box):
 *
 *     202 unknowns   dense   27 ms   sparse   9.0 ms    3.0×
 *     802 unknowns   dense  171 ms   sparse  13.3 ms   12.9×
 *    2002 unknowns   dense 1142 ms   sparse  24.0 ms   47.5×
 *
 * The sparse column is nearly flat because only the first point analyses; the rest replay. That is
 * the difference between a board-sized AC sweep being interactive and being a coffee break.
 */
export const AC_SPARSE_THRESHOLD = 200;

/** Build the complex system an AC analysis will use. Exported so a test can force either one. */
export function makeComplexSystem(size: number, prefer?: "dense" | "sparse"): ComplexLinearSystem {
  const useSparse = prefer === undefined ? size > AC_SPARSE_THRESHOLD : prefer === "sparse";
  return useSparse ? new ComplexSparseSystem(size) : new ComplexSystem(size);
}

export interface AcOptions {
  /** The DC operating point to linearize about. Required if any device is nonlinear. */
  op?: Float64Array | null;
  /** Absolute temperature, kelvin. Defaults to {@link NOISE_REFERENCE_TEMPERATURE}. */
  temperature?: number;
  /** Force a solver rather than choosing by size. Both are exact; see {@link AC_SPARSE_THRESHOLD}. */
  solver?: "dense" | "sparse";
}

/** One solved frequency. `x` is interleaved (re, im) of length 2·size. */
export interface AcSolution {
  readonly size: number;
  readonly freq: number;
  readonly omega: number;
  readonly x: Float64Array;
}

export interface AcSweepResult {
  readonly size: number;
  readonly frequencies: readonly number[];
  /** One interleaved solution vector per frequency, in the same order. */
  readonly solutions: readonly Float64Array[];
}

function contextFor(freq: number, opts: AcOptions): AcContext {
  return {
    freq,
    omega: 2 * Math.PI * freq,
    op: opts.op ?? null,
    temperature: opts.temperature ?? NOISE_REFERENCE_TEMPERATURE,
  };
}

/** Solve one frequency. Allocates its own system; {@link acSweep} reuses one across the sweep. */
export function solveAcAt(
  devices: readonly AcDevice[],
  nodeCount: number,
  freq: number,
  opts: AcOptions = {},
): AcSolution {
  const size = allocateAc(devices, nodeCount);
  const system = makeComplexSystem(size, opts.solver);
  const ctx = contextFor(freq, opts);
  assembleAc(system, devices, ctx);
  const x = system.solve();
  if (x === null) throw singularAt(freq);
  return { size, freq, omega: ctx.omega, x };
}

function singularAt(freq: number): Error {
  return new Error(
    `AC matrix is singular at ${freq} Hz — the circuit has no unique answer there (a floating node, ` +
      `a loop of ideal voltage sources, or a lossless resonance). No solution is being invented.`,
  );
}

/** Sweep a frequency range. One LU factorization per point; nothing is stepped or integrated. */
export function acSweep(
  devices: readonly AcDevice[],
  nodeCount: number,
  spec: AcSweepSpec,
  opts: AcOptions = {},
): AcSweepResult {
  const size = allocateAc(devices, nodeCount);
  const system = makeComplexSystem(size, opts.solver);
  const frequencies = sweepFrequencies(spec);
  const solutions: Float64Array[] = [];
  for (const f of frequencies) {
    assembleAc(system, devices, contextFor(f, opts));
    const x = system.solve();
    if (x === null) throw singularAt(f);
    solutions.push(x);
  }
  return { size, frequencies, solutions };
}

// ── Reading a sweep ─────────────────────────────────────────────────────────────────────────────────

/** A pair of nodes a voltage is measured across, or a current is driven into. */
export interface Port {
  readonly p: Index;
  readonly n: Index;
}

/** A single node measured against ground, or an explicit differential pair. */
export type Probe = Index | Port;

function asPort(probe: Probe): Port {
  return typeof probe === "number" ? { p: probe, n: GROUND } : probe;
}

/** The phasor across a probe in one solution. */
export function probeVoltage(x: Float64Array, probe: Probe): Complex {
  const port = asPort(probe);
  return complexSub(entry(x, port.p), entry(x, port.n));
}

/** One point of a frequency response. */
export interface FrequencyPoint {
  readonly freq: number;
  readonly omega: number;
  readonly value: Complex;
  readonly magnitudeDb: number;
  readonly phaseDeg: number;
}

/** The response at a single probe across the whole sweep — what a scope on one node would read. */
export function response(res: AcSweepResult, probe: Probe): FrequencyPoint[] {
  return res.frequencies.map((freq, i) => {
    const value = probeVoltage(res.solutions[i]!, probe);
    return {
      freq,
      omega: 2 * Math.PI * freq,
      value,
      magnitudeDb: magnitudeDb(value),
      phaseDeg: phaseDegrees(value),
    };
  });
}

/**
 * The transfer function H(jω) = V_out/V_in, point by point.
 *
 * The input is a PROBE and not the source's nominal amplitude, deliberately: measuring the input where
 * it is actually applied includes the source's loading by the network, so a divider driven through a
 * finite source impedance reports the gain it really has. A source amplitude would report the gain it
 * would have had into an open circuit.
 *
 * Throws if the input phasor is exactly zero at any frequency — that is a division by zero and the
 * honest report is that the input node is not driven there, not a NaN wearing a decibel sign.
 */
export function transferFunction(
  res: AcSweepResult,
  output: Probe,
  input: Probe,
): FrequencyPoint[] {
  return res.frequencies.map((freq, i) => {
    const x = res.solutions[i]!;
    const den = probeVoltage(x, input);
    if (den.re === 0 && den.im === 0)
      throw new Error(
        `transfer function undefined at ${freq} Hz: the input probe carries exactly zero volts there`,
      );
    const value = complexDiv(probeVoltage(x, output), den);
    return {
      freq,
      omega: 2 * Math.PI * freq,
      value,
      magnitudeDb: magnitudeDb(value),
      phaseDeg: phaseDegrees(value),
    };
  });
}

/**
 * Phase with the 2π jumps removed, in degrees.
 *
 * `atan2` returns a principal value on (−180, 180], so a response that rotates through half a turn —
 * every second-order filter does — reads as a 360° cliff. That cliff is an artifact of the branch cut
 * and not of the circuit, and it must be removed before the phase is DIFFERENTIATED or the group delay
 * gains an impulse where nothing happened.
 */
export function unwrapPhaseDeg(points: readonly FrequencyPoint[]): number[] {
  const out: number[] = [];
  let offset = 0;
  let prev = 0;
  for (let i = 0; i < points.length; i++) {
    const raw = points[i]!.phaseDeg;
    if (i > 0) {
      const d = raw - prev;
      if (d > 180) offset -= 360;
      else if (d < -180) offset += 360;
    }
    prev = raw;
    out.push(raw + offset);
  }
  return out;
}

/**
 * Group delay, −dφ/dω, in seconds.
 *
 * It is the time a narrowband packet centred at ω takes to get through, which is why it is the number
 * an audio or a data channel is judged on rather than the phase itself: a constant phase shift is
 * inaudible and a constant GROUP DELAY is merely a delay, while a group delay that VARIES with
 * frequency smears an edge.
 *
 * The derivative is a three-point fit over the actual, generally NON-UNIFORM sweep grid — a log sweep
 * has no constant Δω, and using the uniform central-difference formula on it is a real error that grows
 * with the decade. Endpoints use the one-sided form of the same fit. Needs at least three points, and
 * says so rather than returning a shorter array.
 */
export function groupDelay(points: readonly FrequencyPoint[]): number[] {
  const n = points.length;
  if (n < 3) throw new Error(`group delay needs at least three swept frequencies, got ${n}`);
  const phi = unwrapPhaseDeg(points).map((d) => d * DEG_TO_RAD);
  const w = points.map((p) => p.omega);
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const i0 = i === 0 ? 0 : i === n - 1 ? n - 3 : i - 1;
    const x0 = w[i0]!;
    const x1 = w[i0 + 1]!;
    const x2 = w[i0 + 2]!;
    const y0 = phi[i0]!;
    const y1 = phi[i0 + 1]!;
    const y2 = phi[i0 + 2]!;
    const h0 = x1 - x0;
    const h1 = x2 - x1;
    if (!(h0 > 0) || !(h1 > 0))
      throw new Error("group delay needs strictly increasing, distinct frequencies");
    const s = h0 + h1;
    let d: number;
    if (i === 0) d = (-(2 * h0 + h1) / (h0 * s)) * y0 + (s / (h0 * h1)) * y1 - (h0 / (h1 * s)) * y2;
    else if (i === n - 1)
      d = (h1 / (h0 * s)) * y0 - (s / (h0 * h1)) * y1 + ((h0 + 2 * h1) / (h1 * s)) * y2;
    else d = (-h1 / (h0 * s)) * y0 + ((h1 - h0) / (h0 * h1)) * y1 + (h0 / (h1 * s)) * y2;
    out[i] = -d;
  }
  return out;
}

// ── Impedance looking into a port ───────────────────────────────────────────────────────────────────

export interface ImpedanceSweep {
  readonly frequencies: readonly number[];
  readonly z: readonly Complex[];
}

/**
 * The impedance seen looking into a port: drive it with one amp and read the volts.
 *
 * INPUT and OUTPUT impedance are the same measurement at different terminals, which is why there is one
 * function and not two — the discriminator would be a label with no code behind it. What makes it an
 * input impedance is that the port is the input, and nothing else.
 *
 * The network must be the SMALL-SIGNAL one, with every independent source switched off, or the reading
 * is the port's impedance plus whatever the circuit's own drive happens to add. Pass the device list
 * through {@link zeroIndependentSources} to do that; a voltage source at zero volts is a short and a
 * current source at zero amps is an open, exactly as the textbook rule says, with no special case in
 * the stamp.
 */
export function portImpedance(
  devices: readonly AcDevice[],
  nodeCount: number,
  spec: AcSweepSpec,
  probe: Probe,
  opts: AcOptions = {},
): ImpedanceSweep {
  const port = asPort(probe);
  if (port.p === GROUND && port.n === GROUND)
    throw new Error("a port must have at least one non-ground terminal");
  // A one-amp probe. It carries no branch unknown, so appending it leaves every other device's row and
  // column index untouched — the sweep is of the same matrix with one extra right-hand side entry.
  const probed = [...devices, new AcCurrentSource("__zprobe", port.n, port.p, 1, 0)];
  const res = acSweep(probed, nodeCount, spec, opts);
  return {
    frequencies: res.frequencies,
    z: res.solutions.map((x) => probeVoltage(x, port)),
  };
}

// ── Noise analysis ──────────────────────────────────────────────────────────────────────────────────
//
// Every source below is a CURRENT source in parallel with the element that makes it, given as a one-
// sided power spectral density in A²/Hz. Current rather than voltage because a parallel current source
// composes with the admittance stamp already in the matrix, and one-sided because that is what an
// instrument reads and what a datasheet quotes.

export type NoiseSource =
  | {
      /** Johnson–Nyquist noise of a resistance: S_i = 4kT/R, flat with frequency. */
      readonly kind: "thermal";
      readonly ref: string;
      readonly a: Index;
      readonly b: Index;
      readonly resistance: number;
      readonly temperature?: number;
    }
  | {
      /** Shot noise of a junction carrying a DC current: S_i = 2qI, flat with frequency. */
      readonly kind: "shot";
      readonly ref: string;
      readonly a: Index;
      readonly b: Index;
      readonly current: number;
    }
  | {
      /** Flicker (1/f) noise: S_i = KF·I^AF / f^EF. Defaults AF = 1, EF = 1. */
      readonly kind: "flicker";
      readonly ref: string;
      readonly a: Index;
      readonly b: Index;
      readonly kf: number;
      readonly current: number;
      readonly af?: number;
      readonly ef?: number;
    };

/**
 * The one-sided current noise density of a source at one frequency, A²/Hz.
 *
 * Thermal noise carries no fitted constant at all — 4kT/R follows from equipartition and Nyquist's 1928
 * derivation, and a simulator that got it wrong would disagree with a resistor in a jar. Shot noise is
 * 2qI for the same kind of reason: it is the granularity of charge crossing a barrier, so it exists
 * only where there IS a barrier (a junction), and a plain resistor carrying a current has NO shot noise.
 * Flicker is the odd one out and is honestly empirical: KF, AF and EF are fitted per process, so the
 * formula here is a shape, not a law.
 */
export function noisePsd(src: NoiseSource, freq: number, defaultTemperature: number): number {
  switch (src.kind) {
    case "thermal": {
      if (!(src.resistance > 0))
        throw new Error(
          `${src.ref}: thermal noise needs a positive resistance, got ${src.resistance}`,
        );
      const t = src.temperature ?? defaultTemperature;
      if (!(t >= 0)) throw new Error(`${src.ref}: temperature must be non-negative, got ${t}`);
      return (4 * BOLTZMANN * t) / src.resistance;
    }
    case "shot":
      return 2 * ELEMENTARY_CHARGE * Math.abs(src.current);
    case "flicker": {
      if (!(freq > 0))
        throw new Error(
          `${src.ref}: 1/f noise diverges at DC and has no value at 0 Hz — sweep from a positive ` +
            `frequency, and note that its integral to DC does not converge for EF ≥ 1`,
        );
      const af = src.af ?? 1;
      const ef = src.ef ?? 1;
      return (src.kf * Math.pow(Math.abs(src.current), af)) / Math.pow(freq, ef);
    }
  }
}

/** Gather the intrinsic noise of every device that declares any. */
export function collectNoiseSources(devices: readonly AcDevice[], ctx: AcContext): NoiseSource[] {
  const out: NoiseSource[] = [];
  for (const d of devices) {
    const s = d.noiseSources?.(ctx);
    if (s) out.push(...s);
  }
  return out;
}

export interface NoiseResult {
  readonly frequencies: readonly number[];
  /** Output noise power spectral density, V²/Hz, one per frequency. */
  readonly outputPsd: readonly number[];
  /** √PSD — the V/√Hz an instrument displays. */
  readonly outputDensity: readonly number[];
  /** Per-source output PSD, keyed by the source's ref. The sum of these is `outputPsd`. */
  readonly contributions: ReadonlyMap<string, readonly number[]>;
  /** Total noise integrated over the swept band, volts RMS. */
  readonly totalRms: number;
}

export interface NoiseSpec extends AcOptions {
  devices: readonly AcDevice[];
  nodeCount: number;
  sweep: AcSweepSpec;
  /** Where the noise is measured. */
  output: Probe;
  /** Extra sources beyond what the devices declare — an opamp's input-referred noise, say. */
  extraSources?: readonly NoiseSource[];
}

/**
 * Output noise spectral density and total integrated noise, by the ADJOINT method.
 *
 * ── WHY ADJOINT AND NOT ONE SOLVE PER SOURCE ────────────────────────────────────────────────────────
 *
 * The naive method drives each noise source in turn and reads the output: N sources, N factorizations,
 * per frequency. The adjoint identity does it in one. For A·x = b and an output functional v = eᵀx,
 *
 *     v = eᵀA⁻¹b = x̂ᵀb   where   Aᵀx̂ = e
 *
 * so ONE transposed solve yields x̂, and the transimpedance from a current source between nodes (a, b)
 * to the output is just `x̂_b − x̂_a` — read off, not re-solved. A circuit with fifty resistors costs
 * one factorization per frequency instead of fifty.
 *
 * ── WHAT IS BEING ASSUMED ───────────────────────────────────────────────────────────────────────────
 *
 * Sources are taken as UNCORRELATED, so their contributions add as POWERS: `Σ|H_i|²S_i`, never as
 * amplitudes. That is right for thermal and shot noise from distinct elements and it is the assumption
 * that fails for correlated pairs — a transistor's gate and drain noise at high frequency, or two
 * sources sharing one physical mechanism. Such a pair needs a correlation matrix and is not modelled
 * here.
 *
 * Independent sources in the network are IRRELEVANT and need not be zeroed: they only ever write to the
 * right-hand side, which the adjoint solve discards entirely. Zeroing them would be harmless and also
 * pointless, and saying so is cheaper than a rule nobody can check.
 *
 * The integrated total is a trapezoid over the swept grid, so it reports the noise IN THE SWEPT BAND
 * and nothing outside it. A band that stops an octave above the corner is missing real noise, and 1/f
 * noise integrated down towards DC does not converge at all — which is a fact about 1/f noise and not
 * about this integrator.
 */
export function noiseAnalysis(spec: NoiseSpec): NoiseResult {
  const { devices, nodeCount, sweep, output } = spec;
  const port = asPort(output);
  if (port.p === GROUND && port.n === GROUND)
    throw new Error("a noise output probe must have at least one non-ground terminal");
  const temperature = spec.temperature ?? NOISE_REFERENCE_TEMPERATURE;
  const size = allocateAc(devices, nodeCount);
  const system = makeComplexSystem(size, spec.solver);
  const frequencies = sweepFrequencies(sweep);

  const outputPsd: number[] = [];
  const contributions = new Map<string, number[]>();

  for (let fi = 0; fi < frequencies.length; fi++) {
    const f = frequencies[fi]!;
    const ctx = contextFor(f, { op: spec.op ?? null, temperature });
    assembleAc(system, devices, ctx);
    // Replace the circuit's own drive with the adjoint excitation: a unit probe at the output.
    system.resetB();
    system.addBComplex(port.p, 1, 0);
    system.addBComplex(port.n, -1, 0);
    const adj = system.solveTransposed();
    if (adj === null) throw singularAt(f);

    const sources = [...collectNoiseSources(devices, ctx), ...(spec.extraSources ?? [])];
    let total = 0;
    for (const src of sources) {
      const h = complexSub(entry(adj, src.b), entry(adj, src.a));
      const gain2 = h.re * h.re + h.im * h.im;
      const contribution = gain2 * noisePsd(src, f, temperature);
      total += contribution;
      let row = contributions.get(src.ref);
      if (row === undefined) {
        // A source that first appears part-way through a sweep contributed nothing before it did; pad
        // rather than return ragged rows that no longer line up with `frequencies`.
        row = new Array<number>(fi).fill(0);
        contributions.set(src.ref, row);
      }
      row.push(contribution);
    }
    for (const row of contributions.values()) while (row.length <= fi) row.push(0);
    outputPsd.push(total);
  }

  // Trapezoid in linear frequency. On a log grid that is exact for a piecewise-linear reading of the
  // density and converges as the grid tightens; it is NOT a closed form, and a coarse sweep across a
  // sharp resonance will under-report by exactly as much as it under-samples.
  let power = 0;
  for (let i = 1; i < frequencies.length; i++) {
    const f0 = frequencies[i - 1]!;
    const f1 = frequencies[i]!;
    power += 0.5 * (outputPsd[i - 1]! + outputPsd[i]!) * (f1 - f0);
  }

  return {
    frequencies,
    outputPsd,
    outputDensity: outputPsd.map(Math.sqrt),
    contributions,
    totalRms: Math.sqrt(power),
  };
}
