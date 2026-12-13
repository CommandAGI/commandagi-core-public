/**
 * MODEL LIBRARY — real parts, by the number printed on the schematic, supplying the parameters
 * `./devices.ts` already accepts.
 *
 * This file is DATA. It writes no physics: every entry is a set of values for `DiodeParams`,
 * `BjtParams`, `MosfetParams` or `OpampParams`, and the models that consume them are shipped and
 * unchanged. What it adds is the one thing a parameter table normally throws away — WHERE EACH NUMBER
 * CAME FROM, in a form a consumer can read at runtime.
 *
 * ── WHY PROVENANCE IS THE POINT, AND NOT A COMMENT ──────────────────────────────────────────────────
 *
 * `netlist-circuit.ts` builds every `D…` with the DEFAULT diode model and records that in
 * `unsupported`: "simulated with the DEFAULT diode model". That caveat is the honest thing to do,
 * because a 1N4148 and a 1N5817 differ by half a volt of forward drop and substituting one for the
 * other produces a wrong answer that looks like a measurement. A library that replaced that caveat
 * with an INVENTED saturation current would be a regression, not an improvement: the caller would stop
 * being warned while the number stayed made up.
 *
 * So every part carries a {@link Provenance} — a {@link Confidence} plus the source it came from — and
 * any individual parameter that is weaker than the part as a whole carries its own override in
 * {@link PartModelBase.parameterProvenance}. A consumer that wants to say "this diode was simulated
 * with a published 1N4148 model" and "this one was simulated with a curve fit" can tell them apart
 * with {@link provenanceFor}, at runtime, without reading this file.
 *
 * The four levels, in decreasing strength:
 *
 *   datasheet       The number is published. Either a manufacturer SPICE model card, or a parameter
 *                   the datasheet states directly (a breakdown voltage, a gain-bandwidth product).
 *   fitted          SOLVED from published behaviour: the model equation was inverted at a datasheet
 *                   I-V or R-on point to get this parameter. Reproducible arithmetic on a published
 *                   number, not a guess — and every fit names the points it was fitted to.
 *   typical-family  Borrowed from a sibling part that shares the die (1N4007's junction is 1N4001's;
 *                   only the breakdown differs, which is how the family is actually binned).
 *   estimated       An educated guess. Nothing published backs it. These are named individually and
 *                   there are deliberately few of them; a consumer that cannot tolerate one should
 *                   check for it rather than trust the part.
 *
 * ── THE LOOKUP MUST MISS ────────────────────────────────────────────────────────────────────────────
 *
 * {@link lookupPart} returns `undefined` for anything it does not know, and NEVER a nearest match.
 * Handing back a 1N4001 when asked for an unknown part is precisely the silent substitution the
 * `unsupported` caveat exists to prevent — the caller would get a confident forward voltage for a
 * component nobody in this file has ever seen. A miss is what keeps the caveat.
 *
 * Case, separators and packaging suffixes are normalised because they are noise: `1n4148w-7-f`,
 * `1N4148W` and `1N4148` are one die in three packages. Grade and topology suffixes are NOT, and the
 * suffix allowlist is deliberately short for one concrete reason: **`BAT54S`, `BAT54A` and `BAT54C`
 * are DUAL-die parts** (series, common-anode, common-cathode), so a stripper that removed a trailing
 * `S` would hand back one diode where the package contains two. Everything that is genuinely the same
 * die under another name is listed as an explicit alias instead.
 *
 * ── WHAT THE SHIPPED MODELS CANNOT EXPRESS, STATED HERE RATHER THAN DISCOVERED ───────────────────────
 *
 * These are limits of `devices.ts`, not of the data, and each one is repeated on the affected parts:
 *
 *   • ONE EMISSION COEFFICIENT FOR TWO EXPONENTIALS. `Diode` uses `n` for the forward branch AND the
 *     breakdown branch. A zener's dynamic impedance at Izt implies an effective N of 5-7 (1N4740A:
 *     Zzt = 7 Ω at 25 mA is N ≈ 6.8), while its forward drop implies N ≈ 1.6. Both cannot be right.
 *     These models keep N forward-correct, so **every zener here is stiffer at its knee than the real
 *     part** and `Zzt` is recorded in the anchors as a number the model does not reproduce.
 *   • NO SLEW RATE. `OpampMacromodel` says so in its own header: the output follows the dominant pole
 *     with no large-signal current limit, so a step comes out exponential where a real part ramps.
 *     Every slew rate here is therefore RECORDED AND UNUSED — it is in {@link OpampAnchors} so it is
 *     already there when the model gains a limiter, and a large-signal timing answer from these parts
 *     is optimistic today. This is the loudest caveat in the file.
 *   • ONE RAIL KNEE FOR TWO ASYMMETRIC RAILS. An LM358 swings to within ~20 mV of V− and ~1.5 V of V+.
 *     `OpampParams` has a single `railKnee`. The library works around it by setting `vsp`/`vsn` to the
 *     datasheet OUTPUT SWING LIMITS rather than the supply pins (see {@link opampParamsAt}), which
 *     reproduces the asymmetry exactly and costs the ability to ask "how close to the rail is it".
 *   • NO MOSFET GEOMETRY. `MosfetParams` needs W and L, and a power MOSFET datasheet publishes
 *     neither. Every MOSFET here uses W = L = 1 µm as a PLACEHOLDER and puts the whole fitted
 *     transconductance in `kp`, so `beta = kp`. The gate capacitances are per-metre on the card
 *     (`cgso`, `cgdo`) and inherit the same placeholder, so `cgso · W` is the datasheet farads only
 *     because W is exactly 1 µm. Do not read W, L, KP, CGSO or CGDO here as physical.
 *   • NO SUBTHRESHOLD. Inherited from the Level-1 MOSFET; nothing here makes it leakier than it is.
 *   • CHARGE STORAGE IS PER PART AND IT IS NOT UNIVERSAL. `devices.ts` models CJE/CJC/TF/TR on a BJT
 *     and CGSO/CGDO/CGBO/CBD/CBS on a MOSFET, so a part whose card or data sheet PUBLISHES those
 *     carries them and has a finite fT. A part whose capacitances are not published KEEPS THE CAVEAT
 *     and gets no invented number — and an AC analysis then REFUSES it rather than reporting a Bode
 *     plot that is flat forever. That refusal is the point: a family-typical capacitance wearing this
 *     part's `datasheet` confidence would make the honest-caveat property worthless for every part at
 *     once.
 *   • TEMPERATURE. `devices.ts` defaults to 300 K; datasheets specify 25 °C = 298.15 K. That is a
 *     0.62% difference in kT/q, so a forward drop computed here runs ~1-4 mV above a 25 °C datasheet
 *     value at the same current. Below every tolerance in this file, and stated so nobody rediscovers
 *     it as a discrepancy.
 *
 * ── HOW A CONSUMER USES THIS ────────────────────────────────────────────────────────────────────────
 *
 * `circuitFromNetlist` reads a `D…` component's value as a model NAME. The join is two lines: look the
 * value up, and if it hits, build the `Diode` with `literals(part)` and drop the caveat; if it misses,
 * keep the default model and keep the caveat exactly as it reads today. This file does not perform
 * that join — it is the half that can be tested against physics on its own.
 *
 * PURE: data and string handling. No DOM, no IO, no `Math.random`. Deterministic.
 */

import type { BjtParams, DiodeParams, MosfetParams, OpampParams } from "./devices";

import { literals } from "@commandagi/document/graph";
// ── Provenance ──────────────────────────────────────────────────────────────────────────────────────

/** How strongly a number is backed. See the header for what each level means and does not mean. */
export type Confidence = "datasheet" | "fitted" | "typical-family" | "estimated";

/** Where a number came from. `source` is a specific document or a specific derivation, never "typical". */
export interface Provenance {
  readonly confidence: Confidence;
  /** The document, model card or derivation. Specific enough to be checked by someone else. */
  readonly source: string;
  /** Why this level and not a stronger one, when that is not obvious. */
  readonly note?: string;
}

/** The four device families this library supplies parameters for. */
export type PartKind = "diode" | "bjt" | "mosfet" | "opamp";

export interface PartModelBase {
  /** Canonical part number, as printed on the part. */
  readonly part: string;
  readonly kind: PartKind;
  readonly description: string;
  /**
   * Other part numbers that are THE SAME DIE. Every alias is a deliberate claim, not a spelling
   * variant — packaging and RoHS suffixes are handled by normalisation and do not belong here.
   */
  readonly aliases: readonly string[];
  /** The provenance of the model as a whole. Individual parameters may be weaker; see below. */
  readonly provenance: Provenance;
  /**
   * Per-parameter overrides, keyed by the parameter name in the params object. A parameter with no
   * entry here inherits {@link provenance}. Keys are validated against the params object at module
   * load, so a renamed parameter cannot leave a stale provenance claim pointing at nothing.
   */
  readonly parameterProvenance: Readonly<Record<string, Provenance>>;
  /** What this model cannot say. Read by a consumer, not decoration. */
  readonly limitations: readonly string[];
}

/** The provenance of one parameter: its own override if it has one, otherwise the part's. */
export function provenanceFor(model: PartModelBase, parameter: string): Provenance {
  const own = model.parameterProvenance[parameter];
  return own ?? model.provenance;
}

/** True when every parameter of this model is backed by a published document. */
export function isFullyDatasheetBacked(model: PartModelBase): boolean {
  if (model.provenance.confidence !== "datasheet") return false;
  return Object.values(model.parameterProvenance).every((p) => p.confidence === "datasheet");
}

/** Every parameter of this model whose confidence is at or below the given level. */
export function weakParameters(model: PartModelBase, atOrBelow: Confidence): string[] {
  const order: readonly Confidence[] = ["datasheet", "fitted", "typical-family", "estimated"];
  const limit = order.indexOf(atOrBelow);
  const out: string[] = [];
  for (const [name, prov] of Object.entries(model.parameterProvenance)) {
    if (order.indexOf(prov.confidence) >= limit) out.push(name);
  }
  return out.sort();
}

// ── Published behaviour, as anchors ─────────────────────────────────────────────────────────────────
//
// An anchor is a DATASHEET CLAIM the simulated part must reproduce. It is separate from the parameters
// on purpose: the parameters are inputs to a model and the anchors are the published outputs, so a
// test that compares one to the other is comparing this library against a document rather than against
// itself. Where a datasheet number is one the shipped model CANNOT reproduce (a zener's Zzt, an
// opamp's slew rate), it is still recorded — with the limitation that says so.

/** A forward-conduction point: a stated current and the voltage band the part is published to hold. */
export interface ForwardAnchor {
  /** Test current, amps. */
  readonly current: number;
  /** Lower and upper bound of the acceptable forward drop, volts. */
  readonly vfMin: number;
  readonly vfMax: number;
  readonly source: string;
}

/** A reverse-breakdown point, for zeners. */
export interface ZenerAnchor {
  /** Zener test current Izt, amps. */
  readonly current: number;
  readonly vzMin: number;
  readonly vzMax: number;
  /**
   * Dynamic impedance at Izt, ohms — RECORDED AND NOT REPRODUCED. `DiodeParams` has one emission
   * coefficient for both exponentials, so a knee this soft would wreck the forward drop. See header.
   */
  readonly zztOhms: number;
  readonly source: string;
}

export interface DiodeAnchors {
  readonly forward: readonly ForwardAnchor[];
  readonly zener?: ZenerAnchor;
}

/** A current-gain point: the datasheet's hFE band at a stated collector current and Vce. */
export interface HfeAnchor {
  /** Collector current, amps (magnitude — a PNP's is quoted as a magnitude too). */
  readonly ic: number;
  /** Collector-emitter voltage, volts (magnitude). */
  readonly vce: number;
  readonly min: number;
  readonly max: number;
  readonly source: string;
}

/**
 * The transition frequency, as a data sheet publishes it: a MINIMUM at a stated bias, measured by
 * taking |hfe| at a stated frequency and multiplying.
 *
 * It is the single best anchor a charge model has — published, and a direct consequence of the
 * capacitances, so a model with no charge storage gets it INFINITELY wrong rather than slightly wrong.
 * `minHz` is what the part is guaranteed to exceed; `ceilingHz` is the transit-time ceiling
 * 1/(2π·TF), which no combination of depletion capacitances can beat and which therefore bounds the
 * answer from above. Between them is a two-sided window on a number a data sheet only bounds below.
 */
export interface FtAnchor {
  /** Collector current at the measurement, amps. */
  readonly ic: number;
  /** Collector-emitter voltage, volts. */
  readonly vce: number;
  /** The frequency |hfe| is measured at, Hz. fT is that reading times this. */
  readonly measuredAtHz: number;
  readonly minHz: number;
  readonly source: string;
}

/** Cobo/Cibo: the junction capacitances a small-signal data sheet publishes, as MAXIMA. */
export interface BjtCapacitanceAnchor {
  /** Collector-base reverse voltage at which Cobo is quoted, volts. */
  readonly vcb: number;
  readonly coboMaxF: number;
  /** Emitter-base reverse voltage at which Cibo is quoted, volts. */
  readonly veb: number;
  readonly ciboMaxF: number;
  readonly source: string;
}

export interface BjtAnchors {
  readonly hfe: readonly HfeAnchor[];
  /** Present only on a part whose charge parameters are published. See {@link FtAnchor}. */
  readonly ft?: FtAnchor;
  readonly capacitance?: BjtCapacitanceAnchor;
  /** Base-emitter turn-on voltage at a stated collector current, volts (magnitude). */
  readonly vbeOn?: {
    readonly ic: number;
    readonly vce: number;
    readonly min: number;
    readonly max: number;
    readonly source: string;
  };
}

/** An on-resistance point, measured the way a datasheet measures it: a forced current, at a stated Vgs. */
export interface RdsOnAnchor {
  /** Gate-source drive, volts (magnitude). */
  readonly vgs: number;
  /** Forced drain current, amps (magnitude). */
  readonly id: number;
  /** Published MAXIMUM on-resistance at this point, ohms. */
  readonly maxOhms: number;
  readonly source: string;
}

