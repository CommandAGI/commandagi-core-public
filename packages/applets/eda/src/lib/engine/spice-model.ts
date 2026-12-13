/**
 * `.MODEL` AND `.SUBCKT` — reading a vendor SPICE library into the parameter sets `./devices.ts`
 * already accepts.
 *
 * ── WHY THIS EXISTS, AND WHAT IT REPLACES ───────────────────────────────────────────────────────────
 *
 * `./model-library.ts` is 37 parts, hand-entered, with 149 source citations. The provenance design in
 * that file is good and stays. The SHAPE is wrong: the unit of work is ONE hand-entered part against a
 * population of millions, and the only reason the table exists at all is that the native MNA kernel
 * could not read a SPICE model card. This module is that reader. It does not delete a single curated
 * part; it stops the table being the only way to grow.
 *
 * The two halves buy different things:
 *   • `.MODEL` maps onto {@link DiodeParams} / {@link BjtParams} / {@link MosfetParams} almost
 *     field-for-field, because those are already the Berkeley / Gummel-Poon / Shichman-Hodges names.
 *   • `.SUBCKT` is the one that matters. An opamp is not a primitive — an LM358 ships as a subcircuit
 *     of ~20 internal devices — and the same is true of every regulator, optocoupler and MOSFET
 *     module. Flattening one (`./subcircuit.ts`) buys all of them from files we do not author.
 *
 * ── PROVENANCE IS BY CONSTRUCTION, WHICH IS THE IMPROVEMENT ─────────────────────────────────────────
 *
 * A card read out of a NAMED vendor document is `datasheet` confidence because of where it came from,
 * not because someone typed a citation next to it. A card whose origin is not declared is NOT
 * `datasheet` — {@link SpiceOrigin} has no third state, so the caller cannot forget to say.
 *
 * ── A PARAMETER WITH NOWHERE TO GO IS RECORDED, NEVER DROPPED ───────────────────────────────────────
 *
 * This is the failure this module is most likely to produce and the one that would be hardest to see.
 * A real vendor BJT card carries CJE, CJC, TF, TR, MJC, VJC; `BjtParams` now HAS somewhere to put them
 * because the shipped Gummel-Poon is DC-only. Reading such a card, discarding those parameters, and
 * then reporting the part as `datasheet` confidence is a PLAUSIBLE WRONG ANSWER WITH NO ERROR — the
 * exact class this kernel's whole history is about. So every parameter the card names and the kernel
 * cannot use is carried on {@link ImportedModelBase.unmodelled} with its value as written, and named
 * again in `limitations`. `netlist-circuit.ts` reports it on the part. Nothing is silently dropped.
 *
 * The three-way split of a card parameter, and the reason each is a different answer:
 *   MODELLED    it lands in the params object.
 *   UNMODELLED  a real SPICE parameter for this device type that this kernel does not implement. It is
 *               RECORDED with its value, and the model's limitations say so. W17 is what gives the
 *               charge parameters somewhere to go; this module is its supplier and does not pre-empt
 *               it by inventing a home.
 *   UNKNOWN     a name this reader does not recognise for this device type. The CARD IS REFUSED. Not
 *               because an unknown name is necessarily important, but because "I read a card I did not
 *               fully understand and gave you a datasheet-confidence parameter set" is not a sentence
 *               this file is allowed to say.
 *
 * ── A REFUSAL IS PER CARD AND IS REMEMBERED ─────────────────────────────────────────────────────────
 *
 * A real vendor library is mostly cards this kernel cannot use — BSIM MOSFETs, LEVEL=3 power devices,
 * JFETs, switches. Throwing on the file would make the reader useless; dropping those cards would make
 * a refused part indistinguishable from an absent one, which is worse. So a refused card is kept in
 * {@link SpiceLibrary.refused} under its own name, and {@link resolveSpiceModel} returns the REFUSAL
 * rather than a miss. "We cannot model this part and here is why" and "we have never heard of this
 * part" are different answers and the caller says different things about them.
 *
 * ── WHAT THIS MODULE IS NOT ─────────────────────────────────────────────────────────────────────────
 *
 * An IMPORTER AT THE EDGE. No SPICE concept becomes a document concept, a protocol or a seam field.
 * A `.MODEL` parameter set is not a device model — it is one PROVENANCE for one. The tell that the
 * line has been crossed is a SPICE noun appearing in `packages/domain/document` or `packages/domain/simulation`;
 * neither contains one, and this module must not put one there.
 *
 * PURE: strings, numbers and maps. No DOM, no IO, no `Math.random`. Deterministic.
 */

import type { BjtParams, DiodeParams, MosfetParams } from "./devices";
import { normalizePartKey, type Provenance } from "./model-library";
import {
  parseSpiceNumber,
  readAssignments,
  readSpiceStatements,
  type Assignment,
  type SpiceStatement,
} from "./spice-syntax";

import { literals } from "@commandagi/document/graph";
// ── Origin and provenance ───────────────────────────────────────────────────────────────────────────

/**
 * Where a library's text came from.
 *
 * There is no third state on purpose. A caller either names the vendor and the document, in which case
 * every card in it is `datasheet` confidence BY CONSTRUCTION, or it says the origin is unknown and
 * gets the weakest confidence the provenance scale has. There is no way to read a file and end up with
 * an undeclared-but-datasheet claim.
 */
