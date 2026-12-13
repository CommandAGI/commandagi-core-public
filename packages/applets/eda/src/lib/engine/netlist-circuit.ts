/**
 * NETLIST → CIRCUIT — the bridge that makes the simulator usable on a real document.
 *
 * Everything else in this directory is correct in isolation: `mna.ts` solves, `devices.ts` models,
 * `analysis.ts` runs, `parasitics.ts` extracts. None of it could be pointed at a schematic. This is
 * the join, and it is small on purpose — it maps names to indices and reference designators to
 * devices, and it does no physics at all.
 *
 * ── WHAT A NET IS, AND WHY GROUND IS FOUND RATHER THAN ASSUMED ──────────────────────────────────────
 *
 * A `Netlist` is nets and the pins on them; MNA wants integer node indices with one distinguished
 * reference. Ground is IDENTIFIED from the net names the design actually uses — `GND`, `0`, `VSS`,
 * `AGND`, `DGND`, `EARTH` — and if a design names none of them the conversion REFUSES.
 *
 * The alternative would be to pick a node and call it ground, which produces a circuit that solves
 * and whose every voltage is offset by an arbitrary amount. That is worse than an error, because the
 * differences between nodes are all still right, so most of the answer looks correct and only the
 * absolute values are wrong — which is exactly the half nobody checks.
 *
 * ── WHAT IS NOT HERE ────────────────────────────────────────────────────────────────────────────────
 *
 * No netlist repair. A component whose reference prefix names no device this simulator has is REPORTED
 * in `unsupported` rather than dropped — a silently-omitted part is a circuit that simulates as though
 * the part were an open, and it will do that quietly and forever.
 *
 * ── THE SPICE LIBRARY, AND THE PRECEDENCE BETWEEN TWO MODEL SOURCES ─────────────────────────────────
 *
 * Hierarchy flattening and a `.model` library ARE here now, and they arrive from one optional argument:
 * {@link ConvertOptions.spice}. With no library this function behaves exactly as it did — the curated
 * `./model-library.ts` is the only source and a subcircuit is a concept that never comes up.
 *
 * With one, TWO sources can answer for a part number and the order is stated rather than discovered:
 *
 *   1. **The curated table wins.** Its 37 parts are vetted against datasheet ANCHORS — published
 *      forward drops, hFE bands, RDS(on) maxima — which a vendor card carries none of. It is the
 *      smaller and the better-checked set, so a design that simulates correctly today keeps doing so
 *      when a library is supplied.
 *   2. **The library answers everything else**, which is the point: the reader exists to stop the
 *      curated table being the only way to grow, not to replace what is in it.
 *
 * A REFUSED card is not a miss. `resolveSpiceModel` distinguishes "we cannot model this part, here is
 * why" from "we have never heard of this part", and this converter says different things about them.
 *
 * The two behaviours on a MISS are different ON PURPOSE and both are preserved unchanged: a DIODE
 * falls back to the default silicon model with a caveat, because every silicon diode does roughly the
 * same thing; a TRANSISTOR is REFUSED, because the library is the only thing that says NPN or PNP,
 * N-channel or P-channel, and there is no default that is even the right sign.
 *
 * PURE: names and indices. No DOM, no IO.
 */

import type { Netlist } from "../model/types";
import { GROUND, type Device, type Index } from "./mna";
// ONE ground table for the whole package — this module used to carry the third of four disagreeing
// copies, and it is the one that decides which node is the MNA reference. See ./ground.ts.
import { groundNetNamesForMessage, isGroundNet } from "./ground";
import type { Circuit } from "./analysis";
import type { OpampParams } from "./devices";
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
  type CurrentSensor,
} from "./devices";
import {
  lookupDiode,
  lookupPart,
  opampParamsAt,
  weakParameters,
  type OpampPart,
  type PartModel,
} from "./model-library";
import { resolveBjt, resolveMosfet, resolveOpamp, type ConnectedPin } from "./part-pins";
import {
  resolveSpiceModel,
  type ImportedModel,
  type SpiceLibrary,
  type SubcircuitDefinition,
} from "./spice-model";
import { flattenSubcircuits, type ExpandedInstance } from "./subcircuit";
import { parseSpiceNumber } from "./spice-syntax";

import { literals } from "@commandagi/document/graph";
/**
 * Multi-letter designators this simulator knows ABOUT but has no model for, so a refusal can say what
 * the part is rather than only that the prefix is unrecognised.
 *
 * The table exists because of a real confusion: `RL` is the IEEE designator for a RELAY, not for a
 * resistor named "load". A converter dispatching on the FIRST letter would have simulated every relay
 * as a resistor and every ferrite bead as a current-controlled current source — quietly, and in a way
 * that produces a working circuit. Matching the WHOLE prefix is what prevents that; this keeps the
 * resulting refusal informative.
 */
const KNOWN_NON_DEVICE: Record<string, string> = {
  RL: "a relay",
  K: "a relay",
  FB: "a ferrite bead",
  SW: "a switch",
  J: "a connector",
  JP: "a jumper",
  TP: "a test point",
  Y: "a crystal",
  X: "an oscillator",
  F: "a fuse",
  LS: "a loudspeaker",
  RV: "a variable resistor",
  RN: "a resistor network",
  TH: "a thermistor",
  BT: "a battery",
  ANT: "an antenna",
};

/** A component the converter could not turn into a device, and why. Never silently dropped. */
export interface UnsupportedPart {
  ref: string;
  value: string;
  reason: string;
}

