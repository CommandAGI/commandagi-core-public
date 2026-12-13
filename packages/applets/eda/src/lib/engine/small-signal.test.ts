// SMALL-SIGNAL BJT / MOSFET / OPAMP — and every assertion here is anchored on something that is NOT
// this code: a published SPICE model card, a data sheet limit, a textbook closed form, or the DC
// solver reached by finite difference.
//
// ── WHY THE CORNER MATTERS MORE THAN THE GAIN ───────────────────────────────────────────────────────
//
// The conductances of a hybrid-pi are free: the DC Newton Jacobian already computes gm, gpi and gmu.
// A mid-band gain test therefore passes with NO capacitance at all — and a model with no capacitance
// reports a Bode plot that is flat forever, which is the claim that the user's amplifier has infinite
// bandwidth and their transistor an infinite fT. That is strictly worse than the honest refusal it
// replaces, because a refusal says the model does not cover this and a flat Bode plot answers the
// question wrongly.
//
// So every amplifier test here asserts BOTH halves, and the mutation record says so: zeroing the
// capacitances must leave the gain assertions passing and break the corner and fT assertions. A test
// suite in which that mutation survives has certified the half that is worse than nothing.
//
// DETERMINISTIC: no Math.random, no timing.

import { test } from "node:test";
import assert from "node:assert/strict";
import { acNetworkFromNetlist } from "./netlist-ac";
import { readSpiceLibrary } from "./spice-model";
import { circuitFromNetlist, nodeVoltage } from "./netlist-circuit";
import { operatingPoint, transient, type Circuit } from "./analysis";
import {
  acSweep,
  collectNoiseSources,
  complexAbs,
  response,
  thermalVoltage,
  type AcContext,
  type FrequencyPoint,
} from "./ac";
import { BJTS, MOSFETS, lookupBjt, lookupMosfet, lookupOpamp } from "./model-library";
import { BipolarTransistor, Mosfet, Resistor, VoltageSource } from "./devices";
import { GROUND } from "./mna";
import type { Netlist } from "../model/types";

import { literals } from "@commandagi/document/graph";
const rel = (a: number, b: number, tol: number, what: string) =>
  assert.ok(
    Number.isFinite(a) && Number.isFinite(b) && Math.abs(a / b - 1) <= tol,
    `${what}: got ${a}, expected ${b} (rel ${tol})`,
  );

function netlistOf(
  nets: [string, [string, string, string?, string?][]][],
  components: { ref: string; value: string }[],
): Netlist {
  return {
    nets: nets.map(([name, nodes], i) => ({
      name,
      code: i + 1,
      nodes: nodes.map(([ref, pin, pinName, pinType]) => ({ ref, pin, pinName, pinType })),
    })),
    components: components.map((c) => ({ ...c, footprint: "", libId: "", uuidPath: "" })),
  };
}

/** Room temperature as `devices.ts` uses it, 300 K. */
const VT = thermalVoltage(300);

/** The −3 dB corner of a low-pass response, by log-linear interpolation between swept points. */
function corner3dB(points: readonly FrequencyPoint[]): number {
  const mag = (p: FrequencyPoint) => complexAbs(p.value);
  const target = mag(points[0]!) / Math.SQRT2;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (mag(b) <= target && mag(a) > target) {
      const t = (Math.log(mag(a)) - Math.log(target)) / (Math.log(mag(a)) - Math.log(mag(b)));
      return Math.exp(Math.log(a.freq) + t * (Math.log(b.freq) - Math.log(a.freq)));
    }
  }
  return Number.POSITIVE_INFINITY;
}

// ════════════════════════════════════════════════════════════════════════════════════════════════════
// CLAUSE 2 — fT, measured the way the data sheet measures it
// ════════════════════════════════════════════════════════════════════════════════════════════════════

/**
 * A common-emitter short-circuit current gain rig: a DC base current sets the bias, an AC base current
 * drives, and the collector is held at VCE by a supply that is a SHORT in the small-signal network —
 * which is what "short-circuit current gain" means, and it is the physics rather than a convenience.
 */
function ftRig(part: string, ibDc: string, vce: string): Netlist {
  return netlistOf(
    [
      [
        "B",
        [
          ["I1", "2"],
          ["Q1", "2", "B"],
        ],
      ],
      [
        "C",
        [
          ["V1", "1"],
          ["Q1", "1", "C"],
        ],
      ],
      [
        "GND",
        [
          ["I1", "1"],
          ["V1", "2"],
          ["Q1", "3", "E"],
        ],
      ],
    ],
    [
      { ref: "I1", value: ibDc },
      { ref: "V1", value: vce },
      { ref: "Q1", value: part },
    ],
  );
}

test("CLAUSE 2: fT from the model meets the 2N3904 data sheet, by the data sheet's own method", () => {
  // onsemi 2N3904: fT = 300 MHz MINIMUM at IC = 10 mA, VCE = 20 V, measured as |hfe| at 100 MHz times
  // 100 MHz. This reproduces that measurement exactly, so what is compared is a number the vendor
  // publishes against a number this engine computes — not this engine against itself.
  const part = lookupBjt("2N3904")!;
  const anchor = part.anchors.ft!;
  assert.equal(anchor.minHz, 300e6, "precondition: the recorded data sheet claim");

  const net = ftRig("2N3904", "51u", `${anchor.vce}`);
  const ac = acNetworkFromNetlist(net, { drive: { I1: { magnitude: 1e-6 } } });
  assert.ok(ac.byRef.has("Q1"), `Q1 must be IN the network: ${JSON.stringify(ac.unsupported)}`);
  // Bias precondition, read from the DC solve rather than assumed.
  const icDc = collectorCurrent(ac.dc, ac.bias!);
  assert.ok(
    Math.abs(icDc - anchor.ic) / anchor.ic < 0.25,
    `bias is IC = ${icDc} A, wanted ~${anchor.ic} A`,
  );

  const v1 = ac.byRef.get("V1") as unknown as { currentIndex(): number };
  const res = acSweep(
    ac.devices,
    ac.nodeCount,
    { kind: "linear", start: anchor.measuredAtHz, stop: anchor.measuredAtHz, points: 1 },
    {},
  );
  const icAc = complexAbs(response(res, v1.currentIndex())[0]!.value);
  const hfe = icAc / 1e-6;
  const ft = hfe * anchor.measuredAtHz;

  // (a) the published MINIMUM, which is the only bound a data sheet gives.
  assert.ok(
    ft >= anchor.minHz,
    `fT = ${ft / 1e6} MHz is below the published ${anchor.minHz / 1e6} MHz minimum`,
  );
  // (b) the TRANSIT-TIME CEILING, 1/(2π·TF), which no depletion capacitance can beat. NAME IT FOR
  //     WHAT IT IS: this is an INTERNAL CONSISTENCY bound, not a second data sheet number. It holds
  //     by construction whenever Cπ ≥ TF·gm, so it cannot certify TF — what it certifies is that the
  //     charge model has not produced a number no transit time could, which is exactly the defect it
  //     did catch (the 2N3906 at 1102 MHz against an 888 MHz ceiling; see `transport`). The STATED
  //     TOLERANCE for this clause is therefore ONE-SIDED and it says so: fT ≥ the published minimum,
  //     because a data sheet publishes fT as a minimum and no vendor publishes a maximum. The window
  //     [300, 528] MHz is 76% wide for that reason and not because it was widened to fit — a TF that
  //     is 2× wrong falls below the published minimum and IS caught (mutation M10); a TF 1.5× wrong
  //     is not, and the headroom that hides it is the real difference between a typical-part card fit
  //     and a guaranteed minimum. Clause 2 is delivered against the number the vendor publishes.
  const ceiling = 1 / (2 * Math.PI * part.params.tf!);
  assert.ok(
    ft <= ceiling,
    `fT = ${ft / 1e6} MHz exceeds the transit-time ceiling ${ceiling / 1e6} MHz`,
  );
  // (c) the textbook closed form gm/(2π(Cπ+Cµ)), re-derived HERE from the card's own constants and
  //     the DC operating point — a second derivation, not a second call into the same code.
  const q = ac.dc.byRef.get("Q1") as BipolarTransistor;
  const vj = q.junctionVoltages(ac.bias!);
  const gm = icDc / VT;
  const cpi =
    part.params.tf! * gm + depletion(vj.vbe, part.params.cje!, part.params.vje!, part.params.mje!);
  const cmu = depletion(vj.vbc, part.params.cjc!, part.params.vjc!, part.params.mjc!);
  rel(ft, gm / (2 * Math.PI * (cpi + cmu)), 0.15, "fT against the hand-derived hybrid-pi");
});

