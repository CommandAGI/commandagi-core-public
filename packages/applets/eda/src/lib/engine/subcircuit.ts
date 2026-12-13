/**
 * `.SUBCKT` FLATTENING — the half of the SPICE reader that actually buys parts.
 *
 * A `.MODEL` card is a parameter set for a device the kernel already has. A `.SUBCKT` is a CIRCUIT, and
 * flattening one is what turns "this simulator models seven operational amplifiers" into "this
 * simulator models whatever the vendor published". An opamp is not a primitive — an LM358 ships as a
 * subcircuit of ~20 internal devices — and neither is a regulator, an optocoupler, or a power MOSFET
 * module with its package parasitics and body diode.
 *
 * ── WHERE THE SILENT BUGS LIVE, AND WHAT IS DONE ABOUT EACH ─────────────────────────────────────────
 *
 * Every one of these produces a circuit that SOLVES and is a different circuit.
 *
 * 1. **AN INTERNAL NODE SHARED BETWEEN TWO INSTANCES IS A SHORT.** Two halves of a dual opamp are one
 *    `.SUBCKT` instantiated twice; if the second instance reuses the first's internal node names, the
 *    two amplifiers are wired together through their own guts. This is the same defect, arriving by a
 *    different road, that survived eleven days in `connectivity.ts` when a multi-unit symbol placed
 *    every unit's pins at every instance. So every internal node is renamed PER INSTANCE, and the test
 *    for it is electrical rather than structural: two dividers whose midpoints merge read the same
 *    voltage, and that is what is asserted against.
 *
 * 2. **NODE `0` IS THE ONLY GLOBAL NAME.** In SPICE a subcircuit's node `0` is the global reference and
 *    everything else is local. `GND`, `VSS`, `VCC` are NOT global — a subcircuit with an internal node
 *    called `GND` has an internal node called `GND`, not a connection to the board's ground.
 *
 * 3. **AND `ground.ts` MATCHES BY PREFIX, WHICH IS WHY NODES ARE RENAMED PATH-FIRST.** `isGroundNet`
 *    answers true for anything starting with `gnd`, which is right for a schematic (`GNDA`, `GNDPWR`)
 *    and would be catastrophic here: an internal node renamed `GND@U1` still starts with `gnd`, so it
 *    would silently become the MNA reference. Renaming it `U1/GND` cannot. That is the whole reason
 *    nodes are `<path>/<name>` while REFS are `<name>@<path>`:
 *
 *      • a NODE renamed path-first can never collide with the ground-name prefix rule;
 *      • a REF renamed element-first keeps `refPrefix` reading the element class — `R2@U1` is still a
 *        resistor, where `U1/R2` would dispatch as an integrated circuit.
 *
 *    The asymmetry is deliberate and each half is load-bearing in the opposite direction.
 *
 * 4. **THE FORMAL-TO-ACTUAL MAPPING IS A CLAIM, AND A WRONG ONE HAS NO SYMPTOM.** A `.SUBCKT`'s formal
 *    list is ordered; a symbol's pin NUMBERING follows the package. Joining them positionally is the
 *    same guess `part-pins.ts` refuses for a transistor's terminals, and for the same reason: four
 *    pinouts of one part exist. An authored `spiceInstances` map binds each formal to an exact native pin ID, allowing several
 *    instances inside one package. Without that declaration, two interchange mappings remain —
 *    by POSITION when the card's formals are bare numbers (the SPICE `X`-line contract, where position
 *    IS the meaning) and by NAME when the card names its terminals. Anything else is REFUSED with the
 *    formals and the pins it saw. A declared package is expanded transactionally across all its units;
 *    every connected package terminal must be covered and shared rails may be reused.
 *
 * 5. **A LINE THIS READER DOES NOT UNDERSTAND IS A REFUSAL FOR THE WHOLE INSTANCE.** A macromodel with
 *    one `POLY` source expanded minus that source is an amplifier with no gain stage that still
 *    converges. Partial expansion is never an answer.
 *
 * 6. **A BODY'S VALUE IS WRITTEN IN SPICE, SO IT LEAVES HERE AS A NUMBER AND NEVER AS A TOKEN.** This
 *    is the `m`/`meg` trap arriving through the back door, and it shipped once: the value was CHECKED
 *    with `parseSpiceNumber` (where `M` is milli) and then EMITTED as the raw token, which
 *    `netlist-circuit.ts` re-read with `parseEngineering` (where `M` is mega). `R1 1 2 1M` inside a
 *    `.SUBCKT` built a 1 MΩ resistor where SPICE says 1 mΩ — a factor of 10⁹, silently, with an empty
 *    refusal list; and `10MOHM`, `5MIL` and `1MS`, all legal SPICE, were REFUSED as unreadable because
 *    the other parser returns null for them. Knowing which language a token is written in and then
 *    handing the string to the parser for the other language is not a units bug, it is a category
 *    error. So {@link FlattenResult.spiceValues} carries the number this module already read, exactly
 *    as {@link FlattenResult.spiceElements} carries the element letter it already knows, and the
 *    converter prefers it. `spice-syntax.ts`'s header states the law; this is where it is kept.
 *
 * 7. **SPICE NODE NAMES ARE CASE-INSENSITIVE AND THIS BINDING MUST BE TOO.** `.SUBCKT SH IN OUT` whose
 *    body says `R3 in out 1k` connects R3 to the instance's terminals. Binding verbatim renamed both
 *    to internal nodes and left the instance floating with an empty refusal list, and `R1 1 Mid` beside
 *    `R2 MID 2` became TWO nodes where SPICE has one. Every node token is folded to upper case before
 *    it is bound or renamed — which is a property of the FORMAT, not a convenience.
 *
 * 8. **EVERY FORMAL MUST BE REACHED BY THE BODY.** {@link mapFormals} already refuses a terminal with
 *    no pin, by name. The mirror — a pin whose terminal the body never mentions — is the same defect
 *    seen from the other end: the design's net loses its only node, ends up with zero nodes, and reads
 *    0 V. It is refused here for the same sentence's reason.
 *
 * ── SCOPE ───────────────────────────────────────────────────────────────────────────────────────────
 *
 * An IMPORTER AT THE EDGE. The output is a `Netlist` — the same structure connectivity already
 * produces — and nothing SPICE-shaped survives past it except the element-letter map, which exists to
 * resolve exactly one collision: `F` is a FUSE to IEEE and a current-controlled current source to
 * SPICE, and `RL` is a RELAY. Guessing from the letter alone is how a netlist ends up simulating a
 * relay as a resistor.
 *
 * PURE: names, numbers and maps. No DOM, no IO, no `Math.random`. Deterministic.
 */