/**
 * Ciss / Coss / Crss as a power-MOSFET data sheet publishes them: at ONE bias, at 1 MHz.
 *
 * Ciss = Cgs + Cgd, Crss = Cgd, Coss = Cds + Cgd. This library models Cgs and Cgd as CONSTANT overlap
 * capacitances taken at this one point, which is exactly right at this point and optimistic below it —
 * a real part's Crss rises by an order of magnitude as Vds falls toward zero, and that rise IS the
 * Miller plateau. Cds is left at zero rather than fitted through a depletion law from a single
 * published point; see the part's limitations.
 */
export interface MosfetCapacitanceAnchor {
  /** Drain-source voltage the three capacitances are quoted at, volts. */
  readonly vds: number;
  readonly cissF: number;
  readonly cossF: number;
  readonly crssF: number;
  readonly source: string;
}

export interface MosfetAnchors {
  /** Present only on a part whose capacitances are published. */
  readonly capacitance?: MosfetCapacitanceAnchor;
  /** Vgs(th) band, volts (magnitude), at the datasheet's stated measuring current. */
  readonly vgsTh: {
    readonly min: number;
    readonly max: number;
    /** The current at which the datasheet defines threshold, amps. Usually 250 µA. */
    readonly idTest: number;
    readonly source: string;
  };
  readonly rdsOn: readonly RdsOnAnchor[];
}

export interface OpampAnchors {
  /** Gain-bandwidth product, Hz. */
  readonly gbwHz: number;
  /**
   * Slew rate, V/µs — RECORDED AND NOT MODELLED. `OpampMacromodel` has no large-signal current limit,
   * so this number does nothing today. It is here so it is already correct when the model gains one,
   * and so a caller can refuse a large-signal timing question it knows the model cannot answer.
   */
  readonly slewRateVPerUs: number;
  /** Open-loop DC gain, V/V. */
  readonly aol: number;
  /** Common-mode rejection, dB. */
  readonly cmrrDb: number;
  /** Total supply span the part is rated for, volts (V+ minus V−). */
  readonly supplyMinV: number;
  readonly supplyMaxV: number;
  /** How far the output stops short of each supply pin at the nominal load, volts. */
  readonly outputHeadroomPosV: number;
  readonly outputHeadroomNegV: number;
  readonly source: string;
}

export interface DiodePart extends PartModelBase {
  readonly kind: "diode";
  readonly params: DiodeParams;
  readonly anchors: DiodeAnchors;
}

export interface BjtPart extends PartModelBase {
  readonly kind: "bjt";
  readonly type: "npn" | "pnp";
  readonly params: BjtParams;
  readonly anchors: BjtAnchors;
}

export interface MosfetPart extends PartModelBase {
  readonly kind: "mosfet";
  readonly type: "nmos" | "pmos";
  readonly params: MosfetParams;
  readonly anchors: MosfetAnchors;
}

export interface OpampPart extends PartModelBase {
  readonly kind: "opamp";
  /** Parameters at the part's NOMINAL supply. Use {@link opampParamsAt} for any other supply. */
  readonly params: OpampParams;
  /** The supply these `params` are written for, volts. */
  readonly nominalSupply: { readonly pos: number; readonly neg: number };
  readonly anchors: OpampAnchors;
}

export type PartModel = DiodePart | BjtPart | MosfetPart | OpampPart;

// ── Shared provenance values ────────────────────────────────────────────────────────────────────────

/**
 * The two parameters this library deliberately DOES NOT SUPPLY, stated once and repeated on every
 * part's `limitations`.
 *
 * They are absent from every params object rather than pinned, so `devices.ts`'s own defaults apply
 * and there is exactly one place each value is written down. `parameterProvenance` is therefore about
 * the numbers this file actually supplies — a provenance entry for a parameter that is not here would
 * be a claim about a value nobody set, which is why {@link validate} refuses one.
 */
const DEFAULTED_PARAMS: readonly string[] = [
  "TEMPERATURE IS FROZEN AT 300 K. devices.ts has no XTI/EG extrapolation, so every number here is a 300 K value and nothing in this library sweeps temperature. A data sheet's 25 °C (298.15 K) figure differs by 0.62% in kT/q — about 1-4 mV of junction drop, below every tolerance in this file, and stated so it is not rediscovered as a discrepancy.",
  "GMIN is left at the devices.ts default of 1e-12 S. It is a real conductance carrying real current, so a reverse-biased or fully-off answer from any part here is dominated by it rather than by the part.",
];

/** Reverse-recovery / junction-capacitance caveat shared by every part whose CJ0 is a family value. */
const CJ0_FAMILY: Provenance = {
  confidence: "typical-family",
  source: "manufacturer SPICE model card for the family",
  note: "Junction capacitance is binned loosely across a family; treat a switching answer as indicative.",
};

// ── Diodes ──────────────────────────────────────────────────────────────────────────────────────────
//
// The three groups here differ by half a volt or more at the same current, and that is the whole
// reason the library exists: silicon signal (~0.7 V at 10 mA), silicon rectifier (~0.96 V at 1 A),
// Schottky (~0.42 V at 1 A), LED (2.0 V red to 3.2 V blue at 20 mA). A library that copied one entry
// into every slot passes any single-part test and fails those gaps, which is what the tests assert.

const SILICON_SIGNAL: DiodePart = {
  part: "1N4148",
  kind: "diode",
  description: "Small-signal silicon switching diode, 100 V, 200 mA, 4 ns recovery.",
  aliases: ["1N914", "1N4448", "LL4148"],
  provenance: {
    confidence: "datasheet",
    source:
      "Fairchild/onsemi SPICE model card: .MODEL 1N4148 D(IS=2.52n RS=0.568 N=1.752 CJO=4p M=0.4 " +
      "TT=20n BV=100 IBV=0.1u), as shipped in the vendor library.",
  },
  parameterProvenance: {
    vj: {
      confidence: "typical-family",
      source: "not on the model card",
      note: "The card omits VJ; 0.75 V is the SPICE default for a silicon junction, used here rather than the bare 1 V.",
    },
  },
  limitations: [
    ...DEFAULTED_PARAMS,
    "TT = 20 ns gives a diffusion charge but no reverse-recovery waveform; the datasheet trr = 4 ns is a different measurement.",
    "1N914 and 1N4448 are listed as aliases because they share the die and the published model; their datasheet VF limits differ slightly (1N4448 is the tighter bin).",
  ],
  params: {
    is: 2.52e-9,
    n: 1.752,
    rs: 0.568,
    cj0: 4e-12,
    vj: 0.75,
    m: 0.4,
    tt: 20e-9,
    bv: 100,
    ibv: 1e-7,
  },
  anchors: {
    forward: [
      {
        current: 10e-3,
        vfMin: 0.6,
        vfMax: 1.0,
        source:
          "Vishay 1N4148: VF = 1.0 V max at IF = 10 mA; the typical forward curve reads ~0.72 V there.",
      },
      {
        current: 1e-3,
        vfMin: 0.5,
        vfMax: 0.75,
        source: "Vishay 1N4148 typical forward characteristic, ~0.62 V at 1 mA.",
      },
    ],
  },
};

const RECTIFIER_JUNCTION: DiodeParams = {
  is: 14.11e-9,
  n: 1.984,
  rs: 33.89e-3,
  cj0: 25.89e-12,
  vj: 0.3245,
  m: 0.44,
  tt: 5.7e-6,
  ibv: 1e-5,
};

const RECTIFIER_LIMITS: readonly string[] = [
  ...DEFAULTED_PARAMS,
  "TT = 5.7 µs is what makes this a SLOW rectifier; the model stores the charge but does not produce a recovery current spike on its own.",
  "BV is set to the part's rated VRRM, not to the avalanche voltage the vendor model card uses (75 V for the whole family) — the rating is the number a designer works to.",
];

function rectifier(
  part: string,
  vrrm: number,
  aliases: readonly string[],
  familyBorrowed: boolean,
): DiodePart {
  return {
    part,
    kind: "diode",
    description: `Silicon rectifier, ${vrrm} V, 1 A, DO-41.`,
    aliases,
    provenance: familyBorrowed
      ? {
          confidence: "typical-family",
          source:
            "Junction parameters are the published 1N4001 model card; the 1N400x family is one die " +
            "binned by breakdown, which is exactly how the vendor sells it.",
        }
      : {
          confidence: "datasheet",
          source:
            "Motorola/onsemi SPICE model card: .MODEL 1N4001 D(IS=14.11n N=1.984 RS=33.89m " +
            "CJO=25.89p VJ=0.3245 M=0.44 TT=5.7u IBV=10u).",
        },
    parameterProvenance: {
      bv: {
        confidence: "datasheet",
        source: `${part} datasheet: VRRM = ${vrrm} V.`,
      },
    },
    limitations: RECTIFIER_LIMITS,
    params: { ...RECTIFIER_JUNCTION, bv: vrrm },
    anchors: {
      forward: [
        {
          current: 1.0,
          vfMin: 0.8,
          vfMax: 1.1,
          source: `${part} datasheet: VF = 1.1 V max at IF = 1.0 A, 25 °C.`,
        },
      ],
    },
  };
}

const SCHOTTKY_1N5817: DiodePart = {
  part: "1N5817",
  kind: "diode",
  description: "Schottky barrier rectifier, 20 V, 1 A, DO-41.",
  aliases: ["SB120"],
  provenance: {
    confidence: "datasheet",
    source:
      "onsemi SPICE model card: .MODEL 1N5817 D(IS=31.7u RS=0.051 N=1.373 CJO=110p VJ=0.75 M=0.5 " +
      "BV=20 IBV=1m).",
  },
  parameterProvenance: {
    cj0: CJ0_FAMILY,
  },
  limitations: [
    ...DEFAULTED_PARAMS,
    "TT = 0: a Schottky stores no minority charge, which is right, so this model has NO reverse recovery at all — correct in kind, and it also means it cannot show the majority-carrier capacitive recovery a real part has.",
    "Schottky reverse leakage is large (mA at rated VR and hot) and strongly temperature-dependent. With no temperature model and IS as the only leakage term, a reverse-current answer here is optimistic by orders of magnitude.",
  ],
  params: {
    is: 31.7e-6,
    n: 1.373,
    rs: 0.051,
    cj0: 110e-12,
    vj: 0.75,
    m: 0.5,
    tt: 0,
    bv: 20,
    ibv: 1e-3,
  },
  anchors: {
    forward: [
      {
        current: 1.0,
        vfMin: 0.3,
        vfMax: 0.45,
        source: "onsemi 1N5817: VF = 0.45 V max at IF = 1.0 A, 25 °C.",
      },
      {
        current: 0.1,
        vfMin: 0.2,
        vfMax: 0.35,
        source: "onsemi 1N5817 typical forward characteristic, ~0.29 V at 100 mA.",
      },
    ],
  },
};

const SCHOTTKY_1N5819: DiodePart = {
  part: "1N5819",
  kind: "diode",
  description: "Schottky barrier rectifier, 40 V, 1 A, DO-41.",
  aliases: ["SB140"],
  provenance: {
    confidence: "fitted",
    source:
      "IS solved from the onsemi 1N5819 datasheet typical VF = 0.45 V at IF = 1.0 A, holding the " +
      "1N5817 model's N = 1.373 and RS = 0.051 Ω (same barrier technology, same package).",
    note:
      "The vendor ships no distinct 1N5819 model card; libraries that claim one usually reuse the " +
      "1N5817's verbatim, which understates a 40 V part's forward drop by ~30 mV.",
  },
  parameterProvenance: {
    n: {
      confidence: "typical-family",
      source: "1N5817 model card (same barrier, same die family).",
    },
    rs: {
      confidence: "typical-family",
      source: "1N5817 model card (same package and lead frame).",
    },
    cj0: CJ0_FAMILY,
  },
  limitations: [
    ...DEFAULTED_PARAMS,
    "Fitted to ONE published point. The slope (N) is borrowed, so the drop away from 1 A is family-typical rather than part-specific.",
    "Same reverse-leakage caveat as the 1N5817: optimistic by orders of magnitude, and worse at 40 V.",
  ],
  params: {
    is: 1.3e-5,
    n: 1.373,
    rs: 0.051,
    cj0: 110e-12,
    vj: 0.75,
    m: 0.5,
    tt: 0,
    bv: 40,
    ibv: 1e-3,
  },
  anchors: {
    forward: [
      {
        current: 1.0,
        vfMin: 0.35,
        vfMax: 0.6,
        source: "onsemi 1N5819: VF = 0.60 V max, 0.45 V typical, at IF = 1.0 A, 25 °C.",
      },
    ],
  },
};