test("CLAUSE 2: the same for the 2N2222A and the 2N3906, each against its own published minimum", () => {
  for (const [name, ibDc] of [
    ["2N2222A", "95u"],
    // A PNP is the SAME rig mirrored: the base current flows out and the collector supply is
    // negative. Getting that wrong does not fail loudly — the transistor simply sits cut off and
    // reports a tiny current, which is what the bias precondition below is for.
    ["2N3906", "-31u"],
  ] as const) {
    const part = lookupBjt(name)!;
    const anchor = part.anchors.ft!;
    const net = ftRig(name, ibDc, part.type === "pnp" ? `-${anchor.vce}` : `${anchor.vce}`);
    const ac = acNetworkFromNetlist(net, { drive: { I1: { magnitude: 1e-6 } } });
    assert.ok(ac.byRef.has("Q1"), `${name}: ${JSON.stringify(ac.unsupported)}`);
    const icDc = Math.abs(collectorCurrent(ac.dc, ac.bias!));
    assert.ok(
      Math.abs(icDc - anchor.ic) / anchor.ic < 0.3,
      `${name}: bias is IC = ${icDc} A, wanted ~${anchor.ic} A`,
    );
    const v1 = ac.byRef.get("V1") as unknown as { currentIndex(): number };
    const res = acSweep(
      ac.devices,
      ac.nodeCount,
      { kind: "linear", start: anchor.measuredAtHz, stop: anchor.measuredAtHz, points: 1 },
      {},
    );
    const ft =
      (complexAbs(response(res, v1.currentIndex())[0]!.value) / 1e-6) * anchor.measuredAtHz;
    assert.ok(
      ft >= anchor.minHz,
      `${name}: fT = ${ft / 1e6} MHz below the published ${anchor.minHz / 1e6} MHz`,
    );
    assert.ok(
      ft <= 1 / (2 * Math.PI * part.params.tf!),
      `${name}: fT = ${ft / 1e6} MHz exceeds its own transit-time ceiling`,
    );
  }
});

test("CLAUSE 2 DATA SHEET BOUND: Cobo and Cibo, COMPUTED BY THE DEVICE, stay under the published maxima", () => {
  // Two more published numbers, and they bound the DEPLETION terms specifically — which the fT test
  // does not, because at 10 mA the diffusion term TF·gm dominates Cπ by an order of magnitude. A CJE
  // an order of magnitude wrong is invisible to fT and visible here.
  //
  // THIS TEST USED TO CALL NOTHING BUT THE LIBRARY. It read `lookupBjt` and this file's own
  // `depletion()` helper, compared the two, and was labelled a MUST-FAIL CONTROL — a control that
  // could not fail on any mutation of devices.ts, ac.ts or netlist-ac.ts, because it never reached
  // them. A green tick that means "not examined" is the failure this whole arc is about, so the
  // capacitances are now taken from `BipolarTransistor.charges()` — the code under test, at the data
  // sheet's own bias — and the second implementation stays as a cross-check beside it.
  //
  //   Cobo is the common-base OUTPUT capacitance: emitter open (IE = 0, so Vbe ≈ 0) at the published
  //   VCB, which is Vbc = −VCB. That is Cµ.
  //   Cibo is the common-base INPUT capacitance: collector open at the published VEB reverse, which
  //   is Vbe = −VEB. That is Cπ, and with no forward current the diffusion term is zero.
  for (const name of ["2N3904", "2N3906", "2N2222A"] as const) {
    const p = lookupBjt(name)!;
    const a = p.anchors.capacitance!;
    const q = new BipolarTransistor("Q1", p.type, 0, 1, 2, p.params);
    const cobo = q.charges(0, -a.vcb, -a.vcb).cbc;
    const cibo = q.charges(-a.veb, 0, 0).cbe;
    assert.ok(
      cobo <= a.coboMaxF,
      `${name}: Cobo = ${cobo * 1e12} pF exceeds the published ${a.coboMaxF * 1e12} pF max`,
    );
    assert.ok(
      cibo <= a.ciboMaxF,
      `${name}: Cibo = ${cibo * 1e12} pF exceeds the published ${a.ciboMaxF * 1e12} pF max`,
    );
    // And not absurdly under it either: a capacitance ten times below a MAXIMUM is a different part.
    assert.ok(
      cobo >= a.coboMaxF / 4,
      `${name}: Cobo = ${cobo * 1e12} pF is implausibly far under its max`,
    );
    assert.ok(
      cibo >= a.ciboMaxF / 4,
      `${name}: Cibo = ${cibo * 1e12} pF is implausibly far under its max`,
    );
    // The cross-check: a second implementation of the depletion law, in this file, at the same bias.
    rel(cobo, depletion(-a.vcb, p.params.cjc!, p.params.vjc!, p.params.mjc!), 1e-12, `${name} Cobo`);
    rel(cibo, depletion(-a.veb, p.params.cje!, p.params.vje!, p.params.mje!), 1e-12, `${name} Cibo`);
  }
});

// ════════════════════════════════════════════════════════════════════════════════════════════════════
// THE SHIPPED NUMBERS THEMSELVES — transcribed from the cards the entries quote
// ════════════════════════════════════════════════════════════════════════════════════════════════════

test("EVERY SHIPPED CHARGE PARAMETER equals the card its own provenance quotes", () => {
  // Every closed form in this file re-derives its expectation from the SAME `literals(part)` the code
  // stamps, so a wrong NUMBER moves both sides of every assertion at once: five mutations of the
  // shipped data — 2N3904 CJC ×2, CJE ×2, TF ×1.5, IRF540N Ciss ×2, Crss ×5 — all survived the whole
  // engine suite. `model-library.ts`'s load-time guard now parses the quoted card and compares, which
  // is one direction; this is the other, and it is a HUMAN transcription of the same published cards
  // so the two cannot fail together through one edit. The cards are quoted verbatim in each entry's
  // `provenance.source` — read them there.
  const CARDS: Record<string, Record<string, number>> = {
    // .MODEL 2N3904 NPN(… CJC=3.638p MJC=.3085 VJC=.75 CJE=4.493p MJE=.2593 VJE=.75 TR=239.5n TF=301.2p …)
    "2N3904": {
      cjc: 3.638e-12,
      mjc: 0.3085,
      vjc: 0.75,
      cje: 4.493e-12,
      mje: 0.2593,
      vje: 0.75,
      tr: 239.5e-9,
      tf: 301.2e-12,
    },
    // .MODEL 2N3906 PNP(… Cjc=9.728p Mjc=.5776 Vjc=.75 Cje=8.063p Mje=.3677 Vje=.75 Tr=33.42n Tf=179.3p …)
    "2N3906": {
      cjc: 9.728e-12,
      mjc: 0.5776,
      vjc: 0.75,
      cje: 8.063e-12,
      mje: 0.3677,
      vje: 0.75,
      tr: 33.42e-9,
      tf: 179.3e-12,
    },
    // .MODEL 2N2222 NPN(… Cjc=7.306p Mjc=.3416 Vjc=.75 Cje=22.01p Mje=.377 Vje=.75 Tr=46.91n Tf=411.1p …)
    "2N2222A": {
      cjc: 7.306e-12,
      mjc: 0.3416,
      vjc: 0.75,
      cje: 22.01e-12,
      mje: 0.377,
      vje: 0.75,
      tr: 46.91e-9,
      tf: 411.1e-12,
    },
  };
  for (const [name, card] of Object.entries(CARDS)) {
    const params = lookupBjt(name)!.params as Record<string, number | undefined>;
    for (const [key, value] of Object.entries(card))
      assert.equal(params[key], value, `${name}: ${key.toUpperCase()} is not the value on the card`);
  }

  // Infineon IRF540N: Ciss = 1960 pF, Coss = 250 pF, Crss = 40 pF at VGS = 0 V, VDS = 25 V, 1.0 MHz.
  const m = lookupMosfet("IRF540N")!;
  const cap = m.anchors.capacitance!;
  assert.equal(cap.cissF, 1960e-12, "Ciss");
  assert.equal(cap.cossF, 250e-12, "Coss");
  assert.equal(cap.crssF, 40e-12, "Crss");
  // And the DERIVATION the entry claims — Cgs = Ciss − Crss, Cgd = Crss — in farads, through the
  // placeholder width the per-metre SPICE parameters are quoted against.
  assert.equal(m.params.cgso! * m.params.w, 1920e-12, "CGSO·W = Ciss − Crss");
  assert.equal(m.params.cgdo! * m.params.w, 40e-12, "CGDO·W = Crss");
});

/** SPICE's depletion capacitance, re-implemented here so the assertions do not call the code under test. */
function depletion(v: number, cj0: number, vj: number, m: number, fc = 0.5): number {
  if (v < fc * vj) return cj0 * Math.pow(1 - v / vj, -m);
  const f2 = Math.pow(1 - fc, 1 + m);
  const f3 = 1 - fc * (1 + m);
  return (cj0 / f2) * (f3 + (m * v) / vj);
}