import type { Netlist, NetlistNet, NetlistNode } from "../model/types";
import { groundNetNamesForMessage, isGroundNet } from "./ground";
import { lookupPart, normalizePartKey } from "./model-library";
import { parseSpiceNumber } from "./spice-syntax";
import { resolveSpiceModel, type SpiceLibrary, type SubcircuitDefinition } from "./spice-model";

/** An instance that could not be expanded, in the shape `netlist-circuit.ts` reports parts. */
export interface ExpansionRefusal {
  readonly ref: string;
  readonly value: string;
  readonly reason: string;
}

/** One expanded subcircuit instance, for a report that can say what a circuit is actually made of. */
export interface ExpandedInstance {
  /** The reference designator on the schematic, e.g. `U1`. */
  readonly ref: string;
  /** The subcircuit name as the card spells it. */
  readonly subcircuit: string;
  /** The hierarchy path used for renaming: `U1`, or `U1/X3` for a nested instance. */
  readonly path: string;
  /** How many components this instance contributed to the flat netlist. */
  readonly components: number;
}

export interface FlattenResult {
  /** The flat netlist. Every expanded instance is gone and its body is in its place. */
  readonly netlist: Netlist;
  /**
   * Ref → the SPICE ELEMENT LETTER that ref's semantics come from.
   *
   * Only refs this expansion created appear here. It exists because the two namespaces disagree:
   * `F1` is a fuse on a schematic and a CCCS in a subcircuit body, and reading the letter without
   * knowing which language it is written in is the relay-as-resistor defect with a different letter.
   */
  readonly spiceElements: ReadonlyMap<string, string>;
  /**
   * Ref → the value this module ALREADY READ, in SPICE, as a number.
   *
   * The second half of the same disagreement `spiceElements` settles, and the one that is a factor of
   * 10⁹ when it is wrong. A body's `1M` is one MILLI-ohm; the schematic parser reading the same three
   * characters answers one MEGA-ohm, correctly, for the language IT reads. Only refs this expansion
   * created appear here, and for them the converter must prefer this number over re-reading the text.
   * See §6 of the header.
   */
  readonly spiceValues: ReadonlyMap<string, number>;
  /** Ref → the subcircuit scope its model name resolves in. SPICE scopes `.MODEL` to the subcircuit. */
  readonly scopes: ReadonlyMap<string, SubcircuitDefinition>;
  /** Ref → the W and L an `M` instance line declared, which override the model card's geometry. */
  readonly channelGeometry: ReadonlyMap<string, { readonly w?: number; readonly l?: number }>;
  readonly instances: readonly ExpandedInstance[];
  readonly refusals: readonly ExpansionRefusal[];
  /**
   * Instances whose part number ALSO names a curated part, and which were expanded anyway.
   *
   * The precedence between the two model sources is one rule for a `.MODEL` and a different one for a
   * `.SUBCKT`, because they are not answers to the same question — see the note beside
   * {@link flattenSubcircuits}. The difference is real either way, so it is REPORTED either way: a
   * supplied vendor card that was silently ignored and a curated part that was silently replaced are
   * the same failure wearing opposite clothes.
   */
  readonly substituted: readonly SubstitutedPart[];
}

/** A part the curated table also answers for, and whose vendor `.SUBCKT` was used instead. */
export interface SubstitutedPart {
  readonly ref: string;
  readonly value: string;
  /** The curated entry that was NOT used. */
  readonly curated: string;
  readonly subcircuit: string;
}

/** How deep a nesting this reader will follow before it calls the definition pathological. */
const MAX_DEPTH = 16;

/** The node name a subcircuit's internal node takes in the flat netlist. PATH FIRST — see the header. */
export function internalNodeName(path: string, node: string): string {
  return `${path}/${node}`;
}

/** The ref an internal element takes in the flat netlist. ELEMENT FIRST — see the header. */
export function internalRefName(path: string, ref: string): string {
  return `${ref}@${path}`;
}

const normalizeNodeName = (raw: string): string => raw.replace(/[\s_]/g, "").toUpperCase();

/**
 * A node token's IDENTITY inside a subcircuit body.
 *
 * SPICE node names are CASE-INSENSITIVE, so `Mid`, `MID` and `mid` are one node and a formal named `IN`
 * is reached by a body that writes `in`. Folding here is what makes the binding and the per-instance
 * renaming agree — see §7 of the header for what happened when they did not.
 *
 * This is NOT {@link normalizeNodeName}, which additionally strips `_` and whitespace: that one matches
 * a SYMBOL'S PIN LABEL against a card's terminal name, where a vendor writing `IN+` and a symbol
 * writing `IN_+` mean the same pin. Inside a netlist `A_B` and `AB` are two different nodes, and
 * collapsing them would short them.
 */
const nodeToken = (raw: string): string => raw.toUpperCase();

/**
 * Two-terminal SPICE elements whose value is a single quantity, and the pin names they get.
 *
 * The pin NAMES matter for the polarised ones: `netlist-circuit.ts` takes the two terminals in pin
 * order and calls the first one positive, so `1`/`2` is the whole contract and it is the same one the
 * schematic path already uses.
 */
const TWO_TERMINAL = new Set(["R", "C", "L", "V", "I"]);