const SCHOTTKY_BAT54: DiodePart = {
  part: "BAT54",
  kind: "diode",
  description: "Small-signal Schottky, 30 V, 200 mA, SOT-23 single die.",
  aliases: [],
  provenance: {
    confidence: "fitted",
    source:
      "IS, N and RS solved from three Nexperia BAT54 limits — VF < 240 mV at 1 mA, < 320 mV at " +
      "10 mA, < 800 mV at 100 mA — targeted at ~93% of each limit so the fit sits inside the bin " +
      "rather than on its edge.",
  },
  parameterProvenance: {
    cj0: {
      confidence: "datasheet",
      source: "Nexperia BAT54: Cd = 10 pF max at VR = 1 V, f = 1 MHz.",
    },
    vj: {
      confidence: "estimated",
      source: "not published",
      note: "0.4 V is the usual metal-semiconductor barrier value; only the C(V) shape depends on it.",
    },
    m: {
      confidence: "estimated",
      source: "not published",
    },
  },
  limitations: [
    ...DEFAULTED_PARAMS,
    "BAT54S, BAT54A and BAT54C are DIFFERENT PARTS — two dice in one SOT-23, wired series, common-anode and common-cathode. They are deliberately NOT aliases of this entry, and the lookup will not reach this model from them.",
    "Fitted to datasheet MAXIMA, which are worst-case-over-temperature-and-bin. A typical room-temperature part has a lower drop than this model gives.",
  ],
  params: {
    is: 2.33e-7,
    n: 1.033,
    rs: 1.5,
    cj0: 10e-12,
    vj: 0.4,
    m: 0.4,
    tt: 0,
    bv: 30,
    ibv: 1e-5,
  },
  anchors: {
    forward: [
      {
        current: 1e-3,
        vfMin: 0.15,
        vfMax: 0.24,
        source: "Nexperia BAT54: VF < 240 mV at IF = 1 mA.",
      },
      {
        current: 10e-3,
        vfMin: 0.22,
        vfMax: 0.32,
        source: "Nexperia BAT54: VF < 320 mV at IF = 10 mA.",
      },
      {
        current: 100e-3,
        vfMin: 0.35,
        vfMax: 0.8,
        source: "Nexperia BAT54: VF < 800 mV at IF = 100 mA.",
      },
    ],
  },
};

// ── Zeners ──────────────────────────────────────────────────────────────────────────────────────────
//
// The 1N47xxA series is 1 W, ±5%. Izt is the datasheet's test current and is ~0.25 W/Vz across the
// whole family, which is what makes the six entries below internally checkable: 0.25/3.3 = 76 mA,
// 0.25/47 = 5.3 mA, and the datasheet's own Izt column agrees at every step.
//
// Setting BV = Vz and IBV = Izt makes the model pass exactly −Izt at −Vz, which is the RIGHT mapping
// and a WEAK test — see the header, and the test file says so where it asserts it. The physics the
// model gets wrong is the knee: see zztOhms.

const ZENER_FORWARD: Pick<DiodeParams, "is" | "n" | "rs" | "vj" | "m"> = {
  is: 1e-9,
  n: 1.6,
  rs: 0.3,
  vj: 0.7,
  m: 0.5,
};

function zener(
  part: string,
  vz: number,
  izt: number,
  zztOhms: number,
  aliases: readonly string[],
): DiodePart {
  return {
    part,
    kind: "diode",
    description: `${vz} V ±5% zener, 1 W, DO-41.`,
    aliases,
    provenance: {
      confidence: "datasheet",
      source: `onsemi 1N47xxA series data sheet: VZ = ${vz} V ±5% at IZT = ${(izt * 1000).toFixed(1)} mA, ZZT = ${zztOhms} Ω.`,
    },
    parameterProvenance: {
      is: {
        confidence: "typical-family",
        source: "generic 1 W silicon junction",
        note: "The series publishes no forward model. Only the BREAKDOWN branch of this entry is anchored.",
      },
      n: {
        confidence: "typical-family",
        source: "generic 1 W silicon junction",
        note:
          "Kept forward-correct at 1.6. The measured ZZT implies an effective N of ~" +
          ((zztOhms * izt) / 0.025852).toFixed(1) +
          " in breakdown, and DiodeParams has only one N for both exponentials.",
      },
      rs: { confidence: "typical-family", source: "generic 1 W silicon junction" },
      vj: { confidence: "typical-family", source: "generic 1 W silicon junction" },
      m: { confidence: "typical-family", source: "generic 1 W silicon junction" },
    },
    limitations: [
      ...DEFAULTED_PARAMS,
      `THE KNEE IS TOO STIFF. This model's dynamic resistance at IZT is N·kT/q/IZT = ${((1.6 * 0.025852) / izt).toFixed(2)} Ω against a published ZZT of ${zztOhms} Ω. A regulator's line and load regulation computed here will look better than the real part's.`,
      "CJ0 = 0: no junction capacitance, so nothing here says anything about zener noise, switching, or the capacitance a zener adds to a node.",
      "No temperature coefficient. A real 3.3 V zener drifts negative and a 24 V one positive; this model does neither.",
    ],
    params: { ...ZENER_FORWARD, bv: vz, ibv: izt },
    anchors: {
      forward: [
        {
          current: 200e-3,
          vfMin: 0.7,
          vfMax: 1.2,
          source: `${part} datasheet: VF = 1.2 V max at IF = 200 mA. Family-typical model, not a fit.`,
        },
      ],
      zener: {
        current: izt,
        vzMin: vz * 0.95,
        vzMax: vz * 1.05,
        zztOhms,
        source: `onsemi ${part}: VZ = ${vz} V ±5% at IZT = ${(izt * 1000).toFixed(1)} mA.`,
      },
    },
  };
}

// ── LEDs ────────────────────────────────────────────────────────────────────────────────────────────
//
// LEDs have no manufacturer SPICE cards worth the name, and the forward voltage is the one thing every
// datasheet does publish, because it is what sets the series resistor. So every entry is FITTED to a
// published VF at 20 mA with an ideality of 2 (the usual value for an injection-luminescent junction)
// and a series resistance that carries the last 100-160 mV.
//
// THE COLOUR IS THE PART. An AlGaInP red sits at ~2.0 V and an InGaN blue at ~3.2 V because their
// bandgaps differ by more than an electron-volt; that gap is the single largest published difference
// between two parts in this file and the test file uses it as a must-fail control.
//
// ONE FORK A USER MUST KNOW ABOUT: "green" is two different technologies. The old GaP 565 nm green is
// a ~2.1 V part; the modern InGaN 525 nm "true green" is a ~3.1 V part. This library takes the InGaN
// one, because that is what a currently-purchasable green indicator is, and says so here rather than
// letting someone discover it as a 1 V error.

function led(
  part: string,
  colour: string,
  wavelengthNm: number,
  chemistry: string,
  vfTypical: number,
  vfMin: number,
  vfMax: number,
  is: number,
  rs: number,
  borrowedFrom?: string,
): DiodePart {
  return {
    part,
    kind: "diode",
    description: `${colour} indicator LED, ${chemistry}, ~${wavelengthNm} nm, 20 mA nominal.`,
    aliases: [`${colour.toUpperCase()} LED`, `LED ${colour.toUpperCase()}`],
    provenance: borrowedFrom
      ? {
          confidence: "typical-family",
          source: `Junction taken from the ${borrowedFrom} entry — a phosphor-converted white LED is a blue die.`,
        }
      : {
          confidence: "fitted",
          source: `IS solved from VF = ${vfTypical} V at IF = 20 mA (industry-standard ${colour.toLowerCase()} ${chemistry} indicator), with N = 2 and RS = ${rs} Ω.`,
        },
    parameterProvenance: {
      n: {
        confidence: "estimated",
        source: "not published per part",
        note: "N = 2 is the usual ideality for an injection-luminescent junction; it sets the slope, which no LED datasheet publishes as a number.",
      },
      rs: {
        confidence: "estimated",
        source: "not published",
        note: `Carries ${(rs * 0.02 * 1000).toFixed(0)} mV of the drop at 20 mA. The split between RS and the exponential is a modelling choice, not a measurement.`,
      },
      bv: {
        confidence: "estimated",
        source: "not published",
        note: "Datasheets rate VR = 5 V as an absolute maximum and publish no breakdown characteristic. This reverse branch is a PLACEHOLDER; do not design reverse protection against it.",
      },
      ibv: { confidence: "estimated", source: "not published" },
    },
    limitations: [
      ...DEFAULTED_PARAMS,
      "This is an ELECTRICAL model only. It says nothing about luminous intensity, efficiency droop, or the wavelength shift with current — the reasons anyone buys an LED.",
      "The reverse branch is a placeholder (see BV). A reverse-biased LED here breaks down at a number nobody published.",
      "Individual parts vary by ±0.2 V at 20 mA within one bin; the anchor band reflects that and the model sits at the bin centre.",
    ],
    params: {
      is,
      n: 2.0,
      rs,
      cj0: 0,
      vj: 1,
      m: 0.5,
      tt: 0,
      bv: 5,
      ibv: 1e-5,
    },
    anchors: {
      forward: [
        {
          current: 20e-3,
          vfMin,
          vfMax,
          source: `Industry-standard ${chemistry} ${colour.toLowerCase()} indicator: VF = ${vfMin}-${vfMax} V at IF = 20 mA.`,
        },
      ],
    },
  };
}

/** Every diode in the library. */
export const DIODES: readonly DiodePart[] = [
  SILICON_SIGNAL,
  rectifier("1N4001", 50, ["1N4001G"], false),
  rectifier("1N4004", 400, [], true),
  rectifier("1N4007", 1000, ["1N4007G"], true),
  SCHOTTKY_1N5817,
  SCHOTTKY_1N5819,
  SCHOTTKY_BAT54,
  zener("1N4728A", 3.3, 76e-3, 10, ["1N4728", "MMSZ4728"]),
  zener("1N4733A", 5.1, 49e-3, 7, ["1N4733", "MMSZ4733"]),
  zener("1N4740A", 10, 25e-3, 7, ["1N4740", "MMSZ4740"]),
  zener("1N4744A", 15, 17e-3, 14, ["1N4744", "MMSZ4744"]),
  zener("1N4749A", 24, 10.5e-3, 33, ["1N4749", "MMSZ4749"]),
  zener("1N4756A", 47, 5.5e-3, 110, ["1N4756", "MMSZ4756"]),
  led("LED-RED", "Red", 630, "AlGaInP", 2.0, 1.8, 2.2, 2.2e-18, 5),
  led("LED-YELLOW", "Yellow", 590, "AlGaInP", 2.1, 1.9, 2.3, 3.18e-19, 5),
  led("LED-GREEN", "Green", 525, "InGaN", 3.1, 2.9, 3.4, 4.06e-27, 8),
  led("LED-BLUE", "Blue", 460, "InGaN", 3.2, 3.0, 3.5, 5.86e-28, 8),
  led("LED-WHITE", "White", 460, "InGaN + phosphor", 3.2, 2.9, 3.5, 5.86e-28, 8, "LED-BLUE"),
];

// ── Bipolar transistors ─────────────────────────────────────────────────────────────────────────────
//
// Two mappings from a SPICE `.model` card into `BjtParams` are worth stating once, because getting
// either wrong is silent:
//
//   • `IKF=0` / `IKR=0` on a card means the MECHANISM IS OFF, not "zero knee current". `BjtParams`
//     spells that as `Infinity` (and `positiveOrInfinite` rejects 0 outright, which is the right
//     refusal). Every 0 on a vendor card below is written as Infinity here.
//   • A card that OMITS VAR omits base-width modulation in reverse, which is again Infinity, not 0.
//
// The charge parameters (CJC, CJE, TF, TR, MJC, VJC…) NOW HAVE SOMEWHERE TO GO. `devices.ts`'s
// Gummel-Poon models them, so a part whose card publishes them carries them and has a finite fT; a
// part fitted from a data sheet that does not publish them KEEPS the caveat, gets no invented number,
// and is REFUSED by an AC analysis rather than reporting a flat Bode plot. Which of the two a part is
// is decided by whether the source this file cites actually contains the numbers — `validate()`
// enforces exactly that, because a family-typical capacitance wearing a `datasheet` label is precisely
// what the four confidence levels exist to prevent.

const BJT_COMMON_LIMITS = [
  ...DEFAULTED_PARAMS,
  "No avalanche, no quasi-saturation, no self-heating, and RB does not modulate with current (no IRB).",
] as const;

/** For a part whose data sheet does not publish its junction capacitances or transit times. */
const BJT_NO_CHARGE = [
  ...BJT_COMMON_LIMITS,
  "NO CHARGE STORAGE. This entry sets no CJE, CJC, TF or TR, because the data sheet it is fitted from publishes none and a family-typical value entered here would be indistinguishable from a measured one. So this transistor has no fT, no storage time and no switching delay — it switches in zero time — and an AC analysis REFUSES it by name rather than reporting a Bode plot that is flat forever.",
] as const;

/** For a part whose vendor SPICE card carries CJE/CJC/TF/TR, which is where the numbers come from. */
const BJT_CARD_CHARGE = [
  ...BJT_COMMON_LIMITS,
  "THE TRANSIT TIME DOES NOT MODULATE WITH CURRENT. The card carries XTF, ITF and VTF and devices.ts models none of them, so TF is constant: fT rises with IC and then stays flat, where a real part's fT curve peaks and falls back. The peak is roughly right and the high-current rolloff is absent.",
  "NO EXCESS PHASE (PTF) and no collector-substrate junction (CJS), so a phase answer near fT is optimistic and a monolithic part's substrate loading is absent.",
] as const;

