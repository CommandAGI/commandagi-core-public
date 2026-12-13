/**
 * NETLIST → SMALL-SIGNAL NETWORK — the AC half of the bridge, and the thing a board could not answer.
 *
 * ── WHY THIS IS SEPARATE FROM `circuitFromNetlist`, AND WHY IT IS DERIVED FROM IT ───────────────────
 *
 * `netlist-circuit.ts` builds the DC/transient device list. AC is a different device list over the
 * same topology: a capacitor is an admittance rather than a companion model, an inductor has no branch
 * unknown, a diode is a conductance chosen by a bias that was solved elsewhere. So the devices are
 * genuinely different objects and cannot be the same list.
 *
 * The TOPOLOGY, though, must be identical, and "identical" here is a load-bearing claim rather than a
 * tidiness one: an AC analysis of a nonlinear device indexes the DC operating-point vector by NODE
 * NUMBER. If this module walked the netlist again and assigned its own numbering, the two would agree
 * on every netlist anyone tested and disagree on the first one whose nets came back in a different
 * order — and the failure would be a diode linearized about a neighbouring node's voltage, which
 * converges, is smooth, and is wrong.
 *
 * So it does not walk the netlist. It converts the DC circuit, device by device, which makes the node
 * mapping the SAME OBJECT rather than a matching one.
 *
 * ── EVERY SOURCE IS OFF UNLESS IT IS NAMED, AND THAT IS THE PHYSICS ─────────────────────────────────
 *
 * A netlist has one `value` per part, so it cannot say "5 V DC, 1 V AC" the way a SPICE deck can. This
 * takes the drive as an argument instead: {@link AcBuildOptions.drive} names the sources that are
 * excited and their magnitudes, and every source not named is switched OFF.
 *
 * That default is not a convenience. A DC supply IS an AC short — that is the textbook rule, not an
 * approximation of one — and a 5 V rail left at 5 V in an AC analysis would drive the network with 5 V
 * at every swept frequency and report a "response" that is the supply's. Leaving it off is the correct
 * treatment; naming a drive is how you say which port you are exciting.
 *
 * ── THE BIAS IS SOLVED HERE, BECAUSE IT CANNOT BE SOLVED ANYWHERE ELSE ──────────────────────────────
 *
 * A nonlinear device linearizes about an operating point, and that operating point is indexed by the
 * unknowns of ONE circuit object — including the internal nodes a diode's ohmic resistance allocates,
 * which only exist after that circuit has been bound by a solve. So an operating point from a
 * DIFFERENT build of the same netlist is not merely stale, it is meaningless: the internal-node index
 * reads whatever unknown happens to sit there, which is usually zero, and the junction linearizes at
 * 0 V and comes out an 18-megohm open.
 *
 * That is not a hypothetical. It is what the first version of this file did, and the caller could not
 * have avoided it — the only correct order is build, solve, and then linearize the SAME objects. So
 * the DC solve happens in here, and {@link AcBuildOptions.bias} exists only to hand back a solve of a
 * circuit this function itself produced.
 *
 * ── BOTH HALVES OR NEITHER: A TRANSISTOR WITH NO CAPACITANCE IS REFUSED ─────────────────────────────
 *
 * The conductances of a hybrid-pi are FREE — the DC Newton Jacobian already computes them, and
 * `BipolarTransistor.evaluate` and `Mosfet.evaluate` hand them back. The cost is CHARGE. A model that
 * takes the free half and skips the expensive one reports the same gain at 1 Hz and at 1 THz: a Bode
 * plot that is FLAT FOREVER, which is the claim that the user's amplifier has infinite bandwidth and
 * their transistor an infinite fT.
 *
 * That is strictly worse than the refusal it replaces. A refusal says the model does not cover this; a
 * flat Bode plot answers the question wrongly and looks like a measurement. So a `BipolarTransistor`
 * or `Mosfet` whose charge model is INCOMPLETE — see `devices.ts`'s `ChargeModelGap` — is REPORTED in
 * `unsupported` with that reason and left out of the network, exactly as it was before this file could
 * model one at all. Partial coverage is fine; silent partial coverage is not.
 *
 * "INCOMPLETE" IS PER JUNCTION AND IT IS NOT "NO PARAMETER IS SET". That distinction was got wrong
 * first: the predicate was "any charge parameter is nonzero", and a card carrying only `TR` (the
 * REVERSE transit time, whose charge is zero while the collector junction is reverse biased) or only
 * `CBD`/`CBS` (bulk junctions, and on a discrete part the bulk is tied to the source so CBS is
 * stamped between a node and itself) passed it. Both were MEASURED reporting a response identical to
 * nine significant figures from 1 Hz to 1 THz, with an empty `unsupported`: the flat Bode plot, from
 * inside the guard written to prevent it.
 *
 * The opamp macromodel is never in that position: its dominant pole IS a capacitance
 * (`OpampMacromodel.c1`), present by construction because a finite gain-bandwidth product is a
 * required parameter. Its small-signal model is therefore free of the same trap.
 *
 * ── WHAT STILL HAS NO SMALL-SIGNAL MODEL, STATED RATHER THAN APPROXIMATED ───────────────────────────
 *
 * The ideal transformer and the ideal (nullor) opamp. Both are REPORTED here with that reason and left
 * out of the network — not stamped as an open, because an element invented here would be attributed to
 * the user's part.
 *
 * A current-controlled source (SPICE F/H) whose CONTROLLER has no branch unknown in the AC network is
 * refused by name too. An inductor is the case that bites: it carries a branch in the time domain and
 * stamps 1/(jωL) as an admittance here, so there is no current to sense.
 *
 * PURE: names, indices and linearization. No DOM, no IO.
 */