export type SpiceOrigin =
  | { readonly kind: "vendor"; readonly vendor: string; readonly document: string }
  | { readonly kind: "unknown"; readonly note: string };

/**
 * The provenance every card in a library inherits.
 *
 * `unknown` maps to `estimated` — the weakest level — and the note says why. It is deliberately NOT
 * `typical-family` or `fitted`: both of those name a DERIVATION, and the honest statement about a card
 * of unknown origin is that nothing traceable backs it, which is what `estimated` means in
 * `./model-library.ts`'s scale.
 */
export function provenanceOf(origin: SpiceOrigin, cardName: string): Provenance {
  if (origin.kind === "vendor") {
    return {
      confidence: "datasheet",
      source: `${origin.vendor} ${origin.document}: .MODEL ${cardName}`,
    };
  }
  return {
    confidence: "estimated",
    source: `an undeclared SPICE library (${origin.note}): .MODEL ${cardName}`,
    note:
      "The card's origin was not declared, so no document backs these numbers. They may be a vendor's " +
      "and they may be someone's guess; nothing here can tell the difference, so this claims the " +
      "weakest confidence the scale has rather than the one the card's syntax suggests.",
  };
}

// ── What a card said that the kernel cannot use ─────────────────────────────────────────────────────

/** A parameter the card names, the kernel does not implement, and this reader refuses to discard. */
export interface UnmodelledParameter {
  /** The parameter name as SPICE spells it, upper-cased. */
  readonly name: string;
  /** The value exactly as it was written on the card. Kept as text: it is evidence, not an input. */
  readonly raw: string;
  /** What the kernel would need before this number could be used. */
  readonly why: string;
}

/** A card this reader will not turn into a model, and the reason, kept under the card's own name. */
export interface RefusedCard {
  readonly name: string;
  /** The whole logical line, so the message can quote what was actually seen. */
  readonly card: string;
  readonly line: number;
  readonly reason: string;
}

// ── The imported models ─────────────────────────────────────────────────────────────────────────────

export interface ImportedModelBase {
  /** The model name as written on the card. */
  readonly name: string;
  /** The card's whole logical line. */
  readonly card: string;
  readonly origin: SpiceOrigin;
  readonly provenance: Provenance;
  /** What this model cannot say. Read by a consumer, not decoration. */
  readonly limitations: readonly string[];
  /** Every parameter the card names that the kernel has nowhere to put. NEVER silently empty. */
  readonly unmodelled: readonly UnmodelledParameter[];
}

export interface ImportedDiode extends ImportedModelBase {
  readonly kind: "diode";
  readonly params: DiodeParams;
}
export interface ImportedBjt extends ImportedModelBase {
  readonly kind: "bjt";
  readonly type: "npn" | "pnp";
  readonly params: BjtParams;
}
/**
 * A MOSFET parameter set whose CHANNEL GEOMETRY may still be missing.
 *
 * `MosfetParams` requires `w` and `l` because a Shichman-Hodges device cannot be built without them.
 * A `.MODEL` card does not carry them. Those two sentences are both true, and the type says so rather
 * than a default papering over the gap — see the note above {@link readModelCard}'s mosfet branch.
 */
export type MosfetGeometryOptional = Omit<MosfetParams, "w" | "l"> & {
  readonly w?: number;
  readonly l?: number;
};

export interface ImportedMosfet extends ImportedModelBase {
  readonly kind: "mosfet";
  readonly type: "nmos" | "pmos";
  /** W and L are ABSENT unless the card carried them; the instance line is where they come from. */
  readonly params: MosfetGeometryOptional;
}

export type ImportedModel = ImportedDiode | ImportedBjt | ImportedMosfet;

// ── Subcircuits ─────────────────────────────────────────────────────────────────────────────────────

/**
 * A captured `.SUBCKT`, with its own scope.
 *
 * `models` and `subcircuits` are LOCAL: SPICE scopes a `.MODEL` written inside a `.SUBCKT` to that
 * subcircuit, and a vendor MOSFET module relies on it — every one of them names its internal model
 * `MM` or `DBODY`, and two modules in one library would otherwise collide.
 */
export interface SubcircuitDefinition {
  readonly name: string;
  /** The formal node names, in the order the card declares them. Position is the contract. */
  readonly formals: readonly string[];
  /** Element statements only. `.MODEL`, `.ENDS` and nested `.SUBCKT` are consumed into the fields below. */
  readonly body: readonly SpiceStatement[];
  readonly models: ReadonlyMap<string, ImportedModel>;
  readonly refused: ReadonlyMap<string, RefusedCard>;
  readonly subcircuits: ReadonlyMap<string, SubcircuitDefinition>;
  readonly line: number;
  readonly source: string;
}

// ── The library ─────────────────────────────────────────────────────────────────────────────────────