/** Voltage-controlled sources: four nodes then a gain. */
const VOLTAGE_CONTROLLED = new Set(["E", "G"]);

/** Current-controlled sources: two nodes, a controlling source's name, then a gain. */
const CURRENT_CONTROLLED = new Set(["F", "H"]);

/** Elements this reader recognises and refuses, so the refusal can say what the line is. */
const UNSUPPORTED_ELEMENTS: Record<string, string> = {
  K: "a coupled-inductor statement; the netlist path spells a coupled pair `KM` with an explicit inductance matrix",
  S: "a voltage-controlled switch, which devices.ts has no model for",
  W: "a current-controlled switch, which devices.ts has no model for",
  T: "a lossless transmission line, which devices.ts has no model for",
  O: "a lossy transmission line, which devices.ts has no model for",
  U: "a uniform RC line, which devices.ts has no model for",
  J: "a junction FET, which devices.ts has no model for",
  Z: "a MESFET, which devices.ts has no model for",
  B: "a behavioural source; its value is an expression language this reader does not evaluate",
  A: "an XSPICE code-model instance, which this kernel has no equivalent of",
  N: "a numerical-device instance, which this kernel has no equivalent of",
};

interface EmittedPin {
  readonly net: string;
  readonly pin: string;
  readonly pinName?: string;
  readonly pinType?: string;
}

interface Emission {
  readonly ref: string;
  /** The token as the card wrote it, kept for the report and for a model NAME. */
  readonly value: string;
  /**
   * The value READ IN SPICE, for the elements whose value is a quantity rather than a model name.
   *
   * `undefined` for D/Q/M, whose `value` is a model name and not a number at all. See §6 of the header
   * on why this is carried rather than re-read.
   */
  readonly numeric?: number;
  readonly pins: readonly EmittedPin[];
  readonly spiceLetter: string;
  readonly scope: SubcircuitDefinition;
  readonly channel?: { readonly w?: number; readonly l?: number };
}

/**
 * Expand every subcircuit instance in a netlist.
 *
 * A component declares exact native package instances, or its VALUE names one `.SUBCKT` by the
 * existing interchange convention. Explicit declarations never fall back when a model is absent.
 */
export function flattenSubcircuits(netlist: Netlist, library: SpiceLibrary): FlattenResult {
  // THE DESIGN'S GROUND, NEVER AN INVENTED ONE. A subcircuit's node `0` is SPICE's global reference and
  // has to land on the design's reference net — so if the design names none, there is nothing for it to
  // land on. This used to read `?? "0"`, which invented a net called `0` out of a vendor part's internal
  // reference node; `isGroundNet("0")` is true, so `netlist-circuit.ts` then adopted the guts of a
  // macromodel as the MNA reference and solved happily with every voltage offset by an unknown amount.
  // That is precisely the answer netlist-circuit.ts REFUSES to give when no library is supplied, and a
  // clamp that quietly disarms an existing refusal is worse than the missing feature it papers over.
  const groundNet = netlist.nets.find((n) => isGroundNet(n.name))?.name;

  const refusals: ExpansionRefusal[] = [];
  const instances: ExpandedInstance[] = [];
  const substituted: SubstitutedPart[] = [];
  const spiceElements = new Map<string, string>();
  const spiceValues = new Map<string, number>();
  const scopes = new Map<string, SubcircuitDefinition>();
  const channelGeometry = new Map<string, { w?: number; l?: number }>();

  // ref → its connected pins, from the nets. The netlist states connectivity net-first and an
  // instance needs it part-first, exactly as the converter does.
  const pinsOf = new Map<string, { net: string; pin: string; pinId?: string; name?: string }[]>();
  for (const net of netlist.nets) {
    for (const node of net.nodes) {
      let list = pinsOf.get(node.ref);
      if (!list) {
        list = [];
        pinsOf.set(node.ref, list);
      }
      list.push({ net: net.name, pin: node.pin, pinId: node.pinId, name: node.pinName });
    }
  }

  const expandedRefs = new Set<string>();
  const emissions: Emission[] = [];
  const takenRefs = new Set(netlist.components.map((c) => c.ref));

  for (const comp of netlist.components) {
    const declared = comp.spiceInstances;
    const connected = (pinsOf.get(comp.ref) ?? []).slice();
    if (declared !== undefined && (!Array.isArray(declared) || !declared.length)) {
      refusals.push({
        ref: comp.ref,
        value: comp.value,
        reason:
          "declared SPICE instances must be a nonempty list; remove the binding to use the ordinary model",
      });
      continue;
    }
    const requested = declared ?? [{ id: "", model: comp.value, terminals: null }];
    const localEmissions: Emission[] = [];
    const localRefs = new Set(takenRefs);
    const localInstances: ExpandedInstance[] = [];
    const covered = new Set<string>();
    const ids = new Set<string>();
    let problem: string | null = null;
    for (const instance of requested) {
      if (
        declared &&
        (!instance ||
          typeof instance.id !== "string" ||
          !/^[A-Za-z0-9_-]+$/.test(instance.id) ||
          ids.has(instance.id) ||
          typeof instance.model !== "string" ||
          !instance.model.trim())
      ) {
        problem =
          "declared SPICE instances need unique nonempty identifiers and explicit model names";
        break;
      }
      ids.add(instance.id);
      const found = resolveSpiceModel(library, instance.model);
      if (found.kind !== "subcircuit") {
        if (declared)
          problem = `declared model "${instance.model}" is not a readable .SUBCKT in ${library.source}`;
        break;
      }
      const mapping = declared
        ? mapDeclaredFormals(comp.ref, found.subcircuit, connected, instance.terminals, covered)
        : mapFormals(comp.ref, found.subcircuit, connected);
      if (!mapping.ok) {
        problem = mapping.reason;
        break;
      }
      const path = declared ? `${comp.ref}/${instance.id}` : comp.ref;
      const before = localEmissions.length;
      problem = expand({
        definition: found.subcircuit,
        path,
        actual: mapping.actual,
        library,
        groundNet,
        emissions: localEmissions,
        takenRefs: localRefs,
        chain: [normalizePartKey(found.subcircuit.name)],
        depth: 0,
      });
      if (problem !== null) break;
      localInstances.push({
        ref: comp.ref,
        subcircuit: found.subcircuit.name,
        path,
        components: localEmissions.length - before,
      });
    }
    if (!problem && declared) {
      const uncovered = connected.filter((pin) => !pin.pinId || !covered.has(pin.pinId));
      if (uncovered.length)
        problem = `declared SPICE instances leave connected package pins unmapped: ${uncovered.map((pin) => pin.pinId ?? pin.pin).join(", ")}`;
    }
    if (problem) {
      refusals.push({ ref: comp.ref, value: comp.value, reason: problem });
      continue;
    }
    if (!localInstances.length) continue;
    // Commit the whole package, including name reservations, only after every unit succeeds.
    emissions.push(...localEmissions);
    for (const ref of localRefs) takenRefs.add(ref);
    expandedRefs.add(comp.ref);
    instances.push(...localInstances);
    const curated = lookupPart(comp.value);
    if (curated && !declared)
      substituted.push({
        ref: comp.ref,
        value: comp.value,
        curated: curated.part,
        subcircuit: localInstances[0]!.subcircuit,
      });
  }

  if (emissions.length === 0) {
    return {
      netlist,
      spiceElements,
      spiceValues,
      scopes,
      channelGeometry,
      instances,
      refusals,
      substituted,
    };
  }

  // ── Rebuild the netlist ───────────────────────────────────────────────────────────────────────
  const nets = new Map<string, NetlistNode[]>();
  let nextCode = 0;
  const codeOf = new Map<string, number>();
  for (const net of netlist.nets) {
    nets.set(
      net.name,
      net.nodes.filter((n) => !expandedRefs.has(n.ref)),
    );
    codeOf.set(net.name, net.code);
    nextCode = Math.max(nextCode, net.code);
  }
  for (const e of emissions) {
    spiceElements.set(e.ref, e.spiceLetter);
    if (e.numeric !== undefined) spiceValues.set(e.ref, e.numeric);
    scopes.set(e.ref, e.scope);
    if (e.channel) channelGeometry.set(e.ref, e.channel);
    for (const p of e.pins) {
      let list = nets.get(p.net);
      if (!list) {
        list = [];
        nets.set(p.net, list);
        codeOf.set(p.net, ++nextCode);
      }
      list.push({ ref: e.ref, pin: p.pin, pinName: p.pinName, pinType: p.pinType });
    }
  }

  const flatNets: NetlistNet[] = [...nets.entries()].map(([name, nodes]) => ({
    name,
    code: codeOf.get(name)!,
    nodes,
  }));

  const flat: Netlist = {
    nets: flatNets,
    components: [
      ...netlist.components.filter((c) => !expandedRefs.has(c.ref)),
      ...emissions.map((e) => ({
        ref: e.ref,
        value: e.value,
        footprint: "",
        libId: "",
        uuidPath: "",
      })),
    ],
  };

  return {
    netlist: flat,
    spiceElements,
    spiceValues,
    scopes,
    channelGeometry,
    instances,
    refusals,
    substituted,
  };
}