import {
  AcCapacitor,
  AcCccs,
  AcCcvs,
  AcCoupledInductors,
  AcCurrentSource,
  AcInductor,
  AcResistor,
  AcVccs,
  AcVcvs,
  AcVoltageSource,
  NOISE_REFERENCE_TEMPERATURE,
  type AcCurrentSensor,
  type AcDevice,
  type Index,
} from "./ac";
import {
  junctionSmallSignal,
  stampAdmittance,
  stampVccsAc,
  type AcContext,
  type ComplexStampTarget,
  type NoiseSource,
} from "./ac";
import {
  BipolarTransistor,
  Capacitor,
  Cccs,
  Ccvs,
  CoupledInductors,
  CurrentSource,
  Diode,
  Inductor,
  Mosfet,
  OpampMacromodel,
  Resistor,
  Vccs,
  Vcvs,
  VoltageSource,
  type ChargeModelGap,
  type MosfetRegion,
} from "./devices";
import { isOperatingPointOf, operatingPoint } from "./analysis";
import { GROUND } from "./mna";
import type { Netlist } from "../model/types";
import { circuitFromNetlist, type ConvertedCircuit, type UnsupportedPart } from "./netlist-circuit";
import type { SpiceLibrary } from "./spice-model";

/**
 * A p-n junction ALREADY LINEARIZED, at a bias taken from the DC circuit that produced it.
 *
 * `ac.ts`'s own {@link AcDiode} linearizes at STAMP time, from an operating-point vector indexed by
 * the AC network's unknowns. That works when the AC device list is shaped like the DC one — which is
 * exactly what a netlist bridge cannot promise, because a capacitor carries a branch unknown at DC and
 * none in AC, an inductor likewise, and the two allocations diverge on the first reactive part. Feeding
 * the DC vector in anyway is refused by `assembleAc` on length, which is the good outcome; the bad one
 * would be two allocations that happened to be the same length.
 *
 * So the bias is applied ONCE, here, where the DC circuit is in hand and its indices are its own. What
 * comes out is a linear two-terminal element, and the network as a whole then has no operating-point
 * dependency at all.
 *
 * It is NOT a resistor in parallel with a capacitor, and the difference is entirely in the noise: a
 * junction makes SHOT noise proportional to its current, a resistor makes THERMAL noise proportional to
 * temperature over resistance. Modelling it as an AcResistor would put 4kT/R of noise where 2qI belongs
 * and the spectrum would be flat in the wrong place.
 */
class LinearizedJunction implements AcDevice {
  readonly nodes: readonly Index[];
  constructor(
    readonly ref: string,
    private readonly a: Index,
    private readonly b: Index,
    private readonly conductance: number,
    private readonly capacitance: number,
    private readonly current: number,
    private readonly model: Diode,
  ) {
    this.nodes = [a, b];
  }
  stampAc(t: ComplexStampTarget, ctx: AcContext): void {
    stampAdmittance(t, this.a, this.b, this.conductance, ctx.omega * this.capacitance);
  }
  noiseSources(): NoiseSource[] {
    const out: NoiseSource[] = [
      { kind: "shot", ref: this.ref, a: this.a, b: this.b, current: Math.abs(this.current) },
    ];
    const kf = (this.model as unknown as { kf?: number }).kf;
    if (kf !== undefined && kf > 0)
      out.push({
        kind: "flicker",
        ref: `${this.ref}:1/f`,
        a: this.a,
        b: this.b,
        kf,
        current: Math.abs(this.current),
      });
    return out;
  }
}