export interface SpiceLibrary {
  /** A name for the file, used in every message this library's models produce. */
  readonly source: string;
  readonly origin: SpiceOrigin;
  /** Normalized card name → model. */
  readonly models: ReadonlyMap<string, ImportedModel>;
  /** Normalized card name → subcircuit. */
  readonly subcircuits: ReadonlyMap<string, SubcircuitDefinition>;
  /** Normalized card name → why that card was refused. A refusal is an ANSWER, not an absence. */
  readonly refused: ReadonlyMap<string, RefusedCard>;
  /** Top-level statements that are neither a card nor a subcircuit. Recorded rather than dropped. */
  readonly ignored: readonly SpiceStatement[];
  /** Every refusal in file order, including ones inside subcircuits. For a report. */
  readonly problems: readonly RefusedCard[];
}

/** What a lookup in a library can say. A refusal is not a miss and a miss is not a refusal. */
export type SpiceLookup =
  | { readonly kind: "model"; readonly model: ImportedModel }
  | { readonly kind: "subcircuit"; readonly subcircuit: SubcircuitDefinition }
  | { readonly kind: "refused"; readonly refusal: RefusedCard }
  | { readonly kind: "miss" };

/**
 * Look a name up in a library, optionally inside a subcircuit's local scope first.
 *
 * The scope order is SPICE's: a `.MODEL` inside the subcircuit shadows one of the same name outside it.
 */
export function resolveSpiceModel(
  library: SpiceLibrary,
  name: string,
  scope?: SubcircuitDefinition,
): SpiceLookup {
  const key = normalizePartKey(name);
  if (key === "") return { kind: "miss" };
  if (scope) {
    const local = scope.models.get(key);
    if (local) return { kind: "model", model: local };
    const localSub = scope.subcircuits.get(key);
    if (localSub) return { kind: "subcircuit", subcircuit: localSub };
    const localRefused = scope.refused.get(key);
    if (localRefused) return { kind: "refused", refusal: localRefused };
  }
  const model = library.models.get(key);
  if (model) return { kind: "model", model };
  const sub = library.subcircuits.get(key);
  if (sub) return { kind: "subcircuit", subcircuit: sub };
  const refusal = library.refused.get(key);
  if (refusal) return { kind: "refused", refusal };
  return { kind: "miss" };
}

// ── The parameter tables ────────────────────────────────────────────────────────────────────────────
//
// One table per device type, because a name means different things on different cards: GAMMA is the
// body-effect coefficient on a MOSFET and the epitaxial doping factor on a quasi-saturation BJT, and
// IS is the transport saturation current on a BJT and a bulk junction current on a MOSFET. A single
// merged table would read one card's parameter into another card's slot without any symptom.

/** Card parameter → the key it occupies in `DiodeParams`. Aliases are the published spellings. */
const DIODE_MODELLED: Readonly<Record<string, keyof DiodeParams>> = {
  IS: "is",
  N: "n",
  RS: "rs",
  CJO: "cj0",
  CJ0: "cj0",
  VJ: "vj",
  PB: "vj",
  M: "m",
  FC: "fc",
  TT: "tt",
  BV: "bv",
  IBV: "ibv",
};

/**
 * Diode parameters this reader recognises and the kernel cannot use.
 *
 * The value is the sentence that goes on the model's `unmodelled` entry — what the kernel would need
 * before the number could mean anything.
 */
const DIODE_UNMODELLED: Readonly<Record<string, string>> = {
  EG: "temperature extrapolation: devices.ts's diode is evaluated at one temperature and has no EG/XTI law",
  XTI: "temperature extrapolation: devices.ts's diode is evaluated at one temperature and has no EG/XTI law",
  TNOM: "the temperature the card was measured at; devices.ts has no temperature sweep",
  T_MEASURED: "the temperature the card was measured at; devices.ts has no temperature sweep",
  T_ABS: "an absolute temperature override; devices.ts has no temperature sweep",
  T_REL_GLOBAL: "a relative temperature override; devices.ts has no temperature sweep",
  KF: "flicker noise: the diode's noise model lives in ac.ts and is not fed from the card",
  AF: "flicker noise: the diode's noise model lives in ac.ts and is not fed from the card",
  ISR: "the recombination current branch, which this Level-1 junction does not have",
  NR: "the recombination current branch, which this Level-1 junction does not have",
  IKF: "high-injection knee: the diode has no knee current term",
  IK: "high-injection knee: the diode has no knee current term",
  NBV: "a soft-breakdown shape parameter; devices.ts's breakdown uses N for both exponentials",
  IBVL: "the low-level breakdown branch, which this model does not have",
  NBVL: "the low-level breakdown branch, which this model does not have",
  TBV1: "a temperature coefficient of BV; devices.ts has no temperature sweep",
  TBV2: "a temperature coefficient of BV; devices.ts has no temperature sweep",
  TRS1: "a temperature coefficient of RS; devices.ts has no temperature sweep",
  TRS2: "a temperature coefficient of RS; devices.ts has no temperature sweep",
  TIKF: "a temperature coefficient of IKF, which is itself unmodelled",
  AREA: "an area scaling factor; this reader instantiates one device of unit area",
  IAVE: "a datasheet rating carried on the card, not a model parameter",
  VPK: "a datasheet rating carried on the card, not a model parameter",
  MFG: "a manufacturer annotation carried on the card, not a model parameter",
  TYPE: "a device-class annotation carried on the card, not a model parameter",
  JN: "a PSpice noise annotation this kernel does not read",
};