const NPN_2N3904: BjtPart = {
  part: "2N3904",
  kind: "bjt",
  type: "npn",
  description: "General-purpose NPN, 40 V, 200 mA, TO-92.",
  aliases: ["MMBT3904", "PN3904"],
  provenance: {
    confidence: "datasheet",
    source:
      "Philips/Fairchild SPICE model card: .MODEL 2N3904 NPN(IS=6.734f BF=416.4 NE=1.259 ISE=6.734f " +
      "IKF=66.78m VAF=74.03 BR=.7371 NC=2 ISC=0 IKR=0 RC=1 RB=10 CJC=3.638p MJC=.3085 VJC=.75 FC=.5 " +
      "CJE=4.493p MJE=.2593 VJE=.75 TR=239.5n TF=301.2p ITF=.4 VTF=4 XTF=2).",
  },
  parameterProvenance: {
    var: {
      confidence: "datasheet",
      source: "absent from the card, which means the reverse Early effect is off",
      note: "Written as Infinity, which is how BjtParams spells 'this mechanism is off'.",
    },
    ikr: {
      confidence: "datasheet",
      source: "IKR=0 on the card, which means the reverse knee is off",
      note: "Written as Infinity. A literal 0 would be rejected by devices.ts, correctly.",
    },
    re: {
      confidence: "typical-family",
      source: "absent from the card",
      note: "The card gives RB and RC but no RE; 0 is what SPICE would use.",
    },
    xcjc: {
      confidence: "typical-family",
      source: "XCJC is absent from the card, which means SPICE's default of 1",
      note: "All of CJC sits behind RB. A part that splits it loads the external base as well, which shifts the Miller path at high frequency; the card does not say, so the default is used and named.",
    },
  },
  limitations: [...BJT_CARD_CHARGE],
  params: {
    is: 6.734e-15,
    bf: 416.4,
    br: 0.7371,
    nf: 1,
    nr: 1,
    vaf: 74.03,
    var: Infinity,
    ikf: 66.78e-3,
    ikr: Infinity,
    ise: 6.734e-15,
    ne: 1.259,
    isc: 0,
    nc: 2,
    rb: 10,
    rc: 1,
    re: 0,
    cje: 4.493e-12,
    vje: 0.75,
    mje: 0.2593,
    cjc: 3.638e-12,
    vjc: 0.75,
    mjc: 0.3085,
    xcjc: 1,
    fc: 0.5,
    tf: 301.2e-12,
    tr: 239.5e-9,
  },
  anchors: {
    ft: {
      ic: 10e-3,
      vce: 20,
      measuredAtHz: 100e6,
      minHz: 300e6,
      source: "onsemi 2N3904: fT = 300 MHz min at IC = 10 mA, VCE = 20 V, f = 100 MHz.",
    },
    capacitance: {
      vcb: 5,
      coboMaxF: 4.0e-12,
      veb: 0.5,
      ciboMaxF: 8.0e-12,
      source:
        "onsemi 2N3904: Cobo = 4.0 pF max at VCB = 5.0 V, IE = 0, f = 1.0 MHz; Cibo = 8.0 pF max at VEB = 0.5 V, IC = 0.",
    },
    hfe: [
      {
        ic: 10e-3,
        vce: 1,
        min: 100,
        max: 300,
        source: "onsemi 2N3904: hFE at IC = 10 mA, VCE = 1 V.",
      },
      {
        ic: 1e-3,
        vce: 1,
        min: 70,
        max: 400,
        source:
          "onsemi 2N3904: hFE min 70 at IC = 1 mA, VCE = 1 V (no max published at this point; 400 is the family ceiling).",
      },
    ],
    vbeOn: {
      ic: 10e-3,
      vce: 1,
      min: 0.6,
      max: 0.85,
      source: "onsemi 2N3904: VBE(on) = 0.65 V typ, 0.85 V max at IC = 10 mA.",
    },
  },
};

const PNP_2N3906: BjtPart = {
  part: "2N3906",
  kind: "bjt",
  type: "pnp",
  description: "General-purpose PNP, 40 V, 200 mA, TO-92. Complement of the 2N3904.",
  aliases: ["MMBT3906", "PN3906"],
  provenance: {
    confidence: "datasheet",
    source:
      "Philips/Fairchild SPICE model card: .MODEL 2N3906 PNP(IS=1.41f BF=180.7 NE=1.5 ISE=0 " +
      "IKF=80m VAF=18.7 BR=4.977 NC=2 ISC=0 IKR=0 RC=2.5 RB=10 CJC=9.728p MJC=.5776 VJC=.75 FC=.5 " +
      "CJE=8.063p MJE=.3677 VJE=.75 TR=33.42n TF=179.3p ITF=.4 VTF=4 XTF=6).",
  },
  parameterProvenance: {
    var: {
      confidence: "datasheet",
      source: "absent from the card — reverse Early off (Infinity).",
    },
    ikr: { confidence: "datasheet", source: "IKR=0 on the card — reverse knee off (Infinity)." },
    re: { confidence: "typical-family", source: "absent from the card" },
    xcjc: {
      confidence: "typical-family",
      source: "XCJC is absent from the card, which means SPICE's default of 1",
    },
  },
  limitations: [
    ...BJT_CARD_CHARGE,
    "VAF = 18.7 V is LOW, and that is the part: a 2N3906's output conductance in forward active is several times a 2N3904's, so a PNP current mirror built from these will regulate visibly worse. That asymmetry is real and it is the reason the two are not mirror images.",
  ],
  params: {
    is: 1.41e-15,
    bf: 180.7,
    br: 4.977,
    nf: 1,
    nr: 1,
    vaf: 18.7,
    var: Infinity,
    ikf: 80e-3,
    ikr: Infinity,
    ise: 0,
    ne: 1.5,
    isc: 0,
    nc: 2,
    rb: 10,
    rc: 2.5,
    re: 0,
    cje: 8.063e-12,
    vje: 0.75,
    mje: 0.3677,
    cjc: 9.728e-12,
    vjc: 0.75,
    mjc: 0.5776,
    xcjc: 1,
    fc: 0.5,
    tf: 179.3e-12,
    tr: 33.42e-9,
  },
  anchors: {
    ft: {
      ic: 10e-3,
      vce: 20,
      measuredAtHz: 100e6,
      minHz: 250e6,
      source: "onsemi 2N3906: fT = 250 MHz min at IC = 10 mA, VCE = 20 V, f = 100 MHz.",
    },
    capacitance: {
      vcb: 5,
      coboMaxF: 4.5e-12,
      veb: 0.5,
      ciboMaxF: 10.0e-12,
      source:
        "onsemi 2N3906: Cobo = 4.5 pF max at VCB = 5.0 V, IE = 0, f = 1.0 MHz; Cibo = 10 pF max at VEB = 0.5 V, IC = 0.",
    },
    hfe: [
      {
        ic: 10e-3,
        vce: 1,
        min: 100,
        max: 300,
        source: "onsemi 2N3906: hFE at IC = 10 mA, VCE = 1 V.",
      },
    ],
    vbeOn: {
      ic: 10e-3,
      vce: 1,
      min: 0.6,
      max: 0.85,
      source: "onsemi 2N3906: VBE(on) = 0.65 V typ, 0.85 V max at IC = 10 mA.",
    },
  },
};

const NPN_2N2222A: BjtPart = {
  part: "2N2222A",
  kind: "bjt",
  type: "npn",
  description: "General-purpose NPN, 40 V, 800 mA, TO-18/TO-92.",
  aliases: ["PN2222A", "MMBT2222A", "P2N2222A"],
  provenance: {
    confidence: "datasheet",
    source:
      "Motorola/onsemi SPICE model card: .MODEL 2N2222 NPN(Is=14.34f Bf=255.9 Ne=1.307 Ise=14.34f " +
      "Ikf=.2847 Vaf=74.03 Br=6.092 Nc=2 Isc=0 Ikr=0 Rc=1 Rb=10 Cjc=7.306p Mjc=.3416 Vjc=.75 Fc=.5 " +
      "Cje=22.01p Mje=.377 Vje=.75 Tr=46.91n Tf=411.1p Itf=.6 Vtf=1.7 Xtf=3).",
  },
  parameterProvenance: {
    var: {
      confidence: "datasheet",
      source: "absent from the card — reverse Early off (Infinity).",
    },
    ikr: { confidence: "datasheet", source: "IKR=0 on the card — reverse knee off (Infinity)." },
    re: { confidence: "typical-family", source: "absent from the card" },
    xcjc: {
      confidence: "typical-family",
      source: "XCJC is absent from the card, which means SPICE's default of 1",
    },
  },
  limitations: [
    ...BJT_CARD_CHARGE,
    "The plain 2N2222 and the 2N2222A differ in VCEO (30 V vs 40 V) and in the high-current gain bin. They share this model card, and the aliases here say so — a breakdown answer at 30-40 V is outside what this entry can distinguish.",
  ],
  params: {
    is: 14.34e-15,
    bf: 255.9,
    br: 6.092,
    nf: 1,
    nr: 1,
    vaf: 74.03,
    var: Infinity,
    ikf: 0.2847,
    ikr: Infinity,
    ise: 14.34e-15,
    ne: 1.307,
    isc: 0,
    nc: 2,
    rb: 10,
    rc: 1,
    re: 0,
    cje: 22.01e-12,
    vje: 0.75,
    mje: 0.377,
    cjc: 7.306e-12,
    vjc: 0.75,
    mjc: 0.3416,
    xcjc: 1,
    fc: 0.5,
    tf: 411.1e-12,
    tr: 46.91e-9,
  },
  anchors: {
    ft: {
      ic: 20e-3,
      vce: 20,
      measuredAtHz: 100e6,
      minHz: 300e6,
      source: "onsemi 2N2222A: fT = 300 MHz min at IC = 20 mA, VCE = 20 V, f = 100 MHz.",
    },
    capacitance: {
      vcb: 10,
      coboMaxF: 8.0e-12,
      veb: 0.5,
      ciboMaxF: 25.0e-12,
      source:
        "onsemi 2N2222A: Cobo = 8.0 pF max at VCB = 10 V, IE = 0; Cibo = 25 pF max at VEB = 0.5 V, IC = 0.",
    },
    hfe: [
      {
        ic: 150e-3,
        vce: 10,
        min: 100,
        max: 300,
        source: "onsemi 2N2222A: hFE = 100 min / 300 max at IC = 150 mA, VCE = 10 V.",
      },
      {
        ic: 10e-3,
        vce: 10,
        min: 75,
        max: 400,
        source:
          "onsemi 2N2222A: hFE min 75 at IC = 10 mA, VCE = 10 V (no max published at this point).",
      },
    ],
  },
};

const NPN_BC547B: BjtPart = {
  part: "BC547B",
  kind: "bjt",
  type: "npn",
  description: "General-purpose NPN, 45 V, 100 mA, TO-92. B gain group.",
  aliases: ["BC547BG"],
  provenance: {
    confidence: "fitted",
    source:
      "IS solved from VBE = 660 mV typ at IC = 2 mA, VCE = 5 V; BF solved from hFE = 290 typ at the " +
      "same point (onsemi BC547B data sheet). VAF/VAR/IKF/IKR/BR are the Philips BC547 family values.",
  },
  parameterProvenance: {
    vaf: { confidence: "typical-family", source: "Philips BC547 family model (VAF = 80 V)." },
    var: { confidence: "typical-family", source: "Philips BC547 family model (VAR = 12.5 V)." },
    ikf: { confidence: "typical-family", source: "Philips BC547 family model (IKF = 140 mA)." },
    ikr: { confidence: "typical-family", source: "Philips BC547 family model (IKR = 30 mA)." },
    br: {
      confidence: "estimated",
      source: "not published; 5 is typical for a small-signal epitaxial NPN.",
    },
    ise: {
      confidence: "estimated",
      source: "not published",
      note: "Sized to give the low-current beta rolloff a real BC547 has. It contributes 0.7% of IB at 2 mA, so the fitted hFE is insensitive to it.",
    },
    ne: { confidence: "estimated", source: "not published; 1.5 is the SPICE default." },
    rb: { confidence: "estimated", source: "not published; 10 Ω is family-typical for TO-92." },
    rc: { confidence: "estimated", source: "not published" },
    re: { confidence: "estimated", source: "not published" },
  },
  limitations: [
    ...BJT_NO_CHARGE,
    "The GAIN GROUP IS THE PART. BC547A is 110-220, BC547B is 200-450, BC547C is 420-800. A netlist that says only 'BC547' does not name a gain group and this library will not guess one — the lookup misses.",
  ],
  params: {
    is: 1.57e-14,
    bf: 283,
    br: 5,
    nf: 1,
    nr: 1,
    vaf: 80,
    var: 12.5,
    ikf: 0.14,
    ikr: 0.03,
    ise: 2e-15,
    ne: 1.5,
    isc: 0,
    nc: 2,
    rb: 10,
    rc: 0.6,
    re: 0.3,
  },
  anchors: {
    hfe: [
      {
        ic: 2e-3,
        vce: 5,
        min: 200,
        max: 450,
        source: "onsemi BC547B: hFE = 200-450 at IC = 2 mA, VCE = 5 V.",
      },
    ],
    vbeOn: {
      ic: 2e-3,
      vce: 5,
      min: 0.58,
      max: 0.7,
      source: "onsemi BC547B: VBE(on) = 580-700 mV at IC = 2 mA, VCE = 5 V.",
    },
  },
};

const PNP_BC557B: BjtPart = {
  part: "BC557B",
  kind: "bjt",
  type: "pnp",
  description: "General-purpose PNP, 45 V, 100 mA, TO-92. Complement of the BC547B.",
  aliases: ["BC557BG"],
  provenance: {
    confidence: "fitted",
    source:
      "IS solved from VBE = 660 mV typ at IC = 2 mA, VCE = 5 V; BF solved from hFE ≈ 280 typ at the " +
      "same point (onsemi BC557B data sheet, hFE band 180-460).",
  },
  parameterProvenance: {
    vaf: {
      confidence: "estimated",
      source: "not published",
      note: "60 V. A lateral PNP's Early voltage runs below its NPN complement's; the direction is certain, the value is not.",
    },
    var: { confidence: "estimated", source: "not published" },
    ikf: { confidence: "typical-family", source: "BC557 family value (IKF = 100 mA)." },
    ikr: { confidence: "typical-family", source: "BC557 family value (IKR = 30 mA)." },
    br: { confidence: "estimated", source: "not published" },
    ise: { confidence: "estimated", source: "not published" },
    ne: { confidence: "estimated", source: "not published; 1.5 is the SPICE default." },
    rb: { confidence: "estimated", source: "not published" },
    rc: { confidence: "estimated", source: "not published" },
    re: { confidence: "estimated", source: "not published" },
  },
  limitations: [
    ...BJT_NO_CHARGE,
    "Same gain-group rule as the BC547B: 'BC557' alone names no gain group and misses.",
    "More of this entry is estimated than any other BJT here — VAF, VAR, BR, ISE, NE and all three ohmic resistances. It is trustworthy for a bias point and for beta at a few milliamps, and not for output conductance.",
  ],
  params: {
    is: 1.6e-14,
    bf: 270,
    br: 5,
    nf: 1,
    nr: 1,
    vaf: 60,
    var: 10,
    ikf: 0.1,
    ikr: 0.03,
    ise: 3e-15,
    ne: 1.5,
    isc: 0,
    nc: 2,
    rb: 10,
    rc: 1.0,
    re: 0.5,
  },
  anchors: {
    hfe: [
      {
        ic: 2e-3,
        vce: 5,
        min: 180,
        max: 460,
        source: "onsemi BC557B: hFE = 180-460 at IC = 2 mA, VCE = 5 V.",
      },
    ],
    vbeOn: {
      ic: 2e-3,
      vce: 5,
      min: 0.58,
      max: 0.72,
      source: "onsemi BC557B: VBE(on) at IC = 2 mA, VCE = 5 V.",
    },
  },
};