/**
 * A BIPOLAR TRANSISTOR AS ITS HYBRID-PI, at a bias taken from the DC circuit that produced it.
 *
 * The four conductances are the DC Newton Jacobian's own partials — `gcbe`, `gcbc`, `gbbe`, `gbbc`
 * from {@link BipolarTransistor.evaluate} — and they are stamped in EXACTLY the arrangement the DC
 * stamp uses, four VCCSs rather than the textbook "gπ from b to e, gµ from b to c". That is not
 * pedantry: `gbbc` is the base current's dependence on Vbc, and rewriting the four partials into the
 * two-resistor picture drops it. One arrangement, taken from one place.
 *
 * Cπ and Cµ come from {@link BipolarTransistor.charges} for the same reason the diode's capacitance
 * comes from `Diode.chargeAt` — computing the depletion formula and its tangent-line continuation a
 * second time here would agree in reverse bias, where nobody checks, and differ in forward bias, which
 * is where every transistor in an amplifier sits.
 *
 * NOISE IS SHOT, NOT THERMAL. A junction's noise is 2qI, and the base and collector currents each make
 * their own. The ohmic RB/RC/RE are separate {@link AcResistor}s in the network and make the thermal
 * half through machinery that already exists. Modelling gπ as a resistor instead would put 4kT/rπ
 * where 2qIB belongs — a factor of 2 at every frequency, in the element that dominates a low-noise
 * amplifier's input.
 */
class LinearizedBjt implements AcDevice {
  readonly nodes: readonly Index[];
  constructor(
    readonly ref: string,
    /** Internal collector, base and emitter — behind RC, RB and RE where those are nonzero. */
    private readonly c: Index,
    private readonly b: Index,
    private readonly e: Index,
    /** The EXTERNAL base terminal, which carries the (1 − XCJC) share of CJC to the collector. */
    private readonly bx: Index,
    private readonly p: {
      gcbe: number;
      gcbc: number;
      gbbe: number;
      gbbc: number;
      cbe: number;
      cbc: number;
      cbx: number;
      gmin: number;
      ic: number;
      ib: number;
    },
  ) {
    this.nodes = [c, b, e, bx];
  }
  stampAc(t: ComplexStampTarget, ctx: AcContext): void {
    const { gcbe, gcbc, gbbe, gbbc, gmin, cbe, cbc, cbx } = this.p;
    stampVccsAc(t, this.c, this.e, this.b, this.e, gcbe);
    stampVccsAc(t, this.c, this.e, this.b, this.c, gcbc);
    stampVccsAc(t, this.b, this.e, this.b, this.e, gbbe + gmin);
    stampVccsAc(t, this.b, this.e, this.b, this.c, gbbc);
    stampVccsAc(t, this.b, this.c, this.b, this.c, gmin);
    stampAdmittance(t, this.b, this.e, 0, ctx.omega * cbe);
    stampAdmittance(t, this.b, this.c, 0, ctx.omega * cbc);
    if (cbx > 0) stampAdmittance(t, this.bx, this.c, 0, ctx.omega * cbx);
  }
  noiseSources(): NoiseSource[] {
    return [
      {
        kind: "shot",
        ref: `${this.ref}:ib`,
        a: this.b,
        b: this.e,
        current: Math.abs(this.p.ib),
      },
      {
        kind: "shot",
        ref: `${this.ref}:ic`,
        a: this.c,
        b: this.e,
        current: Math.abs(this.p.ic),
      },
    ];
  }
}

/**
 * A MOSFET AS ITS SMALL-SIGNAL MODEL, at a bias taken from the DC circuit that produced it.
 *
 * `gm`, `gds` and `gmb` are {@link Mosfet.evaluate}'s own return values, and the five capacitances are
 * {@link Mosfet.linearize}'s. The channel's terminals follow the DEVICE's drain-source swap — a MOSFET
 * conducting backwards has its transconductance referred to the terminal currently acting as source —
 * while the CAPACITANCES stay on the fixed terminals, because an overlap is layout and does not move.
 *
 * CHANNEL NOISE IS 4kT·γ·gm WITH γ THAT DEPENDS ON THE REGION, and the region is CHECKED rather than
 * assumed. In saturation γ = 2/3, expressed as an equivalent resistance of 1.5/gm across the channel
 * so it goes through the same thermal machinery as every resistor. In TRIODE the channel is a
 * resistor and its noise is Nyquist's own 4kT·gds — an equivalent resistance of 1/gds — and the two
 * are not close: measured on an IRF540N used as a switch (VGS = 12 V into 10 Ω, VDS = 18 mV against
 * a 9 V overdrive), gm = 0.1333 S and gds = 65.75 S, so the saturation form under-reports the
 * channel noise by a factor of 740, i.e. 29 dB. A MOSFET used as a switch is the single most common
 * use of the part class, so that is not a corner case.
 *
 * This is law L4 — a specialised method must PROVE its precondition — and it is why
 * {@link Mosfet.linearize} carries `region` out. It was a PROSE precondition in this docblock for
 * exactly one revision ("CHANNEL NOISE IS 4kT·(2/3)·gm in saturation") with nothing checking it, and
 * `LinearizedMosfet` was not even handed the region it would have needed to check.
 *
 * In CUTOFF there is no channel and no source is emitted; that is the honest answer rather than a
 * zero-conductance resistor. It is NOT shot noise in any region: there is no junction in the channel.
 * Flicker noise is absent because KF is not a parameter of this Level-1, and a 1/f corner invented
 * here would be attributed to the user's part.
 */