export interface ConvertedCircuit extends Circuit {
  /** Net name → node index. {@link GROUND} for the reference net. */
  nodeIndex: ReadonlyMap<string, Index>;
  /** Reference designator → the device built for it. */
  byRef: ReadonlyMap<string, Device>;
  /** Parts that produced no device, with the reason. */
  unsupported: UnsupportedPart[];
  /**
   * Subcircuit instances flattened on the way in. Empty when no SPICE library was supplied.
   *
   * Reported rather than kept private because a circuit built from a vendor macromodel is not the
   * circuit the schematic draws, and a caller reading node voltages should be able to say so.
   */
  spiceInstances: readonly ExpandedInstance[];
}

export interface ConvertOptions {
  /**
   * A vendor SPICE library, read by `./spice-model.ts`.
   *
   * Supplying one turns on two things at once, and both are off without it: `.SUBCKT` instances in the
   * netlist are FLATTENED, and a part number the curated table misses is looked up here. See the
   * module header for the precedence between the two model sources — it is stated, not discovered.
   */
  readonly spice?: SpiceLibrary;
}

/**
 * Parse an engineering value: `4k7`, `10k`, `1u`, `2.2M`, `100n`, `1meg`.
 *
 * `M` and `meg` are the trap and they are handled explicitly: in SPICE `M` means MILLI and `MEG`
 * means mega, which is the opposite of what SI and every datasheet mean by `M`. Following SPICE here
 * would silently turn a 2.2 MΩ resistor into 2.2 mΩ — a factor of 10⁹ — so this follows the
 * DATASHEET convention (`M` = mega, `m` = milli, case-sensitive) and documents the divergence rather
 * than inheriting a fifty-year-old ambiguity.
 */
export function parseEngineering(raw: string): number | null {
  const s = raw.trim();
  if (s === "") return null;
  // The R-notation form: 4k7 = 4.7k, 1R5 = 1.5, 2M2 = 2.2M.
  const infix = /^(\d+)([RkKmMuUnNpPfGgTt]|meg|MEG|Meg)(\d+)$/.exec(s);
  const scale = (suffix: string): number | null => {
    switch (suffix) {
      case "T":
      case "t":
        return 1e12;
      case "G":
      case "g":
        return 1e9;
      case "meg":
      case "MEG":
      case "Meg":
      case "M":
        return 1e6;
      case "k":
      case "K":
        return 1e3;
      case "":
      case "R":
      case "r":
      case "Ω":
        return 1;
      case "m":
        return 1e-3;
      case "u":
      case "U":
      case "µ":
        return 1e-6;
      case "n":
      case "N":
        return 1e-9;
      case "p":
      case "P":
        return 1e-12;
      case "f":
      case "F":
        return 1e-15;
      default:
        return null;
    }
  };
  if (infix) {
    const k = scale(infix[2]!);
    if (k === null) return null;
    return (Number(infix[1]!) + Number(`0.${infix[3]!}`)) * k;
  }
  const m = /^([+-]?[\d.]+(?:[eE][+-]?\d+)?)\s*(meg|MEG|Meg|[A-Za-zµΩ]*)/.exec(s);
  if (!m) return null;
  const mantissa = Number(m[1]);
  if (!Number.isFinite(mantissa)) return null;
  // Strip a trailing unit letter the suffix table does not know (Ohm, F, H, V, A).
  let suffix = m[2] ?? "";
  for (const unit of ["ohms", "ohm", "Ohms", "Ohm", "Ω", "F", "H", "V", "A", "s"]) {
    if (suffix.length > 1 && suffix.endsWith(unit)) {
      suffix = suffix.slice(0, -unit.length);
      break;
    }
  }
  const k = scale(suffix);
  return k === null ? null : mantissa * k;
}