const NPN_BC337: BjtPart = {
  part: "BC337-25",
  kind: "bjt",
  type: "npn",
  description: "Medium-power NPN, 45 V, 800 mA, TO-92. -25 gain group.",
  aliases: ["BC337", "BC33725"],
  provenance: {
    confidence: "fitted",
    source:
      "IS solved from VBE ≈ 0.78 V at IC = 100 mA, VCE = 1 V; BF solved from hFE ≈ 250 typ at the " +
      "same point (onsemi BC337 data sheet, -25 group band 160-400).",
  },
  parameterProvenance: {
    vaf: { confidence: "estimated", source: "not published" },
    var: { confidence: "estimated", source: "not published" },
    ikf: {
      confidence: "estimated",
      source: "not published",
      note: "500 mA, placed where the datasheet's hFE curve starts falling. It is what makes beta drop toward the 500 mA rating rather than staying flat.",
    },
    ikr: { confidence: "estimated", source: "not published" },
    br: { confidence: "estimated", source: "not published" },
    ise: { confidence: "estimated", source: "not published" },
    ne: { confidence: "estimated", source: "not published" },
    rb: { confidence: "estimated", source: "not published" },
    rc: { confidence: "estimated", source: "not published" },
    re: { confidence: "estimated", source: "not published" },
  },
  limitations: [
    ...BJT_NO_CHARGE,
    "VCE(sat) is what this part is usually chosen for and it is the weakest thing here: it falls out of BR and the ohmic resistances, all of which are estimated. The datasheet's 0.7 V max at 500 mA is NOT an anchor this model is fitted to.",
    "'BC337' with no gain-group suffix is accepted as an alias for the -25 group, which is the most common bin. That is a SUBSTITUTION, and the only one in this file; a -40 part has 250-630 gain.",
  ],
  params: {
    is: 9.4e-15,
    bf: 303,
    br: 5,
    nf: 1,
    nr: 1,
    vaf: 100,
    var: 15,
    ikf: 0.5,
    ikr: 0.1,
    ise: 1e-14,
    ne: 1.5,
    isc: 0,
    nc: 2,
    rb: 10,
    rc: 0.3,
    re: 0.1,
  },
  anchors: {
    hfe: [
      {
        ic: 100e-3,
        vce: 1,
        min: 160,
        max: 400,
        source: "onsemi BC337-25: hFE = 160-400 at IC = 100 mA, VCE = 1 V.",
      },
    ],
  },
};

export const BJTS: readonly BjtPart[] = [
  NPN_2N3904,
  PNP_2N3906,
  NPN_2N2222A,
  NPN_BC547B,
  PNP_BC557B,
  NPN_BC337,
];

// ── MOSFETs ─────────────────────────────────────────────────────────────────────────────────────────
//
// A power-MOSFET datasheet publishes Vgs(th) and RDS(on) at one or two gate drives, and publishes
// NEITHER W, L nor KP. Level-1 wants all three. So every entry here sets W = L = 1 µm as a placeholder
// and carries the whole transconductance in KP, which makes `beta = kp` exactly. **Nothing about the
// geometry of these entries is physical.**
//
// The fit is two-parameter and is done against the datasheet's own measurement: force the rated drain
// current, read Vds, R = Vds/Id. In Level-1 triode that is
//
//     Id = beta·(Vov·Vds' − Vds'²/2),   Vds = Vds' + Id·RD
//
// so KP and RD are solved from the two published RDS(on) points where a part publishes two. The Vds'²/2
// term matters: fitting with the small-signal 1/(beta·Vov) form instead lands ~10% low, which then
// shows up as an on-resistance ABOVE the datasheet maximum at the rated current.
//
// WHY RD EXISTS AT ALL. A real part's RDS(on) flattens as Vgs rises (mobility degradation), and
// Level-1's 1/(Vgs−Vth) law does not. RD absorbs that flattening, which is what lets an AO3400 meet
// BOTH its 4.5 V and its 2.5 V limit. It is therefore a FITTING PARAMETER wearing the name of package
// resistance, and it is marked "fitted" rather than "datasheet" on every part for exactly that reason.
//
// LAMBDA IS ZERO EVERYWHERE. Channel-length modulation is not published on a power MOSFET datasheet,
// and inventing one would put a made-up output conductance into every saturated-region answer. Zero is
// wrong in a stated direction — a saturated device here is an ideal current source — rather than wrong
// by an unknown amount.

const MOSFET_LEVEL1_LIMITS = [
  ...DEFAULTED_PARAMS,
  "BELOW THRESHOLD THE CURRENT IS EXACTLY ZERO. Level-1 has no subthreshold conduction, so this model is useless for leakage, weak inversion, or anything at sub-µA drain current — and it will not warn you, it will say zero.",
  "NO BODY DIODE. devices.ts's Level-1 omits the bulk junction CONDUCTION (the capacitance is a separate parameter), so reverse conduction through the intrinsic diode does not happen. A synchronous rectifier or an H-bridge modelled with this part will be wrong in the dead time.",
  "W = L = 1 µm is a PLACEHOLDER, not geometry. The whole fitted transconductance is in KP.",
  "LAMBDA = 0: a saturated device has zero output conductance here. Real parts do not.",
  "maxStep is 10 V rather than the devices.ts default of 1 V. That is a NUMERICAL setting and it changes the ANSWER, not just the iteration count — see its parameterProvenance note.",
] as const;

/** For a part whose data sheet does not publish Ciss/Coss/Crss, or whose numbers are not to hand. */
const MOSFET_NO_GATE_CHARGE = [
  "NO GATE CHARGE. This entry sets no CGSO or CGDO, because entering a family-typical Ciss would be indistinguishable from a published one. So nothing here says anything about switching time, gate drive requirements or the Miller plateau — the reasons a power MOSFET is usually chosen — and an AC analysis REFUSES this part by name rather than reporting a Bode plot that is flat forever.",
] as const;

/** For a part whose data sheet publishes Ciss/Coss/Crss at a stated bias. */
const MOSFET_CARD_GATE_CHARGE = [
  "THE GATE CAPACITANCES ARE CONSTANT, taken at the data sheet's single published bias. A real part's Crss rises by an order of magnitude as VDS falls toward zero and that rise IS the Miller plateau, so a switching-time answer from this part is optimistic in a stated direction. A small-signal answer at or near the published bias is what these numbers are for.",
  "COSS IS NOT MODELLED. Cds = Coss − Crss is a bulk-junction depletion capacitance and the data sheet publishes it at ONE voltage; fitting CBD through a depletion law from a single point would be a curve this file invented. CBD is left at zero, so the output node here carries only Crss and an output pole is optimistic.",
] as const;

function nmosOrPmos(
  part: string,
  type: "nmos" | "pmos",
  description: string,
  aliases: readonly string[],
  vtoMagnitude: number,
  beta: number,
  rd: number,
  anchors: MosfetAnchors,
  fitSource: string,
  extraLimits: readonly string[] = [],
): MosfetPart {
  const sign = type === "nmos" ? 1 : -1;
  const cap = anchors.capacitance;
  // Ciss = Cgs + Cgd and Crss = Cgd, so the two overlap terms come straight off the data sheet. They
  // are PER METRE on a SPICE card, and W here is the 1 µm placeholder the section header describes —
  // so `cgso · W` is the published farads exactly, and only because W is exactly 1 µm.
  const overlap =
    cap === undefined ? {} : { cgso: (cap.cissF - cap.crssF) / 1e-6, cgdo: cap.crssF / 1e-6 };
  const capProvenance: Record<string, Provenance> =
    cap === undefined
      ? {}
      : {
          cgso: {
            confidence: "datasheet",
            source: `${cap.source} CGSO·W = Ciss − Crss.`,
            note: "Per metre of the PLACEHOLDER width, so it is not a physical overlap density; see the section header.",
          },
          cgdo: {
            confidence: "datasheet",
            source: `${cap.source} CGDO·W = Crss.`,
            note: "Per metre of the PLACEHOLDER width, so it is not a physical overlap density; see the section header.",
          },
        };
  return {
    part,
    kind: "mosfet",
    type,
    description,
    aliases,
    provenance: { confidence: "fitted", source: fitSource },
    parameterProvenance: {
      vto: {
        confidence: "datasheet",
        source: `${part} data sheet: VGS(th) band ${anchors.vgsTh.min}-${anchors.vgsTh.max} V at ID = ${(anchors.vgsTh.idTest * 1e6).toFixed(0)} µA. This model takes the band centre.`,
      },
      kp: { confidence: "fitted", source: fitSource },
      rd: {
        confidence: "fitted",
        source: fitSource,
        note: "A fitting parameter, not a measured package resistance. It absorbs the mobility degradation Level-1 cannot express.",
      },
      w: {
        confidence: "estimated",
        source: "not published — placeholder geometry, see the section header.",
      },
      l: {
        confidence: "estimated",
        source: "not published — placeholder geometry, see the section header.",
      },
      lambda: {
        confidence: "estimated",
        source: "not published",
        note: "Deliberately 0. See the section header: an invented lambda is a made-up output conductance in every saturated answer.",
      },
      gamma: {
        confidence: "estimated",
        source: "not published",
        note: "0 — no body effect. Correct for the usual bulk-tied-to-source connection and wrong for a stacked device.",
      },
      phi: { confidence: "estimated", source: "unused while gamma = 0" },
      rs: {
        confidence: "estimated",
        source: "not published",
        note: "0: the whole series resistance is in RD. A real part splits it, and the source share would shift the internal Vgs.",
      },
      ...capProvenance,
      maxStep: {
        confidence: "estimated",
        source: "a numerical setting, not a device property — see the note",
        note:
          "10 V, NOT the devices.ts default of 1 V, and this is LOAD-BEARING. The Level-1 step clamp " +
          "limits the iterate the DEVICE sees, while analysis.ts's convergence test looks only at the " +
          "SOLUTION VECTOR. For a part with a 3 V threshold driven from a 10 V gate the first solve " +
          "leaves the device off; the clamp then admits 1 V per iteration, and the solution vector does " +
          "not move at all while the device walks up toward threshold — so Newton declares convergence " +
          "on iteration 2 with the transistor still off. Measured at maxStep = 1: an IRLZ44N reports " +
          "400 mΩ against a 22 mΩ maximum and a 2N7000 reports 20 Ω against 5 Ω, both without any " +
          "error at all. 10 V is enough for the first iterate to cross the threshold of every part here.",
      },
    },
    limitations: [
      ...MOSFET_LEVEL1_LIMITS,
      ...(cap === undefined ? MOSFET_NO_GATE_CHARGE : MOSFET_CARD_GATE_CHARGE),
      ...extraLimits,
    ],
    params: {
      w: 1e-6,
      l: 1e-6,
      vto: sign * vtoMagnitude,
      kp: beta,
      lambda: 0,
      gamma: 0,
      phi: 0.6,
      rd,
      rs: 0,
      maxStep: 10,
      ...overlap,
    },
    anchors,
  };
}

