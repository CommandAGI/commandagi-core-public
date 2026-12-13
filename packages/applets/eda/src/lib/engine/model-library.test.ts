// MODEL LIBRARY — the data checked against physics and against published behaviour, never against
// itself.
//
// The bar (CLAUDE.md, "no toy validation"): a test written from current output locks the bug in. This
// file is DATA, so the failure mode is specific and worth naming — a test that asserted
// `literals(DIODES[0]).is === 2.52e-9` would pass forever and prove nothing, because it restates the
// number it is checking. Every assertion below therefore SIMULATES the part with the shipped
// devices.ts models and compares the result to a number this library did not choose:
//
//   1. A DATASHEET LIMIT. Forward voltage at the stated test current, hFE band at the stated IC and
//      VCE, RDS(on) maximum at the stated VGS and ID, VGS(th) band at 250 µA. Each anchor carries the
//      document it came from, in the library, and the test reads it from there.
//   2. A CLOSED-FORM CIRCUIT SOLUTION. The unity-gain buffer's gain error with finite Aol and finite
//      CMRR is (A + A/2c)/(1 + A − A/2c); the −3 dB point of a single-pole amplifier at its noise gain
//      is GBW/noise gain. Algebra on paper, then measured.
//   3. A PUBLISHED PHYSICAL GAP that no single-entry library can fake — the Schottky-to-silicon
//      forward difference, and the red-to-blue LED difference. These are the strongest anchors here
//      because they are LARGE, published, and unreachable by copying one entry into every slot.
//
// FIVE MUST-FAIL CONTROLS at the bottom, each aimed at a plausible-but-wrong library that passes
// everything above it:
//
//   C1  One diode model copied into every entry — caught by the Schottky/silicon gap.
//   C2  One LED model copied into every colour — caught by the blue/red gap.
//   C3  A lookup that falls back to a default on a miss — caught by asserting undefined, including for
//       `1N4149` and `1N4000`, which are one character from real entries, and `BAT54S`, which is a
//       DIFFERENT (dual-die) part.
//   C4  A MOSFET library that does not distinguish logic-level from standard-gate — caught by driving
//       both at 4.5 V and asserting one conducts and the other does not.
//   C5  A library whose entries are distinct objects holding identical numbers — caught by asserting
//       the forward-voltage spread across the catalog.
//   C6  An opamp test that drives the amplifier at the library's OWN claimed GBW and therefore
//       passes for any value — caught by `PUBLISHED_OPAMPS`, which states the datasheet numbers
//       independently and is what the measurements are driven from.
//
// Every control below was VERIFIED TO FAIL by sabotaging a scratch copy of the library; a must-fail
// control that has not been shown to fail is a hope. The sabotages and what each one broke are
// recorded in the comment above `control:` on each test.
//
// DETERMINISTIC: no Math.random, no timing, no tolerances tuned to a run. Where a solve needs tighter
// convergence than the analysis.ts default it says so and says why.

import assert from "node:assert/strict";
import test from "node:test";
import { GROUND, type Device } from "./mna";
import {
  BipolarTransistor,
  CurrentSource,
  Diode,
  Mosfet,
  OpampMacromodel,
  Resistor,
  VoltageSource,
} from "./devices";
import { operatingPoint, transient, type Circuit } from "./analysis";
import {
  ALL_PARTS,
  BJTS,
  DIODES,
  MOSFETS,
  OPAMPS,
  knownPartKeys,
  lookupBjt,
  lookupDiode,
  lookupMosfet,
  lookupOpamp,
  lookupPart,
  normalizePartKey,
  opampParamsAt,
  provenanceFor,
  weakParameters,
  type BjtPart,
  type DiodePart,
  type MosfetPart,
  type OpampPart,
} from "./model-library";

import { literals } from "@commandagi/document/graph";
// ── Measurement harness ─────────────────────────────────────────────────────────────────────────────
//
// Each of these builds the circuit a datasheet describes and reads the number the datasheet quotes.
// They are written here rather than imported so a broken harness is visible as a broken test rather
// than as a library defect.

/**
 * A diode's forward drop at an EXACT test current.
 *
 * Driven from a current source rather than a supply and a resistor, because a datasheet's VF is quoted
 * at a stated IF and a resistor would land at whatever current the (unknown) drop happens to allow.
 * The current source makes the test current an input instead of an outcome.
 */
function forwardVoltage(part: DiodePart, current: number): number {
  const devices: Device[] = [
    new CurrentSource("I1", GROUND, 0, current),
    new Diode("D1", 0, GROUND, part.params),
  ];
  const circuit: Circuit = { devices, nodeCount: 1, nodeNames: ["anode"] };
  return operatingPoint(circuit).x[0]!;
}

/**
 * A zener's breakdown voltage at its test current, in the textbook circuit: a supply and a series
 * resistor sized for Izt.
 *
 * NOT a current source, and the reason is a real limitation of the shipped kernel rather than a
 * preference. Driving a reverse-biased junction from a current source leaves the node with no DC path
 * except GMIN on the first iterate, which puts it at ~10^5 V before Berkeley's limiter can pull it
 * back, and the breakdown-branch Newton then converges slowly enough that `analysis.ts` reports
 * convergence while still ~0.2 V high on a 47 V part. The supply-and-resistor form bounds the node at
 * the supply and converges in 3-11 iterations. Measured residuals with the default tolerances: 0.1 mV
 * at 3.3 V rising to 0.21 V at 47 V — inside the ±5% bin the test asserts, and NUMERICAL rather than
 * physical. Tightening reltol below 1e-4 makes this path FAIL to converge outright, which is the
 * honest summary of where this kernel is weakest.
 */