const BJT_MODELLED: Readonly<Record<string, keyof BjtParams>> = {
  IS: "is",
  BF: "bf",
  BR: "br",
  NF: "nf",
  NR: "nr",
  VAF: "vaf",
  VA: "vaf",
  VAR: "var",
  VB: "var",
  IKF: "ikf",
  IK: "ikf",
  IKR: "ikr",
  ISE: "ise",
  NE: "ne",
  ISC: "isc",
  NC: "nc",
  RB: "rb",
  RC: "rc",
  RE: "re",
  // Charge storage. `devices.ts`'s Gummel-Poon models these, so they are READ rather than recorded —
  // and a card that carries them is what gives the part a finite fT. The alternate one-letter
  // spellings (PE/ME/PC/MC) are SPICE2's names for the same parameters.
  CJE: "cje",
  VJE: "vje",
  PE: "vje",
  MJE: "mje",
  ME: "mje",
  CJC: "cjc",
  VJC: "vjc",
  PC: "vjc",
  MJC: "mjc",
  MC: "mjc",
  XCJC: "xcjc",
  TF: "tf",
  TR: "tr",
  FC: "fc",
};

const SUBSTRATE_JUNCTION =
  "the collector-substrate junction: devices.ts's three-terminal Gummel-Poon has no substrate node, " +
  "so there is nowhere for its capacitance to go.";
const TRANSIT_TIME_MODULATION =
  "the high-current modulation of the transit time: devices.ts applies TF as a constant, so fT rises " +
  "with IC and then stays flat where a real part's fT curve peaks and falls back.";

const BJT_UNMODELLED: Readonly<Record<string, string>> = {
  CJS: SUBSTRATE_JUNCTION,
  CCS: SUBSTRATE_JUNCTION,
  VJS: SUBSTRATE_JUNCTION,
  PS: SUBSTRATE_JUNCTION,
  MJS: SUBSTRATE_JUNCTION,
  MS: SUBSTRATE_JUNCTION,
  XTF: TRANSIT_TIME_MODULATION,
  VTF: TRANSIT_TIME_MODULATION,
  ITF: TRANSIT_TIME_MODULATION,
  PTF: "excess phase, which devices.ts's charge model does not carry: a phase answer near fT is optimistic.",
  EG: "temperature extrapolation: devices.ts's BJT is evaluated at one temperature",
  XTI: "temperature extrapolation: devices.ts's BJT is evaluated at one temperature",
  XTB: "temperature extrapolation of beta: devices.ts's BJT is evaluated at one temperature",
  TNOM: "the temperature the card was measured at; devices.ts has no temperature sweep",
  T_MEASURED: "the temperature the card was measured at; devices.ts has no temperature sweep",
  KF: "flicker noise: fed from ac.ts's own noise parameters, not from the card",
  AF: "flicker noise: fed from ac.ts's own noise parameters, not from the card",
  IRB: "current-dependent base resistance: RB here is a constant",
  RBM: "current-dependent base resistance: RB here is a constant",
  ISS: "the substrate junction, which this three-terminal model does not have",
  NS: "the substrate junction, which this three-terminal model does not have",
  NK: "the high-current beta rolloff exponent; the knee is IKF alone here",
  C2: "the ISE/IS ratio form of the base-emitter leakage. This reader does not convert a ratio into ISE: doing so silently would put a derived number behind a datasheet claim.",
  C4: "the ISC/IS ratio form of the base-collector leakage. Not converted, for the same reason as C2.",
  SUBS: "a substrate-orientation flag for a junction this model does not have",
  QUASIMOD: "the quasi-saturation model, which this Gummel-Poon does not implement",
  VO: "quasi-saturation carrier velocity, unmodelled with QUASIMOD",
  GAMMA: "quasi-saturation epitaxial doping factor, unmodelled with QUASIMOD",
  RCO: "quasi-saturation epitaxial resistance, unmodelled with QUASIMOD",
  VG: "quasi-saturation bandgap, unmodelled with QUASIMOD",
};

const MOSFET_MODELLED: Readonly<Record<string, keyof MosfetParams>> = {
  VTO: "vto",
  VT0: "vto",
  KP: "kp",
  GAMMA: "gamma",
  PHI: "phi",
  LAMBDA: "lambda",
  RD: "rd",
  RS: "rs",
  W: "w",
  L: "l",
  // Gate OVERLAP charge, per metre of width (CGBO per metre of length), and the bulk junction
  // CAPACITANCES in their absolute form. devices.ts models all five.
  CGSO: "cgso",
  CGDO: "cgdo",
  CGBO: "cgbo",
  CBD: "cbd",
  CBS: "cbs",
  PB: "pb",
  MJ: "mj",
  FC: "fc",
};

const NO_INTRINSIC_GATE_CHARGE =
  "the intrinsic (Meyer) channel charge: devices.ts's Level-1 models the OVERLAP capacitances " +
  "CGSO/CGDO/CGBO and nothing else, because the intrinsic term needs Cox and this reader derives " +
  "nothing from process parameters. Cgs is therefore under-reported on a device with a real channel.";
const NO_BULK_JUNCTION =
  "bulk junction CONDUCTION: devices.ts's Level-1 MOSFET carries the bulk capacitance but has no body " +
  "diode, so reverse conduction through the intrinsic diode does not happen.";