export const MOSFETS: readonly MosfetPart[] = [
  nmosOrPmos(
    "2N7000",
    "nmos",
    "Small-signal N-channel MOSFET, 60 V, 200 mA, TO-92.",
    ["2N7000G", "BS170"],
    2.1,
    0.1,
    0.5,
    {
      vgsTh: {
        min: 0.8,
        max: 3.0,
        idTest: 250e-6,
        source: "onsemi 2N7000: VGS(th) = 0.8-3.0 V at ID = 250 µA, VDS = VGS.",
      },
      rdsOn: [
        {
          vgs: 10,
          id: 0.5,
          maxOhms: 5.0,
          source: "onsemi 2N7000: RDS(on) = 5.0 Ω max at VGS = 10 V, ID = 0.5 A (1.8 Ω typical).",
        },
      ],
    },
    "KP solved from RDS(on) ≈ 1.8 Ω typical at VGS = 10 V, ID = 0.5 A with VTO at the 2.1 V band centre and RD = 0.5 Ω.",
    [
      "BS170 is listed as an alias: same die and same specifications, but the PINOUT IS MIRRORED (D-G-S vs G-D-S). This library models the DEVICE, so the alias is right here and would be wrong in a footprint.",
    ],
  ),
  nmosOrPmos(
    "IRF540N",
    "nmos",
    "Standard-gate N-channel power MOSFET, 100 V, 33 A, TO-220.",
    ["IRF540NPBF"],
    3.0,
    7.32,
    0.02,
    {
      capacitance: {
        vds: 25,
        cissF: 1960e-12,
        cossF: 250e-12,
        crssF: 40e-12,
        source:
          "Infineon IRF540N: Ciss = 1960 pF, Coss = 250 pF, Crss = 40 pF at VGS = 0 V, VDS = 25 V, f = 1.0 MHz.",
      },
      vgsTh: {
        min: 2.0,
        max: 4.0,
        idTest: 250e-6,
        source: "Infineon IRF540N: VGS(th) = 2.0-4.0 V at ID = 250 µA, VDS = VGS.",
      },
      rdsOn: [
        {
          vgs: 10,
          id: 17,
          maxOhms: 0.044,
          source: "Infineon IRF540N: RDS(on) = 44 mΩ max at VGS = 10 V, ID = 17 A.",
        },
      ],
    },
    "KP solved from RDS(on) = 40 mΩ (a 10% margin under the 44 mΩ maximum) at VGS = 10 V, ID = 17 A, with RD = 20 mΩ and VTO at the 3.0 V band centre.",
    [
      "NOT A LOGIC-LEVEL PART. At VGS = 4.5 V this model saturates at ~8 A, so it cannot pass its rated 17 A from a 5 V gate drive. That is the real behaviour and it is the reason IRLZ44N exists.",
    ],
  ),
  nmosOrPmos(
    "IRLZ44N",
    "nmos",
    "Logic-level N-channel power MOSFET, 55 V, 47 A, TO-220.",
    ["IRLZ44NPBF"],
    1.5,
    33,
    0.016,
    {
      vgsTh: {
        min: 1.0,
        max: 2.0,
        idTest: 250e-6,
        source: "Infineon IRLZ44N: VGS(th) = 1.0-2.0 V at ID = 250 µA, VDS = VGS.",
      },
      rdsOn: [
        {
          vgs: 10,
          id: 25,
          maxOhms: 0.022,
          source: "Infineon IRLZ44N: RDS(on) = 22 mΩ max at VGS = 10 V, ID = 25 A.",
        },
        {
          vgs: 5,
          id: 25,
          maxOhms: 0.028,
          source: "Infineon IRLZ44N: RDS(on) = 28 mΩ max at VGS = 5 V, ID = 25 A.",
        },
      ],
    },
    "KP and RD solved TOGETHER from both published RDS(on) points (22 mΩ at VGS = 10 V and 28 mΩ at VGS = 5 V, ID = 25 A), backed off ~11% so neither sits on its limit. VTO at the 1.5 V band centre.",
  ),
  nmosOrPmos(
    "AO3400",
    "nmos",
    "Logic-level N-channel MOSFET, 30 V, 5.7 A, SOT-23.",
    ["AO3400A"],
    0.8,
    30,
    0.02,
    {
      vgsTh: {
        min: 0.55,
        max: 1.1,
        idTest: 250e-6,
        source: "Alpha & Omega AO3400A: VGS(th) = 0.55-1.1 V at ID = 250 µA, VDS = VGS.",
      },
      rdsOn: [
        {
          vgs: 4.5,
          id: 5,
          maxOhms: 0.033,
          source: "Alpha & Omega AO3400A: RDS(on) = 33 mΩ max at VGS = 4.5 V, ID = 5 A.",
        },
        {
          vgs: 2.5,
          id: 4,
          maxOhms: 0.045,
          source: "Alpha & Omega AO3400A: RDS(on) = 45 mΩ max at VGS = 2.5 V, ID = 4 A.",
        },
      ],
    },
    "KP and RD solved TOGETHER from both published RDS(on) points (33 mΩ at 4.5 V / 5 A and 45 mΩ at 2.5 V / 4 A), with VTO at the 0.8 V band centre.",
    [
      "The two published points cannot both be met with RD = 0 — Level-1's 1/(Vgs−Vth) law falls too fast between 2.5 V and 4.5 V. RD carries the difference, which is why KP here (30 A/V²) is larger than a TO-220 part's and means nothing physical.",
    ],
  ),
  nmosOrPmos(
    "AO3401",
    "pmos",
    "Logic-level P-channel MOSFET, −30 V, −4 A, SOT-23.",
    ["AO3401A"],
    0.8,
    14,
    0.036,
    {
      vgsTh: {
        min: 0.5,
        max: 1.0,
        idTest: 250e-6,
        source: "Alpha & Omega AO3401A: VGS(th) = −0.5 to −1.0 V at ID = −250 µA, VDS = VGS.",
      },
      rdsOn: [
        {
          vgs: 4.5,
          id: 3.4,
          maxOhms: 0.06,
          source: "Alpha & Omega AO3401A: RDS(on) = 60 mΩ max at VGS = −4.5 V, ID = −3.4 A.",
        },
        {
          vgs: 2.5,
          id: 2.9,
          maxOhms: 0.085,
          source: "Alpha & Omega AO3401A: RDS(on) = 85 mΩ max at VGS = −2.5 V, ID = −2.9 A.",
        },
      ],
    },
    "KP and RD solved TOGETHER from both published RDS(on) points, backed off ~7% so neither sits on its limit. VTO = −0.8 V, the band centre. Every magnitude above is quoted positive; VTO in the params is negative, which is the device-frame convention devices.ts expects for a P-channel enhancement part.",
  ),
  nmosOrPmos(
    "IRF9540N",
    "pmos",
    "P-channel power MOSFET, −100 V, −23 A, TO-220.",
    ["IRF9540NPBF"],
    3.0,
    2.32,
    0.04,
    {
      vgsTh: {
        min: 2.0,
        max: 4.0,
        idTest: 250e-6,
        source: "Infineon IRF9540N: VGS(th) = −2.0 to −4.0 V at ID = −250 µA, VDS = VGS.",
      },
      rdsOn: [
        {
          vgs: 10,
          id: 11,
          maxOhms: 0.117,
          source: "Infineon IRF9540N: RDS(on) = 117 mΩ max at VGS = −10 V, ID = −11 A.",
        },
      ],
    },
    "KP solved from RDS(on) = 105 mΩ (a 10% margin under the 117 mΩ maximum) at VGS = −10 V, ID = −11 A, with RD = 40 mΩ and VTO = −3.0 V.",
    [
      "NOT A LOGIC-LEVEL PART, for the same reason as the IRF540N: a −4.5 V gate leaves it far short of its rated current.",
    ],
  ),
];

// ── Operational amplifiers ──────────────────────────────────────────────────────────────────────────
//
// THE LOUDEST CAVEAT IN THIS FILE: `OpampMacromodel` HAS NO SLEW RATE. Its own header says so — the
// output follows the dominant pole with no large-signal current limit, so a step comes out as an
// exponential where a real part produces a straight ramp at V/µs. Every slew rate below is RECORDED IN
// THE ANCHORS AND USED BY NOTHING. Consequences, stated rather than discovered:
//
//   • Large-signal settling, overshoot on a square wave, and full-power bandwidth are all OPTIMISTIC
//     here, and the error is largest exactly where it matters — an LM358 asked for a 10 V step at
//     100 kHz will do it in this model and cannot do it on a bench, because 0.3 V/µs needs 33 µs.
//   • Small-signal frequency response IS right, and that is what the anchors test: GBW is a real
//     dominant-pole parameter this model implements.
//
// The RAILS are the second thing worth reading. `OpampParams` has ONE `railKnee` for two rails, and a
// real single-supply part is wildly asymmetric (an LM358 reaches ~20 mV of V− and stops ~1.5 V short of
// V+). So `vsp`/`vsn` here are NOT the supply pins — they are the datasheet OUTPUT SWING LIMITS, which
// reproduces the asymmetry exactly. {@link opampParamsAt} computes them for any supply from the
// published headroom. The cost is that this model cannot answer "how close to the rail did it get";
// it saturates at the swing limit and treats that as the rail.
//
// ROUT is estimated on every part here. Open-loop output resistance is essentially never published;
// what datasheets give is closed-loop output impedance versus frequency, which is ROUT/(1+loop gain)
// and cannot be inverted without the loop. 75 Ω is the devices.ts default and is the right order for a
// class-AB output stage. It affects nothing at light load and everything at 100 Ω.

const OPAMP_NO_SLEW: Provenance = {
  confidence: "datasheet",
  source: "recorded from the data sheet and NOT MODELLED",
  note: "OpampMacromodel has no large-signal current limit. See the section header.",
};

const OPAMP_ROUT: Provenance = {
  confidence: "estimated",
  source: "not published",
  note: "Open-loop ROUT is not on any of these data sheets; only closed-loop output impedance is. See the section header.",
};

const OPAMP_KNEE: Provenance = {
  confidence: "estimated",
  source: "not published",
  note: "How far from the swing limit the output starts compressing. 100 mV is a plausible class-AB knee; nothing publishes it.",
};

const OPAMP_LIMITS = [
  "NO SLEW RATE. The recorded slewRateVPerUs does nothing. Any large-signal timing answer from this part is optimistic.",
  "ONE POLE. There is no second pole, so this model CANNOT be unstable and CANNOT report a phase margin. A stability answer from it is about the dominant pole only.",
  "NO INPUT OFFSET AND NO BIAS CURRENT. VOS and IB are absent from OpampParams, so a precision part's headline specification is unrepresentable — an OP07 and a TL072 are indistinguishable here in exactly the way they differ most.",
  "NO PSRR and no supply current. The supply pins are not in the circuit at all.",
  "NO NOISE. A low-noise part's noise density is not expressible; the noise machinery in ac.ts has no opamp device to attach to.",
  "vsp/vsn are OUTPUT SWING LIMITS, not supply pins. See the section header.",
  "NO TEMPERATURE DEPENDENCE AT ALL. OpampMacromodel has no temperature term, so nothing here drifts — which is the entire subject of a precision part's data sheet.",
] as const;

function opamp(
  part: string,
  description: string,
  aliases: readonly string[],
  gain: number,
  gbwHz: number,
  cmrrDb: number,
  rin: number,
  rinProv: Provenance,
  anchors: Omit<OpampAnchors, "gbwHz" | "aol" | "cmrrDb">,
  nominal: { pos: number; neg: number },
  extraLimits: readonly string[] = [],
): OpampPart {
  const full: OpampAnchors = { ...anchors, gbwHz, aol: gain, cmrrDb };
  return {
    part,
    kind: "opamp",
    description,
    aliases,
    provenance: { confidence: "datasheet", source: anchors.source },
    parameterProvenance: {
      rout: OPAMP_ROUT,
      rin: rinProv,
      railKnee: OPAMP_KNEE,
      vsp: {
        confidence: "datasheet",
        source: `${anchors.source} — output swing limit at the nominal ±${nominal.pos} V supply, not the supply pin.`,
      },
      vsn: {
        confidence: "datasheet",
        source: `${anchors.source} — output swing limit at the nominal ±${nominal.pos} V supply, not the supply pin.`,
      },
    },
    limitations: [...OPAMP_LIMITS, ...extraLimits],
    nominalSupply: nominal,
    anchors: full,
    params: {
      gain,
      gainBandwidthHz: gbwHz,
      rout: 75,
      rin,
      cmrr: Math.pow(10, cmrrDb / 20),
      vsp: nominal.pos - anchors.outputHeadroomPosV,
      vsn: nominal.neg + anchors.outputHeadroomNegV,
      railKnee: 0.1,
    },
  };
}