function zenerVoltage(part: DiodePart, izt: number, vzNominal: number): { v: number; i: number } {
  const supply = 2 * vzNominal + 5;
  const r = (supply - vzNominal) / izt;
  const devices: Device[] = [
    new VoltageSource("V1", 1, GROUND, supply),
    new Resistor("R1", 1, 0, r),
    new Diode("D1", GROUND, 0, part.params),
  ];
  const v = operatingPoint({ devices, nodeCount: 2 }).x[0]!;
  return { v, i: (supply - v) / r };
}

/** Collector current with the emitter grounded, the base current forced and Vce forced. */
function collectorCurrent(part: BjtPart, ib: number, vce: number): number {
  const sign = part.type === "npn" ? 1 : -1;
  const vsrc = new VoltageSource("VCE", 0, GROUND, sign * vce);
  const devices: Device[] = [
    vsrc,
    part.type === "npn"
      ? new CurrentSource("IB", GROUND, 1, ib)
      : new CurrentSource("IB", 1, GROUND, ib),
    new BipolarTransistor("Q1", part.type, 0, 1, GROUND, part.params),
  ];
  const op = operatingPoint({ devices, nodeCount: 2, nodeNames: ["c", "b"] });
  // The source's branch unknown is the current flowing INTO its `a` terminal from the circuit, so the
  // current it DELIVERS is the negation; `sign` puts a PNP's magnitude back on the positive side.
  return -op.x[vsrc.currentIndex()]! * sign;
}

/**
 * hFE at the datasheet's stated collector current.
 *
 * The datasheet fixes IC, not IB, so the base drive is found by bisection on log(IB) — beta varies
 * with IC through IKF and ISE, and quoting a gain at the wrong current is quoting a different number.
 * 80 halvings of a 400:1 bracket is far past double precision, so the result is deterministic.
 */
function hfeAt(part: BjtPart, ic: number, vce: number): { beta: number; ic: number; ib: number } {
  let lo = ic / 2000;
  let hi = ic / 5;
  assert.ok(
    collectorCurrent(part, lo, vce) < ic && collectorCurrent(part, hi, vce) > ic,
    `${part.part}: IB bracket [${lo}, ${hi}] A does not straddle IC = ${ic} A`,
  );
  for (let i = 0; i < 80; i++) {
    const mid = Math.sqrt(lo * hi);
    if (collectorCurrent(part, mid, vce) < ic) lo = mid;
    else hi = mid;
  }
  const ib = Math.sqrt(lo * hi);
  const got = collectorCurrent(part, ib, vce);
  return { beta: got / ib, ic: got, ib };
}

/** Base-emitter voltage at a stated collector current, measured at the package pins (RB and RE included). */
function vbeAt(part: BjtPart, ic: number, vce: number): number {
  const { ib } = hfeAt(part, ic, vce);
  const sign = part.type === "npn" ? 1 : -1;
  const devices: Device[] = [
    new VoltageSource("VCE", 0, GROUND, sign * vce),
    part.type === "npn"
      ? new CurrentSource("IB", GROUND, 1, ib)
      : new CurrentSource("IB", 1, GROUND, ib),
    new BipolarTransistor("Q1", part.type, 0, 1, GROUND, part.params),
  ];
  return Math.abs(operatingPoint({ devices, nodeCount: 2 }).x[1]!);
}

/**
 * RDS(on) measured the way a datasheet measures it: force the rated drain current at the stated gate
 * drive and read Vds. R = Vds/Id, including whatever RD contributes.
 */
function rdsOn(part: MosfetPart, vgs: number, id: number): number {
  const sign = part.type === "nmos" ? 1 : -1;
  const devices: Device[] = [
    new VoltageSource("VG", 1, GROUND, sign * vgs),
    part.type === "nmos"
      ? new CurrentSource("ID", GROUND, 0, id)
      : new CurrentSource("ID", 0, GROUND, id),
    new Mosfet("M1", part.type, 0, 1, GROUND, GROUND, part.params),
  ];
  const op = operatingPoint({ devices, nodeCount: 2, nodeNames: ["d", "g"] });
  return Math.abs(op.x[0]!) / id;
}

/**
 * VGS(th) in the datasheet's own configuration: gate tied to drain, the stated measuring current
 * forced, read the gate voltage.
 *
 * Level-1 has no subthreshold conduction, so the measured threshold sits a hair ABOVE VTO — the
 * overdrive needed to reach 250 µA, which is sqrt(2·Id/beta). For an IRF540N that is 8 mV.
 */
function measuredThreshold(part: MosfetPart, idTest: number): number {
  const devices: Device[] = [
    part.type === "nmos"
      ? new CurrentSource("ID", GROUND, 0, idTest)
      : new CurrentSource("ID", 0, GROUND, idTest),
    new Mosfet("M1", part.type, 0, 0, GROUND, GROUND, part.params),
  ];
  return Math.abs(operatingPoint({ devices, nodeCount: 1, nodeNames: ["dg"] }).x[0]!);
}

/** Drain-source voltage with a fixed supply, a fixed load resistor and a fixed gate drive. */
function vdsWithLoad(part: MosfetPart, vgs: number, supply: number, load: number): number {
  const sign = part.type === "nmos" ? 1 : -1;
  const devices: Device[] = [
    new VoltageSource("VDD", 2, GROUND, sign * supply),
    new Resistor("RL", 2, 0, load),
    new VoltageSource("VG", 1, GROUND, sign * vgs),
    new Mosfet("M1", part.type, 0, 1, GROUND, GROUND, part.params),
  ];
  return Math.abs(operatingPoint({ devices, nodeCount: 3, nodeNames: ["d", "g", "vdd"] }).x[0]!);
}