// ── The formal-to-actual mapping ────────────────────────────────────────────────────────────────────

type Mapping = { ok: true; actual: ReadonlyMap<string, string> } | { ok: false; reason: string };

/** An authored map binds exact socket IDs; package numbering and library order are independent. */
function mapDeclaredFormals(
  ref: string,
  definition: SubcircuitDefinition,
  connected: readonly { net: string; pin: string; pinId?: string; name?: string }[],
  declared: unknown,
  covered: Set<string>,
): Mapping {
  if (!declared || typeof declared !== "object" || Array.isArray(declared))
    return {
      ok: false,
      reason: `${ref} must map every formal of .SUBCKT ${definition.name} to an exact native pin ID`,
    };
  const entries = Object.entries(declared);
  const expected = definition.formals.map(nodeToken);
  const byFormal = new Map<string, string>();
  for (const [formal, pinId] of entries) {
    const key = nodeToken(formal);
    if (typeof pinId !== "string" || !pinId || byFormal.has(key) || !expected.includes(key))
      return {
        ok: false,
        reason: `${ref} declares an unknown/duplicate formal or invalid pin in .SUBCKT ${definition.name}: ${formal}`,
      };
    byFormal.set(key, pinId);
  }
  if (byFormal.size !== expected.length || new Set(expected).size !== expected.length)
    return {
      ok: false,
      reason: `${ref} must map exactly the card's formal nodes (${definition.formals.join(" ")})`,
    };
  const actual = new Map<string, string>();
  for (const formal of expected) {
    if (formal === "0")
      return {
        ok: false,
        reason: `${ref}: SPICE node 0 is global ground, not an independently bindable formal`,
      };
    const pinId = byFormal.get(formal)!;
    const matches = connected.filter((pin) => pin.pinId === pinId);
    if (matches.length !== 1)
      return {
        ok: false,
        reason: `${ref} formal ${formal} names pin "${pinId}" with ${matches.length} connected native matches`,
      };
    actual.set(formal, matches[0]!.net);
    covered.add(pinId);
  }
  return { ok: true, actual };
}

/**
 * Bind a subcircuit's formal nodes to the nets an instance is actually connected to.
 *
 * The two implicit interchange mappings, used only when no native binding was authored.
 */