export const OPAMPS: readonly OpampPart[] = [
  opamp(
    "LM358",
    "Dual low-power single-supply opamp, bipolar input, 3-32 V.",
    ["LM358N", "LM2904"],
    1e5,
    1.0e6,
    80,
    2e6,
    {
      confidence: "estimated",
      source: "not published",
      note: "Differential input resistance is not on the LM358 data sheet; 2 MΩ is inferred from the 45 nA typical bias current and is an order-of-magnitude claim.",
    },
    {
      slewRateVPerUs: 0.3,
      supplyMinV: 3,
      supplyMaxV: 32,
      outputHeadroomPosV: 1.5,
      outputHeadroomNegV: 0.02,
      source:
        "TI LM358 data sheet: AVOL = 100 V/mV typ, unity-gain bandwidth 1 MHz typ, SR = 0.3 V/µs, CMRR = 80 dB typ.",
    },
    { pos: 15, neg: -15 },
    [
      "THE ASYMMETRY IS THE PART. Its output reaches within ~20 mV of V− and stops ~1.5 V short of V+, which is why it works on a single supply at all. That is in vsp/vsn here, and it means a symmetric-swing assumption about this part is wrong by 1.5 V.",
      "The published input common-mode range does not include V+; this model has no input-range limit at all and will happily amplify a common-mode signal at the positive rail.",
    ],
  ),
  opamp(
    "LM324",
    "Quad low-power single-supply opamp, bipolar input, 3-32 V. Same die family as the LM358.",
    ["LM324N", "LM2902"],
    1e5,
    1.2e6,
    70,
    2e6,
    {
      confidence: "estimated",
      source: "not published",
      note: "Same inference as the LM358; same die family.",
    },
    {
      slewRateVPerUs: 0.5,
      supplyMinV: 3,
      supplyMaxV: 32,
      outputHeadroomPosV: 1.5,
      outputHeadroomNegV: 0.02,
      source:
        "TI LM324 data sheet: AVOL = 100 V/mV typ, unity-gain bandwidth 1.2 MHz typ, SR = 0.5 V/µs, CMRR = 70 dB typ (65 dB min).",
    },
    { pos: 15, neg: -15 },
    [
      "CMRR = 70 dB is the LOWEST in this library by a wide margin, and it is a real specification rather than a modelling shortfall — an LM324 is not a differential-measurement part.",
    ],
  ),
  opamp(
    "TL072",
    "Dual JFET-input opamp, low noise, ±5 to ±18 V.",
    ["TL072CP", "TL071", "TL074"],
    2e5,
    3.0e6,
    100,
    1e12,
    {
      confidence: "datasheet",
      source: "TI TL072 data sheet: input resistance 10^12 Ω typ (JFET gate).",
    },
    {
      slewRateVPerUs: 13,
      supplyMinV: 10,
      supplyMaxV: 36,
      outputHeadroomPosV: 1.5,
      outputHeadroomNegV: 1.5,
      source:
        "TI TL072 data sheet: AVD = 200 V/mV typ, unity-gain bandwidth 3 MHz typ, SR = 13 V/µs, CMRR = 100 dB typ, VOM = ±13.5 V typ at ±15 V.",
    },
    { pos: 15, neg: -15 },
    [
      "TL071 (single) and TL074 (quad) are aliases: same amplifier, different count per package.",
      "The TL07x's characteristic failure — phase inversion when the input goes below the common-mode range — is NOT modelled. This part has no input range at all here.",
    ],
  ),
  opamp(
    "OPA2134",
    "Dual FET-input audio opamp, ±2.5 to ±18 V.",
    ["OPA134", "OPA4134"],
    1e6,
    8.0e6,
    100,
    1e13,
    {
      confidence: "datasheet",
      source: "TI OPA134 data sheet: input impedance 10^13 Ω || 2 pF.",
    },
    {
      slewRateVPerUs: 20,
      supplyMinV: 5,
      supplyMaxV: 36,
      outputHeadroomPosV: 1.1,
      outputHeadroomNegV: 1.1,
      source:
        "TI OPA134/OPA2134 data sheet: open-loop gain 120 dB typ, GBW = 8 MHz, SR = 20 V/µs, CMRR = 100 dB typ, output ±13.9 V typ at ±15 V into 10 kΩ.",
    },
    { pos: 15, neg: -15 },
    [
      "Chosen for audio because of its distortion (0.00008% THD+N), which is a LARGE-SIGNAL NONLINEARITY this model does not have — the only nonlinearity here is the rail clip. The one number this part is bought for is unrepresentable.",
    ],
  ),
  opamp(
    "OP07",
    "Precision low-offset bipolar opamp, ±3 to ±18 V.",
    ["OP07C", "OP07D", "OP07CP"],
    5e5,
    0.6e6,
    120,
    3e7,
    {
      confidence: "datasheet",
      source: "Analog Devices OP07 data sheet: differential input resistance 30 MΩ typ.",
    },
    {
      slewRateVPerUs: 0.3,
      supplyMinV: 6,
      supplyMaxV: 36,
      outputHeadroomPosV: 2.0,
      outputHeadroomNegV: 2.0,
      source:
        "Analog Devices OP07 data sheet: AVO = 500 V/mV typ (400 V/mV min), GBW = 0.6 MHz, SR = 0.3 V/µs, CMRR = 120 dB typ (110 dB min), VO = ±12.5 V min at ±15 V into 2 kΩ.",
    },
    { pos: 15, neg: -15 },
    [
      "THE OP07 IS BOUGHT FOR ITS 75 µV OFFSET AND ITS 1.3 µV/°C DRIFT, and OpampParams has neither. In this library an OP07 differs from a TL072 only in gain, bandwidth and CMRR — which is to say, in none of the things that make it a precision part.",
    ],
  ),
  opamp(
    "NE5534",
    "Low-noise bipolar opamp, 3.5 nV/√Hz, ±3 to ±20 V.",
    ["NE5534A", "NE5532", "SA5534"],
    1e5,
    10.0e6,
    100,
    1e5,
    {
      confidence: "datasheet",
      source:
        "TI NE5534 data sheet: input resistance 100 kΩ typ — LOW, and the direct cost of the low noise (large input-stage bias current).",
    },
    {
      slewRateVPerUs: 13,
      supplyMinV: 6,
      supplyMaxV: 40,
      outputHeadroomPosV: 2.0,
      outputHeadroomNegV: 2.0,
      source:
        "TI NE5534 data sheet: AVD = 100 V/mV typ, unity-gain bandwidth 10 MHz, SR = 13 V/µs, CMRR = 100 dB typ, VOM = ±13 V typ at ±15 V.",
    },
    { pos: 15, neg: -15 },
    [
      "THE NOISE IS THE PART AND THE NOISE IS NOT MODELLED. 3.5 nV/√Hz at 1 kHz is why anyone specifies an NE5534, and OpampParams has no noise term.",
      "RIN = 100 kΩ is genuinely low and IS represented, which matters: this part loads a high-impedance source in a way a TL072 does not, and that difference is visible in a simulation.",
      "NE5532 is listed as an alias — it is the dual, internally compensated for unity gain. The bare NE5534 is NOT unity-gain stable (it needs external compensation below a gain of 3), a fact this single-pole model structurally cannot show.",
    ],
  ),
  opamp(
    "LM741",
    "General-purpose internally-compensated bipolar opamp, ±5 to ±18 V.",
    ["UA741", "LM741C", "MC1741"],
    2e5,
    1.0e6,
    90,
    2e6,
    {
      confidence: "datasheet",
      source: "TI LM741 data sheet: input resistance 2 MΩ typ (0.3 MΩ min).",
    },
    {
      slewRateVPerUs: 0.5,
      supplyMinV: 10,
      supplyMaxV: 36,
      outputHeadroomPosV: 2.0,
      outputHeadroomNegV: 2.0,
      source:
        "TI LM741 data sheet: large-signal voltage gain 200 V/mV typ, unity-gain bandwidth 1 MHz typ, SR = 0.5 V/µs, CMRR = 90 dB typ, VO = ±13 V typ at ±15 V into 2 kΩ.",
    },
    { pos: 15, neg: -15 },
  ),
];

/**
 * This part's parameters at a specific supply, with the output swing limits recomputed from the
 * published headroom.
 *
 * REFUSES a supply outside the part's rating rather than extrapolating, and refuses one so small that
 * the published headroom leaves no linear region at all — which is a real answer about a real part
 * (an OP07 on ±2.5 V has nowhere to swing) and not a numerical problem to be nudged past.
 */
export function opampParamsAt(model: OpampPart, vPos: number, vNeg: number): OpampParams {
  if (!Number.isFinite(vPos) || !Number.isFinite(vNeg))
    throw new Error(`${model.part}: supply rails must be finite, got ${vNeg}..${vPos}`);
  const span = vPos - vNeg;
  const { supplyMinV, supplyMaxV, outputHeadroomPosV, outputHeadroomNegV } = model.anchors;
  if (span < supplyMinV || span > supplyMaxV)
    throw new Error(
      `${model.part}: a ${span} V total supply is outside the published ${supplyMinV}-${supplyMaxV} V ` +
        `rating. Extrapolating a macromodel past a part's supply range produces numbers with no ` +
        `datasheet behind them, so this refuses instead.`,
    );
  const vsp = vPos - outputHeadroomPosV;
  const vsn = vNeg + outputHeadroomNegV;
  if (!(vsp - vsn > 0.2))
    throw new Error(
      `${model.part}: at ${vNeg}..${vPos} V the published output headroom (${outputHeadroomNegV} V / ` +
        `${outputHeadroomPosV} V) leaves a swing of ${(vsp - vsn).toFixed(3)} V. There is no linear ` +
        `region; this part cannot be used at this supply.`,
    );
  return { ...model.params, vsp, vsn };
}

// ── The catalog and the lookup ──────────────────────────────────────────────────────────────────────

/** Every part, in one list. */
export const ALL_PARTS: readonly PartModel[] = [...DIODES, ...BJTS, ...MOSFETS, ...OPAMPS];

/**
 * Packaging and RoHS suffixes that name the same die.
 *
 * DELIBERATELY SHORT, and the exclusions matter more than the inclusions:
 *   • `S`, `A`, `C` are NOT here. BAT54S/A/C are DUAL-die parts, and 2N2222 vs 2N2222A and
 *     1N4728 vs 1N4728A are real distinctions. Each of those is handled by an explicit alias on the
 *     part that genuinely shares a die, so the claim is written down instead of inferred.
 *   • No digits are ever stripped, which is what keeps `1N4149` (a real, different part) from
 *     resolving to `1N4148`.
 */
const PACKAGE_SUFFIXES: readonly string[] = [
  "G",
  "W",
  "WS",
  "WT",
  "TR",
  "TA",
  "RL",
  "RLG",
  "LT1",
  "LT1G",
  "TP",
  "E3",
  "BU",
  "7F",
  "W7F",
  "ND",
];