/**
 * Closed-loop gain magnitude of a feedback amplifier at one frequency, measured from a transient run.
 *
 * A transient measurement rather than an `ac.ts` sweep for a structural reason: `ac.ts` carries its own
 * device set (`AcDevice`) and there is NO AC opamp in it. Reconstructing the macromodel's internals out
 * of `AcVccs`/`AcResistor`/`AcCapacitor` would test that reconstruction rather than the shipped part,
 * so this drives the real `OpampMacromodel` with a real sine and measures the real output.
 *
 * `rFeedback === null` means a unity-gain buffer. Otherwise the non-inverting configuration with the
 * given feedback and ground legs, whose noise gain is 1 + rFeedback/rGround.
 *
 * The amplitude is 10 mV so the output never approaches a rail and the rail clip stays exactly linear
 * (`OpampMacromodel.clip` has unit slope inside the knee, by design). The step is fixed at a 200th of
 * a period and never adapts: with no discrete reactive element in the circuit, no device returns a
 * local-error opinion, so the controller sits at `maxStep` for the whole run and the sampling is
 * uniform. Twelve periods run, the last four measured, so the single-pole settling (time constant
 * 1/(2π·f_c) ≈ 0.16 of a period at the corner) is finished long before the window opens.
 */
function closedLoopMagnitude(
  part: OpampPart,
  freq: number,
  rFeedback: number | null,
  rGround: number,
): number {
  const amplitude = 0.01;
  const params = opampParamsAt(part, 15, -15);
  const devices: Device[] = [
    new VoltageSource("VIN", 0, GROUND, 0, { kind: "sin", vo: 0, va: amplitude, freq }),
  ];
  let nodeCount: number;
  if (rFeedback === null) {
    devices.push(new OpampMacromodel("U1", 0, 1, 1, params));
    nodeCount = 2;
  } else {
    devices.push(new Resistor("RF", 1, 2, rFeedback));
    devices.push(new Resistor("RG", 2, GROUND, rGround));
    devices.push(new OpampMacromodel("U1", 0, 2, 1, params));
    nodeCount = 3;
  }
  const period = 1 / freq;
  const step = period / 200;
  const res = transient(
    { devices, nodeCount },
    { stop: 12 * period, step, maxStep: step, start: 8 * period },
  );
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of res.points) {
    const v = p.x[1]!;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const noiseGain = rFeedback === null ? 1 : 1 + rFeedback / rGround;
  return (hi - lo) / 2 / (amplitude * noiseGain);
}

/** DC gain error of a unity-gain buffer at a common-mode input level. */
function bufferGainError(part: OpampPart, vcm: number): number {
  const devices: Device[] = [
    new VoltageSource("VIN", 0, GROUND, vcm),
    new OpampMacromodel("U1", 0, 1, 1, opampParamsAt(part, 15, -15)),
  ];
  // Tighter than the default because the quantity IS the residual: an LM324's error is 3e-4 and the
  // default 1e-3 relative tolerance would be larger than the thing being measured.
  const x = operatingPoint(
    { devices, nodeCount: 2 },
    { reltol: 1e-12, vabstol: 1e-14, maxIterations: 200 },
  ).x;
  return x[1]! / vcm - 1;
}

// ── Diodes against their datasheets ─────────────────────────────────────────────────────────────────

// Anchor: the forward voltage each manufacturer publishes at each stated test current, read from the
// part's own `anchors.forward[].source`. Measured values at the time of writing, for the record —
// these are OUTPUTS being compared to the bands above, not the bands themselves:
//   1N4148 0.694 V @ 10 mA (limit 1.0 max, typical curve 0.72)   1N4001 0.961 V @ 1 A (limit 1.1)
//   1N5817 0.419 V @ 1 A (limit 0.45)                            1N5819 0.450 V @ 1 A (limit 0.60)
//   BAT54 0.225/0.300/0.496 V @ 1/10/100 mA (limits 0.24/0.32/0.80)
//   LED red 2.000 V, yellow 2.100 V, green 3.100 V, blue 3.200 V, white 3.100 V, all @ 20 mA
test("every diode's simulated forward drop lands inside its datasheet band at the datasheet's current", () => {
  for (const part of DIODES) {
    for (const a of part.anchors.forward) {
      const vf = forwardVoltage(part, a.current);
      assert.ok(
        vf >= a.vfMin && vf <= a.vfMax,
        `${part.part}: VF = ${vf.toFixed(4)} V at ${(a.current * 1000).toFixed(1)} mA, outside ` +
          `${a.vfMin}..${a.vfMax} V. Source: ${a.source}`,
      );
    }
  }
});

// Anchor: the ±5% bin every 1N47xxA is sold in, at the Izt its own datasheet states.
//
// WHAT THIS DOES AND DOES NOT PROVE, stated because the temptation to overclaim it is real. Setting
// BV = Vz and IBV = Izt makes the breakdown branch pass exactly −Izt at −Vz by construction, so this
// is a check that the MAPPING is right (that nobody put Izt in BV, or a Vz from the wrong row) and
// that six DISTINCT entries exist — not a check on the breakdown physics. The physics this model gets
// wrong is the knee, and the library records it: a 1N4740A's published ZZT is 7 Ω where this model
// gives N·kT/q/IZT = 1.65 Ω. That number is in `anchors.zener.zztOhms` and is deliberately not
// asserted, because the model cannot meet it — DiodeParams has one N for both exponentials.
test("every zener breaks down inside its ±5% bin at its own test current", () => {
  const seen = new Set<number>();
  for (const part of DIODES) {
    const z = part.anchors.zener;
    if (z === undefined) continue;
    const nominal = (z.vzMin + z.vzMax) / 2;
    const { v, i } = zenerVoltage(part, z.current, nominal);
    assert.ok(
      Math.abs(i / z.current - 1) < 0.05,
      `${part.part}: the test circuit ran at ${(i * 1000).toFixed(2)} mA, not IZT = ${(z.current * 1000).toFixed(1)} mA`,
    );
    assert.ok(
      v >= z.vzMin && v <= z.vzMax,
      `${part.part}: VZ = ${v.toFixed(4)} V at IZT, outside ${z.vzMin}..${z.vzMax} V. Source: ${z.source}`,
    );
    assert.ok(!seen.has(nominal), `two zeners share a nominal VZ of ${nominal} V`);
    seen.add(nominal);
  }
  assert.equal(seen.size, 6, "the library should carry six distinct zener voltages");
});