function mapFormals(
  ref: string,
  definition: SubcircuitDefinition,
  connected: readonly { net: string; pin: string; pinId?: string; name?: string }[],
): Mapping {
  const formals = definition.formals;
  const seen = connected.map((p) => `${p.pin}:${p.name ?? "(unnamed)"}→${p.net}`).join(", ");
  if (connected.length !== formals.length) {
    return {
      ok: false,
      reason:
        `${ref} has ${connected.length} connected pin${connected.length === 1 ? "" : "s"} and ` +
        `.SUBCKT ${definition.name} declares ${formals.length} terminal${formals.length === 1 ? "" : "s"} ` +
        `(${formals.join(" ")}). A pin the model has no terminal for is a connection that silently ` +
        `becomes an open, and a terminal with no pin is a node the model floats. Pins seen: ${seen}.`,
    };
  }
  const numeric = formals.filter((f) => /^\d+$/.test(f)).length;
  if (numeric === formals.length) {
    // The SPICE `X`-line contract: the card's formals are bare numbers, so POSITION carries the whole
    // meaning and the instance must state its terminals in the same positional way — pins numbered
    // 1..N. A symbol whose pin numbers follow a package cannot be joined to this and is refused.
    const byNumber = new Map(connected.map((p) => [p.pin.trim(), p]));
    const actual = new Map<string, string>();
    for (let i = 0; i < formals.length; i++) {
      const pin = byNumber.get(String(i + 1));
      if (!pin) {
        return {
          ok: false,
          reason:
            `.SUBCKT ${definition.name} names its terminals by POSITION (${formals.join(" ")}), so ` +
            `${ref} must number its pins 1..${formals.length} for the positions to line up. Pin ` +
            `"${i + 1}" is not among ${seen}. A subcircuit's formal order follows the card and a ` +
            `symbol's pin numbering follows the package; joining them by sort order would be the same ` +
            `guess part-pins.ts refuses for a transistor's terminals.`,
        };
      }
      actual.set(nodeToken(formals[i]!), pin.net);
    }
    return { ok: true, actual };
  }
  if (numeric > 0) {
    return {
      ok: false,
      reason:
        `.SUBCKT ${definition.name} mixes positional and named terminals (${formals.join(" ")}). This ` +
        `reader maps either by position (all formals are bare numbers) or by name (none are), because ` +
        `a mixture leaves no rule that answers for every terminal.`,
    };
  }
  const actual = new Map<string, string>();
  for (const formal of formals) {
    const want = normalizeNodeName(formal);
    const matches = connected.filter((p) => normalizeNodeName(p.name ?? "") === want);
    if (matches.length !== 1) {
      return {
        ok: false,
        reason:
          `.SUBCKT ${definition.name} names its terminals (${formals.join(" ")}), so ${ref}'s pins are ` +
          `matched by NAME. ${matches.length === 0 ? "No pin" : `${matches.length} pins`} of ${ref} ` +
          `${matches.length === 0 ? "is" : "are"} named "${formal}". Pins seen: ${seen}.`,
      };
    }
    actual.set(nodeToken(formal), matches[0]!.net);
  }
  return { ok: true, actual };
}

// ── Expanding one instance ──────────────────────────────────────────────────────────────────────────

interface ExpandArgs {
  readonly definition: SubcircuitDefinition;
  readonly path: string;
  readonly actual: ReadonlyMap<string, string>;
  readonly library: SpiceLibrary;
  /**
   * The design's reference net, or `undefined` when the design names none.
   *
   * Undefined is not a licence to invent one — it is the state in which a body that references SPICE's
   * global node `0` is REFUSED. Lazily, because a body that never mentions node 0 needs no ground and
   * refusing it would be a refusal about a fact the circuit does not depend on.
   */
  readonly groundNet: string | undefined;
  readonly emissions: Emission[];
  readonly takenRefs: Set<string>;
  readonly chain: readonly string[];
  readonly depth: number;
}