class LinearizedMosfet implements AcDevice {
  readonly nodes: readonly Index[];
  constructor(
    readonly ref: string,
    /** The node currently acting as drain, and as source — after the device's own Vds < 0 swap. */
    private readonly dn: Index,
    private readonly sn: Index,
    private readonly g: Index,
    private readonly bulk: Index,
    /** Fixed internal drain and source, which the capacitances hang off regardless of the swap. */
    private readonly d0: Index,
    private readonly s0: Index,
    private readonly p: {
      gm: number;
      gds: number;
      gmb: number;
      gmin: number;
      /** The channel's operating region, straight from {@link Mosfet.linearize}. Sets γ. */
      region: MosfetRegion;
      cgs: number;
      cgd: number;
      cgb: number;
      cbd: number;
      cbs: number;
    },
  ) {
    this.nodes = [dn, sn, g, bulk, d0, s0];
  }
  stampAc(t: ComplexStampTarget, ctx: AcContext): void {
    const { gm, gds, gmb, gmin, cgs, cgd, cgb, cbd, cbs } = this.p;
    const w = ctx.omega;
    stampVccsAc(t, this.dn, this.sn, this.g, this.sn, gm);
    stampAdmittance(t, this.dn, this.sn, gds + gmin, 0);
    if (gmb !== 0) stampVccsAc(t, this.dn, this.sn, this.bulk, this.sn, gmb);
    if (cgs > 0) stampAdmittance(t, this.g, this.s0, 0, w * cgs);
    if (cgd > 0) stampAdmittance(t, this.g, this.d0, 0, w * cgd);
    if (cgb > 0) stampAdmittance(t, this.g, this.bulk, 0, w * cgb);
    if (cbd > 0) stampAdmittance(t, this.bulk, this.d0, 0, w * cbd);
    if (cbs > 0) stampAdmittance(t, this.bulk, this.s0, 0, w * cbs);
  }
  noiseSources(ctx: AcContext): NoiseSource[] {
    // THE PRECONDITION, CHECKED. See the class docblock: γ is 2/3 of gm in saturation and 1·gds in
    // triode, and there is no channel at all in cutoff.
    const resistance = (() => {
      switch (this.p.region) {
        case "saturation":
          return this.p.gm > 0 ? 1.5 / this.p.gm : null;
        case "triode":
          return this.p.gds > 0 ? 1 / this.p.gds : null;
        case "cutoff":
          return null;
      }
    })();
    if (resistance === null) return [];
    return [
      {
        kind: "thermal",
        ref: `${this.ref}:channel`,
        a: this.dn,
        b: this.sn,
        resistance,
        temperature: ctx.temperature,
      },
    ];
  }
}

/**
 * THE OPAMP MACROMODEL AS ITS SMALL-SIGNAL MODEL — and the only one of the three that cannot be built
 * without capacitance, because its capacitance is the model.
 *
 * `OpampMacromodel` already carries C1 = 1/(2π·(GBW/A0)·R1): a finite gain-bandwidth product is a
 * required parameter, so the dominant pole exists by construction and there is no "conductances but no
 * charge" state to refuse. The roll-off in a Bode plot from this element is the part's published GBW
 * and not an artefact of anything here.
 *
 * The output stage's slope is taken from the DC solve, so an amplifier PINNED AT A RAIL reports very
 * nearly zero small-signal gain. That is the honest answer — the circuit really has stopped amplifying
 * — and it is the one thing this element says that a two-port template could not.
 *
 * NO NOISE SOURCES, deliberately: see {@link OpampMacromodel.gm}. The gm/R1 split is a scale choice, so
 * a thermal source on R1 would report an input-referred noise density chosen by that split rather than
 * by the part. `noiseAnalysis`'s `extraSources` is where a published en/in belongs.
 */