const MOSFET_UNMODELLED: Readonly<Record<string, string>> = {
  CGS: NO_INTRINSIC_GATE_CHARGE,
  CGD: NO_INTRINSIC_GATE_CHARGE,
  CGB: NO_INTRINSIC_GATE_CHARGE,
  IS: NO_BULK_JUNCTION,
  JS: NO_BULK_JUNCTION,
  CJ: "the per-area bulk junction capacitance, from which SPICE derives CBD/CBS by a diffusion area this reader does not carry; give CBD and CBS directly",
  CJSW: "the per-perimeter bulk junction capacitance, from which SPICE derives CBD/CBS by a diffusion perimeter this reader does not carry",
  MJSW: "the sidewall grading coefficient of a per-perimeter capacitance this reader does not derive",
  RSH: "sheet resistance, from which SPICE derives RD/RS by geometry this reader does not carry",
  RG: "gate resistance: devices.ts's Level-1 has no gate terminal resistance",
  RB: "bulk resistance: devices.ts's Level-1 has no bulk terminal resistance",
  RDS: "a drain-source shunt resistance; add it as an explicit resistor instead",
  TOX: "a process parameter SPICE uses to DERIVE KP when KP is absent; this reader does not derive",
  NSUB: "a process parameter SPICE uses to derive GAMMA and PHI; this reader does not derive",
  NSS: "a process parameter for a threshold derivation this reader does not perform",
  NFS: "the fast surface-state density, which gives Level-2/3 its subthreshold current",
  TPG: "the gate material flag, used only in a threshold derivation this reader does not perform",
  XJ: "the metallurgical junction depth, a Level-2/3 short-channel term",
  LD: "the lateral diffusion, a Level-2/3 short-channel term",
  UO: "surface mobility, used to derive KP when KP is absent",
  U0: "surface mobility, used to derive KP when KP is absent",
  UCRIT: "mobility degradation, a Level-2 term",
  UEXP: "mobility degradation, a Level-2 term",
  UTRA: "mobility degradation, a Level-2 term",
  VMAX: "carrier velocity saturation, a Level-2/3 term",
  NEFF: "the channel charge coefficient, a Level-2 term",
  DELTA: "the width effect on threshold, a Level-2/3 term",
  THETA: "mobility modulation, a Level-3 term",
  ETA: "static feedback on threshold, a Level-3 term",
  KAPPA: "saturation field factor, a Level-3 term",
  XQC: "the charge-partition coefficient for a charge model this device does not have",
  KF: "flicker noise: fed from ac.ts's own noise parameters, not from the card",
  AF: "flicker noise: fed from ac.ts's own noise parameters, not from the card",
  TNOM: "the temperature the card was measured at; devices.ts has no temperature sweep",
  T_MEASURED: "the temperature the card was measured at; devices.ts has no temperature sweep",
};

/**
 * THERE IS NO DEFAULT CHANNEL GEOMETRY, AND THIS COMMENT IS WHERE THE ONE THAT WAS HERE DIED.
 *
 * A `.MODEL NMOS` card carries no W or L — channel geometry belongs on the INSTANCE line — and this
 * reader used to fill both in with SPICE's `DEFW`/`DEFL` of 100 µm, note it in `limitations`, and hand
 * back a model at `datasheet` confidence. Two things were wrong with that and only the second is
 * obvious. The first: `devices.ts:1539` states the opposite law for the very field being defaulted —
 * *"W, L — channel width and length, metres. Both required: there is no sensible default geometry."*
 * The second: β = KP·W/L, so the default sets EVERY drain current the simulator reports, from a number
 * no vendor published, on a part the report called datasheet-backed. `limitations` was read by nothing
 * in the shipped path, so the caveat existed only in a field.
 *
 * So {@link literals(ImportedMosfet)} leaves `w` and `l` UNSET when the card does not carry them, and
 * `netlist-circuit.ts` refuses an instance that supplies neither. The IRF540's own module states
 * `M1 9 7 8 8 MM L=100u W=100u` on its instance line, which is where the numbers come from when they
 * are real.
 */

/** The `.MODEL` types this reader turns into a device, and what each becomes. */
const MODEL_TYPES: Readonly<
  Record<
    string,
    | { kind: "diode" }
    | { kind: "bjt"; type: "npn" | "pnp" }
    | { kind: "mosfet"; type: "nmos" | "pmos" }
  >
> = {
  D: { kind: "diode" },
  NPN: { kind: "bjt", type: "npn" },
  PNP: { kind: "bjt", type: "pnp" },
  NMOS: { kind: "mosfet", type: "nmos" },
  PMOS: { kind: "mosfet", type: "pmos" },
};

// ── Reading one `.MODEL` card ───────────────────────────────────────────────────────────────────────

type CardResult = { ok: true; model: ImportedModel } | { ok: false; refusal: RefusedCard };

function refuse(name: string, statement: SpiceStatement, reason: string): CardResult {
  return { ok: false, refusal: { name, card: statement.text, line: statement.line, reason } };
}