/** Expand one instance's body. Returns `null` on success, or the sentence that refuses the whole thing. */
function expand(args: ExpandArgs): string | null {
  const { definition, path, actual, library, groundNet, emissions, takenRefs } = args;
  if (args.depth > MAX_DEPTH) {
    return `.SUBCKT ${definition.name} nests more than ${MAX_DEPTH} deep at ${path}; this reader stops rather than unrolling forever`;
  }

  /**
   * The net an internal node token maps to.
   *
   * Node `0` is SPICE's ONE global name and maps to the design's ground net. A formal maps to whatever
   * the instance connected it to. EVERYTHING ELSE is local and is renamed per instance — that renaming
   * is the whole reason two instances of one subcircuit are two circuits.
   */
  const reached = new Set<string>();
  /** Set when the body reached SPICE's global node 0 and the design named no reference net. */
  let groundlessAt: string | null = null;
  const netFor = (token: string): string => {
    const key = nodeToken(token);
    reached.add(key);
    if (key === "0") {
      if (groundNet === undefined) {
        groundlessAt ??= token;
        // A name no net can collide with. The expansion is about to be refused wholesale and its
        // emissions discarded, so this is never built — but it must not silently BE a net either.
        return `${path}/\u0000groundless`;
      }
      return groundNet;
    }
    const bound = actual.get(key);
    if (bound !== undefined) return bound;
    return internalNodeName(path, key);
  };

  for (const statement of definition.body) {
    const tokens = statement.tokens;
    const name = tokens[0];
    if (name === undefined) continue;
    if (name.startsWith(".")) {
      return `${path}: "${statement.text}" (line ${statement.line}) is a directive this reader does not act on inside a .SUBCKT, and a body understood in part is a different circuit`;
    }
    const letter = name[0]!.toUpperCase();
    const rest = tokens.slice(1);
    if (
      rest.some((t) => t.toUpperCase() === "POLY") &&
      !VOLTAGE_CONTROLLED.has(letter) &&
      !CURRENT_CONTROLLED.has(letter)
    ) {
      return `${path}: "${statement.text}" (line ${statement.line}) uses POLY on a "${letter}" element. POLY is a controlled-source notation and this reader reads it only on E, G, F and H`;
    }

    const ref = internalRefName(path, name);
    if (takenRefs.has(ref)) {
      return `${path}: the expanded reference "${ref}" is already taken in this design; two devices under one ref cannot both be built`;
    }

    if (letter === "X") {
      const subName = rest[rest.length - 1];
      if (subName === undefined) return `${path}: "${statement.text}" names no subcircuit`;
      const found = resolveSpiceModel(library, subName, definition);
      if (found.kind === "refused") {
        return `${path}: "${statement.text}" instantiates ${subName}, which was refused — ${found.refusal.reason}`;
      }
      if (found.kind !== "subcircuit") {
        return `${path}: "${statement.text}" instantiates ${subName}, which is not a .SUBCKT in this library`;
      }
      const key = normalizePartKey(found.subcircuit.name);
      if (args.chain.includes(key)) {
        return `${path}: .SUBCKT ${found.subcircuit.name} instantiates itself (${[...args.chain, key].join(" → ")}), which has no finite expansion`;
      }
      const nodes = rest.slice(0, rest.length - 1);
      if (nodes.length !== found.subcircuit.formals.length) {
        return `${path}: "${statement.text}" passes ${nodes.length} node${nodes.length === 1 ? "" : "s"} to .SUBCKT ${found.subcircuit.name}, which declares ${found.subcircuit.formals.length} (${found.subcircuit.formals.join(" ")})`;
      }
      const inner = new Map<string, string>();
      for (let i = 0; i < nodes.length; i++)
        inner.set(found.subcircuit.formals[i]!, netFor(nodes[i]!));
      const problem = expand({
        definition: found.subcircuit,
        path: `${path}/${name}`,
        actual: inner,
        library,
        groundNet,
        emissions,
        takenRefs,
        chain: [...args.chain, key],
        depth: args.depth + 1,
      });
      if (problem !== null) return problem;
      continue;
    }

    const unsupported = UNSUPPORTED_ELEMENTS[letter];
    if (unsupported !== undefined) {
      return `${path}: "${statement.text}" (line ${statement.line}) is ${unsupported}`;
    }

    const emit = (
      pins: readonly EmittedPin[],
      value: string,
      extra?: { numeric?: number; channel?: { w?: number; l?: number } },
    ): void => {
      takenRefs.add(ref);
      emissions.push({
        ref,
        value,
        pins,
        spiceLetter: letter,
        scope: definition,
        ...(extra?.numeric === undefined ? {} : { numeric: extra.numeric }),
        ...(extra?.channel === undefined ? {} : { channel: extra.channel }),
      });
    };

    if (TWO_TERMINAL.has(letter)) {
      const [a, b] = [rest[0], rest[1]];
      if (a === undefined || b === undefined) {
        return `${path}: "${statement.text}" needs two nodes and a value`;
      }
      // `V1 1 0 DC 5` and `V1 1 0 5` are the same source. AC and the waveform functions are not
      // refused here silently — they are refused loudly, because a source whose waveform is dropped
      // becomes a DC source of whatever the first number happened to be.
      const tail = rest.slice(2).filter((t) => t !== ",");
      let valueTokens = tail;
      if (valueTokens[0]?.toUpperCase() === "DC") valueTokens = valueTokens.slice(1);
      const value = valueTokens[0];
      if (value === undefined) return `${path}: "${statement.text}" carries no value`;
      if (valueTokens.length > 1) {
        return `${path}: "${statement.text}" (line ${statement.line}) carries more than a value — ${valueTokens.slice(1).join(" ")}. AC magnitudes, waveform functions and instance parameters are refused rather than dropped: a source whose waveform is discarded becomes a DC source of whatever number came first`;
      }
      // READ IN SPICE, ONCE, AND CARRIED AS A NUMBER. See §6 of the header: checking the token in this
      // language and then emitting it for the other one to re-read is a factor of 10⁹ on `1M`, and a
      // false refusal on `10MOHM`, `5MIL` and `1MS`, which are all legal.
      const numeric = parseSpiceNumber(value);
      if (numeric === null) {
        return `${path}: "${statement.text}" has the non-numeric value "${value}"`;
      }
      emit(
        [
          { net: netFor(a), pin: "1" },
          { net: netFor(b), pin: "2" },
        ],
        value,
        { numeric },
      );
      continue;
    }

    if (letter === "D") {
      const [a, k, model] = [rest[0], rest[1], rest[2]];
      if (a === undefined || k === undefined || model === undefined) {
        return `${path}: "${statement.text}" needs an anode, a cathode and a model name`;
      }
      if (rest.length > 3) {
        return `${path}: "${statement.text}" (line ${statement.line}) carries "${rest.slice(3).join(" ")}" after the model name. An AREA multiplier scales IS and every current with it, so ignoring it would scale the answer`;
      }
      emit(
        [
          { net: netFor(a), pin: "1", pinName: "A" },
          { net: netFor(k), pin: "2", pinName: "K" },
        ],
        model,
      );
      continue;
    }

    if (letter === "Q") {
      const [c, b, e] = [rest[0], rest[1], rest[2]];
      if (c === undefined || b === undefined || e === undefined) {
        return `${path}: "${statement.text}" needs a collector, a base, an emitter and a model name`;
      }
      const fourth = rest[3];
      if (fourth === undefined) return `${path}: "${statement.text}" names no model`;
      // A model name is answered by EITHER source, because `netlist-circuit.ts` resolves it from
      // either: a body that says `Q1 1 2 3 2N3904` names a part the curated table has carried since
      // long before this reader existed, and refusing it here would refuse a line the converter one
      // call later would have built.
      const knownModel = (token: string): boolean =>
        lookupPart(token) !== undefined ||
        resolveSpiceModel(library, token, definition).kind !== "miss";
      if (!knownModel(fourth)) {
        // A fourth NODE before the model name is a substrate terminal. devices.ts's Gummel-Poon is a
        // three-terminal device, so the substrate junction has nowhere to go and the line is refused
        // rather than expanded with the terminal dropped.
        const fifth = rest[4];
        if (fifth !== undefined && knownModel(fifth)) {
          return `${path}: "${statement.text}" (line ${statement.line}) gives four nodes, so "${fourth}" is a SUBSTRATE terminal. devices.ts's Gummel-Poon is three-terminal and has no substrate junction, so this is refused rather than expanded with a terminal dropped`;
        }
        return `${path}: "${statement.text}" (line ${statement.line}) names the model "${fourth}", which is neither a .MODEL nor a .SUBCKT in this library, in ${definition.name}'s own scope, nor a part in the curated table`;
      }
      if (rest.length > 4) {
        return `${path}: "${statement.text}" (line ${statement.line}) carries "${rest.slice(4).join(" ")}" after the model name. An AREA multiplier scales IS and every current with it`;
      }
      emit(
        [
          { net: netFor(c), pin: "1", pinName: "C" },
          { net: netFor(b), pin: "2", pinName: "B" },
          { net: netFor(e), pin: "3", pinName: "E" },
        ],
        fourth,
      );
      continue;
    }

    if (letter === "M") {
      const [d, g, s, bulk, model] = [rest[0], rest[1], rest[2], rest[3], rest[4]];
      if (
        d === undefined ||
        g === undefined ||
        s === undefined ||
        bulk === undefined ||
        model === undefined
      ) {
        return `${path}: "${statement.text}" needs drain, gate, source, bulk and a model name`;
      }
      // W and L come from the INSTANCE, which is where SPICE puts channel geometry. They override the
      // model card's DEFW/DEFL default, and any other instance parameter is refused.
      const channel: { w?: number; l?: number } = {};
      const tail = rest.slice(5).filter((t) => t !== ",");
      for (let i = 0; i < tail.length; ) {
        const key = tail[i]!.toUpperCase();
        if (tail[i + 1] === "=" && tail[i + 2] !== undefined) {
          const v = parseSpiceNumber(tail[i + 2]!);
          if (v === null)
            return `${path}: "${statement.text}" has the non-numeric ${key}="${tail[i + 2]}"`;
          if (key === "W") channel.w = v;
          else if (key === "L") channel.l = v;
          else
            return `${path}: "${statement.text}" (line ${statement.line}) sets the instance parameter ${key}, which this reader does not apply. Only W and L are carried; anything else would be read and discarded`;
          i += 3;
          continue;
        }
        return `${path}: "${statement.text}" (line ${statement.line}) carries "${tail[i]}" after the model name, which is not a W= or L= instance parameter`;
      }
      emit(
        [
          { net: netFor(d), pin: "1", pinName: "D" },
          { net: netFor(g), pin: "2", pinName: "G" },
          { net: netFor(s), pin: "3", pinName: "S" },
          { net: netFor(bulk), pin: "4", pinName: "B" },
        ],
        model,
        { channel },
      );
      continue;
    }

    if (VOLTAGE_CONTROLLED.has(letter) || CURRENT_CONTROLLED.has(letter)) {
      // ── The four controlled sources, and POLY ──────────────────────────────────────────────────
      //
      // A vendor opamp macromodel is a Boyle model and a Boyle model is written in POLY. Refusing POLY
      // outright would refuse every published opamp subcircuit, which is most of what this reader
      // exists to read — so the question is what POLY actually SAYS, not whether it looks alarming.
      //
      // `POLY(k) <k controls> c0 c1 … cn` is a polynomial in the k controlling quantities. When it
      // carries exactly k+1 coefficients it is `c0 + Σ cᵢ·xᵢ` — DEGREE ONE, which is a SUM OF LINEAR
      // SOURCES and nothing devices.ts cannot build. Any longer coefficient list carries second-order
      // and cross terms, which is a genuinely nonlinear element, and that is REFUSED naming the
      // coefficient count rather than truncated to its linear part: a macromodel whose limiter has had
      // its quadratic terms quietly dropped still converges and no longer limits.
      //
      // A sum of VOLTAGES is a SERIES chain (each term's own internal node); a sum of CURRENTS is a
      // PARALLEL bundle (every term across the same pair). That asymmetry is why this is not one loop.
      const args = rest.filter((t) => t !== "(" && t !== ")" && t !== ",");
      const outA = args[0];
      const outB = args[1];
      if (outA === undefined || outB === undefined) {
        return `${path}: "${statement.text}" needs an output node pair`;
      }
      const voltageControlled = VOLTAGE_CONTROLLED.has(letter);
      const voltageOutput = letter === "E" || letter === "H";

      let controls: string[];
      let coefficients: string[];
      if ((args[2] ?? "").toUpperCase() === "POLY") {
        const k = Number(args[3]);
        if (!Number.isInteger(k) || k < 1) {
          return `${path}: "${statement.text}" (line ${statement.line}) says POLY(${args[3]}), which is not a positive count of controlling inputs`;
        }
        const width = voltageControlled ? 2 * k : k;
        controls = args.slice(4, 4 + width);
        coefficients = args.slice(4 + width);
        if (controls.length !== width) {
          return `${path}: "${statement.text}" (line ${statement.line}) says POLY(${k}) and then gives ${controls.length} of the ${width} controlling ${voltageControlled ? "node" : "source"} tokens it needs`;
        }
        if (coefficients.length !== k + 1) {
          return `${path}: "${statement.text}" (line ${statement.line}) says POLY(${k}) with ${coefficients.length} coefficients. A degree-one polynomial has exactly ${k + 1} (a constant and one per input); ${coefficients.length > k + 1 ? "more than that carries second-order and cross terms, which devices.ts's controlled sources cannot express — and truncating them to the linear part would leave a limiter that no longer limits" : "fewer leaves an input with no coefficient"}`;
        }
      } else {
        const width = voltageControlled ? 2 : 1;
        controls = args.slice(2, 2 + width);
        coefficients = ["0", ...args.slice(2 + width)];
        if (controls.length !== width || coefficients.length !== 2) {
          return `${path}: "${statement.text}" (line ${statement.line}) needs ${voltageControlled ? "an output pair, a control pair and a gain" : "an output pair, a controlling source and a gain"}`;
        }
      }

      const numbers: number[] = [];
      for (const c of coefficients) {
        const v = parseSpiceNumber(c);
        if (v === null)
          return `${path}: "${statement.text}" has the non-numeric coefficient "${c}"`;
        numbers.push(v);
      }
      const constant = numbers[0]!;
      const gains = numbers.slice(1);

      /**
       * One term's emission ref.
       *
       * A POLY that is really just a gain — no constant, one input — keeps the element's own name, so
       * an ordinary `E1 3 0 1 2 10` is `E1@U1` and only a genuine sum grows the `#i` suffixes.
       */
      const single = constant === 0 && gains.length === 1;
      const termRef = (i: number): string => (single ? ref : internalRefName(path, `${name}#${i}`));
      const chainNode = (i: number): string => internalNodeName(path, `${name}#poly${i}`);

      const emitTerm = (
        i: number,
        termLetter: string,
        pins: readonly EmittedPin[],
        value: string,
        numeric?: number,
      ): void => {
        const r = termRef(i);
        takenRefs.add(r);
        emissions.push({
          ref: r,
          value,
          pins,
          spiceLetter: termLetter,
          scope: definition,
          // An F or H term's value is a JSON control descriptor and not a quantity, so it carries no
          // number and the converter reads the descriptor instead.
          ...(numeric === undefined ? {} : { numeric }),
        });
      };

      const controlPins = (i: number): EmittedPin[] => {
        const cPlus = controls[2 * i]!;
        const cMinus = controls[2 * i + 1]!;
        return [
          { net: netFor(cPlus), pin: "3" },
          { net: netFor(cMinus), pin: "4" },
        ];
      };

      if (!voltageOutput) {
        // G and F: every term is a current source across the SAME node pair, so they simply add.
        const netA = netFor(outA);
        const netB = netFor(outB);
        if (constant !== 0) {
          emitTerm(
            0,
            "I",
            [
              { net: netA, pin: "1" },
              { net: netB, pin: "2" },
            ],
            String(constant),
            constant,
          );
        }
        for (let i = 0; i < gains.length; i++) {
          if (voltageControlled) {
            emitTerm(
              i + 1,
              "G",
              [{ net: netA, pin: "1" }, { net: netB, pin: "2" }, ...controlPins(i)],
              String(gains[i]!),
              gains[i]!,
            );
          } else {
            emitTerm(
              i + 1,
              "F",
              [
                { net: netA, pin: "1" },
                { net: netB, pin: "2" },
              ],
              JSON.stringify({ control: internalRefName(path, controls[i]!), gain: gains[i]! }),
            );
          }
        }
        takenRefs.add(ref);
        continue;
      }

      // E and H: a sum of voltages is a SERIES chain. `outA — term0 — n1 — term1 — … — outB`, so the
      // terms telescope to exactly `c0 + Σ cᵢ·xᵢ` across the declared pair. Each junction is a new
      // internal node, named path-first like every other one.
      const terms: { letter: string; pins: EmittedPin[]; value: string; numeric?: number }[] = [];
      if (constant !== 0) {
        terms.push({ letter: "V", pins: [], value: String(constant), numeric: constant });
      }
      for (let i = 0; i < gains.length; i++) {
        terms.push(
          voltageControlled
            ? { letter: "E", pins: controlPins(i), value: String(gains[i]!), numeric: gains[i]! }
            : {
                letter: "H",
                pins: [],
                value: JSON.stringify({
                  control: internalRefName(path, controls[i]!),
                  gain: gains[i]!,
                }),
              },
        );
      }
      let from = netFor(outA);
      for (let i = 0; i < terms.length; i++) {
        const term = terms[i]!;
        const to = i === terms.length - 1 ? netFor(outB) : chainNode(i);
        emitTerm(
          i,
          term.letter,
          [{ net: from, pin: "1" }, { net: to, pin: "2" }, ...term.pins],
          term.value,
          term.numeric,
        );
        from = to;
      }
      takenRefs.add(ref);
      continue;
    }

    return `${path}: "${statement.text}" (line ${statement.line}) begins with "${letter}", which is not a SPICE element letter this reader knows`;
  }

  // NO GROUND TO BE THE GLOBAL NODE. `?? "0"` used to stand here — it invented a net called `0` out of
  // a vendor part's internal reference node, and `isGroundNet("0")` is true, so `netlist-circuit.ts`
  // then adopted the guts of a macromodel as the MNA reference and solved happily with every voltage
  // offset by an unknown amount. That is the exact answer netlist-circuit.ts REFUSES to give with no
  // library supplied, and a clamp that quietly disarms an existing refusal is worse than the gap.
  if (groundlessAt !== null) {
    return (
      `${path}: .SUBCKT ${definition.name} references SPICE's global node "${groundlessAt}", and this ` +
      `design names no ground net (looked for ${groundNetNamesForMessage()}) for it to land on. ` +
      `Taking the subcircuit's own reference node as the design's would make an internal node of a ` +
      `vendor part the node every voltage is measured against — a circuit that solves with every ` +
      `voltage offset by an unknown constant, which is what this converter already refuses to do when ` +
      `no library is supplied.`
    );
  }

  // §8: every terminal the instance is wired to must be reached by the body. `mapFormals` refuses the
  // mirror of this by name — "a terminal with no pin is a node the model floats" — and this is the same
  // sentence read from the other end. A formal the body never mentions leaves the design's net with no
  // nodes at all once the instance is gone, so it solves at exactly 0 V and looks like a real answer.
  for (const formal of definition.formals) {
    if (reached.has(nodeToken(formal))) continue;
    return (
      `${path}: .SUBCKT ${definition.name} declares the terminal "${formal}" and its body never ` +
      `references it, so the pin wired to it would connect to nothing. A connection that silently ` +
      `becomes an open reads 0 V and is indistinguishable from a real answer.`
    );
  }
  return null;
}