// ── Bipolars against their datasheets ───────────────────────────────────────────────────────────────

// Anchor: the hFE band on each part's datasheet at the IC and VCE that datasheet names. Measured:
//   2N3904 160.3 @ 10 mA (band 100-300)     2N3906 162.6 @ 10 mA (100-300)
//   2N2222A 161.5 @ 150 mA (100-300)        BC547B 277.4 @ 2 mA (200-450)
//   BC557B 263.7 @ 2 mA (180-460)           BC337-25 234.5 @ 100 mA (160-400)
test("every BJT's forward-active current gain lands inside its datasheet hFE band", () => {
  for (const part of BJTS) {
    for (const a of part.anchors.hfe) {
      const r = hfeAt(part, a.ic, a.vce);
      assert.ok(
        Math.abs(r.ic / a.ic - 1) < 1e-3,
        `${part.part}: the bisection landed at IC = ${r.ic} A, not ${a.ic} A`,
      );
      assert.ok(
        r.beta >= a.min && r.beta <= a.max,
        `${part.part}: hFE = ${r.beta.toFixed(1)} at IC = ${(a.ic * 1000).toFixed(1)} mA, ` +
          `VCE = ${a.vce} V, outside ${a.min}..${a.max}. Source: ${a.source}`,
      );
    }
  }
});

// Anchor: VBE(on) at the datasheet's stated collector current. Independent of the hFE anchor — one
// fixes IS and the other fixes BF, so a model that got the gain right by moving the saturation current
// fails here.
test("every BJT with a published VBE(on) reaches it at the stated collector current", () => {
  let checked = 0;
  for (const part of BJTS) {
    const a = part.anchors.vbeOn;
    if (a === undefined) continue;
    const vbe = vbeAt(part, a.ic, a.vce);
    assert.ok(
      vbe >= a.min && vbe <= a.max,
      `${part.part}: VBE = ${vbe.toFixed(4)} V at IC = ${(a.ic * 1000).toFixed(1)} mA, outside ` +
        `${a.min}..${a.max} V. Source: ${a.source}`,
    );
    checked++;
  }
  assert.ok(checked >= 4, `only ${checked} parts carry a VBE(on) anchor`);
});

// ── MOSFETs against their datasheets ────────────────────────────────────────────────────────────────

// Anchor: the VGS(th) band each datasheet publishes, measured in the datasheet's own configuration
// (gate tied to drain, 250 µA forced). Measured: 2N7000 2.171 V, IRF540N 3.008 V, IRLZ44N 1.504 V,
// AO3400 0.804 V, AO3401 0.806 V, IRF9540N 3.015 V — each the part's VTO plus the overdrive Level-1
// needs to reach 250 µA, which is what makes this a simulation rather than a restatement of VTO.
test("every MOSFET's simulated threshold lands inside its datasheet VGS(th) band", () => {
  for (const part of MOSFETS) {
    const t = part.anchors.vgsTh;
    const vth = measuredThreshold(part, t.idTest);
    assert.ok(
      vth >= t.min && vth <= t.max,
      `${part.part}: VGS(th) = ${vth.toFixed(4)} V at ${(t.idTest * 1e6).toFixed(0)} µA, outside ` +
        `${t.min}..${t.max} V. Source: ${t.source}`,
    );
  }
});

// Anchor: the published RDS(on) MAXIMUM at the datasheet's own VGS and ID. Measured, in mΩ:
//   2N7000 1821 (max 5000)   IRF540N 40.0 (max 44)    IRLZ44N 19.6 / 24.9 (max 22 / 28)
//   AO3400 29.1 / 40.1 (max 33 / 45)                  AO3401 55.5 / 79.6 (max 60 / 85)
//   IRF9540N 104.9 (max 117)
// The two-point parts are the sharper test: Level-1's 1/(Vgs−Vth) law falls too fast between two gate
// drives, so meeting BOTH limits is only possible with RD carrying the difference. A fit done against
// one point alone misses the other by 30-40%.
test("every MOSFET's simulated on-resistance is at or under its published maximum", () => {
  for (const part of MOSFETS) {
    for (const a of part.anchors.rdsOn) {
      const r = rdsOn(part, a.vgs, a.id);
      assert.ok(
        r <= a.maxOhms,
        `${part.part}: RDS(on) = ${(r * 1000).toFixed(2)} mΩ at VGS = ${a.vgs} V, ID = ${a.id} A, ` +
          `above the published ${(a.maxOhms * 1000).toFixed(1)} mΩ maximum. Source: ${a.source}`,
      );
      assert.ok(
        r > a.maxOhms * 0.2,
        `${part.part}: RDS(on) = ${(r * 1000).toFixed(2)} mΩ is under a fifth of the published ` +
          `maximum, which is not a fit to a real part — check KP and RD.`,
      );
    }
  }
});

// ── Opamps against their datasheets ─────────────────────────────────────────────────────────────────

/**
 * The published opamp numbers, TRANSCRIBED HERE A SECOND TIME AND ON PURPOSE.
 *
 * Everywhere else in this file the anchor and the parameter are independent quantities — a diode's
 * datasheet VF band does not feed its saturation current, so a wrong IS moves VF out of band and the
 * test catches it. The opamp is the exception: `gainBandwidthHz` and `cmrr` ARE what the datasheet
 * publishes, so an assertion that drove the amplifier at `part.anchors.gbwHz` would measure the
 * library against itself and pass for any value at all. Verified: mistyping the LM358's GBW as 3 MHz
 * left the entire suite green until this table existed.
 *
 * So the frequencies below are written independently of the library, and the tests read THEM. A typo
 * on either side is then a disagreement rather than a silent agreement. This is a transcription check
 * and it is worth exactly what a second transcription is worth; the load-bearing opamp evidence is the
 * two relations under it, which no table can satisfy by construction — a single-pole amplifier must
 * read 1/√2 at its corner, and that corner must MOVE to GBW/11 when the noise gain becomes 11.
 */