/**
 * `LEVEL` is read before anything else and is the single most important refusal in this file.
 *
 * A BSIM3 card and a Level-1 card use the SAME parameter names for VTO, KP and GAMMA and mean
 * different things by them. Reading a BSIM card into `MosfetParams` produces a device that solves,
 * looks like a MOSFET, and has a threshold and a transconductance that belong to a different model.
 * There is no symptom. So a level this kernel does not implement is refused NAMING THE LEVEL IT SAW.
 */
function checkLevel(
  name: string,
  statement: SpiceStatement,
  assignments: readonly Assignment[],
  implemented: string,
): RefusedCard | null {
  const level = assignments.find((a) => a.name === "LEVEL");
  if (!level) return null;
  const value = parseSpiceNumber(level.raw);
  if (value === 1) return null;
  return {
    name,
    card: statement.text,
    line: statement.line,
    reason:
      `the card says LEVEL=${level.raw} and this kernel implements ${implemented}. The parameter ` +
      `NAMES are shared across levels and the MEANINGS are not — reading a LEVEL=${level.raw} card ` +
      `into a Level-1 parameter set produces a device that solves, looks like the right part, and has ` +
      `a threshold and a transconductance belonging to a different model, with no symptom.`,
  };
}

function readModelCard(statement: SpiceStatement, origin: SpiceOrigin): CardResult {
  const tokens = statement.tokens.filter((t) => t !== "(" && t !== ")");
  // tokens[0] is ".MODEL"
  const name = tokens[1];
  const typeToken = tokens[2];
  if (name === undefined || typeToken === undefined) {
    return refuse(
      name ?? "(unnamed)",
      statement,
      `a .MODEL card needs a name and a type; got "${statement.text}"`,
    );
  }
  const type = typeToken.toUpperCase();
  const target = MODEL_TYPES[type];
  const { assignments, leftover } = readAssignments(tokens.slice(3));
  if (!target) {
    return refuse(
      name,
      statement,
      `.MODEL type "${typeToken}" is not one this kernel implements. It models D, NPN, PNP, NMOS and ` +
        `PMOS; everything else — JFETs, switches, cores, transmission lines, BSIM MOSFETs — is refused ` +
        `here rather than approximated by the nearest thing that would solve.`,
    );
  }
  if (leftover.length > 0) {
    return refuse(
      name,
      statement,
      `the card carries ${leftover.length === 1 ? "a token" : "tokens"} that ${leftover.length === 1 ? "is" : "are"} not a ` +
        `name=value pair: ${leftover.map((t) => `"${t}"`).join(", ")}. A card understood only in part is ` +
        `not understood: the parameters that WERE read would still be handed over with the card's ` +
        `provenance behind them.`,
    );
  }

  const provenance = provenanceOf(origin, name);
  const unmodelled: UnmodelledParameter[] = [];
  const limitations: string[] = [];

  const level =
    target.kind === "mosfet"
      ? checkLevel(name, statement, assignments, "SPICE Level 1 (Shichman-Hodges) only")
      : checkLevel(name, statement, assignments, "the one level devices.ts implements");
  if (level) return { ok: false, refusal: level };

  const modelledTable: Readonly<Record<string, string>> =
    target.kind === "diode"
      ? DIODE_MODELLED
      : target.kind === "bjt"
        ? BJT_MODELLED
        : MOSFET_MODELLED;
  const unmodelledTable =
    target.kind === "diode"
      ? DIODE_UNMODELLED
      : target.kind === "bjt"
        ? BJT_UNMODELLED
        : MOSFET_UNMODELLED;

  const values: Record<string, number> = {};
  for (const a of assignments) {
    if (a.name === "LEVEL") continue; // already checked, and a level of 1 carries no information
    const slot = modelledTable[a.name];
    if (slot !== undefined) {
      const v = parseSpiceNumber(a.raw);
      if (v === null) {
        return refuse(
          name,
          statement,
          `${a.name}="${a.raw}" is not a number, and ${a.name} is a parameter this kernel uses. A ` +
            `non-numeric value for a parameter that reaches the solver is a card this reader does not ` +
            `understand.`,
        );
      }
      values[slot] = v;
      continue;
    }
    const why = unmodelledTable[a.name];
    if (why !== undefined) {
      unmodelled.push({ name: a.name, raw: a.raw, why });
      continue;
    }
    return refuse(
      name,
      statement,
      `"${a.name}" is not a parameter this reader recognises on a ${type} card. It is refused rather ` +
        `than ignored: an unrecognised name might be a parameter that changes the answer, and the ` +
        `alternative is handing over a parameter set with a datasheet provenance behind a card that ` +
        `was only partly understood.`,
    );
  }

  if (unmodelled.length > 0) {
    limitations.push(
      `THE CARD DECLARES ${unmodelled.length} PARAMETER${unmodelled.length === 1 ? "" : "S"} THIS KERNEL ` +
        `CANNOT USE, AND THEY ARE NOT APPROXIMATED: ` +
        unmodelled.map((u) => `${u.name}=${u.raw}`).join(", ") +
        `. Each one is recorded on this model's \`unmodelled\` with what would be needed to use it. A ` +
        `simulation from this model is a simulation of the parameters that WERE read.`,
    );
  }

  switch (target.kind) {
    case "diode": {
      const params: DiodeParams = { ...(values as DiodeParams) };
      return {
        ok: true,
        model: {
          kind: "diode",
          name,
          card: statement.text,
          origin,
          provenance,
          limitations,
          unmodelled,
          params,
        },
      };
    }
    case "bjt": {
      // IKF=0, IKR=0, VAF=0 and VAR=0 on a card mean THE MECHANISM IS OFF, not "zero knee current" or
      // "zero Early voltage". `BjtParams` spells that as Infinity, and `positiveOrInfinite` in
      // devices.ts rejects a literal 0 — correctly, because a zero Early voltage is not a device. A
      // reader that passed the 0 through would throw on construction; one that dropped it would
      // silently leave the mechanism at the devices.ts default, which happens to be the same Infinity
      // but for a different reason. Converting it here makes the card's intent explicit.
      const params: BjtParams = { ...(values as BjtParams) };
      for (const key of ["vaf", "var", "ikf", "ikr"] as const) {
        if (params[key] === 0) params[key] = Infinity;
      }
      return {
        ok: true,
        model: {
          kind: "bjt",
          type: target.type,
          name,
          card: statement.text,
          origin,
          provenance,
          limitations,
          unmodelled,
          params,
        },
      };
    }
    case "mosfet": {
      const partial = values as Partial<MosfetParams>;
      if (partial.w === undefined || partial.l === undefined) {
        limitations.push(
          `THE CARD CARRIES NO ${partial.w === undefined && partial.l === undefined ? "W OR L" : partial.w === undefined ? "W" : "L"} ` +
            `— a .MODEL card never does, because channel geometry belongs on the instance line. β is ` +
            `KP × W/L, so without it this card cannot say what current the part passes at all, and no ` +
            `default is supplied: an instance that states W and L is what completes this model, and ` +
            `one that does not is REFUSED rather than built at an invented geometry.`,
        );
      }
      const params: MosfetGeometryOptional = { ...partial };
      return {
        ok: true,
        model: {
          kind: "mosfet",
          type: target.type,
          name,
          card: statement.text,
          origin,
          provenance,
          limitations,
          unmodelled,
          params,
        },
      };
    }
  }
}