class LinearizedOpamp implements AcDevice {
  readonly nodes: readonly Index[];
  constructor(
    readonly ref: string,
    private readonly p: Index,
    private readonly n: Index,
    private readonly out: Index,
    /** The gain node, allocated by this bridge — the DC circuit's own index is a different build. */
    private readonly n1: Index,
    private readonly m: OpampMacromodel,
    /** The output stage's clip slope at the DC operating point: 1 in the linear region. */
    private readonly slope: number,
  ) {
    this.nodes = [p, n, out, n1];
  }
  stampAc(t: ComplexStampTarget, ctx: AcContext): void {
    const m = this.m;
    stampVccsAc(t, GROUND, this.n1, this.p, this.n, m.gm);
    if (Number.isFinite(m.cmrr)) {
      const gcm = m.gm / m.cmrr;
      t.addA(this.n1, this.p, -gcm / 2);
      t.addA(this.n1, this.n, -gcm / 2);
    }
    stampAdmittance(t, this.p, this.n, 1 / m.rin, 0);
    stampAdmittance(t, this.n1, GROUND, 1 / m.r1, ctx.omega * m.c1);
    const go = 1 / m.rout;
    stampAdmittance(t, this.out, GROUND, go, 0);
    stampVccsAc(t, GROUND, this.out, this.n1, GROUND, this.slope * go);
  }
}

/** How hard one independent source is driven in the small-signal analysis. */
export interface AcDrive {
  magnitude: number;
  phaseDeg?: number;
}

export interface AcBuildOptions {
  /**
   * Which sources are excited, by reference designator. Anything not named is switched OFF — see the
   * header on why that is the physics and not a default.
   */
  drive?: Readonly<Record<string, AcDrive>>;
  /**
   * A DC solve to reuse instead of running one. The circuit and the vector travel TOGETHER because
   * they are only meaningful together — see the header. Pass `{ circuit: prior.dc, x: prior.bias }`
   * from an earlier build, or leave it out and let this solve.
   */
  bias?: {
    circuit: ConvertedCircuit;
    /**
     * A vector THAT CIRCUIT produced. Checked at runtime against `analysis.ts`'s solution registry —
     * the two fields travelling together is a shape, not a guarantee, and the mismatched pair is one
     * type-correct line away.
     */
    x: Float64Array;
  };
  /** Absolute temperature, kelvin. Only the junction linearization uses it. */
  temperature?: number;
  /**
   * A vendor SPICE library, passed straight through to {@link circuitFromNetlist}.
   *
   * Ignored when `bias` is given, because the DC circuit came from somewhere that already decided —
   * building a second one here from different sources is exactly the "two views of one circuit" the
   * `bias` field exists to prevent.
   */
  spice?: SpiceLibrary;
}

export interface AcNetwork {
  devices: AcDevice[];
  nodeNames: readonly string[];
  /** Net name → node index. THE SAME MAPPING the DC circuit uses; see the header. */
  nodeIndex: ReadonlyMap<string, Index>;
  /**
   * Total unknowns including the internal nodes ohmic resistances need. Always ≥ the DC circuit's
   * node count, and the extra indices sit above every net so an operating-point vector still reads.
   */
  nodeCount: number;
  byRef: ReadonlyMap<string, AcDevice>;
  /** Everything the DC conversion refused, PLUS everything with no small-signal model. */
  unsupported: UnsupportedPart[];
  /** The DC circuit this was derived from. Its devices are BOUND — a solve has run against them. */
  dc: ConvertedCircuit;
  /** The operating point every nonlinear device was linearized about, or null if there were none. */
  bias: Float64Array | null;
}

const NO_SMALL_SIGNAL_MODEL =
  `has no small-signal model in this engine. ac.ts models R, L, C, the CPE, both independent ` +
  `sources, all four controlled sources, a p-n junction, a BJT, a MOSFET and an opamp macromodel; ` +
  `an element assembled here would be one this file invented and attributed to your part.`;

/**
 * The refusal that makes "both halves or neither" a property of the shipped code rather than a rule
 * somebody remembers. See the module header: conductances without charge report a flat Bode plot,
 * which is a WORSE answer than saying nothing.
 */
function incompleteChargeModel(kind: string, gap: ChargeModelGap): string {
  return (
    `is a ${kind} with NO charge storage across one of its junctions — ${gap.missing} ` +
    `${gap.missing.includes(" and ") ? "are" : "is"} zero, so ${gap.effect}. A small-signal model ` +
    `built from it would report very nearly the same gain at 1 Hz as at 1 THz; that Bode plot is ` +
    `flat forever, and it is the claim that the part has infinite bandwidth. The conductances alone ` +
    `are free (the DC Newton Jacobian already computes them) and they are the half that is WORSE ` +
    `than this refusal, so the part is left out of the AC network exactly as it was before this ` +
    `engine could model one. Give the part a model card that carries the charge parameters, or use ` +
    `a curated part that has them.`
  );
}