const PUBLISHED_OPAMPS: Readonly<
  Record<string, { gbwHz: number; slewRateVPerUs: number; aol: number; cmrrDb: number }>
> = {
  LM358: { gbwHz: 1_000_000, slewRateVPerUs: 0.3, aol: 1e5, cmrrDb: 80 },
  LM324: { gbwHz: 1_200_000, slewRateVPerUs: 0.5, aol: 1e5, cmrrDb: 70 },
  TL072: { gbwHz: 3_000_000, slewRateVPerUs: 13, aol: 2e5, cmrrDb: 100 },
  OPA2134: { gbwHz: 8_000_000, slewRateVPerUs: 20, aol: 1e6, cmrrDb: 100 },
  OP07: { gbwHz: 600_000, slewRateVPerUs: 0.3, aol: 5e5, cmrrDb: 120 },
  NE5534: { gbwHz: 10_000_000, slewRateVPerUs: 13, aol: 1e5, cmrrDb: 100 },
  LM741: { gbwHz: 1_000_000, slewRateVPerUs: 0.5, aol: 2e5, cmrrDb: 90 },
};

test("every opamp entry matches the independently transcribed datasheet numbers", () => {
  assert.equal(
    Object.keys(PUBLISHED_OPAMPS).length,
    OPAMPS.length,
    "the transcription table and the library disagree about which parts exist",
  );
  for (const part of OPAMPS) {
    const published = PUBLISHED_OPAMPS[part.part];
    assert.ok(published !== undefined, `${part.part} has no independently transcribed entry`);
    assert.equal(part.anchors.gbwHz, published.gbwHz, `${part.part} GBW`);
    assert.equal(part.anchors.slewRateVPerUs, published.slewRateVPerUs, `${part.part} slew rate`);
    assert.equal(part.anchors.aol, published.aol, `${part.part} open-loop gain`);
    assert.equal(part.anchors.cmrrDb, published.cmrrDb, `${part.part} CMRR`);
    assert.equal(part.params.gainBandwidthHz, published.gbwHz);
    assert.equal(part.params.gain, published.aol);
    assert.ok(
      Math.abs(part.params.cmrr! - Math.pow(10, published.cmrrDb / 20)) < 1,
      `${part.part}: CMRR ratio ${part.params.cmrr} does not match ${published.cmrrDb} dB`,
    );
  }
});

// A second, independent published fact about this whole class of part: an INTERNALLY COMPENSATED opamp
// has one dominant pole in the single-digit-to-low-hundreds of hertz, because that is what it takes to
// hold 100-120 dB of DC gain down to unity at a few megahertz. The pole is GBW/Aol, so this catches a
// library that swapped the two, or that quoted an open-loop gain in dB where a ratio was wanted (100
// instead of 1e5 would put the LM358's pole at 10 kHz).
test("every opamp's dominant pole lands where an internally compensated part's has to", () => {
  for (const part of OPAMPS) {
    const poleHz = part.anchors.gbwHz / part.anchors.aol;
    assert.ok(
      poleHz >= 1 && poleHz <= 200,
      `${part.part}: dominant pole at ${poleHz.toFixed(2)} Hz (GBW ${part.anchors.gbwHz} Hz / Aol ` +
        `${part.anchors.aol}), which is not where an internally compensated opamp's pole sits`,
    );
  }
});

// Anchor: the gain-bandwidth product transcribed in PUBLISHED_OPAMPS, measured as the −3 dB point of a
// unity-gain buffer. For a single-pole amplifier the closed-loop corner is (1 + A₀)·f_pole = GBW·(1 + 1/A₀), so
// the magnitude AT f = GBW must be 1/√2 = 0.70711. Measured: LM358 0.7071, LM324 0.7072, TL072 0.7071,
// OPA2134 0.7071, OP07 0.7071, NE5534 0.7068, LM741 0.7071.
//
// The band is tight on purpose. A library whose GBW were 20% wrong would read 0.640 or 0.768 here, so
// ±0.012 around 1/√2 separates a correct datasheet value from a mistyped one.
test("every opamp's unity-gain bandwidth matches its datasheet gain-bandwidth product", () => {
  for (const part of OPAMPS) {
    const gbw = PUBLISHED_OPAMPS[part.part]!.gbwHz;
    const mag = closedLoopMagnitude(part, gbw, null, 1);
    assert.ok(
      Math.abs(mag - Math.SQRT1_2) < 0.012,
      `${part.part}: |H| = ${mag.toFixed(4)} at f = GBW = ${(gbw / 1e6).toFixed(2)} MHz, ` +
        `where a single-pole amplifier must read ${Math.SQRT1_2.toFixed(5)}. Source: ${part.anchors.source}`,
    );
  }
});

// Anchor: the textbook consequence of a constant gain-bandwidth product — a non-inverting amplifier
// with a noise gain of 11 has its −3 dB point at GBW/11, not at GBW. Same closed form, a different
// point on it, so a library that happened to fit the unity-gain test with the wrong pole fails here.
test("gain-bandwidth divides: a noise gain of 11 puts the corner at GBW/11", () => {
  for (const part of [OPAMPS[0]!, OPAMPS[3]!]) {
    const corner = PUBLISHED_OPAMPS[part.part]!.gbwHz / 11;
    const mag = closedLoopMagnitude(part, corner, 10_000, 1_000);
    assert.ok(
      Math.abs(mag - Math.SQRT1_2) < 0.02,
      `${part.part}: closed-loop |H|/11 = ${mag.toFixed(4)} at GBW/11 = ${(corner / 1e3).toFixed(1)} kHz, ` +
        `where it must read ${Math.SQRT1_2.toFixed(5)}`,
    );
  }
});