// ── Reading a file ──────────────────────────────────────────────────────────────────────────────────

interface Scope {
  readonly models: Map<string, ImportedModel>;
  readonly subcircuits: Map<string, SubcircuitDefinition>;
  readonly refused: Map<string, RefusedCard>;
  readonly body: SpiceStatement[];
}

function newScope(): Scope {
  return { models: new Map(), subcircuits: new Map(), refused: new Map(), body: [] };
}

/** Is this name still free in the scope? */
function nameIsFree(scope: Scope, key: string): boolean {
  return !scope.models.has(key) && !scope.subcircuits.has(key) && !scope.refused.has(key);
}

/**
 * Record a duplicate name as a refusal, replacing whatever held the name.
 *
 * Two cards under one name is not a merge and not a last-one-wins: whichever the reader kept would be
 * silently substituted for the other, which is precisely what `model-library.ts`'s index refuses, for
 * the same reason. Both are lost and the name answers with the refusal.
 */
function refuseDuplicate(
  scope: Scope,
  key: string,
  name: string,
  statement: SpiceStatement,
  problems: RefusedCard[],
): void {
  const dup: RefusedCard = {
    name,
    card: statement.text,
    line: statement.line,
    reason:
      `the name "${name}" is claimed twice in this scope. Two cards under one name cannot both be the ` +
      `answer, and keeping either one silently substitutes it for the other.`,
  };
  scope.models.delete(key);
  scope.subcircuits.delete(key);
  scope.refused.set(key, dup);
  problems.push(dup);
}

/**
 * Read a SPICE library file.
 *
 * Everything that is not a `.MODEL`, a `.SUBCKT` body or a terminator is recorded in `ignored` rather
 * than dropped: a library file legitimately contains `.LIB` directives, `.END` and a title line, and a
 * reader that discarded them silently could not tell a caller that it had skipped half the file.
 */