/** Uppercase, and drop everything that is not a letter or a digit. `1n4148w-7-f` → `1N4148W7F`. */
export function normalizePartKey(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function buildIndex(): ReadonlyMap<string, PartModel> {
  const index = new Map<string, PartModel>();
  const claim = (key: string, model: PartModel, what: string): void => {
    if (key === "") throw new Error(`${model.part}: ${what} normalizes to an empty key`);
    const existing = index.get(key);
    if (existing !== undefined) {
      if (existing === model) return; // an alias that normalizes onto its own canonical name
      throw new Error(
        `part key "${key}" is claimed by both ${existing.part} and ${model.part}. Two parts cannot ` +
          `share a lookup key — one of them would be silently substituted for the other.`,
      );
    }
    index.set(key, model);
  };
  for (const model of ALL_PARTS) {
    claim(normalizePartKey(model.part), model, `canonical name "${model.part}"`);
    for (const alias of model.aliases) claim(normalizePartKey(alias), model, `alias "${alias}"`);
  }
  return index;
}

const PART_INDEX = buildIndex();

/**
 * Find a part by the number written on a schematic, or `undefined`.
 *
 * A MISS RETURNS UNDEFINED AND NEVER A NEAREST GUESS. That is the whole contract: `circuitFromNetlist`
 * currently tells its caller "I used the default diode model" for every `D…`, and the only thing that
 * makes replacing that caveat an improvement rather than a regression is that the replacement is a
 * real part. A lookup that answered `1N4001` for an unrecognised string would put an invented forward
 * voltage behind the authority of a named component.
 *
 * Two passes, both exact: the normalized string, then the normalized string with ONE whitelisted
 * packaging suffix removed. Nothing else is tried — no prefix stripping, no edit distance, no
 * longest-prefix match.
 */
export function lookupPart(query: string): PartModel | undefined {
  const key = normalizePartKey(query);
  if (key === "") return undefined;
  const direct = PART_INDEX.get(key);
  if (direct !== undefined) return direct;
  for (const suffix of PACKAGE_SUFFIXES) {
    if (key.length > suffix.length && key.endsWith(suffix)) {
      const hit = PART_INDEX.get(key.slice(0, key.length - suffix.length));
      if (hit !== undefined) return hit;
    }
  }
  return undefined;
}

/** {@link lookupPart}, narrowed to a diode. A part of another kind is a miss, not a coercion. */
export function lookupDiode(query: string): DiodePart | undefined {
  const p = lookupPart(query);
  return p !== undefined && p.kind === "diode" ? p : undefined;
}

export function lookupBjt(query: string): BjtPart | undefined {
  const p = lookupPart(query);
  return p !== undefined && p.kind === "bjt" ? p : undefined;
}

export function lookupMosfet(query: string): MosfetPart | undefined {
  const p = lookupPart(query);
  return p !== undefined && p.kind === "mosfet" ? p : undefined;
}

export function lookupOpamp(query: string): OpampPart | undefined {
  const p = lookupPart(query);
  return p !== undefined && p.kind === "opamp" ? p : undefined;
}

/** Every lookup key the library answers to, sorted. For diagnostics and for a "did you mean" UI. */
export function knownPartKeys(): string[] {
  return [...PART_INDEX.keys()].sort();
}

// ── Structural validation, at module load ───────────────────────────────────────────────────────────
//
// A malformed model THROWS on import rather than producing a wrong number later. The checks are the
// ones that can go stale silently: a parameterProvenance key that no longer names a parameter (a
// provenance claim pointing at nothing), an anchor band that is inverted or non-positive, and an
// opamp whose nominal supply its own params contradict.

/**
 * A CHARGE PARAMETER'S SOURCE MUST QUOTE ITS VALUE. This is where "a part whose capacitances cannot be
 * sourced keeps its caveat" stops being a rule somebody remembers.
 *
 * The failure it exists to catch is specific and it is tempting: a part is fitted from a data sheet
 * that publishes no capacitance, so someone borrows CJE and CJC from a sibling that shares the die and
 * the part inherits the entry's confidence on the way past. Nothing then distinguishes a measured
 * capacitance from a family-typical one — for THAT part or, once it has happened once, for any part,
 * because the four levels only mean anything if they are never wrong.
 *
 * ── TWO THINGS THIS GOT WRONG FIRST, BOTH FOUND BY ADVERSARIAL REVIEW ───────────────────────────────
 *
 * 1. IT WAS ARMED ONLY AT `datasheet` CONFIDENCE (`if (prov.confidence !== "datasheet") continue`).
 *    Every caveated part in this file — BC547B, BC557B, BC337 — is `fitted`, so the guard could not
 *    see the exact edit it was written to stop, and the mutation credited with proving it fires was
 *    in fact stopped by the unrelated fT-anchor pairing rule one block below. Measured: giving BC337
 *    the 2N3904's CJE/CJC/TF at its own `fitted` confidence, plus the fT anchor, was admitted to the
 *    AC network with no test noticing. So the rule is now CONFIDENCE-INDEPENDENT: a charge parameter
 *    is either traceable to a quoted number or it is not in this file.
 *
 * 2. IT MATCHED THE PARAMETER'S NAME, NEVER ITS VALUE — and for the MOSFET it searched for a substring
 *    THE CODE ITSELF HAD JUST APPENDED (`nmosOrPmos` writes "CGSO·W = Ciss − Crss." onto the
 *    citation and the guard then looked for "CGSO" in it), so no anchor text could ever make it
 *    throw. Meanwhile five separate mutations of the shipped NUMBERS — 2N3904 CJC ×2, CJE ×2, TF
 *    ×1.5, IRF540N Ciss ×2, Crss ×5 — all SURVIVED the whole engine suite, because every closed form
 *    in the tests re-derives its expectation from the same `literals(part)` the code stamps. The cited
 *    source is a verbatim vendor card sitting in the same object; it can be PARSED, and now is.
 *
 * So: every charge parameter this file sets must be backed by a provenance whose source QUOTES IT
 * WITH ITS VALUE — `CJE=4.493p` on the card, `Ciss = 1960 pF` on the data sheet — and the quoted
 * number must equal the number the model is loaded with. A part whose capacitances cannot be sourced
 * that way keeps its caveat, which is the whole of clause 4.
 */
const BJT_CHARGE_PARAMETERS = ["cje", "vje", "mje", "cjc", "vjc", "mjc", "tf", "tr"] as const;

/** SPICE's magnitude suffixes. Case-insensitive, and MEG must be tried before M — M alone is milli. */
const SPICE_SUFFIXES: Readonly<Record<string, number>> = {
  meg: 1e6,
  t: 1e12,
  g: 1e9,
  k: 1e3,
  m: 1e-3,
  u: 1e-6,
  "µ": 1e-6,
  n: 1e-9,
  p: 1e-12,
  f: 1e-15,
};

/** Units a citation actually writes after a magnitude. Deliberately short — see {@link quotedValue}. */
const CITED_UNITS = new Set(["", "f", "farad", "farads", "s", "sec", "v", "a", "hz", "ω", "ohm"]);

/**
 * The value a citation QUOTES for one symbol, in SI units, or null when it does not quote one.
 *
 * Reads both spellings a real citation uses: a SPICE card's `CJE=4.493p` and a data sheet's
 * `Ciss = 1960 pF`. The suffix is SPICE's, so `f` is femto and `m` is milli.
 *
 * ── TWO PARSING TRAPS, BOTH HIT WHILE WRITING THIS ────────────────────────────────────────────────
 *
 * The negative lookbehind is load-bearing: without it `TF` matches inside `VTF`, `ITF` and `XTF`, all
 * three of which sit on the same card as the TF it is looking for.
 *
 * And the trailing token is only read as a magnitude when it PARSES as one. A card is a space-
 * separated list, so `VJE=.75 TR=239.5n` puts the letters `TR` immediately after the number `.75` —
 * read as a suffix that is `T` for tera, which turned 0.75 V into 7.5e11 and made the guard throw on
 * the shipped 2N3904. A tail that is not `<magnitude?><unit?>` means the number simply ended.
 */
function quotedValue(source: string, symbol: string): number | null {
  const re = new RegExp(
    `(?<![A-Za-z0-9])${symbol}\\s*=\\s*([-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?)\\s?([A-Za-zµΩ]*)`,
    "i",
  );
  const m = re.exec(source);
  if (m === null) return null;
  const mantissa = Number(m[1]);
  if (!Number.isFinite(mantissa)) return null;
  const tail = (m[2] ?? "").toLowerCase();
  if (tail === "") return mantissa;
  if (tail.startsWith("meg") && CITED_UNITS.has(tail.slice(3))) return mantissa * 1e6;
  const scale = SPICE_SUFFIXES[tail[0]!];
  if (scale !== undefined && CITED_UNITS.has(tail.slice(1))) return mantissa * scale;
  return mantissa;
}

/** Same number to within round-tripping through a decimal literal. Not a tolerance. */
function sameNumber(a: number, b: number): boolean {
  return a === b || Math.abs(a / b - 1) < 1e-12;
}

function requireQuoted(part: string, what: string, source: string, symbol: string, value: number) {
  const quoted = quotedValue(source, symbol);
  if (quoted === null)
    throw new Error(
      `${part}: ${what} is set to ${value}, but the source it cites does not QUOTE ${symbol} with a ` +
        `value — "${source}". A capacitance or transit time the cited document does not publish is ` +
        `a number borrowed from somewhere else, and once it is in this file nothing distinguishes it ` +
        `from a measured one. That is exactly what the four confidence levels exist to prevent, and ` +
        `it would make the honest-caveat property worthless for every part at once. Cite a document ` +
        `that quotes it, or leave the parameter out and keep the caveat.`,
    );
  if (!sameNumber(quoted, value))
    throw new Error(
      `${part}: ${what} is loaded with ${value}, but the source it cites quotes ${symbol} = ` +
        `${quoted} — "${source}". The provenance and the number disagree, so one of them is wrong; ` +
        `a citation that names a parameter it does not agree with certifies nothing about its value.`,
    );
}

function checkChargeIsSourced(model: PartModel): void {
  const params = model.params as Record<string, number | undefined>;
  switch (model.kind) {
    case "bjt": {
      // The card is quoted verbatim in the provenance, so every one of these is checkable against the
      // document rather than against the file's own belief about it.
      for (const name of BJT_CHARGE_PARAMETERS) {
        const value = params[name];
        if (value === undefined || value === 0) continue;
        requireQuoted(
          model.part,
          name.toUpperCase(),
          provenanceFor(model, name).source,
          name.toUpperCase(),
          value,
        );
      }
      break;
    }
    case "mosfet": {
      const cap = model.anchors.capacitance;
      const cgso = params.cgso ?? 0;
      const cgdo = params.cgdo ?? 0;
      if (cgso === 0 && cgdo === 0) break;
      if (cap === undefined)
        throw new Error(
          `${model.part}: CGSO/CGDO are set but the part records no published capacitance anchor. ` +
            `A gate overlap here is DERIVED from Ciss and Crss; with no anchor there is nothing it ` +
            `could have been derived from, so the number came from somewhere this file cannot name.`,
        );
      // The anchor's own citation must quote the two numbers the anchor claims. This is what a
      // "family-typical, borrowed from a sibling die" source fails: it quotes nothing.
      requireQuoted(model.part, "the Ciss anchor", cap.source, "Ciss", cap.cissF);
      requireQuoted(model.part, "the Crss anchor", cap.source, "Crss", cap.crssF);
      requireQuoted(model.part, "the Coss anchor", cap.source, "Coss", cap.cossF);
      // Coss = Cds + Crss with Cds > 0, so this ordering is physics and not bookkeeping. It is also
      // the constraint any future CBD must satisfy: Cds = Coss − Crss.
      if (!(cap.cossF > cap.crssF))
        throw new Error(
          `${model.part}: Coss = ${cap.cossF} F is not greater than Crss = ${cap.crssF} F. Coss is ` +
            `Cds + Crss with Cds a real junction, so this pair cannot both be right.`,
        );
      const cbd = params.cbd ?? 0;
      if (cbd !== 0 && !sameNumber(cbd, cap.cossF - cap.crssF))
        throw new Error(
          `${model.part}: CBD is ${cbd} F where the anchor makes Cds = Coss − Crss = ` +
            `${cap.cossF - cap.crssF} F. A drain-bulk capacitance that is not the published one is a ` +
            `curve this file invented from a single point.`,
        );
      // And the derivation itself: Ciss = Cgs + Cgd, Crss = Cgd, taken per metre of the placeholder
      // width. Mutating either published number now breaks this equality rather than moving both
      // sides of a test's closed form at once.
      const w = model.params.w;
      if (!sameNumber(cgso * w, cap.cissF - cap.crssF))
        throw new Error(
          `${model.part}: CGSO·W = ${cgso * w} F but the anchor makes Ciss − Crss = ` +
            `${cap.cissF - cap.crssF} F. The overlap capacitance is DERIVED from the published pair ` +
            `and must equal it; a mismatch means the model no longer carries the number it cites.`,
        );
      if (!sameNumber(cgdo * w, cap.crssF))
        throw new Error(
          `${model.part}: CGDO·W = ${cgdo * w} F but the anchor publishes Crss = ${cap.crssF} F.`,
        );
      for (const name of ["cgbo", "cbs"] as const) {
        const value = params[name];
        if (value === undefined || value === 0) continue;
        requireQuoted(
          model.part,
          name.toUpperCase(),
          provenanceFor(model, name).source,
          name.toUpperCase(),
          value,
        );
      }
      break;
    }
    default:
      break;
  }
}

/**
 * A CAVEAT THE CODE NO LONGER EARNS IS A LIE IN THE OTHER DIRECTION, so the limitation text and the
 * parameters are checked against each other.
 *
 * "NO CHARGE STORAGE … an AC analysis REFUSES it" is a promise about what the engine does with this
 * entry. A part that later gains CJE and keeps that sentence tells the reader the opposite of the
 * truth — and it is the same edit clause 4 forbids, seen from the far side.
 */
function checkCaveatMatchesCharge(model: PartModel): void {
  const params = model.params as Record<string, number | undefined>;
  const marker = model.kind === "mosfet" ? "NO GATE CHARGE" : "NO CHARGE STORAGE";
  if (model.kind !== "bjt" && model.kind !== "mosfet") return;
  const charged =
    model.kind === "bjt"
      ? (params.cje ?? 0) > 0 || (params.tf ?? 0) > 0 || (params.cjc ?? 0) > 0
      : (params.cgso ?? 0) > 0 || (params.cgdo ?? 0) > 0;
  const claims = model.limitations.some((l) => l.includes(marker));
  if (charged && claims)
    throw new Error(
      `${model.part}: the entry carries charge parameters AND a "${marker}" limitation saying an AC ` +
        `analysis refuses it. One of the two is now false, and the caveat is the half a reader ` +
        `trusts.`,
    );
  if (!charged && !claims)
    throw new Error(
      `${model.part}: the entry sets no charge parameters and records no "${marker}" limitation. A ` +
        `part this engine will REFUSE in AC must say so where a reader looks, not only where the ` +
        `refusal happens.`,
    );
}

function validate(): void {
  for (const model of ALL_PARTS) {
    const params = model.params as Record<string, unknown>;
    for (const key of Object.keys(model.parameterProvenance)) {
      if (!Object.prototype.hasOwnProperty.call(params, key)) {
        throw new Error(
          `${model.part}: parameterProvenance names "${key}", which is not a parameter of this ` +
            `model. A provenance claim that points at nothing is worse than none — it reads as ` +
            `evidence for a number that is not there.`,
        );
      }
    }
    if (model.provenance.source.trim() === "")
      throw new Error(`${model.part}: provenance has an empty source`);
    checkChargeIsSourced(model);
    checkCaveatMatchesCharge(model);

    switch (model.kind) {
      case "diode": {
        if (model.anchors.forward.length === 0)
          throw new Error(`${model.part}: a diode with no forward anchor cannot be checked at all`);
        for (const a of model.anchors.forward) {
          if (!(a.current > 0))
            throw new Error(`${model.part}: forward anchor current must be > 0`);
          if (!(a.vfMax > a.vfMin && a.vfMin > 0))
            throw new Error(
              `${model.part}: forward anchor band ${a.vfMin}..${a.vfMax} V is not a band`,
            );
        }
        const z = model.anchors.zener;
        if (z !== undefined) {
          if (!(z.current > 0 && z.vzMax > z.vzMin && z.vzMin > 0 && z.zztOhms > 0))
            throw new Error(`${model.part}: malformed zener anchor`);
          if (model.params.bv === undefined || model.params.ibv === undefined)
            throw new Error(`${model.part}: a zener anchor needs BV and IBV in the params`);
        }
        break;
      }
      case "bjt": {
        if (model.anchors.hfe.length === 0)
          throw new Error(`${model.part}: a BJT with no hFE anchor cannot be checked at all`);
        for (const a of model.anchors.hfe) {
          if (!(a.ic > 0 && a.vce > 0 && a.max > a.min && a.min > 0))
            throw new Error(`${model.part}: malformed hFE anchor at IC = ${a.ic} A`);
        }
        // An fT anchor is a claim about CHARGE. A part with no transit time has an infinite fT, so
        // recording a finite one beside it would be a datasheet number the model cannot even
        // approach — and a test comparing them would be testing nothing.
        const hasCharge = (model.params.tf ?? 0) > 0 || (model.params.cje ?? 0) > 0;
        if (model.anchors.ft !== undefined) {
          const a = model.anchors.ft;
          if (!(a.ic > 0 && a.vce > 0 && a.minHz > 0 && a.measuredAtHz > 0))
            throw new Error(`${model.part}: malformed fT anchor`);
          if (!hasCharge)
            throw new Error(
              `${model.part}: an fT anchor is recorded but the model carries no TF and no CJE, so ` +
                `its fT is INFINITE. The anchor is a datasheet claim about charge storage this ` +
                `entry does not have.`,
            );
        } else if (hasCharge) {
          throw new Error(
            `${model.part}: charge parameters are set but no fT anchor is recorded. fT is the one ` +
              `published number a charge model can be checked against; leaving it out means the ` +
              `capacitances are checked against nothing.`,
          );
        }
        break;
      }
      case "mosfet": {
        const t = model.anchors.vgsTh;
        if (!(t.max > t.min && t.min > 0 && t.idTest > 0))
          throw new Error(`${model.part}: malformed VGS(th) anchor`);
        const magnitude = Math.abs(model.params.vto ?? 0);
        if (!(magnitude >= t.min && magnitude <= t.max))
          throw new Error(
            `${model.part}: VTO magnitude ${magnitude} V is outside its own published band ` +
              `${t.min}..${t.max} V. The parameter and the anchor disagree, so one of them is wrong.`,
          );
        const wantSign = model.type === "nmos" ? 1 : -1;
        if (Math.sign(model.params.vto ?? 0) !== wantSign)
          throw new Error(
            `${model.part}: a ${model.type} enhancement device needs VTO of sign ${wantSign}, got ${model.params.vto}`,
          );
        if (model.anchors.rdsOn.length === 0)
          throw new Error(
            `${model.part}: a MOSFET with no RDS(on) anchor cannot be checked at all`,
          );
        for (const a of model.anchors.rdsOn) {
          if (!(a.vgs > 0 && a.id > 0 && a.maxOhms > 0))
            throw new Error(`${model.part}: malformed RDS(on) anchor at VGS = ${a.vgs} V`);
        }
        break;
      }
      case "opamp": {
        const a = model.anchors;
        if (!(a.gbwHz > 0 && a.aol > 1 && a.slewRateVPerUs > 0))
          throw new Error(`${model.part}: malformed opamp anchors`);
        if (model.params.gainBandwidthHz !== a.gbwHz || model.params.gain !== a.aol)
          throw new Error(
            `${model.part}: the params and the anchors disagree about gain or gain-bandwidth. The ` +
              `anchor is the datasheet claim and the param is what the model is fed; they must be ` +
              `the same number or the test is checking nothing.`,
          );
        // opampParamsAt refuses a supply the part cannot use; the nominal one must not be refused.
        opampParamsAt(model, model.nominalSupply.pos, model.nominalSupply.neg);
        break;
      }
    }
  }
}

validate();