// Anchor: a CLOSED FORM. For a unity-gain buffer built from a macromodel with open-loop gain A and
// common-mode gain A/c, KCL at the gain node gives
//     vout/vin = (A + A/2c) / (1 + A − A/2c)
// whose deviation from unity is 1/c − 1/A to first order. Both c and A come from the datasheet, so
// this measures whether the library's published CMRR reaches the simulation — and it separates the
// parts: an LM324 at 70 dB carries 3.06e−4 of error where an OP07 at 120 dB carries −1.0e−6.
test("a unity-gain buffer's DC gain error matches the closed form in finite gain and CMRR", () => {
  for (const part of OPAMPS) {
    const published = PUBLISHED_OPAMPS[part.part]!;
    const a = published.aol;
    const c = Math.pow(10, published.cmrrDb / 20);
    const predicted = (a + a / (2 * c)) / (1 + a - a / (2 * c)) - 1;
    const measured = bufferGainError(part, 5);
    assert.ok(
      Math.abs(measured - predicted) <= 1e-9 + 1e-3 * Math.abs(predicted),
      `${part.part}: buffer gain error ${measured.toExponential(4)}, closed form ` +
        `${predicted.toExponential(4)} (Aol = ${a.toExponential(1)}, CMRR = ${c.toExponential(2)})`,
    );
  }
  // And the separation itself: the lowest-CMRR part in the library must show a visibly larger error
  // than the highest-CMRR one. A library that gave every opamp the same CMRR passes every assertion
  // above and fails this one.
  const lm324 = OPAMPS.find((o) => o.part === "LM324")!;
  const op07 = OPAMPS.find((o) => o.part === "OP07")!;
  const ratio = Math.abs(bufferGainError(lm324, 5)) / Math.abs(bufferGainError(op07, 5));
  assert.ok(
    ratio > 30,
    `LM324 (70 dB CMRR) should show at least 30× the buffer gain error of an OP07 (120 dB), got ${ratio.toFixed(1)}×`,
  );
});

// `opampParamsAt` refuses rather than extrapolating — the "no fallbacks" rule, on a surface where the
// silent alternative (clamping to the nearest legal supply) would return a plausible number.
test("opampParamsAt places the swing limits by the published headroom and refuses an illegal supply", () => {
  const lm358 = OPAMPS.find((o) => o.part === "LM358")!;
  const single = opampParamsAt(lm358, 5, 0);
  assert.equal(single.vsp, 5 - lm358.anchors.outputHeadroomPosV);
  assert.equal(single.vsn, 0 + lm358.anchors.outputHeadroomNegV);
  // The asymmetry is the whole point of using swing limits instead of supply pins: on a 5 V single
  // supply an LM358 reaches 20 mV of ground and stops 1.5 V short of the top.
  assert.ok(single.vsn < 0.05 && single.vsp < 3.6);
  assert.throws(() => opampParamsAt(lm358, 1, 0), /outside the published/);
  const op07 = OPAMPS.find((o) => o.part === "OP07")!;
  assert.throws(() => opampParamsAt(op07, 100, -100), /outside the published/);
  assert.throws(() => opampParamsAt(lm358, Number.NaN, 0), /finite/);
});

// ── Provenance is readable at runtime, which is the point of the file ───────────────────────────────

test("every parameter's provenance resolves, and the weak ones are individually named", () => {
  for (const model of ALL_PARTS) {
    // A part-level provenance always resolves, including for a parameter with no override.
    assert.equal(provenanceFor(model, "no-such-parameter"), model.provenance);
    for (const [name, own] of Object.entries(model.parameterProvenance)) {
      assert.equal(provenanceFor(model, name), own);
      assert.ok(own.source.trim().length > 0, `${model.part}.${name} has an empty source`);
    }
    assert.ok(
      model.limitations.length > 0,
      `${model.part} claims no limitations, which is never true`,
    );
  }
  // The distinction has to be USABLE, not merely present: a consumer asking "which numbers here are
  // guesses" must get a specific list, and asking a fully-published part must get a short one.
  const bc557 = BJTS.find((b) => b.part === "BC557B")!;
  const n3904 = BJTS.find((b) => b.part === "2N3904")!;
  assert.ok(
    weakParameters(bc557, "estimated").length >= 6,
    "the BC557B is mostly estimated and must say which parameters",
  );
  assert.equal(
    weakParameters(n3904, "estimated").length,
    0,
    "the 2N3904 comes from a published model card and should carry no estimated parameter",
  );
  assert.ok(
    weakParameters(n3904, "typical-family").length >= 1,
    "RE is absent from the 2N3904 card",
  );
});

test("a part that records an unmodelled datasheet number keeps it and says it is unmodelled", () => {
  // Slew rate: recorded on every opamp, used by nothing, and the limitation says so in words a
  // consumer can match on. This is the file's loudest caveat and it must be machine-visible.
  for (const part of OPAMPS) {
    assert.ok(part.anchors.slewRateVPerUs > 0, `${part.part} has no recorded slew rate`);
    assert.ok(
      part.limitations.some((l) => l.includes("NO SLEW RATE")),
      `${part.part} does not tell a consumer that its slew rate is unmodelled`,
    );
  }
  // Zener dynamic impedance: same shape. Recorded, not reproduced, and named.
  for (const part of DIODES) {
    const z = part.anchors.zener;
    if (z === undefined) continue;
    assert.ok(z.zztOhms > 0);
    assert.ok(
      part.limitations.some((l) => l.includes("THE KNEE IS TOO STIFF")),
      `${part.part} does not tell a consumer that its knee is stiffer than the real part`,
    );
  }
});

// ── The lookup ──────────────────────────────────────────────────────────────────────────────────────