/** The reference-designator prefix — the letters before the digits. */
export function refPrefix(ref: string): string {
  const m = /^([A-Za-z#]+)/.exec(ref.trim());
  return m ? m[1]!.toUpperCase() : "";
}

/**
 * Turn a netlist into a runnable circuit.
 *
 * Two-terminal parts take their pins in the order the netlist lists them, which is the schematic's
 * own pin order — pin 1 is the positive terminal of a source and the anode of a diode, following the
 * universal symbol convention.
 */
export function circuitFromNetlist(input: Netlist, options: ConvertOptions = {}): ConvertedCircuit {
  // ── Ground, BEFORE anything else ──────────────────────────────────────────────────────────────
  // Ground is found on the netlist AS GIVEN and not on the flattened one, and the order is the point.
  // A subcircuit's node `0` is SPICE's global reference; flattening has to land it on the design's
  // reference net, so if the design names none there is nothing for it to land on and the refusal
  // below is the answer — for a design with a library exactly as much as for one without. Deciding
  // this after flattening is what let a vendor part's internal reference node BECOME the ground.
  const nodeIndex = new Map<string, Index>();
  const nodeNames: string[] = [];
  let groundNet: string | undefined;
  for (const net of input.nets) {
    if (isGroundNet(net.name)) {
      groundNet = net.name;
      break;
    }
  }
  if (groundNet === undefined) {
    throw new Error(
      `this design names no ground net (looked for ${groundNetNamesForMessage()}). Every node ` +
        `voltage is measured against SOMETHING, and picking a node arbitrarily would produce a ` +
        `circuit that solves with every voltage offset by an unknown constant — where the differences ` +
        `are all still right, so most of the answer looks correct.`,
    );
  }

  // ── Subcircuits ───────────────────────────────────────────────────────────────────────────────
  // Flattening produces an ordinary `Netlist`, so everything below it works on one representation and
  // knows nothing about hierarchy. An instance that could not be expanded is left exactly as it was and
  // its refusal is seeded into the report; it is never half-expanded, because a macromodel missing one
  // element still converges and is a different amplifier.
  const library = options.spice;
  const flat = library ? flattenSubcircuits(input, library) : null;
  const netlist = flat ? flat.netlist : input;
  const unsupported: UnsupportedPart[] = flat ? [...flat.refusals] : [];
  const spiceInstances: readonly ExpandedInstance[] = flat ? flat.instances : [];
  const declaredRefs = new Set(
    input.components.filter((comp) => comp.spiceInstances !== undefined).map((comp) => comp.ref),
  );
  const refusedDeclared = new Set(
    flat?.refusals
      .filter((refusal) => declaredRefs.has(refusal.ref))
      .map((refusal) => refusal.ref) ?? [],
  );
  if (!library)
    for (const comp of input.components)
      if (declaredRefs.has(comp.ref)) {
        refusedDeclared.add(comp.ref);
        unsupported.push({
          ref: comp.ref,
          value: comp.value,
          reason:
            "a declared vendor binding requires its SPICE library; no substitute model was selected",
        });
      }
  // A curated part whose vendor `.SUBCKT` was used instead. Reported, never silent: the caller either
  // supplied a card that was ignored or has a vetted entry that was replaced, and both are facts.
  for (const sub of flat?.substituted ?? []) {
    unsupported.push({
      ref: sub.ref,
      value: sub.value,
      reason:
        `"${sub.value}" names BOTH the curated part "${sub.curated}" and .SUBCKT ${sub.subcircuit} in ` +
        `${library?.source ?? "the supplied library"}, and the vendor's subcircuit was used. They are ` +
        `not answers to the same question — a curated opamp is a behavioural macromodel standing in ` +
        `for a circuit this kernel could not read, and the card IS that circuit — but the curated ` +
        `entry carries published anchors the card does not, so the substitution is stated rather than ` +
        `assumed. Simulate without the library to get the curated model.`,
    });
  }
  for (const net of netlist.nets) {
    if (net.name === groundNet) {
      nodeIndex.set(net.name, GROUND);
      continue;
    }
    nodeIndex.set(net.name, nodeNames.length);
    nodeNames.push(net.name);
  }

  // ── Pins ──────────────────────────────────────────────────────────────────────────────────────
  // ref → (pin number → node index). Built from the nets, because the netlist states connectivity
  // net-first and a device needs it part-first.
  //
  // The pin NAME and electrical TYPE ride along, because a three-terminal part is identified by them
  // and never by pin number — see part-pins.ts on why the number is unusable.
  const pins = new Map<string, ConnectedPin[]>();
  for (const net of netlist.nets) {
    const idx = nodeIndex.get(net.name)!;
    for (const node of net.nodes) {
      let list = pins.get(node.ref);
      if (!list) {
        list = [];
        pins.set(node.ref, list);
      }
      list.push({ pin: node.pin, name: node.pinName, type: node.pinType, node: idx });
    }
  }
  for (const list of pins.values())
    list.sort((a, b) => a.pin.localeCompare(b.pin, undefined, { numeric: true }));

  // ── Rail voltages ─────────────────────────────────────────────────────────────────────────────
  // An opamp macromodel's output clips at its supply, so `vsp`/`vsn` are not decoration — an
  // amplifier given the wrong rails saturates at the wrong voltage and the waveform still looks like
  // an amplifier's. The supply is DERIVED where it is derivable: a node driven by exactly one
  // independent voltage source whose other terminal is ground has a known DC potential, and nothing
  // else does. Two sources on one node, or a node fed through a regulator, leaves it underivable, and
  // the amplifier is then built at the part's NOMINAL supply with that stated in the report.
  /**
   * What a reference designator's letters MEAN, which is a question about the language they are
   * written in.
   *
   * `F` is a FUSE to IEEE and a current-controlled current source to SPICE; `RL` is a RELAY and not a
   * load resistor. A ref this conversion's own subcircuit expansion created is written in SPICE and
   * its element letter is known exactly; everything else came off a schematic and is read by
   * {@link refPrefix}, which matches the WHOLE prefix for the reason its own comment gives.
   */
  const deviceClass = (ref: string): string => flat?.spiceElements.get(ref) ?? refPrefix(ref);

  /**
   * A component's value AS A NUMBER, read in the language it was written in.
   *
   * The exact counterpart of {@link deviceClass}, and it exists for the same reason and settles a
   * worse disagreement. `parseEngineering` reads the DATASHEET convention (`M` is mega) because a
   * schematic's `2.2M` is 2.2 MΩ. A `.SUBCKT` body's `1M` is one MILLI-ohm, and `10MOHM`, `5MIL` and
   * `1MS` are legal SPICE that `parseEngineering` cannot read at all. So a ref this conversion's own
   * expansion created takes the number `subcircuit.ts` ALREADY READ in SPICE, and everything else —
   * which came off a schematic — is read here. Handing a token to the parser for the other language is
   * a factor of 10⁹, silently; it shipped once, and `spice-syntax.ts`'s header is about exactly this.
   */
  const valueOf = (ref: string, raw: string): number | null =>
    flat?.spiceValues.get(ref) ?? parseEngineering(raw);

  const railVoltage = new Map<Index, number>();
  {
    const contested = new Set<Index>();
    for (const comp of netlist.components) {
      if (refusedDeclared.has(comp.ref)) continue;
      if (deviceClass(comp.ref) !== "V") continue;
      const connected = pins.get(comp.ref);
      if (!connected || connected.length !== 2) continue;
      const value = valueOf(comp.ref, comp.value);
      if (value === null) continue;
      const [p1, p2] = [connected[0]!.node, connected[1]!.node];
      // Pin 1 is the positive terminal, which is the convention the two-terminal path already uses.
      const node = p2 === GROUND ? p1 : p1 === GROUND ? p2 : null;
      if (node === null || node === GROUND) continue;
      const v = p2 === GROUND ? value : -value;
      if (railVoltage.has(node) && railVoltage.get(node) !== v) contested.add(node);
      railVoltage.set(node, v);
    }
    for (const n of contested) railVoltage.delete(n);
  }

  // ── Where a part's parameters come from ───────────────────────────────────────────────────────
  //
  // Two sources, one stated order, and FOUR distinct answers rather than the usual two. "Refused" is
  // not "missing": a library that read a BSIM card and would not turn it into a Level-1 parameter set
  // knows something a library that has never heard of the part does not, and the caveat differs.

  type ResolvedPart =
    | { readonly from: "curated"; readonly part: PartModel }
    | { readonly from: "library"; readonly model: ImportedModel }
    | { readonly from: "refused"; readonly reason: string }
    | { readonly from: "miss" };

  /**
   * Resolve a part number, curated table first.
   *
   * `scope` is the subcircuit an expanded element lives in, because SPICE scopes a `.MODEL` written
   * inside a `.SUBCKT` to that subcircuit — every vendor MOSFET module names its internal model `MM`,
   * and two of them in one library would otherwise be one model.
   */
  const resolveModel = (value: string, scope?: SubcircuitDefinition): ResolvedPart => {
    const curated = lookupPart(value);
    if (curated) return { from: "curated", part: curated };
    if (!library) return { from: "miss" };
    const found = resolveSpiceModel(library, value, scope);
    switch (found.kind) {
      case "model":
        return { from: "library", model: found.model };
      case "refused":
        return {
          from: "refused",
          reason: `${library.source} carries a card for "${value}" and it was REFUSED: ${found.refusal.reason}`,
        };
      case "subcircuit":
        return {
          from: "refused",
          reason:
            `"${value}" names a .SUBCKT in ${library.source}, and the instance carrying it could not ` +
            `be expanded — see the refusal reported for it. A subcircuit is a circuit, not a set of ` +
            `parameters, so it cannot be used as this device's model.`,
        };
      case "miss":
        return { from: "miss" };
    }
  };

  /**
   * Say out loud what an imported model could not carry.
   *
   * THIS IS THE CLAUSE THE WHOLE READER TURNS ON. A vendor BJT card carries CJE, CJC, TF and TR; the
   * shipped Gummel-Poon is DC-only and has nowhere to put them. Reading the card, dropping those
   * parameters and then reporting the part at `datasheet` confidence is a plausible wrong answer with
   * no error. So every one of them is named here, on the part, with its value as the card wrote it.
   */
  const noteImported = (ref: string, value: string, model: ImportedModel): void => {
    if (model.unmodelled.length > 0) {
      unsupported.push({
        ref,
        value,
        reason:
          `"${model.name}" came from ${library?.source ?? "a SPICE library"} and its card declares ` +
          `${model.unmodelled.length} parameter${model.unmodelled.length === 1 ? "" : "s"} this kernel ` +
          `cannot use — ${model.unmodelled.map((u) => `${u.name}=${u.raw}`).join(", ")}. ` +
          `${model.unmodelled.length === 1 ? "It is" : "They are"} recorded and NOT approximated: ` +
          `${[...new Set(model.unmodelled.map((u) => u.why))].join(" ")} A number this simulator ` +
          `reports for this part is a number about the parameters that WERE read.`,
      });
    }
    if (model.provenance.confidence !== "datasheet") {
      unsupported.push({
        ref,
        value,
        reason:
          `"${model.name}" was read from a SPICE library whose origin is not declared, so its ` +
          `parameters are ${model.provenance.confidence} rather than datasheet-backed. ` +
          `${model.provenance.note ?? ""}`.trim(),
      });
    }
  };

  // ── Devices ───────────────────────────────────────────────────────────────────────────────────
  const devices: Device[] = [];
  const byRef = new Map<string, Device>();
  /** F and H elements, deferred: a current-controlled source needs its controller's branch unknown. */
  const currentControlled: {
    ref: string;
    value: string;
    letter: "F" | "H";
    a: Index;
    b: Index;
    control: string;
    gain: number;
  }[] = [];

  for (const comp of netlist.components) {
    if (refusedDeclared.has(comp.ref)) continue;
    const prefix = deviceClass(comp.ref);
    // Power-flag pseudo-parts. The check is on the SHAPE of the prefix rather than a list of exact
    // strings: `refPrefix("#PWR01")` returns "#PWR", not "#", so an equality list against "#" silently
    // let every power flag through to be reported as an unsupported part — noise in exactly the report
    // that has to stay trustworthy.
    if (prefix === "" || prefix === "PWR" || prefix.startsWith("#")) continue;
    const connected = pins.get(comp.ref);
    if (!connected || connected.length < 2) {
      unsupported.push({
        ref: comp.ref,
        value: comp.value,
        reason: "fewer than two connected pins",
      });
      continue;
    }
    const a = connected[0]!.node;
    const b = connected[1]!.node;
    const value = valueOf(comp.ref, comp.value);
    /** The subcircuit an expanded element came from — SPICE scopes `.MODEL` to its `.SUBCKT`. */
    const scope = flat?.scopes.get(comp.ref);

    const needValue = (what: string): number | null => {
      if (value === null || !(value > 0)) {
        unsupported.push({
          ref: comp.ref,
          value: comp.value,
          reason: `could not read a positive ${what} from "${comp.value}"`,
        });
        return null;
      }
      return value;
    };

    /**
     * Flag a parameter that came from inverting a model equation rather than from a datasheet line.
     * The number is real; where it came from is still worth saying, and this is the same treatment
     * the diode path has always given a library hit.
     */
    const notePartConfidence = (part: PartModel): void => {
      const weak = weakParameters(part, "fitted");
      if (weak.length === 0) return;
      unsupported.push({
        ref: comp.ref,
        value: comp.value,
        reason: `matched "${part.part}", whose ${weak.join(", ")} ${weak.length === 1 ? "is" : "are"} fitted or estimated rather than taken from a datasheet`,
      });
    };

    /** The macromodel parameters at this amplifier's actual rails, or at its nominal supply. */
    const opampSupply = (
      part: OpampPart,
      railPos: Index | undefined,
      railNeg: Index | undefined,
    ): OpampParams | null => {
      const vPos =
        railPos === undefined ? undefined : railPos === GROUND ? 0 : railVoltage.get(railPos);
      const vNeg =
        railNeg === undefined ? undefined : railNeg === GROUND ? 0 : railVoltage.get(railNeg);
      if (vPos === undefined || vNeg === undefined) {
        const { pos, neg } = part.nominalSupply;
        unsupported.push({
          ref: comp.ref,
          value: comp.value,
          reason:
            `${part.part}'s supply could not be read off the netlist ` +
            `(${railPos === undefined || railNeg === undefined ? "the symbol carries no supply pins" : "its rail is not driven by a single independent source to ground"}), ` +
            `so the macromodel is built at the part's nominal ${neg}..${pos} V. Its output will clip ` +
            `at that supply's swing limits and not at this circuit's.`,
        });
        return part.params;
      }
      try {
        return opampParamsAt(part, vPos, vNeg);
      } catch (err) {
        unsupported.push({
          ref: comp.ref,
          value: comp.value,
          reason: err instanceof Error ? err.message : String(err),
        });
        return null;
      }
    };

    let device: Device | null = null;
    switch (prefix) {
      case "R": {
        const v = needValue("resistance");
        if (v !== null) device = new Resistor(comp.ref, a, b, v);
        break;
      }
      case "C": {
        const v = needValue("capacitance");
        if (v !== null) device = new Capacitor(comp.ref, a, b, v);
        break;
      }
      case "L": {
        const v = needValue("inductance");
        if (v !== null) device = new Inductor(comp.ref, a, b, v);
        break;
      }
      case "V": {
        // A source's value may legitimately be zero or negative, so it does not go through needValue.
        if (value === null) {
          unsupported.push({ ref: comp.ref, value: comp.value, reason: `unreadable source value` });
          break;
        }
        device = new VoltageSource(comp.ref, a, b, value);
        break;
      }
      case "I": {
        if (value === null) {
          unsupported.push({ ref: comp.ref, value: comp.value, reason: `unreadable source value` });
          break;
        }
        device = new CurrentSource(comp.ref, a, b, value);
        break;
      }
      case "D":
      case "LED": {
        // A diode's "value" is a PART NUMBER, not a number. Look it up: on a hit the real parameters
        // are used and there is no caveat, on a miss the default model is used and the caveat stays.
        //
        // A miss must NOT resolve to a near neighbour. A 1N4148 and a 1N5817 differ by 300 mV of
        // forward drop and a red LED and a blue one by 1.2 V — silently substituting one for another
        // produces a specific wrong answer that looks like a measurement, which is exactly what the
        // library's lookup refuses to do and why it returns undefined rather than a nearest guess.
        const resolved = resolveModel(comp.value, scope);
        if (resolved.from === "curated" && resolved.part.kind === "diode") {
          device = new Diode(comp.ref, a, b, resolved.part.params);
          // A fitted or estimated parameter is still worth flagging even on a hit — the number is
          // real, but it came from inverting a model equation rather than from a datasheet line.
          notePartConfidence(resolved.part);
          break;
        }
        if (resolved.from === "library" && resolved.model.kind === "diode") {
          device = new Diode(comp.ref, a, b, resolved.model.params);
          noteImported(comp.ref, comp.value, resolved.model);
          break;
        }
        // Everything below is the DEFAULT silicon diode, which is preserved exactly: a diode is the
        // one device here that may have one, because every silicon diode does roughly the same thing.
        // Only the SENTENCE changes with what the library knew.
        device = new Diode(comp.ref, a, b, {});
        const wrongKind =
          resolved.from === "curated"
            ? `"${resolved.part.part}" is not a diode`
            : resolved.from === "library"
              ? `"${resolved.model.name}" is a ${resolved.model.kind} card, not a diode`
              : null;
        unsupported.push({
          ref: comp.ref,
          value: comp.value,
          reason:
            resolved.from === "refused"
              ? `${resolved.reason} The DEFAULT silicon diode model was used instead.`
              : wrongKind !== null
                ? `${wrongKind}, so the DEFAULT silicon diode model was used.`
                : `"${comp.value}" is not in the model library, so the DEFAULT silicon diode model was ` +
                  `used — a Schottky is 300 mV below it and a blue LED is 1.2 V above it. No nearest ` +
                  `match was substituted, because a plausible wrong forward drop reads as a measurement.`,
        });
        break;
      }
      case "KM": {
        // A COUPLED PAIR, and the only part here that a schematic never draws: the splice generates it
        // from board geometry when two runs are found alongside each other.
        //
        // Its terminals are resolved by pin NUMBER, which everything else in this converter refuses to
        // do. That is not an exception to the rule, it is the rule's precondition failing to apply:
        // the rule exists because a symbol library's pin numbering follows the PACKAGE and four
        // pinouts of one transistor exist. There is no package here and no library — this part was
        // emitted by `parasitic-netlist.ts` four lines ago, and its pin numbers are that code's own.
        //
        // `K` would have been the SPICE spelling and is not used: `K` is the IEEE designator for a
        // relay, which is already in the table above, and one letter meaning two things is how a
        // netlist ends up simulating relays as transformers.
        if (connected.length < 4) {
          unsupported.push({
            ref: comp.ref,
            value: comp.value,
            reason: `a coupled pair needs four connected pins, and ${comp.ref} has ${connected.length}`,
          });
          break;
        }
        let spec: { l1?: unknown; l2?: unknown; k?: unknown };
        try {
          spec = JSON.parse(comp.value) as typeof spec;
        } catch {
          unsupported.push({
            ref: comp.ref,
            value: comp.value,
            reason:
              `a coupled pair's value carries three numbers — {"l1","l2","k"} — because one engineering ` +
              `string cannot express an inductance matrix. This one did not parse as JSON.`,
          });
          break;
        }
        const { l1, l2, k } = spec;
        if (typeof l1 !== "number" || typeof l2 !== "number" || typeof k !== "number") {
          unsupported.push({
            ref: comp.ref,
            value: comp.value,
            reason: `a coupled pair's value needs numeric l1, l2 and k; got ${comp.value}`,
          });
          break;
        }
        const byNumber = new Map(connected.map((p) => [p.pin, p.node]));
        const [p1, p2, p3, p4] = ["1", "2", "3", "4"].map((n) => byNumber.get(n));
        if (p1 === undefined || p2 === undefined || p3 === undefined || p4 === undefined) {
          unsupported.push({
            ref: comp.ref,
            value: comp.value,
            reason: `a coupled pair needs pins numbered 1..4; got ${connected.map((p) => p.pin).join(", ")}`,
          });
          break;
        }
        try {
          device = new CoupledInductors(comp.ref, p1, p2, p3, p4, l1, l2, k);
        } catch (err) {
          unsupported.push({
            ref: comp.ref,
            value: comp.value,
            reason: err instanceof Error ? err.message : String(err),
          });
        }
        break;
      }
      case "Q":
      case "M":
      case "T": {
        // The PART NUMBER decides what this is, not the prefix. KiCad spells both a bipolar and a
        // field-effect transistor `Q`, and nothing about the designator distinguishes them — so a
        // converter that read the prefix would have to guess, and the two devices do not resemble
        // each other in any regime.
        //
        // A MISS IS A REFUSAL, and that is forced rather than chosen. A diode can fall back to a
        // default model because every silicon diode does roughly the same thing; a transistor cannot,
        // because the library is the only thing that says NPN or PNP, N-channel or P-channel. There is
        // no default that is even the right SIGN.
        const resolved = resolveModel(comp.value, scope);
        if (resolved.from === "library") {
          const model = resolved.model;
          if (model.kind === "bjt") {
            if (prefix === "M") {
              unsupported.push({
                ref: comp.ref,
                value: comp.value,
                reason: `"${model.name}" is a bipolar transistor, but "${comp.ref}" uses the MOSFET designator M`,
              });
              break;
            }
            const r = resolveBjt(comp.ref, connected);
            if (!r.ok) {
              unsupported.push({ ref: comp.ref, value: comp.value, reason: r.reason });
              break;
            }
            device = new BipolarTransistor(
              comp.ref,
              model.type,
              r.terminals.collector,
              r.terminals.base,
              r.terminals.emitter,
              model.params,
            );
            noteImported(comp.ref, comp.value, model);
            break;
          }
          if (model.kind === "mosfet") {
            const r = resolveMosfet(comp.ref, connected);
            if (!r.ok) {
              unsupported.push({ ref: comp.ref, value: comp.value, reason: r.reason });
              break;
            }
            const { drain, gate, source, bulk } = r.terminals;
            // W AND L COME FROM THE INSTANCE, AND THERE IS NO DEFAULT FOR EITHER. β = KP × W/L, so the
            // geometry sets every drain current this device will report; a `.MODEL` card never carries
            // it, and inventing SPICE's DEFW/DEFL here would attribute a number no vendor published to
            // a part the report calls datasheet-backed. devices.ts states the law on the field itself:
            // "Both required: there is no sensible default geometry."
            const channel = flat?.channelGeometry.get(comp.ref);
            const w = channel?.w ?? model.params.w;
            const l = channel?.l ?? model.params.l;
            if (w === undefined || l === undefined) {
              const missing =
                w === undefined && l === undefined ? "W or L" : w === undefined ? "W" : "L";
              unsupported.push({
                ref: comp.ref,
                value: comp.value,
                reason:
                  `"${model.name}" came from ${library?.source ?? "a SPICE library"} and neither the ` +
                  `card nor ${comp.ref}'s instance line states ${missing}. A MOSFET's transconductance ` +
                  `is KP × W/L, so the channel geometry decides every current this device would ` +
                  `report — and a .MODEL card never carries it. Give ${comp.ref} a W= and L= (a vendor ` +
                  `.SUBCKT states them on its own M line), or use a curated part.`,
              });
              break;
            }
            device = new Mosfet(comp.ref, model.type, drain, gate, source, bulk, {
              ...model.params,
              w,
              l,
            });
            noteImported(comp.ref, comp.value, model);
            break;
          }
          unsupported.push({
            ref: comp.ref,
            value: comp.value,
            reason: `"${model.name}" is a ${model.kind} card, which does not belong on a "${prefix}" designator`,
          });
          break;
        }
        if (resolved.from === "refused") {
          unsupported.push({ ref: comp.ref, value: comp.value, reason: resolved.reason });
          break;
        }
        const part = resolved.from === "curated" ? resolved.part : undefined;
        if (!part) {
          unsupported.push({
            ref: comp.ref,
            value: comp.value,
            reason:
              `"${comp.value}" is not in the model library. Unlike a diode, a transistor has no ` +
              `default model to fall back to — the library is what says NPN or PNP, N-channel or ` +
              `P-channel, so a miss leaves the polarity itself unknown.`,
          });
          break;
        }
        if (part.kind === "bjt") {
          if (prefix === "M") {
            unsupported.push({
              ref: comp.ref,
              value: comp.value,
              reason: `"${part.part}" is a bipolar transistor, but "${comp.ref}" uses the MOSFET designator M`,
            });
            break;
          }
          const r = resolveBjt(comp.ref, connected);
          if (!r.ok) {
            unsupported.push({ ref: comp.ref, value: comp.value, reason: r.reason });
            break;
          }
          const { collector, base, emitter } = r.terminals;
          device = new BipolarTransistor(
            comp.ref,
            part.type,
            collector,
            base,
            emitter,
            part.params,
          );
          notePartConfidence(part);
          break;
        }
        if (part.kind === "mosfet") {
          const r = resolveMosfet(comp.ref, connected);
          if (!r.ok) {
            unsupported.push({ ref: comp.ref, value: comp.value, reason: r.reason });
            break;
          }
          const { drain, gate, source, bulk } = r.terminals;
          device = new Mosfet(comp.ref, part.type, drain, gate, source, bulk, part.params);
          notePartConfidence(part);
          break;
        }
        unsupported.push({
          ref: comp.ref,
          value: comp.value,
          reason: `"${part.part}" is ${part.kind === "diode" ? "a diode" : "an operational amplifier"}, which does not belong on a "${prefix}" designator`,
        });
        break;
      }
      case "U":
      case "IC": {
        // An integrated circuit has TWO possible answers now and the second is the one that scales:
        // a curated amplifier macromodel, or a `.SUBCKT` — which was already flattened, so reaching
        // here with one means the expansion refused and that refusal is already in the report.
        const resolved = resolveModel(comp.value, scope);
        const part = resolved.from === "curated" ? resolved.part : undefined;
        if (!part || part.kind !== "opamp") {
          unsupported.push({
            ref: comp.ref,
            value: comp.value,
            reason:
              resolved.from === "refused"
                ? resolved.reason
                : resolved.from === "library"
                  ? `"${resolved.model.name}" is a ${resolved.model.kind} card. An integrated circuit ` +
                    `is modelled here from a curated amplifier macromodel or by expanding a .SUBCKT, ` +
                    `and a bare device card is neither.`
                  : part
                    ? `"${part.part}" is not an operational amplifier, and an integrated circuit is only ` +
                      `modelled here when the library has an amplifier macromodel for it`
                    : `"${comp.value}" is an integrated circuit with no macromodel in the library and no ` +
                      `.SUBCKT in any supplied SPICE library. The only ICs this simulator models are ` +
                      `the operational amplifiers it has datasheet macromodels for, plus whatever a ` +
                      `vendor subcircuit describes.`,
          });
          break;
        }
        const r = resolveOpamp(comp.ref, connected);
        if (!r.ok) {
          unsupported.push({ ref: comp.ref, value: comp.value, reason: r.reason });
          break;
        }
        const { inP, inN, out, railPos, railNeg } = r.terminals;
        const supply = opampSupply(part, railPos, railNeg);
        if (!supply) break;
        device = new OpampMacromodel(comp.ref, inP, inN, out, supply);
        notePartConfidence(part);
        break;
      }
      case "E":
      case "G": {
        // A VOLTAGE-CONTROLLED source, and it is reachable ONLY through `deviceClass` recognising a ref
        // this conversion's own subcircuit expansion created. A schematic's `E1` is not this — the
        // expansion is what says the ref is written in SPICE rather than in IEEE designators.
        const gain = parseSpiceNumber(comp.value);
        if (gain === null) {
          unsupported.push({
            ref: comp.ref,
            value: comp.value,
            reason: `unreadable gain "${comp.value}"`,
          });
          break;
        }
        const byNumber = new Map(connected.map((pin) => [pin.pin, pin.node]));
        const [p1, p2, p3, p4] = ["1", "2", "3", "4"].map((n) => byNumber.get(n));
        if (p1 === undefined || p2 === undefined || p3 === undefined || p4 === undefined) {
          unsupported.push({
            ref: comp.ref,
            value: comp.value,
            reason: `a controlled source needs an output pair and a control pair; got ${connected.map((pin) => pin.pin).join(", ")}`,
          });
          break;
        }
        device =
          prefix === "E"
            ? new Vcvs(comp.ref, p1, p2, p3, p4, gain)
            : new Vccs(comp.ref, p1, p2, p3, p4, gain);
        break;
      }
      case "F":
      case "H": {
        // A CURRENT-controlled source names a controlling voltage source, whose branch current is only
        // an unknown once that source has been built. So it is DEFERRED to a second pass rather than
        // ordered by luck — the controller may appear after it in the netlist, and a converter that
        // depended on the order would work on one vendor's file and not on another's.
        let spec: { control?: unknown; gain?: unknown };
        try {
          spec = JSON.parse(comp.value) as typeof spec;
        } catch {
          unsupported.push({
            ref: comp.ref,
            value: comp.value,
            reason: `a current-controlled source carries {"control","gain"} — a ref AND a number, which one engineering string cannot hold. This did not parse as JSON.`,
          });
          break;
        }
        if (typeof spec.control !== "string" || typeof spec.gain !== "number") {
          unsupported.push({
            ref: comp.ref,
            value: comp.value,
            reason: `a current-controlled source needs a string control and a numeric gain; got ${comp.value}`,
          });
          break;
        }
        currentControlled.push({
          ref: comp.ref,
          value: comp.value,
          letter: prefix,
          a,
          b,
          control: spec.control,
          gain: spec.gain,
        });
        break;
      }
      default:
        unsupported.push({
          ref: comp.ref,
          value: comp.value,
          reason:
            KNOWN_NON_DEVICE[prefix] !== undefined
              ? `"${prefix}" is ${KNOWN_NON_DEVICE[prefix]}, which this simulator has no model for`
              : // A designator is <letters><digits>; `R1` is one and `RA` is not. When the whole ref is
                // letters the prefix swallows it, so `RA` reads as an unknown two-letter class rather
                // than as a resistor — which is CORRECT (`RL` is the IEEE designator for a relay, so
                // guessing from the first letter would simulate relays as resistors) but is baffling
                // unless the message says so. It cost three rounds of debugging a test's own data.
                /^[A-Za-z]+$/.test(comp.ref)
                ? `"${comp.ref}" has no number — a reference designator is letters then digits (R1, C3). ` +
                  `The whole name is being read as a part-class prefix, and "${prefix}" names no device. ` +
                  `Note that guessing from the first letter would be wrong: "RL" is a relay, not a resistor.`
                : `reference prefix "${prefix}" names no device this simulator has`,
        });
    }

    if (device) {
      devices.push(device);
      byRef.set(comp.ref, device);
    }
  }

  // ── The deferred current-controlled sources ───────────────────────────────────────────────────
  //
  // A CurrentSensor is a DEVICE, not a node pair, and the controller must exist before this can bind
  // to it. A missing or non-sensing controller is a refusal naming both refs: silently dropping the
  // element would leave a macromodel's feedback path absent, which converges and is a different
  // amplifier.
  //
  // AND IT RUNS TO A FIXED POINT, not once. An H may sense an H — a Ccvs owns a branch current, so it
  // is a legitimate controller — and a single pass over this list resolves that chain only when the
  // netlist happens to have listed the controller first. That is the SAME order dependence this pass
  // exists to remove, one level down, and it was found by a test that listed the pair the other way.
  //
  // AND THE RESOLUTION ORDER DOES NOT REACH `devices`. The built elements are appended in the order
  // the NETLIST listed them, not the order this loop happened to resolve them in: emitting them in
  // dependency order would leak an ordering invariant into the device array that nothing states and
  // nothing checks, and the next consumer to iterate it would silently inherit a topological sort it
  // never asked for. (`netlist-ac.ts` does exactly that iteration, and its own deferred pass would
  // have looked correct while being unreachable.) Presentation order must not reach evaluation, and
  // that runs in both directions.
  const built = new Map<string, Device>();
  let pending = currentControlled;
  for (;;) {
    const stillPending: typeof pending = [];
    for (const cc of pending) {
      const controller = byRef.get(cc.control);
      if (
        controller === undefined ||
        typeof (controller as Partial<CurrentSensor>).currentIndex !== "function"
      ) {
        stillPending.push(cc);
        continue;
      }
      const sensor = controller as unknown as CurrentSensor;
      const device =
        cc.letter === "F"
          ? new Cccs(cc.ref, cc.a, cc.b, sensor, cc.gain)
          : new Ccvs(cc.ref, cc.a, cc.b, sensor, cc.gain);
      built.set(cc.ref, device);
      byRef.set(cc.ref, device);
    }
    if (stillPending.length === pending.length) {
      for (const cc of stillPending) {
        const controller = byRef.get(cc.control);
        unsupported.push({
          ref: cc.ref,
          value: cc.value,
          reason:
            controller === undefined
              ? `its controlling source "${cc.control}" was not built, so there is no branch current to ` +
                `read. A current-controlled source with no controller cannot be approximated by leaving it ` +
                `out — the network would still solve, without this element's contribution.`
              : `its controlling element "${cc.control}" carries no branch current unknown. SPICE requires ` +
                `the controller to be a voltage source for exactly this reason, which is why a zero-volt ` +
                `source is the idiom for sensing a current.`,
        });
      }
      break;
    }
    pending = stillPending;
  }
  for (const cc of currentControlled) {
    const device = built.get(cc.ref);
    if (device !== undefined) devices.push(device);
  }

  return {
    devices,
    nodeCount: nodeNames.length,
    nodeNames,
    nodeIndex,
    byRef,
    unsupported,
    spiceInstances,
  };
}

/** Look one net's voltage up out of a solution vector. */
export function nodeVoltage(circuit: ConvertedCircuit, x: Float64Array, netName: string): number {
  const idx = circuit.nodeIndex.get(netName);
  if (idx === undefined) throw new Error(`no net named "${netName}" in this circuit`);
  return idx === GROUND ? 0 : (x[idx] ?? 0);
}