/**
 * Turn a netlist into the small-signal network `acSweep`, `portImpedance` and `noiseAnalysis` take.
 *
 * Nonlinear parts need `options.op`. Pass the vector from `operatingPoint(network.dc)` — the node
 * numbering is shared, which is the whole reason this is derived from the DC circuit rather than built
 * beside it.
 */
export function acNetworkFromNetlist(netlist: Netlist, options: AcBuildOptions = {}): AcNetwork {
  const dc =
    options.bias?.circuit ??
    circuitFromNetlist(netlist, { ...(options.spice ? { spice: options.spice } : {}) });
  const unsupported: UnsupportedPart[] = [...dc.unsupported];
  const devices: AcDevice[] = [];
  const byRef = new Map<string, AcDevice>();
  const temperature = options.temperature ?? NOISE_REFERENCE_TEMPERATURE;
  const drive = options.drive ?? {};
  // The bias, solved here unless one was handed back. `operatingPoint` binds the circuit's devices,
  // which is what makes a diode's internal-node index readable at all.
  const needsBias = dc.devices.some((d) => (d as { nonlinear?: boolean }).nonlinear === true);
  // A BIAS FROM ANOTHER BUILD IS REFUSED, not reconciled. `bias` carries the circuit and the vector
  // together so a caller cannot forget one, but a shape is not a guarantee: `{ circuit: a.dc, x:
  // b.bias }` type-checks, and it returns a Bode plot that is silently about a different operating
  // point — the plausible-wrong-answer class this whole path exists to kill. A LENGTH check cannot
  // see it (two builds of one netlist are index-identical), so the question asked is the only one
  // that means anything: did THIS circuit produce THIS vector.
  if (options.bias && !isOperatingPointOf(options.bias.circuit, options.bias.x))
    throw new Error(
      `the operating point offered in \`bias\` is not a solution of the circuit offered beside it. A ` +
        `solution vector is indexed by the unknowns ONE build allocated — a transistor's internal ` +
        `base node exists only because that build allocated it — so a vector from a different build ` +
        `is not stale, it is meaningless: the junction would linearize at 0 V into an 18 MΩ open and ` +
        `the sweep would report a plausible answer about a circuit nobody asked about. Pass ` +
        `\`{ circuit: prior.dc, x: prior.bias }\` from ONE earlier build, or omit \`bias\` and let this ` +
        `solve.`,
    );
  const op = options.bias ? options.bias.x : needsBias ? operatingPoint(dc).x : null;
  // Internal nodes for the ohmic resistances the small-signal network needs. They sit ABOVE every net
  // index, so the operating-point vector — which is indexed by net node — is never shadowed.
  let nextNode = dc.nodeCount;

  const valueOf = new Map(netlist.components.map((c) => [c.ref, c.value]));
  /** The current-controlled sources, resolved after every other element exists. See the second pass. */
  const currentControlled: { ref: string; device: Ccvs | Cccs; a: Index; b: Index }[] = [];
  const refuse = (ref: string, reason: string) =>
    unsupported.push({ ref, value: valueOf.get(ref) ?? "", reason });

  for (const device of dc.devices) {
    const ref = (device as { ref?: string }).ref ?? "";
    const [a = GROUND, b = GROUND] = device.nodes;
    let ac: AcDevice | null = null;

    if (device instanceof Resistor) {
      ac = new AcResistor(ref, a, b, device.resistance);
    } else if (device instanceof Capacitor) {
      ac = new AcCapacitor(ref, a, b, device.capacitance);
    } else if (device instanceof Inductor) {
      ac = new AcInductor(ref, a, b, device.inductance);
    } else if (device instanceof CoupledInductors) {
      const [a1 = GROUND, b1 = GROUND, a2 = GROUND, b2 = GROUND] = device.nodes;
      ac = new AcCoupledInductors(ref, a1, b1, a2, b2, device.l1, device.l2, device.coupling);
    } else if (device instanceof VoltageSource) {
      const d = drive[ref];
      ac = new AcVoltageSource(ref, a, b, d?.magnitude ?? 0, d?.phaseDeg ?? 0);
    } else if (device instanceof CurrentSource) {
      const d = drive[ref];
      ac = new AcCurrentSource(ref, a, b, d?.magnitude ?? 0, d?.phaseDeg ?? 0);
    } else if (device instanceof Vcvs) {
      const [c = GROUND, d = GROUND] = device.nodes.slice(2);
      ac = new AcVcvs(ref, a, b, c, d, device.gain);
    } else if (device instanceof Vccs) {
      const [c = GROUND, d = GROUND] = device.nodes.slice(2);
      ac = new AcVccs(ref, a, b, c, d, device.gm);
    } else if (device instanceof Ccvs || device instanceof Cccs) {
      // DEFERRED TO A SECOND PASS, and that is L2 rather than tidiness: a reference is a dependency
      // EDGE, so resolving one against a map that is still being filled makes the answer depend on
      // the order the netlist happened to list its parts in. `netlist-circuit.ts` deliberately
      // removed exactly that dependence from the DC path ("a converter that depended on the order
      // would work on one vendor's file and not on another's") and this path reintroduced it.
      currentControlled.push({ ref, device, a, b });
    } else if (device instanceof BipolarTransistor) {
      if (op === null) {
        refuse(ref, `${ref} is nonlinear and no DC operating point is available.`);
      } else if (device.chargeModelGap !== null) {
        refuse(ref, `${ref} ${incompleteChargeModel("bipolar transistor", device.chargeModelGap)}`);
      } else {
        // The ohmic terminal resistances stay REAL resistors on REAL internal nodes, mirroring the DC
        // model. Folding them into the linearization would be exact for the stamp and wrong for the
        // noise: RB makes thermal noise at the input, which is what sets a low-noise stage's NF.
        const [cx = GROUND, bx = GROUND, ex = GROUND] = device.nodes;
        const cInt = device.rc > 0 ? nextNode++ : cx;
        const bInt = device.rb > 0 ? nextNode++ : bx;
        const eInt = device.re > 0 ? nextNode++ : ex;
        if (device.rc > 0) devices.push(new AcResistor(`${ref}:rc`, cx, cInt, device.rc));
        if (device.rb > 0) devices.push(new AcResistor(`${ref}:rb`, bx, bInt, device.rb));
        if (device.re > 0) devices.push(new AcResistor(`${ref}:re`, ex, eInt, device.re));
        // The bias is across the JUNCTIONS, not the terminals — see BipolarTransistor.junctionVoltages.
        const v = device.junctionVoltages(op);
        const j = device.evaluate(v.vbe, v.vbc);
        const q = device.charges(v.vbe, v.vbc, v.vbx);
        ac = new LinearizedBjt(ref, cInt, bInt, eInt, bx, {
          gcbe: j.gcbe,
          gcbc: j.gcbc,
          gbbe: j.gbbe,
          gbbc: j.gbbc,
          cbe: q.cbe,
          cbc: q.cbc,
          cbx: q.cbx,
          gmin: device.gmin,
          ic: j.ic,
          ib: j.ib,
        });
      }
    } else if (device instanceof Mosfet) {
      if (op === null) {
        refuse(ref, `${ref} is nonlinear and no DC operating point is available.`);
      } else if (device.chargeModelGap !== null) {
        refuse(ref, `${ref} ${incompleteChargeModel("MOSFET", device.chargeModelGap)}`);
      } else {
        const [dx = GROUND, gx = GROUND, sx = GROUND, bulk = GROUND] = device.nodes;
        const dInt = device.rd > 0 ? nextNode++ : dx;
        const sInt = device.rs > 0 ? nextNode++ : sx;
        if (device.rd > 0) devices.push(new AcResistor(`${ref}:rd`, dx, dInt, device.rd));
        if (device.rs > 0) devices.push(new AcResistor(`${ref}:rs`, sx, sInt, device.rs));
        const lin = device.linearize(op);
        ac = new LinearizedMosfet(
          ref,
          lin.reversed ? sInt : dInt,
          lin.reversed ? dInt : sInt,
          gx,
          bulk,
          dInt,
          sInt,
          {
            gm: lin.gm,
            gds: lin.gds,
            gmb: lin.gmb,
            gmin: device.gmin,
            region: lin.region,
            cgs: lin.cgs,
            cgd: lin.cgd,
            cgb: lin.cgb,
            cbd: lin.cbd,
            cbs: lin.cbs,
          },
        );
      }
    } else if (device instanceof OpampMacromodel) {
      if (op === null) {
        refuse(ref, `${ref} is nonlinear and no DC operating point is available.`);
      } else {
        const [pn = GROUND, nn = GROUND, out = GROUND] = device.nodes;
        ac = new LinearizedOpamp(ref, pn, nn, out, nextNode++, device, device.outputSlope(op));
      }
    } else if (device instanceof Diode) {
      if (op === null) {
        // Unreachable through the public entry point — a Diode reports `nonlinear`, so `needsBias` is
        // true and a solve ran. It stays as a refusal rather than a `!` because the alternative to
        // this branch is linearizing at 0 V, which is an 18-megohm open reported as a diode.
        refuse(
          ref,
          `is nonlinear and no DC operating point is available. A diode has no impedance — only a ` +
            `slope at a bias — so linearizing about an unstated point would invent the answer.`,
        );
      } else {
        // ── The bias is across the JUNCTION, not across the terminals ─────────────────────────────
        // With RS > 0 those differ by the ohmic drop, and a 1N4148 at a milliamp drops ~26 mV across
        // its bulk resistance — one whole e-fold. Linearizing from the terminal voltage therefore
        // biases the junction about a point it is not at and returns a slope that is smoothly and
        // plausibly wrong. It cost a test failure of 1.3% here, which is exactly small enough to have
        // been waved through as "tolerance".
        const vj = device.junctionVoltage(op);
        // The capacitance is evaluated BY THE DC MODEL, at that bias. Computing it here would be a
        // second implementation of the depletion formula and its tangent-line continuation above
        // FC·VJ — the kind of duplicate that agrees in reverse bias, where nobody checks, and differs
        // in forward, where the diffusion term dominates.
        const ss = junctionSmallSignal(vj, { is: device.is, emission: device.n }, temperature);
        const cj = device.chargeAt(vj).c;
        // RS is kept as a REAL series resistor on a REAL internal node, mirroring the DC model rather
        // than folding it into one admittance. Folding is exact for the stamp and wrong for the noise:
        // the bulk resistance makes THERMAL noise and the junction makes SHOT noise, and they sit at
        // different places in the network. Keeping the node keeps both right through machinery that
        // already exists.
        const anode = device.rs > 0 ? nextNode++ : a;
        if (device.rs > 0) devices.push(new AcResistor(`${ref}:rs`, a, anode, device.rs));
        ac = new LinearizedJunction(ref, anode, b, ss.conductance, cj, ss.current, device);
      }
    } else {
      refuse(ref, `${ref} ${NO_SMALL_SIGNAL_MODEL}`);
    }

    if (ac) {
      devices.push(ac);
      byRef.set(ref, ac);
    }
  }

  // ── The deferred current-controlled sources ───────────────────────────────────────────────────
  //
  // The AC network's branch layout is NOT the DC one, so the controller must be resolved to its AC
  // counterpart. An inductor is the case that bites: it owns a branch in the time domain and is an
  // admittance here, so there is no current left to sense and this is a refusal by name.
  // An H may sense an H, so the pass runs to a FIXED POINT rather than once: resolving in list order
  // would make a chain work or not work depending on which end the netlist listed first, which is the
  // same order dependence in a smaller disguise.
  let pending = currentControlled;
  for (;;) {
    const stillPending: typeof pending = [];
    for (const entry of pending) {
      const { ref, device, a, b } = entry;
      const sensor = acSensor(byRef.get(device.control.ref));
      if (sensor === null) {
        stillPending.push(entry);
        continue;
      }
      const ac =
        device instanceof Ccvs
          ? new AcCcvs(ref, a, b, sensor, device.transresistance)
          : new AcCccs(ref, a, b, sensor, device.gain);
      devices.push(ac);
      byRef.set(ref, ac);
    }
    if (stillPending.length === pending.length) {
      for (const { ref, device } of stillPending)
        refuse(
          ref,
          `${ref} is controlled by the current through "${device.control.ref}", which has no branch ` +
            `unknown in the small-signal network. A capacitor and an inductor both carry their own ` +
            `current in the time domain and neither does here — an inductor is one admittance — so ` +
            `there is nothing to sense. Sense a series voltage source instead.`,
        );
      break;
    }
    pending = stillPending;
  }

  // A drive naming a part that is not an independent source is a typo with a silent failure mode: the
  // analysis runs, every source is off, and the answer is identically zero at every frequency. Which
  // looks like a broken circuit rather than a broken argument.
  for (const ref of Object.keys(drive)) {
    const d = byRef.get(ref);
    if (d instanceof AcVoltageSource || d instanceof AcCurrentSource) continue;
    throw new Error(
      `drive names "${ref}", which is ${d ? "not an independent source" : "not a part in this netlist"}. ` +
        `Every other source is switched off, so this would have swept a network with no excitation ` +
        `and reported zero at every frequency.`,
    );
  }

  return {
    devices,
    nodeCount: nextNode,
    nodeNames: dc.nodeNames ?? [],
    nodeIndex: dc.nodeIndex,
    byRef,
    unsupported,
    dc,
    bias: op,
  };
}

/**
 * The AC counterpart of a DC current sensor, or null when the element has no branch unknown here.
 *
 * The list is short on purpose and is a claim about the AC network's LAYOUT rather than about the DC
 * one: only an element whose constitutive law is a ROW owns a current in this network.
 */
function acSensor(d: AcDevice | undefined): AcCurrentSensor | null {
  if (d instanceof AcVoltageSource || d instanceof AcVcvs || d instanceof AcCcvs) return d;
  return null;
}