test("the lookup finds a part through case, separators, packaging suffixes and explicit aliases", () => {
  assert.equal(lookupPart("1N4148")!.part, "1N4148");
  assert.equal(lookupPart("1n4148")!.part, "1N4148");
  assert.equal(lookupPart("  1N4148  ")!.part, "1N4148");
  assert.equal(lookupPart("1N4148W")!.part, "1N4148", "SOD-123 packaging suffix");
  assert.equal(lookupPart("1N4148W-7-F")!.part, "1N4148", "distributor part number");
  assert.equal(lookupPart("1N914")!.part, "1N4148", "explicit alias — same die");
  assert.equal(lookupPart("2n3904g")!.part, "2N3904", "RoHS suffix, lowercase");
  assert.equal(lookupPart("MMBT3904")!.part, "2N3904", "SOT-23 alias");
  assert.equal(lookupPart("BC547B")!.part, "BC547B");
  assert.equal(lookupPart("bc-547-b")!.part, "BC547B");
  assert.equal(
    lookupPart("1N4728")!.part,
    "1N4728A",
    "the A suffix is a tolerance bin, listed explicitly",
  );
  assert.equal(lookupPart("IRLZ44NPBF")!.part, "IRLZ44N");
  assert.equal(lookupPart("TL074")!.part, "TL072", "the quad is the same amplifier");
  assert.equal(lookupPart("red led")!.part, "LED-RED");
  assert.equal(lookupPart("LED_BLUE")!.part, "LED-BLUE");
  assert.equal(normalizePartKey("1n4148w-7-f"), "1N4148W7F");
});

test("the typed lookups narrow by kind and refuse to coerce across kinds", () => {
  assert.equal(lookupDiode("1N4148")!.kind, "diode");
  assert.equal(lookupBjt("2N3904")!.type, "npn");
  assert.equal(lookupBjt("2N3906")!.type, "pnp");
  assert.equal(lookupMosfet("IRLZ44N")!.type, "nmos");
  assert.equal(lookupMosfet("AO3401")!.type, "pmos");
  assert.equal(lookupOpamp("TL072")!.kind, "opamp");
  assert.equal(lookupDiode("2N3904"), undefined, "a BJT is not a diode");
  assert.equal(lookupOpamp("1N4148"), undefined);
  assert.equal(lookupMosfet("LM358"), undefined);
});

test("the catalog has no colliding keys and every part is reachable by its own name", () => {
  const keys = knownPartKeys();
  assert.equal(new Set(keys).size, keys.length, "duplicate lookup keys");
  for (const model of ALL_PARTS) {
    assert.equal(lookupPart(model.part), model, `${model.part} is not reachable by its own name`);
    for (const alias of model.aliases) {
      assert.equal(
        lookupPart(alias),
        model,
        `${model.part}: alias "${alias}" does not resolve back`,
      );
    }
  }
  assert.ok(ALL_PARTS.length >= 35, `only ${ALL_PARTS.length} parts in the catalog`);
});

// ── MUST-FAIL CONTROLS ──────────────────────────────────────────────────────────────────────────────
//
// Each of these was run against a deliberately sabotaged scratch copy of the library and observed to
// FAIL. Everything above them passed under the same sabotage, which is the only thing that makes them
// worth having.

// C1. SABOTAGE: give every diode the 1N4148's junction parameters. Every single-part forward-voltage
// assertion still passes for the 1N4148 itself, and the whole suite above still reports the same
// LOOKUP behaviour — but this fails immediately, because a silicon junction cannot be made to drop
// 0.42 V at 1 A by any choice of the parameters it shares with a Schottky. Measured gap: 0.542 V.
test("control: a Schottky drops at least 400 mV less than a silicon rectifier at the same current", () => {
  const schottky = DIODES.find((d) => d.part === "1N5817")!;
  const silicon = DIODES.find((d) => d.part === "1N4001")!;
  const vSchottky = forwardVoltage(schottky, 1.0);
  const vSilicon = forwardVoltage(silicon, 1.0);
  const gap = vSilicon - vSchottky;
  // 400 mV, not the 200 mV a Schottky is loosely said to save. The published typical gap is 0.96 V
  // against 0.42 V and the measured one is 0.542 V, so a 200 mV floor would still pass a Schottky that
  // had been given a SILICON saturation current by mistake (measured under that sabotage: 0.268 V).
  // The threshold is set where it separates the two technologies rather than where the folklore is.
  assert.ok(
    gap >= 0.4,
    `1N4001 (${vSilicon.toFixed(4)} V) minus 1N5817 (${vSchottky.toFixed(4)} V) at 1 A is only ` +
      `${gap.toFixed(4)} V. The published gap is ~0.5 V and it is the reason a Schottky is specified.`,
  );
  // And the same gap at a small-signal current, where the parts and the mechanism are different: a
  // BAT54 against a 1N4148 at 10 mA. Published: 0.32 V max against 1.0 V max.
  const bat54 = forwardVoltage(DIODES.find((d) => d.part === "BAT54")!, 10e-3);
  const n4148 = forwardVoltage(DIODES.find((d) => d.part === "1N4148")!, 10e-3);
  assert.ok(
    n4148 - bat54 >= 0.3,
    `1N4148 (${n4148.toFixed(4)} V) minus BAT54 (${bat54.toFixed(4)} V) at 10 mA is only ${(n4148 - bat54).toFixed(4)} V`,
  );
});

// C2. SABOTAGE: give every LED the red entry's saturation current. The red, yellow and white anchors
// still pass or nearly pass; this fails by 1.2 V. The red-to-blue forward-voltage difference is a
// bandgap difference of more than an electron-volt and it is the single largest published separation
// between two parts in this library. Measured: 3.200 − 2.000 = 1.200 V.
test("control: a blue LED's forward drop exceeds a red one's by more than a volt at 20 mA", () => {
  const at20mA = (name: string): number =>
    forwardVoltage(DIODES.find((d) => d.part === name)!, 20e-3);
  const red = at20mA("LED-RED");
  const blue = at20mA("LED-BLUE");
  assert.ok(
    blue - red > 1.0,
    `blue (${blue.toFixed(3)} V) minus red (${red.toFixed(3)} V) at 20 mA is ${(blue - red).toFixed(3)} V`,
  );
  // The ordering across the whole colour set is published too, and a copied entry breaks it.
  const yellow = at20mA("LED-YELLOW");
  const green = at20mA("LED-GREEN");
  assert.ok(red < yellow, `red ${red.toFixed(3)} should sit below yellow ${yellow.toFixed(3)}`);
  assert.ok(
    yellow < green,
    `yellow ${yellow.toFixed(3)} should sit below InGaN green ${green.toFixed(3)}`,
  );
  assert.ok(green < blue, `green ${green.toFixed(3)} should sit below blue ${blue.toFixed(3)}`);
});