export function readSpiceLibrary(
  text: string,
  options: { readonly source: string; readonly origin: SpiceOrigin },
): SpiceLibrary {
  const statements = readSpiceStatements(text);
  const problems: RefusedCard[] = [];
  const ignored: SpiceStatement[] = [];
  const root = newScope();
  const stack: {
    scope: Scope;
    name: string;
    formals: string[];
    line: number;
    open: SpiceStatement;
    /** Set when the header itself is unusable; the body is still consumed so it cannot leak upward. */
    refuseReason?: string;
  }[] = [];

  const current = (): Scope => (stack.length > 0 ? stack[stack.length - 1]!.scope : root);

  for (const statement of statements) {
    const head = (statement.tokens[0] ?? "").toUpperCase();

    if (head === ".SUBCKT") {
      const tokens = statement.tokens.filter((t) => t !== "(" && t !== ")");
      const name = tokens[1];
      if (name === undefined) {
        problems.push({
          name: "(unnamed)",
          card: statement.text,
          line: statement.line,
          reason: "a .SUBCKT card needs a name",
        });
        // Pushed with a placeholder name so the body is still consumed and cannot leak into the
        // enclosing scope as loose element lines.
        stack.push({
          scope: newScope(),
          name: "(unnamed)",
          formals: [],
          line: statement.line,
          open: statement,
          refuseReason: "a .SUBCKT card needs a name",
        });
        continue;
      }
      // `PARAMS:` marks a PARAMETERISED subcircuit. This reader does not expand one: a parameter
      // expression is a small language, and evaluating it partially is the same trap as reading a card
      // partially. The definition is refused by name when it closes, and its body is consumed in the
      // meantime so it never leaks into the enclosing scope.
      const paramsAt = tokens.findIndex(
        (t) => t.toUpperCase() === "PARAMS:" || t.toUpperCase() === "PARAMS",
      );
      const formals = (paramsAt >= 0 ? tokens.slice(2, paramsAt) : tokens.slice(2)).filter(
        (t) => t !== "=",
      );
      stack.push({
        scope: newScope(),
        name,
        formals,
        line: statement.line,
        open: statement,
        refuseReason:
          paramsAt >= 0
            ? `.SUBCKT ${name} is PARAMETERISED (PARAMS:). Expanding it means evaluating parameter ` +
              `expressions, which this reader does not do — and expanding it with the defaults instead ` +
              `would silently simulate a different part from the one the instance asked for.`
            : formals.length === 0
              ? `.SUBCKT ${name} declares no formal nodes, so there is no formal-to-actual mapping to ` +
                `make and the definition cannot be instantiated.`
              : undefined,
      });
      continue;
    }

    if (head === ".ENDS" || head === ".END") {
      // `.END` IS THE END OF THE FILE, NOT THE END OF A DEFINITION. Only `.ENDS` closes a `.SUBCKT`.
      // Popping the frame on `.END` meant a truncated vendor file — one whose `.ENDS` is past the
      // point the download stopped — silently DEFINED the subcircuit from whatever body happened to
      // precede the `.END`, at full confidence. That is the same "a subcircuit whose extent is a guess
      // is a different circuit" the mismatched-terminator path already refuses by name, so it is left
      // to the unterminated-frame refusal at the bottom of this function instead.
      if (head === ".END") {
        if (stack.length === 0) ignored.push(statement);
        continue;
      }
      if (stack.length === 0) {
        problems.push({
          name: "(none)",
          card: statement.text,
          line: statement.line,
          reason: ".ENDS with no open .SUBCKT",
        });
        continue;
      }
      const frame = stack.pop()!;
      const scope = current();
      const key = normalizePartKey(frame.name);
      const closingName = statement.tokens[1];
      const mismatched =
        closingName !== undefined && normalizePartKey(closingName) !== normalizePartKey(frame.name);
      const reason = mismatched
        ? `.SUBCKT ${frame.name} is closed by ".ENDS ${closingName}". A mismatched terminator means ` +
          `this reader cannot say where the definition ended, and a subcircuit whose extent is a guess ` +
          `is a different circuit.`
        : frame.refuseReason;

      if (!nameIsFree(scope, key)) {
        refuseDuplicate(scope, key, frame.name, frame.open, problems);
        continue;
      }
      if (reason !== undefined) {
        const bad: RefusedCard = {
          name: frame.name,
          card: frame.open.text,
          line: frame.line,
          reason,
        };
        scope.refused.set(key, bad);
        problems.push(bad);
        continue;
      }
      scope.subcircuits.set(key, {
        name: frame.name,
        formals: frame.formals,
        body: frame.scope.body,
        models: frame.scope.models,
        refused: frame.scope.refused,
        subcircuits: frame.scope.subcircuits,
        line: frame.line,
        source: options.source,
      });
      continue;
    }

    if (head === ".MODEL") {
      const scope = current();
      const result = readModelCard(statement, options.origin);
      const name = result.ok ? result.model.name : result.refusal.name;
      const key = normalizePartKey(name);
      if (!nameIsFree(scope, key)) {
        refuseDuplicate(scope, key, name, statement, problems);
        continue;
      }
      if (result.ok) scope.models.set(key, result.model);
      else {
        scope.refused.set(key, result.refusal);
        problems.push(result.refusal);
      }
      continue;
    }

    if (stack.length > 0) {
      current().body.push(statement);
      continue;
    }
    ignored.push(statement);
  }

  // An unterminated frame is a REFUSAL UNDER ITS OWN NAME, not an absence. A design that instantiates
  // it must hear "we cannot say where this definition ended" and never "we have never heard of this
  // part" — the same distinction this file keeps for every other refused card, and the one that makes
  // a truncated vendor download diagnosable.
  for (let i = 0; i < stack.length; i++) {
    const frame = stack[i]!;
    const bad: RefusedCard = {
      name: frame.name,
      card: frame.open.text,
      line: frame.line,
      reason: `.SUBCKT ${frame.name} is never closed by a .ENDS, so its extent is unknown and it is not defined`,
    };
    problems.push(bad);
    const enclosing = i === 0 ? root : stack[i - 1]!.scope;
    const key = normalizePartKey(frame.name);
    if (nameIsFree(enclosing, key)) enclosing.refused.set(key, bad);
  }

  return {
    source: options.source,
    origin: options.origin,
    models: root.models,
    subcircuits: root.subcircuits,
    refused: root.refused,
    ignored,
    problems,
  };
}