/** The DC collector current of Q1, read as the current the collector supply delivers. */
function collectorCurrent(dc: ReturnType<typeof circuitFromNetlist>, x: Float64Array): number {
  const v1 = dc.byRef.get("V1") as unknown as { currentIndex(): number };
  return -x[v1.currentIndex()]!;
}

// ════════════════════════════════════════════════════════════════════════════════════════════════════
// CLAUSE 1 — a common-emitter amplifier: BOTH the mid-band gain AND the Miller corner
// ════════════════════════════════════════════════════════════════════════════════════════════════════

/** VCC — RC — OUT/collector; VB — RS — base; emitter at ground. Directly coupled, so DC and AC share a path. */
function ceAmp(part: string, vb: string, rc: string, rs: string): Netlist {
  return netlistOf(
    [
      [
        "VCC",
        [
          ["V2", "1"],
          ["R1", "1"],
        ],
      ],
      [
        "OUT",
        [
          ["R1", "2"],
          ["Q1", "1", "C"],
        ],
      ],
      [
        "B",
        [
          ["R2", "2"],
          ["Q1", "2", "B"],
        ],
      ],
      [
        "IN",
        [
          ["V1", "1"],
          ["R2", "1"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["V2", "2"],
          ["Q1", "3", "E"],
        ],
      ],
    ],
    [
      { ref: "V1", value: vb },
      { ref: "V2", value: "12" },
      { ref: "R1", value: rc },
      { ref: "R2", value: rs },
      { ref: "Q1", value: part },
    ],
  );
}

test("CLAUSE 1: the mid-band gain is −gm·(RC ∥ ro), hand-derived and NOT read back from the model", () => {
  const RC = 4700;
  const net = ceAmp("2N3904", "0.6543", `${RC}`, "1k");
  const ac = acNetworkFromNetlist(net, { drive: { V1: { magnitude: 1 } } });
  assert.ok(ac.byRef.has("Q1"), `Q1 must be in the network: ${JSON.stringify(ac.unsupported)}`);

  const dc = ac.dc;
  const bias = ac.bias!;
  const q = dc.byRef.get("Q1") as BipolarTransistor;
  const vj = q.junctionVoltages(bias);
  const ic = q.evaluate(vj.vbe, vj.vbc).ic;
  assert.ok(ic > 0.5e-3 && ic < 2e-3, `bias precondition: IC = ${ic} A, wanted ~1 mA`);

  const res = acSweep(
    ac.devices,
    ac.nodeCount,
    { kind: "decade", start: 10, stop: 1e9, points: 20 },
    {},
  );
  const points = response(res, ac.nodeIndex.get("OUT")!);
  const midband = complexAbs(points[0]!.value);

  // The closed form, written out with every term named. gm = IC/VT is the textbook value; ro is the
  // Early resistance (VAF + VCE)/IC; the base divider is rπ/(rπ + RS + rb) and is very nearly 1 here.
  // Nothing in this expression calls the code under test.
  const gm = ic / VT;
  const part = lookupBjt("2N3904")!;
  const vce = nodeVoltage(dc, bias, "OUT");
  const ro = (part.params.vaf! + vce) / ic;
  const rpi = 200 / gm; // β0 at 1 mA is ~200 for this card; the divider is 0.99 either way
  const divider = rpi / (rpi + 1000 + part.params.rb!);
  const expected = gm * ((RC * ro) / (RC + ro)) * divider;
  // 6%: the closed form omits high injection's effect on gm (q2 = IC/IKF ≈ 1.5% here) and treats β0
  // as exactly 200. Both are named; neither is a window widened to make a number fit.
  rel(midband, expected, 0.06, "mid-band gain against −gm·(RC ∥ ro)");

  // ── AND THE CORNER, which is the half a conductance-only model gets infinitely wrong ─────────────
  // Open-circuit time constant at the input, Miller-multiplied: Cin = Cπ + Cµ(1 + |Av|), driven from
  // RS ∥ rπ. Cπ and Cµ are re-derived here from the card's published constants, not read back.
  const cmu = depletion(vj.vbc, part.params.cjc!, part.params.vjc!, part.params.mjc!);
  const cpi =
    part.params.tf! * gm + depletion(vj.vbe, part.params.cje!, part.params.vje!, part.params.mje!);
  const rSource = ((1000 + part.params.rb!) * rpi) / (1000 + part.params.rb! + rpi);
  const cin = cpi + cmu * (1 + midband);
  const expectedCorner = 1 / (2 * Math.PI * rSource * cin);
  const corner = corner3dB(points);
  assert.ok(
    Number.isFinite(corner),
    "the response never fell 3 dB across ten decades — this is the FLAT BODE PLOT failure",
  );
  // 25%: the open-circuit time-constant method is an APPROXIMATION (it upper-bounds the sum of the
  // pole time constants and ignores the output pole at 1/(2π·RC·Cµ) ≈ 16 MHz). It is not a window
  // widened to fit; the second pole is two decades above and its contribution is what this covers.
  rel(corner, expectedCorner, 0.25, "the −3 dB corner against the Miller estimate");
});

test("CLAUSE 1 CONTROL: the AC mid-band gain equals the DC incremental gain, to a part in 10⁴", () => {
  // A SECOND DERIVATION reached by a different code path entirely: perturb the input by ±100 µV and
  // solve DC twice. "Small-signal gain at low frequency" and "dVout/dVin from the DC solver" are the
  // same number by definition, and the DC solver is anchored separately on hFE and VBE(on).
  //
  // This is the control that catches a linearization taken at the wrong point — the terminal voltages
  // rather than the junction voltages. The DC solve is unaffected by that mistake and the AC
  // linearization is not, so the two stop agreeing.
  const base = 0.6543;
  const d = 1e-4;
  const at = (vb: number) => {
    const dc = circuitFromNetlist(ceAmp("2N3904", `${vb}`, "4700", "1k"));
    return nodeVoltage(dc, operatingPoint(dc).x, "OUT");
  };
  const dcGain = (at(base + d) - at(base - d)) / (2 * d);

  const ac = acNetworkFromNetlist(ceAmp("2N3904", `${base}`, "4700", "1k"), {
    drive: { V1: { magnitude: 1 } },
  });
  const res = acSweep(
    ac.devices,
    ac.nodeCount,
    { kind: "linear", start: 1, stop: 1, points: 1 },
    {},
  );
  const acGain = complexAbs(response(res, ac.nodeIndex.get("OUT")!)[0]!.value);
  rel(acGain, Math.abs(dcGain), 1e-4, "AC at 1 Hz against the DC incremental gain");
});

// ════════════════════════════════════════════════════════════════════════════════════════════════════
// CLAUSE 3 — a MOSFET common-source stage, gain AND corner
// ════════════════════════════════════════════════════════════════════════════════════════════════════

/** VDD — RD — OUT/drain; IN — RG — gate; source and bulk at ground. A gate takes no DC current, so VG = V1 EXACTLY. */
function csAmp(part: string, vg: string, rd: string, rg: string): Netlist {
  return netlistOf(
    [
      [
        "VDD",
        [
          ["V2", "1"],
          ["R1", "1"],
        ],
      ],
      [
        "OUT",
        [
          ["R1", "2"],
          ["M1", "1", "D"],
        ],
      ],
      [
        "G",
        [
          ["R2", "2"],
          ["M1", "2", "G"],
        ],
      ],
      [
        "IN",
        [
          ["V1", "1"],
          ["R2", "1"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["V2", "2"],
          ["M1", "3", "S"],
        ],
      ],
    ],
    [
      { ref: "V1", value: vg },
      { ref: "V2", value: "12" },
      { ref: "R1", value: rd },
      { ref: "R2", value: rg },
      { ref: "M1", value: part },
    ],
  );
}

test("CLAUSE 3: a common-source stage's gain and corner, from the card and the APPLIED VOLTAGE only", () => {
  // ── WHY THE GATE VOLTAGE IS THE ANCHOR AND THE DRAIN CURRENT IS NOT ──────────────────────────────
  //
  // This test used to read Id back out of the DC solve and then assert the gain against
  // √(2·β·Id) — which for Level-1 in saturation is ALGEBRAICALLY THE SAME EXPRESSION the code stamps,
  // so the two agreed to nine decimal places inside a 2% window. A window on a tautology is not a
  // tolerance, it is a restatement.
  //
  // A MOSFET gate takes no DC current, so with the input a fixed source through RG the gate sits at
  // EXACTLY V1 — an applied voltage, not a solved one. Everything below then comes from the card's
  // VTO, KP, W and L plus that number: Id = ½·β·Vov², gm = β·Vov, |Av| = gm·RD. The DC solve's own
  // Id is now an ASSERTION rather than an input.
  const VG = 3.037;
  const part = lookupMosfet("IRF540N")!;
  const beta = (part.params.kp! * part.params.w) / part.params.l;
  const vov = VG - part.params.vto!;
  const idClosed = 0.5 * beta * vov * vov; // LAMBDA = 0, so this is exact in saturation
  const gm = beta * vov;
  const cap = part.anchors.capacitance!;
  const cgd = cap.crssF;
  const cgs = cap.cissF - cap.crssF;

  // TWO STAGES, and the second one is the point. At RD = 1 kΩ the gain is 271 and the Miller term
  // Cgd·(1+|Av|) is 85% of Cin, so DELETING Cgs — 1920 pF, 98% of the part's published Ciss — moves
  // the corner by only 17.7%, which a 20% window cannot see (measured: that mutation SURVIVED the
  // whole engine suite). At RD = 100 Ω the gain is 27 and Cgs is 64% of Cin, so the same deletion
  // moves the corner by 2.7×. The window is tightened to 2% as well — the closed form agrees to
  // 0.06% here, so 2% is where the approximation actually is rather than where a number had to fit.
  for (const [RD, RG] of [
    [1000, 1000],
    [100, 1000],
  ] as const) {
    const ac = acNetworkFromNetlist(csAmp("IRF540N", `${VG}`, `${RD}`, `${RG}`), {
      drive: { V1: { magnitude: 1 } },
    });
    assert.ok(ac.byRef.has("M1"), `M1 must be in the network: ${JSON.stringify(ac.unsupported)}`);

    // The bias precondition, and it is a real assertion: the DC solver must reproduce the closed form
    // it is about to be judged against, and the channel must be in SATURATION for that form to hold.
    const vout = nodeVoltage(ac.dc, ac.bias!, "OUT");
    const idSolved = (12 - vout) / RD;
    rel(idSolved, idClosed, 1e-6, `RD=${RD}: the DC drain current against ½·β·(VG−VTO)²`);
    assert.ok(
      vout - idSolved * part.params.rd! > vov,
      `RD=${RD}: VDS = ${vout} V must exceed the overdrive ${vov} V for the saturation form to hold`,
    );

    const res = acSweep(
      ac.devices,
      ac.nodeCount,
      { kind: "decade", start: 1, stop: 1e8, points: 40 },
      {},
    );
    const points = response(res, ac.nodeIndex.get("OUT")!);
    const midband = complexAbs(points[0]!.value);
    rel(midband, gm * RD, 0.02, `RD=${RD}: mid-band gain against −gm·RD`);

    // The corner, from the published Ciss and Crss. A gate takes no DC current, so the driving
    // resistance is RG alone — no rπ divider, which is the one structural difference from the BJT.
    const expectedCorner = 1 / (2 * Math.PI * RG * (cgs + cgd * (1 + midband)));
    const corner = corner3dB(points);
    assert.ok(
      Number.isFinite(corner),
      `RD=${RD}: the response never fell 3 dB across eight decades — the FLAT BODE PLOT failure`,
    );
    rel(corner, expectedCorner, 0.02, `RD=${RD}: the −3 dB corner against the Miller estimate`);
    // And the Miller term ALONE must not reproduce it, which is what makes Cgs load-bearing here.
    const withoutCgs = 1 / (2 * Math.PI * RG * (cgd * (1 + midband)));
    if (RD === 100)
      assert.ok(
        withoutCgs / expectedCorner > 2.5,
        `RD=${RD}: this stage is supposed to be the one where Cgs dominates; got ${withoutCgs / expectedCorner}×`,
      );
  }
});

test("L4: the MOSFET's channel noise coefficient PROVES its region — 2/3·gm saturated, gds in triode", () => {
  // A specialised method must prove its precondition. `LinearizedMosfet.noiseSources` returns the
  // SATURATION coefficient 4kT·(2/3)·gm, expressed as an equivalent resistance of 1.5/gm; the
  // precondition "in saturation" was a sentence in a docblock with nothing checking it, and
  // `LinearizedMosfet` was not even handed the region it would have needed to check.
  //
  // The anchor is NYQUIST, which is not this code: a channel in triode IS a resistor, so its thermal
  // noise is 4kT·gds — an equivalent resistance of exactly 1/gds. The two forms are not close.
  const ctxAt = (op: Float64Array): AcContext =>
    ({ freq: 1e3, omega: 2 * Math.PI * 1e3, op, temperature: 300 }) as AcContext;
  const channelResistance = (ac: ReturnType<typeof acNetworkFromNetlist>): number => {
    const src = collectNoiseSources(ac.devices, ctxAt(ac.bias!)).find(
      (n) => n.ref === "M1:channel",
    );
    assert.ok(src && src.kind === "thermal", "the channel must contribute one thermal source");
    return src.kind === "thermal" ? src.resistance : Number.NaN;
  };

  // SATURATION: the clause-3 stage. VDS ≈ 7 V against a 37 mV overdrive.
  const sat = acNetworkFromNetlist(csAmp("IRF540N", "3.037", "1000", "1000"), {
    drive: { V1: { magnitude: 1 } },
  });
  const satLin = (sat.dc.byRef.get("M1") as Mosfet).linearize(sat.bias!);
  assert.equal(satLin.region, "saturation", "precondition: this stage is saturated");
  rel(channelResistance(sat), 1.5 / satLin.gm, 1e-12, "saturated channel noise is 4kT·(2/3)·gm");

  // TRIODE: the same part used as a SWITCH, which is the most common use of the part class. 12 V on
  // the gate into a 10 Ω load leaves VDS = 42 mV against a 9 V overdrive — deep triode.
  const sw = netlistOf(
    [
      [
        "VDD",
        [
          ["V2", "1"],
          ["R1", "1"],
        ],
      ],
      [
        "OUT",
        [
          ["R1", "2"],
          ["M1", "1", "D"],
        ],
      ],
      [
        "G",
        [
          ["V1", "1"],
          ["M1", "2", "G"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["V2", "2"],
          ["M1", "3", "S"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "12" },
      { ref: "V2", value: "12" },
      { ref: "R1", value: "10" },
      { ref: "M1", value: "IRF540N" },
    ],
  );
  const tri = acNetworkFromNetlist(sw, { drive: { V1: { magnitude: 1 } } });
  const triLin = (tri.dc.byRef.get("M1") as Mosfet).linearize(tri.bias!);
  assert.equal(triLin.region, "triode", "precondition: a switch is in triode, not saturation");
  assert.ok(
    nodeVoltage(tri.dc, tri.bias!, "OUT") < 0.1,
    "precondition: the switch is ON, so the drain is at the bottom of the rail",
  );
  const r = channelResistance(tri);
  rel(r, 1 / triLin.gds, 1e-12, "a triode channel's noise is Nyquist's own 4kT·gds");
  // And the number the saturation form would have reported, so the size of the error is in the suite:
  // 4kT/R against 4kT·gds is a ratio of gds/(gm/1.5) — measured 740×, i.e. 29 dB under-reported.
  assert.ok(
    1.5 / triLin.gm / r > 100,
    `the two forms must differ by orders of magnitude here; got ${1.5 / triLin.gm / r}×`,
  );
});

// ════════════════════════════════════════════════════════════════════════════════════════════════════
// CLAUSE 4 — a part whose capacitances are not published is REFUSED and keeps its caveat
// ════════════════════════════════════════════════════════════════════════════════════════════════════

test("CLAUSE 4: a BC547B is REFUSED in AC, by name, and its confidence does not rise", () => {
  // The BC547B is fitted from a data sheet that publishes no junction capacitance and no transit
  // time. It gets none — not a family-typical one borrowed from a sibling — so it has no fT, and the
  // AC bridge says so instead of reporting a Bode plot that is flat forever.
  const part = lookupBjt("BC547B")!;
  assert.equal(part.params.cje, undefined, "no CJE was invented");
  assert.equal(part.params.cjc, undefined, "no CJC was invented");
  assert.equal(part.params.tf, undefined, "no TF was invented");
  assert.equal(part.anchors.ft, undefined, "and no fT is claimed for a model that has none");
  assert.ok(
    part.limitations.some((l) => l.includes("NO CHARGE STORAGE") && l.includes("REFUSES")),
    "the caveat survives and says what happens: an AC analysis refuses the part",
  );

  const ac = acNetworkFromNetlist(ceAmp("BC547B", "0.6543", "4700", "1k"), {
    drive: { V1: { magnitude: 1 } },
  });
  assert.equal(ac.byRef.has("Q1"), false, "the transistor is NOT in the small-signal network");
  const note = ac.unsupported.find((u) => u.ref === "Q1" && u.reason.includes("NO charge storage"));
  assert.ok(note, `no refusal naming the missing charge: ${JSON.stringify(ac.unsupported)}`);
  assert.ok(note!.reason.includes("CJE, CJC, TF and TR"), "the refusal names what is missing");
  assert.ok(note!.reason.includes("flat"), "and why a conductance-only model would be worse");
});

test("CLAUSE 4: the same for a MOSFET whose Ciss is not published", () => {
  const part = lookupMosfet("2N7000")!;
  assert.equal(part.anchors.capacitance, undefined, "precondition: nothing published here");
  assert.equal(part.params.cgso, undefined, "and nothing invented");
  assert.ok(part.limitations.some((l) => l.includes("NO GATE CHARGE") && l.includes("REFUSES")));
});

test("CLAUSE 4 GUARD: the caveat and the parameters agree, FOR EVERY PART, not for the two spot-checked", () => {
  // The per-part assertions above cover a BC547B and a 2N7000. That left BC557B and BC337 — every
  // other caveated part in the library — asserted by nothing, and it was measured: giving BC337 the
  // 2N3904's CJE/CJC/TF at its OWN `fitted` confidence was admitted to the AC network, silently, with
  // the BJT_NO_CHARGE limitation still attached saying an AC analysis refuses it. A caveat the code
  // no longer earns is the same defect seen from the far side.
  //
  // So the property is asserted over the WHOLE library and in both directions: a part whose charge
  // model has a gap must carry the caveat AND be refused; a part with no gap must carry neither.
  for (const p of BJTS) {
    const q = new BipolarTransistor("Q1", p.type, 0, 1, 2, p.params);
    const caveated = p.limitations.some((l) => l.includes("NO CHARGE STORAGE"));
    assert.equal(
      q.chargeModelGap !== null,
      caveated,
      `${p.part}: the entry's charge parameters and its NO CHARGE STORAGE caveat disagree`,
    );
    if (!caveated) continue;
    const ac = acNetworkFromNetlist(ceAmp(p.part, "0.6543", "4700", "1k"), {});
    assert.equal(ac.byRef.has("Q1"), false, `${p.part}: a caveated part must be REFUSED in AC`);
    assert.ok(
      ac.unsupported.some((u) => u.ref === "Q1" && u.reason.includes("NO charge storage")),
      `${p.part}: the refusal must name the missing charge`,
    );
    assert.equal(p.anchors.ft, undefined, `${p.part}: no fT may be claimed for a model that has none`);
  }
  for (const p of MOSFETS) {
    const m = new Mosfet("M1", p.type, 0, 1, 2, 2, p.params);
    const caveated = p.limitations.some((l) => l.includes("NO GATE CHARGE"));
    assert.equal(
      m.chargeModelGap !== null,
      caveated,
      `${p.part}: the entry's gate charge and its NO GATE CHARGE caveat disagree`,
    );
    if (!caveated) continue;
    assert.equal(p.params.cgso, undefined, `${p.part}: nothing invented`);
    assert.equal(p.params.cgdo, undefined, `${p.part}: nothing invented`);
    assert.equal(p.anchors.capacitance, undefined, `${p.part}: nothing published`);
  }
});

test("CLAUSE 4: HALF a charge model is refused too — a vendor card, through W14's reader", () => {
  // THE RULE THAT DEFINES THIS PACKAGE, and it was FALSE as first shipped: the admission test was
  // "any charge parameter is nonzero", which is a claim about the parameter LIST and not about
  // capacitance. Each row below was MEASURED being admitted with an empty `unsupported` and reporting
  // a response flat to nine significant figures, or a corner tens of times optimistic.
  //
  // These are reduced VENDOR cards, which is the input path this package is downstream of — not a
  // contrived object. A TF-only card is a common small-signal card with the junction capacitances
  // stripped; a CBD/CBS-only card is what a power-MOSFET body diode looks like on its own.
  const REDUCED: [string, string, string][] = [
    [
      "TR alone is not a base-collector charge model",
      ".MODEL QTR NPN(IS=6.734f BF=416.4 VAF=74.03 RB=10 RC=1 TR=239.5n)",
      "CJE, CJC, TF and TR",
    ],
    [
      "TF without CJC has no Miller capacitance",
      ".MODEL QTF NPN(IS=6.734f BF=416.4 VAF=74.03 RB=10 RC=1 TF=301.2p)",
      "CJC",
    ],
    [
      "CJC without CJE or TF has no Cπ",
      ".MODEL QCJ NPN(IS=6.734f BF=416.4 VAF=74.03 RB=10 RC=1 CJC=3.638p MJC=.3085 VJC=.75)",
      "CJE and TF",
    ],
  ];
  for (const [why, card, missing] of REDUCED) {
    const name = /\.MODEL (\S+)/.exec(card)![1]!;
    const lib = readSpiceLibrary(card, {
      source: "vendor.lib",
      origin: { kind: "vendor", vendor: "the manufacturer", document: "SPICE library" },
    });
    const ac = acNetworkFromNetlist(ceAmp(name, "0.6543", "4700", "1k"), {
      drive: { V1: { magnitude: 1 } },
      spice: lib,
    });
    assert.equal(ac.byRef.has("Q1"), false, `${why}: it was ADMITTED`);
    const note = ac.unsupported.find((u) => u.ref === "Q1");
    assert.ok(note, `${why}: no refusal at all`);
    assert.ok(
      note!.reason.includes(missing),
      `${why}: the refusal must name ${missing}; got ${note!.reason}`,
    );
    // The DC half of the same card still works, which is what makes this a domain limit rather than
    // a broken reader.
    assert.ok(ac.dc.byRef.has("Q1"), `${why}: the DC circuit must still contain the transistor`);
  }

  // A MOSFET card carrying only the BULK junctions, which is how a power part's body diode is
  // written. With the bulk tied to the source — how every discrete MOSFET is wired — CBS is stamped
  // between a node and itself and the gate is an open circuit: measured, that card reported a corner
  // of 1 995 262 Hz where the same stage with real gate charge reports 12 398 Hz, 161× optimistic.
  const bulkOnly = readSpiceLibrary(
    ".MODEL MBK NMOS(LEVEL=1 VTO=3.0 KP=7.32 W=1u L=1u RD=0.02 CBD=250p CBS=250p PB=0.8 MJ=0.5)",
    {
      source: "vendor.lib",
      origin: { kind: "vendor", vendor: "the manufacturer", document: "SPICE library" },
    },
  );
  const mb = acNetworkFromNetlist(csAmp("MBK", "3.037", "1000", "1000"), {
    drive: { V1: { magnitude: 1 } },
    spice: bulkOnly,
  });
  assert.equal(mb.byRef.has("M1"), false, "a bulk-only card has an OPEN GATE and must be refused");
  assert.ok(
    mb.unsupported.some((u) => u.ref === "M1" && u.reason.includes("CGSO, CGDO and CGBO")),
    `the refusal must name the gate overlaps: ${JSON.stringify(mb.unsupported)}`,
  );

  // Half the gate: CGSO and no CGDO — Crss is zero, so there is no Miller term at all.
  const gateHalf = readSpiceLibrary(
    ".MODEL MGS NMOS(LEVEL=1 VTO=3.0 KP=7.32 W=1u L=1u RD=0.02 CGSO=1.92m)",
    {
      source: "vendor.lib",
      origin: { kind: "vendor", vendor: "the manufacturer", document: "SPICE library" },
    },
  );
  const mh = acNetworkFromNetlist(csAmp("MGS", "3.037", "1000", "1000"), {
    drive: { V1: { magnitude: 1 } },
    spice: gateHalf,
  });
  assert.equal(mh.byRef.has("M1"), false, "a card with no CGDO has no Miller capacitance");
  assert.ok(mh.unsupported.some((u) => u.ref === "M1" && u.reason.includes("CGDO")));

  // AND THE CONTROL, without which every assertion above is satisfied by refusing everything: the
  // SAME cards with both halves present are ADMITTED and report a finite corner.
  const full = readSpiceLibrary(
    ".MODEL QFU NPN(IS=6.734f BF=416.4 VAF=74.03 RB=10 RC=1 CJE=4.493p MJE=.2593 VJE=.75 " +
      "CJC=3.638p MJC=.3085 VJC=.75 TF=301.2p TR=239.5n)\n" +
      ".MODEL MOK NMOS(LEVEL=1 VTO=3.0 KP=7.32 W=1u L=1u RD=0.02 CGSO=1.92m CGDO=0.04m)",
    {
      source: "vendor.lib",
      origin: { kind: "vendor", vendor: "the manufacturer", document: "SPICE library" },
    },
  );
  const okBjt = acNetworkFromNetlist(ceAmp("QFU", "0.6543", "4700", "1k"), {
    drive: { V1: { magnitude: 1 } },
    spice: full,
  });
  assert.ok(okBjt.byRef.has("Q1"), `a complete card must be ADMITTED: ${JSON.stringify(okBjt.unsupported)}`);
  const bjtPoints = response(
    acSweep(okBjt.devices, okBjt.nodeCount, { kind: "decade", start: 1, stop: 1e12, points: 20 }, {}),
    okBjt.nodeIndex.get("OUT")!,
  );
  assert.ok(Number.isFinite(corner3dB(bjtPoints)), "and report a finite corner, not a flat plot");
  const okFet = acNetworkFromNetlist(csAmp("MOK", "3.037", "1000", "1000"), {
    drive: { V1: { magnitude: 1 } },
    spice: full,
  });
  assert.ok(okFet.byRef.has("M1"), `a complete MOSFET card must be ADMITTED: ${JSON.stringify(okFet.unsupported)}`);
  const fetPoints = response(
    acSweep(okFet.devices, okFet.nodeCount, { kind: "decade", start: 1, stop: 1e9, points: 20 }, {}),
    okFet.nodeIndex.get("OUT")!,
  );
  assert.ok(Number.isFinite(corner3dB(fetPoints)), "and report a finite corner, not a flat plot");
});

// ════════════════════════════════════════════════════════════════════════════════════════════════════
// CLAUSE 5 — a rail left on is not swept, and an operating point from another build cannot be given
// ════════════════════════════════════════════════════════════════════════════════════════════════════

test("CLAUSE 5: the 12 V collector supply is a SHORT in the sweep, not a 12 V drive", () => {
  // A rail left at 12 V would drive the network at every frequency and report a response with the
  // right shape and the wrong magnitude. The check is arithmetic rather than structural: drive the
  // input with 1 V and the answer must be the gain; if V2 were also driving, it would be the gain
  // plus 12 V through RC — an offset of roughly the supply, which is not subtle once it is measured.
  const net = ceAmp("2N3904", "0.6543", "4700", "1k");
  const driven = acNetworkFromNetlist(net, { drive: { V1: { magnitude: 1 } } });
  const res = acSweep(
    driven.devices,
    driven.nodeCount,
    { kind: "linear", start: 1, stop: 1, points: 1 },
    {},
  );
  const withInput = complexAbs(response(res, driven.nodeIndex.get("OUT")!)[0]!.value);

  // The SAME network with nothing named at all: every source off, so the answer must be identically
  // zero. A supply that leaked in would show up here as a nonzero response with no excitation.
  const quiet = acNetworkFromNetlist(net, {});
  const zero = acSweep(
    quiet.devices,
    quiet.nodeCount,
    { kind: "linear", start: 1, stop: 1, points: 1 },
    {},
  );
  const withoutInput = complexAbs(response(zero, quiet.nodeIndex.get("OUT")!)[0]!.value);
  assert.equal(withoutInput, 0, "with no source named, the network must be silent");
  assert.ok(withInput > 50, `the driven answer is the gain, not zero: got ${withInput}`);

  // And the rail is off by OMISSION, not by being a supply: naming it turns it on, which is what
  // makes "every source is off unless named" a rule about the drive list rather than about voltage.
  const railDriven = acNetworkFromNetlist(net, { drive: { V2: { magnitude: 12 } } });
  const viaRail = complexAbs(
    response(
      acSweep(
        railDriven.devices,
        railDriven.nodeCount,
        { kind: "linear", start: 1, stop: 1, points: 1 },
        {},
      ),
      railDriven.nodeIndex.get("OUT")!,
    )[0]!.value,
  );
  assert.ok(viaRail > 1, `naming the rail must excite the network; got ${viaRail}`);
});

test("CLAUSE 5: an unnamed CURRENT source is off too — the rule is about the drive list, not the class", () => {
  // The rail test above proves it for one of the two independent-source classes. It was measured that
  // the other was uncovered: `?? 0` → `?? 1` on the AC CURRENT source line SURVIVED the whole engine
  // suite, because no test built an AC network from a netlist containing an unnamed current source.
  // Half a rule is a green tick that means "not examined".
  const net = ftRig("2N3904", "51u", "20");
  const quiet = acNetworkFromNetlist(net, {});
  const v1 = quiet.byRef.get("V1") as unknown as { currentIndex(): number };
  const silent = complexAbs(
    response(
      acSweep(quiet.devices, quiet.nodeCount, { kind: "linear", start: 1e6, stop: 1e6, points: 1 }, {}),
      v1.currentIndex(),
    )[0]!.value,
  );
  assert.equal(silent, 0, "with no source named, a network containing a current source must be silent");

  // And naming it turns it on, so the silence above is a fact about the drive list and not about the
  // network being unable to respond at all.
  const driven = acNetworkFromNetlist(net, { drive: { I1: { magnitude: 1e-6 } } });
  const d1 = driven.byRef.get("V1") as unknown as { currentIndex(): number };
  const excited = complexAbs(
    response(
      acSweep(driven.devices, driven.nodeCount, { kind: "linear", start: 1e6, stop: 1e6, points: 1 }, {}),
      d1.currentIndex(),
    )[0]!.value,
  );
  assert.ok(excited > 1e-5, `naming the current source must excite the network; got ${excited}`);
});

test("CLAUSE 5: a DC operating point from ANOTHER build is REFUSED — not reconciled, not swept", () => {
  // `AcBuildOptions.bias` takes the circuit AND the vector together, because only together do they
  // mean anything: a BJT's internal base node exists only after that build allocated it, and reading
  // index 4 of another build's vector is not stale, it is meaningless.
  //
  // THE TYPE WAS THE ONLY THING ENFORCING THAT, AND A TYPE CANNOT. `{ circuit: a.dc, x: b.bias }` is
  // one type-correct line, and it used to be ACCEPTED — the test named for this clause constructed
  // exactly that pair, got no refusal, and asserted only that the answer moved by more than 50%. An
  // answer that moves is an answer; the bar says such a bias "cannot be supplied at all". So
  // `analysis.ts` now records which circuit produced each solution vector and `netlist-ac.ts` asks.
  const net = ceAmp("2N3904", "0.6543", "4700", "1k");
  const first = acNetworkFromNetlist(net, { drive: { V1: { magnitude: 1 } } });
  const reused = acNetworkFromNetlist(net, {
    drive: { V1: { magnitude: 1 } },
    bias: { circuit: first.dc, x: first.bias! },
  });
  const gainOf = (n: typeof first) =>
    complexAbs(
      response(
        acSweep(n.devices, n.nodeCount, { kind: "linear", start: 1, stop: 1, points: 1 }, {}),
        n.nodeIndex.get("OUT")!,
      )[0]!.value,
    );
  rel(gainOf(reused), gainOf(first), 1e-12, "the same build's bias reproduces the answer exactly");

  // A vector from a DIFFERENT build of the SAME netlist — index-identical, same length, so nothing
  // structural distinguishes it. It must still be refused.
  const twin = acNetworkFromNetlist(net, {});
  assert.equal(twin.bias!.length, first.bias!.length, "precondition: the two vectors are the same shape");
  assert.throws(
    () =>
      acNetworkFromNetlist(net, {
        drive: { V1: { magnitude: 1 } },
        bias: { circuit: first.dc, x: twin.bias! },
      }),
    /not a solution of the circuit offered beside it/,
    "a bias from another build of the same netlist must be refused",
  );

  // And from a build of a DIFFERENT circuit, which is the case that produced a wrong Bode plot.
  const other = acNetworkFromNetlist(ceAmp("2N3904", "0.60", "4700", "1k"), {});
  assert.throws(
    () =>
      acNetworkFromNetlist(net, {
        drive: { V1: { magnitude: 1 } },
        bias: { circuit: first.dc, x: other.bias! },
      }),
    /not a solution of the circuit offered beside it/,
  );

  // A hand-run solve of the SAME circuit object is still accepted — the check is about provenance,
  // not about who called it, and refusing this would have been a guard that broke a legitimate use.
  const solved = operatingPoint(first.dc).x;
  assert.doesNotThrow(() =>
    acNetworkFromNetlist(net, { drive: { V1: { magnitude: 1 } }, bias: { circuit: first.dc, x: solved } }),
  );
});

// ════════════════════════════════════════════════════════════════════════════════════════════════════
// THE CONTROLLED SOURCES — the elements a .SUBCKT of an opamp is made of
// ════════════════════════════════════════════════════════════════════════════════════════════════════

/** IN — V1 — GND with R1 across it; the controlled source drives OUT into R2. */
function controlledRig(ref: string, value: string, rin: string, rl: string, first: boolean): Netlist {
  const parts = [
    { ref: "V1", value: "1" },
    { ref: "R1", value: rin },
    { ref: "R2", value: rl },
  ];
  const dut = { ref, value };
  return netlistOf(
    [
      [
        "IN",
        [
          ["V1", "1"],
          ["R1", "1"],
          ...(ref.startsWith("E") || ref.startsWith("G")
            ? ([[ref, "3"]] as [string, string][])
            : ([] as [string, string][])),
        ],
      ],
      [
        "OUT",
        [
          ["R2", "1"],
          [ref, "1"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["R1", "2"],
          ["R2", "2"],
          [ref, "2"],
          ...(ref.startsWith("E") || ref.startsWith("G")
            ? ([[ref, "4"]] as [string, string][])
            : ([] as [string, string][])),
        ],
      ],
    ],
    first ? [dut, ...parts] : [...parts, dut],
  );
}

test("THE CONTROLLED SOURCES reach the small-signal network, and each one carries its own law", () => {
  // `AcVcvs`, `AcCcvs` and `AcCccs` were shipped so that "a `.SUBCKT` of controlled sources reaches
  // the small-signal network at all" — the opamp/subcircuit path clause 4's macromodel work depends
  // on — and NO test executed any of them. `check-orphan-exports` passed because netlist-ac.ts
  // imports them; its own message is the point ("the CALLER is the evidence"), and here there was a
  // caller and no exercise. A doubled control coefficient in `AcVcvs` SURVIVED the whole suite.
  //
  // Each expectation below is the element's DEFINING LAW with a 1 V drive, not a reading:
  //   E (VCVS)  V(OUT) = gain · V(IN)                     = 5
  //   G (VCCS)  V(OUT) = gm · V(IN) · RL                  = 2e-3 · 1 · 1000 = 2
  //   H (CCVS)  V(OUT) = rm · I(V1)   and I(V1) = 1/RIN   = 2000 / 1000 = 2
  //   F (CCCS)  V(OUT) = β · I(V1) · RL                   = 3 · (1/1000) · 1000 = 3
  const CASES: [string, string, number][] = [
    ["E1", "5", 5],
    ["G1", "2m", 2],
    ["H1", JSON.stringify({ control: "V1", gain: 2000 }), 2],
    ["F1", JSON.stringify({ control: "V1", gain: 3 }), 3],
  ];
  for (const [ref, value, expected] of CASES) {
    // L2: THE ANSWER MUST NOT DEPEND ON THE ORDER THE NETLIST LISTED ITS PARTS IN. `netlist-ac.ts`
    // resolved a current-controlled source's controller by STRING against a map that was still being
    // filled by the loop doing the lookup — the exact order dependence `netlist-circuit.ts` had
    // deliberately removed with a deferred second pass. It did not bite only because the DC converter
    // happens to append every F and H device last.
    for (const dutFirst of [false, true]) {
      const ac = acNetworkFromNetlist(controlledRig(ref, value, "1k", "1k", dutFirst), {
        drive: { V1: { magnitude: 1 } },
      });
      assert.ok(
        ac.byRef.has(ref),
        `${ref} (${dutFirst ? "listed first" : "listed last"}): ${JSON.stringify(ac.unsupported)}`,
      );
      const out = complexAbs(
        response(
          acSweep(ac.devices, ac.nodeCount, { kind: "linear", start: 1e3, stop: 1e3, points: 1 }, {}),
          ac.nodeIndex.get("OUT")!,
        )[0]!.value,
      );
      rel(out, expected, 1e-9, `${ref} (${dutFirst ? "listed first" : "listed last"})`);
    }
  }
});

test("L2: an H sensing an H resolves whichever end of the chain the netlist listed first", () => {
  // A reference is a DEPENDENCY EDGE, so the deferred pass runs to a FIXED POINT rather than once.
  // Resolving the deferred list in list order is the same order dependence in a smaller disguise: it
  // works when the controller happens to come first and refuses the identical circuit when it does
  // not. H2 senses H1, which senses V1.
  //
  //   I(V1)  = 1 V / 1 kΩ           = 1 mA        (R1 is the only load on the drive)
  //   V(MID) = 2000 Ω · I(V1)       = 2 V
  //   I(H1)  = V(MID) / 2 kΩ        = 1 mA
  //   V(OUT) = 1000 Ω · I(H1)       = 1 V
  const rig = (h2First: boolean): Netlist => {
    const h1 = { ref: "H1", value: JSON.stringify({ control: "V1", gain: 2000 }) };
    const h2 = { ref: "H2", value: JSON.stringify({ control: "H1", gain: 1000 }) };
    return netlistOf(
      [
        [
          "IN",
          [
            ["V1", "1"],
            ["R1", "1"],
          ],
        ],
        [
          "MID",
          [
            ["H1", "1"],
            ["R3", "1"],
          ],
        ],
        [
          "OUT",
          [
            ["H2", "1"],
            ["R2", "1"],
          ],
        ],
        [
          "GND",
          [
            ["V1", "2"],
            ["R1", "2"],
            ["R2", "2"],
            ["R3", "2"],
            ["H1", "2"],
            ["H2", "2"],
          ],
        ],
      ],
      [
        { ref: "V1", value: "1" },
        { ref: "R1", value: "1k" },
        { ref: "R2", value: "1k" },
        { ref: "R3", value: "2k" },
        ...(h2First ? [h2, h1] : [h1, h2]),
      ],
    );
  };
  for (const h2First of [false, true]) {
    const ac = acNetworkFromNetlist(rig(h2First), { drive: { V1: { magnitude: 1 } } });
    assert.ok(
      ac.byRef.has("H1") && ac.byRef.has("H2"),
      `H2 ${h2First ? "before" : "after"} H1: ${JSON.stringify(ac.unsupported)}`,
    );
    const at = (net: string) =>
      complexAbs(
        response(
          acSweep(ac.devices, ac.nodeCount, { kind: "linear", start: 1e3, stop: 1e3, points: 1 }, {}),
          ac.nodeIndex.get(net)!,
        )[0]!.value,
      );
    rel(at("MID"), 2, 1e-9, `H2 ${h2First ? "before" : "after"} H1: V(MID)`);
    rel(at("OUT"), 1, 1e-9, `H2 ${h2First ? "before" : "after"} H1: V(OUT)`);
  }
});

test("A CURRENT-CONTROLLED SOURCE whose controller has no AC branch is REFUSED by name", () => {
  // An inductor owns a branch current in the time domain and is ONE ADMITTANCE here, so there is no
  // current left to sense. The DC circuit builds the pair happily; the AC network cannot, and says so
  // rather than dropping the element — a macromodel missing its feedback path still converges, and is
  // a different amplifier.
  const net = netlistOf(
    [
      [
        "IN",
        [
          ["V1", "1"],
          ["L1", "1"],
        ],
      ],
      [
        "MID",
        [
          ["L1", "2"],
          ["RIN", "1"],
        ],
      ],
      [
        "OUT",
        [
          ["RL", "1"],
          ["H1", "1"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["RIN", "2"],
          ["RL", "2"],
          ["H1", "2"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "1" },
      { ref: "L1", value: "1m" },
      { ref: "RIN", value: "1k" },
      { ref: "RL", value: "1k" },
      { ref: "H1", value: JSON.stringify({ control: "L1", gain: 2000 }) },
    ],
  );
  const dc = circuitFromNetlist(net);
  assert.ok(dc.byRef.has("H1"), "precondition: the DC circuit CAN sense an inductor's branch current");
  const ac = acNetworkFromNetlist(net, { drive: { V1: { magnitude: 1 } } });
  assert.equal(ac.byRef.has("H1"), false, "the AC network cannot, and must refuse");
  const note = ac.unsupported.find((u) => u.ref === "H1");
  assert.ok(note, `no refusal: ${JSON.stringify(ac.unsupported)}`);
  assert.ok(note!.reason.includes("no branch unknown in the small-signal network"));
  assert.ok(note!.reason.includes("Sense a series voltage source instead"));
});

// ════════════════════════════════════════════════════════════════════════════════════════════════════
// THE TRANSIENT HALF OF THE SAME CHARGE MODEL
// ════════════════════════════════════════════════════════════════════════════════════════════════════

test("THE TIME DOMAIN AGREES WITH THE FREQUENCY DOMAIN: the step response's τ is the AC corner's", () => {
  // Every assertion above reaches the charge model through `charges()`/`linearize()`, i.e. the AC
  // path. `Device.stamp`'s `stampChargeBranch` — the BJT's three charge branches and the MOSFET's
  // five, 692 lines of new device code — was reached by no test at all, and this file's own module
  // header records a previous defect of exactly that shape ("a second copy of the Gear-2 coefficient
  // … dropped a whole order of accuracy while reporting second").
  //
  // The anchor is a SECOND DERIVATION rather than a recorded output: a single-pole low-pass has
  // τ = 1/(2π·f₃dB) and a 10–90% rise of τ·ln 9, and those two facts are textbook rather than this
  // engine's. The two paths share only the parameters.
  const RC = 4700;
  const RS = 1000;
  const VB = 0.6543;
  const ac = acNetworkFromNetlist(ceAmp("2N3904", `${VB}`, `${RC}`, `${RS}`), {
    drive: { V1: { magnitude: 1 } },
  });
  const points = response(
    acSweep(ac.devices, ac.nodeCount, { kind: "decade", start: 10, stop: 1e9, points: 60 }, {}),
    ac.nodeIndex.get("OUT")!,
  );
  const midband = complexAbs(points[0]!.value);
  const tauAc = 1 / (2 * Math.PI * corner3dB(points));

  // The SAME circuit, built from the device constructors so the input can carry a waveform. That the
  // two constructions are the same circuit is not asserted by hand — the DC operating points must be
  // bit-identical, which is what makes the comparison below about the charge model and nothing else.
  const P = lookupBjt("2N3904")!.params;
  const [VCC, OUT, B, IN] = [0, 1, 2, 3];
  const STEP = 150e-6;
  const build = (stepped: boolean): Circuit => ({
    devices: [
      new VoltageSource("V2", VCC, GROUND, 12),
      new Resistor("R1", VCC, OUT, RC),
      new Resistor("R2", IN, B, RS),
      new BipolarTransistor("Q1", "npn", OUT, B, GROUND, P),
      new VoltageSource(
        "V1",
        IN,
        GROUND,
        VB,
        stepped
          ? { kind: "pulse", v1: VB, v2: VB + STEP, td: 1e-7, tr: 1e-12, pw: 1e-5, per: 0 }
          : undefined,
      ),
    ],
    nodeCount: 4,
  });
  assert.equal(
    operatingPoint(build(false)).x[OUT],
    nodeVoltage(ac.dc, ac.bias!, "OUT"),
    "precondition: the hand-built circuit and the netlist build are the SAME circuit",
  );

  const run = transient(build(true), { stop: 3e-6, step: 1e-9, maxStep: 2e-9 });
  const v0 = run.points[0]!.x[OUT]!;
  const dv = run.points[run.points.length - 1]!.x[OUT]! - v0;
  // The step gain is the mid-band gain: at DC the capacitances are open and the answer is the same
  // one the AC sweep reports at 1 Hz. Inverting, hence the sign.
  rel(-dv / STEP, midband, 0.01, "the transient step gain against the AC mid-band gain");

  const crossing = (frac: number): number => {
    const target = v0 + dv * frac;
    for (let i = 1; i < run.points.length; i++) {
      const a = run.points[i - 1]!;
      const b = run.points[i]!;
      const va = a.x[OUT]!;
      const vb = b.x[OUT]!;
      if ((vb - target) * (va - target) <= 0 && va !== vb)
        return a.time + ((target - va) / (vb - va)) * (b.time - a.time);
    }
    return Number.NaN;
  };
  const tauStep = (crossing(0.9) - crossing(0.1)) / Math.log(9);
  assert.ok(Number.isFinite(tauStep), "the step never crossed 10% and 90% — no charge is being stamped");
  rel(tauStep, tauAc, 0.02, "the step response's time constant against 1/(2π·f₃dB)");
});

// ════════════════════════════════════════════════════════════════════════════════════════════════════
// THE OPAMP — and the reason it needs no capacitance decision of its own
// ════════════════════════════════════════════════════════════════════════════════════════════════════

/** An inverting amplifier: IN — R1 — (−) — R2 — OUT, (+) at ground, on ±15 V rails. */
function invertingAmp(part: string, r1: string, r2: string): Netlist {
  return netlistOf(
    [
      [
        "VP",
        [
          ["V2", "1"],
          ["U1", "8", "V+", "power_in"],
        ],
      ],
      [
        "VN",
        [
          ["V3", "1"],
          ["U1", "4", "V-", "power_in"],
        ],
      ],
      [
        "IN",
        [
          ["V1", "1"],
          ["R1", "1"],
        ],
      ],
      [
        "SUM",
        [
          ["R1", "2"],
          ["R2", "1"],
          ["U1", "2", "-", "input"],
        ],
      ],
      [
        "OUT",
        [
          ["R2", "2"],
          ["U1", "1", "~", "output"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["V2", "2"],
          ["V3", "2"],
          ["U1", "3", "+", "input"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "0" },
      { ref: "V2", value: "15" },
      { ref: "V3", value: "-15" },
      { ref: "R1", value: r1 },
      { ref: "R2", value: r2 },
      { ref: "U1", value: part },
    ],
  );
}

test("THE OPAMP: closed-loop bandwidth is the data sheet's gain-bandwidth over the noise gain", () => {
  // TI LM358: unity-gain bandwidth 1 MHz typ. In an inverting amplifier of gain −10 the NOISE gain is
  // 11, so the closed-loop corner is GBW/11 = 90.9 kHz. That is a data sheet number divided by a
  // resistor ratio — a closed form, not a reading taken off this model.
  //
  // No capacitance decision was needed for this part, and that is the structural point: the opamp
  // macromodel's dominant pole IS a capacitance, present by construction because a finite
  // gain-bandwidth product is a required parameter. There is no "conductances but no charge" state
  // for it to be refused in.
  const part = lookupOpamp("LM358")!;
  assert.equal(part.anchors.gbwHz, 1.0e6, "precondition: the recorded data sheet claim");
  const ac = acNetworkFromNetlist(invertingAmp("LM358", "1k", "10k"), {
    drive: { V1: { magnitude: 1 } },
  });
  assert.ok(ac.byRef.has("U1"), `U1 must be in the network: ${JSON.stringify(ac.unsupported)}`);
  const res = acSweep(
    ac.devices,
    ac.nodeCount,
    { kind: "decade", start: 100, stop: 1e7, points: 40 },
    {},
  );
  const points = response(res, ac.nodeIndex.get("OUT")!);
  rel(complexAbs(points[0]!.value), 10, 0.01, "mid-band gain is the resistor ratio");
  const noiseGain = 1 + 10000 / 1000;
  rel(
    corner3dB(points),
    part.anchors.gbwHz / noiseGain,
    0.05,
    "closed-loop corner = GBW / noise gain",
  );
});

test("THE OPAMP: a rail-pinned amplifier reports very nearly no small-signal gain", () => {
  // The output stage's slope is taken from the DC solve, so an amplifier whose output is pinned has
  // stopped amplifying and says so. This is the one thing the linearization says that a fixed
  // two-port template could not — and it is why the clip slope has to come from the operating point
  // rather than being assumed to be 1.
  const pinned = invertingAmp("LM358", "1k", "10k");
  pinned.components.find((c) => c.ref === "V1")!.value = "5"; // 5 V in, −50 V wanted, rails are ±13.5
  const ac = acNetworkFromNetlist(pinned, { drive: { V1: { magnitude: 1 } } });
  const res = acSweep(
    ac.devices,
    ac.nodeCount,
    { kind: "linear", start: 100, stop: 100, points: 1 },
    {},
  );
  const gain = complexAbs(response(res, ac.nodeIndex.get("OUT")!)[0]!.value);
  assert.ok(gain < 0.1, `a saturated amplifier must not report gain 10; got ${gain}`);
});

test("THE OPAMP: a vendor Boyle .SUBCKT's charge-free input pair is REFUSED, and that is a real cost", () => {
  // W17's brief expected an LM358 read from a vendor `.SUBCKT` to get its small-signal behaviour out
  // of the expansion — ~20 devices, two explicit compensation capacitors, no macromodel needed. It
  // does NOT, and the reason is worth pinning rather than leaving as a surprise:
  //
  // TI's published Boyle model states `.MODEL QX NPN(IS=800.0E-18 BF=93.75)`. That card carries no
  // CJE, no CJC and no TF, because a Boyle macromodel's bandwidth is deliberately carried by its own
  // C1 and C2 rather than by its transistors. The both-halves-or-neither rule is a fact about ONE
  // DEVICE and cannot see that, so it refuses the input pair — and an opamp with no input pair
  // reports no gain.
  //
  // The refusal is the right failure of the two available: it is loud and it is named. The rule that
  // would let this case through is a NETWORK-level one ("nothing in this network stores charge"),
  // which is a different and much less local claim. Recorded here so the cost is in the suite.
  const lib = readSpiceLibrary(BOYLE_INPUT_PAIR, {
    source: "vendor.lib",
    origin: { kind: "vendor", vendor: "the manufacturer", document: "SPICE library" },
  });
  const net = ceAmp("QX", "0.6543", "4700", "1k");
  const ac = acNetworkFromNetlist(net, { drive: { V1: { magnitude: 1 } }, spice: lib });
  assert.equal(ac.byRef.has("Q1"), false, "a charge-free vendor card is refused in AC");
  const note = ac.unsupported.find((u) => u.ref === "Q1" && u.reason.includes("NO charge storage"));
  assert.ok(note, `the refusal must be reported: ${JSON.stringify(ac.unsupported)}`);
  // And the DC half of the same card still works, which is what makes this a domain limit rather
  // than a broken reader.
  assert.ok(ac.dc.byRef.has("Q1"), "the DC circuit still contains the transistor");
});

/** The transistor card from TI's published LM358 Boyle macromodel, exactly as it ships. */
const BOYLE_INPUT_PAIR = ".MODEL QX NPN(IS=800.0E-18 BF=93.75)";