// C3. SABOTAGE: make `lookupPart` return the 1N4001 when it misses. Every hit-path assertion above
// still passes — the catalog is complete enough that nothing else notices — and this fails on all six.
// A default on a miss is exactly the silent substitution `netlist-circuit.ts` writes its `unsupported`
// caveat to prevent: the caller stops being warned while the number stays invented.
test("control: a lookup miss returns undefined, never a nearest guess", () => {
  assert.equal(lookupPart("NOTAPART123"), undefined);
  assert.equal(lookupPart(""), undefined);
  assert.equal(lookupPart("   "), undefined);
  assert.equal(
    lookupPart("1N4149"),
    undefined,
    "a real, different part one character from a real entry — the exact case a fuzzy match gets wrong",
  );
  assert.equal(lookupPart("1N4000"), undefined, "no such part; must not resolve to the 1N4001");
  assert.equal(
    lookupPart("BAT54S"),
    undefined,
    "BAT54S is TWO dice in series in one package — a single-diode model for it would be wrong by a whole junction",
  );
  assert.equal(
    lookupPart("BC547"),
    undefined,
    "no gain group named; A, B and C span 110 to 800 and this library will not pick one",
  );
  assert.equal(
    lookupPart("LED"),
    undefined,
    "colour is the part: red is 2.0 V and blue is 3.2 V, so a bare 'LED' is a 1.2 V question mark",
  );
  assert.equal(lookupDiode("NOTAPART123"), undefined);
  assert.equal(lookupOpamp("NOTAPART123"), undefined);
});

// C4. SABOTAGE: give the IRF540N the IRLZ44N's threshold. Its own VGS(th) anchor fails (that band is
// 2-4 V), but every RDS(on) assertion still passes because the fit is re-solvable at 10 V — and a
// library that fitted at 10 V alone would not notice. This is the assertion that does: with a 4.5 V
// gate and a 10 V / 0.5 Ω load the logic-level part sits in triode at 0.50 V while the standard-gate
// part saturates at 8.2 A and holds 5.88 V across itself. Twelve times the dissipation, and the whole
// reason the two part numbers exist.
test("control: a logic-level MOSFET turns on at 4.5 V where a standard-gate part does not", () => {
  const logicLevel = MOSFETS.find((m) => m.part === "IRLZ44N")!;
  const standard = MOSFETS.find((m) => m.part === "IRF540N")!;
  const vdsLogic = vdsWithLoad(logicLevel, 4.5, 10, 0.5);
  const vdsStandard = vdsWithLoad(standard, 4.5, 10, 0.5);
  assert.ok(
    vdsLogic < 1.0,
    `IRLZ44N at VGS = 4.5 V holds ${vdsLogic.toFixed(3)} V across itself; a logic-level part must be on`,
  );
  assert.ok(
    vdsStandard > 3.0,
    `IRF540N at VGS = 4.5 V holds only ${vdsStandard.toFixed(3)} V; a standard-gate part must NOT be on`,
  );
  assert.ok(
    vdsStandard / vdsLogic > 5,
    `the two parts differ by ${(vdsStandard / vdsLogic).toFixed(1)}× in VDS, which is not a distinction`,
  );
  // At a 10 V gate both are on and the difference nearly vanishes — the control is specific to the
  // gate drive, which is what makes it about the threshold rather than about the on-resistance.
  assert.ok(vdsWithLoad(standard, 10, 10, 0.5) < 1.0);
});

// C5. SABOTAGE: replace every diode's params object with a reference to the 1N4148's. Object identity
// still differs per entry, `knownPartKeys()` is unchanged, and every provenance assertion passes. This
// fails on the spread: a catalog whose entries are genuinely different parts covers more than two
// volts at one current, and no copied entry can.
test("control: the diode catalog is not one entry wearing eighteen names", () => {
  const at20mA = DIODES.filter((d) => d.anchors.zener === undefined).map((d) => ({
    part: d.part,
    vf: forwardVoltage(d, 20e-3),
  }));
  const values = at20mA.map((e) => e.vf);
  const spread = Math.max(...values) - Math.min(...values);
  assert.ok(
    spread > 2.0,
    `the whole non-zener catalog spans only ${spread.toFixed(3)} V at 20 mA: ` +
      at20mA.map((e) => `${e.part}=${e.vf.toFixed(3)}`).join(", "),
  );
  // Two diodes may share a forward drop only when the sharing is DECLARED: within any group that
  // lands on the same millivolt, at most one entry may be an original — every other must carry
  // `typical-family`, which is the claim "this is a sibling die". 1N4001/1N4004/1N4007 are one die
  // binned by breakdown; LED-WHITE is a blue die behind a phosphor. Nothing else may collide.
  const buckets = new Map<string, string[]>();
  for (const e of at20mA) {
    const key = e.vf.toFixed(4);
    buckets.set(key, [...(buckets.get(key) ?? []), e.part]);
  }
  for (const [key, parts] of buckets) {
    if (parts.length === 1) continue;
    const originals = parts.filter(
      (name) => DIODES.find((d) => d.part === name)!.provenance.confidence !== "typical-family",
    );
    assert.ok(
      originals.length <= 1,
      `${originals.join(", ")} all land on ${key} V at 20 mA and none of them declares that it ` +
        `borrows a family junction — that is a copied entry, not a family.`,
    );
  }
});
