/**
 * TERMINAL RESOLUTION — which pin of a `Q1` is the collector.
 *
 * ── WHY THIS IS A MODULE AND NOT THREE LINES IN THE CONVERTER ───────────────────────────────────────
 *
 * A resistor does not have this problem. Its two pins are interchangeable, so `netlist-circuit.ts`
 * sorting them by pin number and taking the first two is not a decision at all. The moment a device
 * has three DISTINGUISHABLE terminals the sort order becomes a claim, and it is a claim that is wrong
 * more often than it is right: KiCad ships `Q_NPN_BCE`, `Q_NPN_CBE`, `Q_NPN_BEC` and `Q_NPN_ECB` as
 * four separate symbols for the same transistor, because the numbering follows the PACKAGE and the
 * package differs between a TO-92 and an SOT-23.
 *
 * Getting it wrong does not produce an error. A 2N3904 wired emitter-for-collector is a real circuit —
 * it is a transistor in reverse-active mode, it converges, and it reports a current gain of about 3
 * instead of 200. That is the failure class this whole engine is built to refuse: a plausible wrong
 * answer with no error. So the terminals are resolved from the pin NAMES the symbol carries, which are
 * the same in all four of those symbols, and a design whose names do not identify the terminals is
 * REFUSED with a message saying what was actually seen.
 *
 * ── PIN NAMES ARE THE ONLY SOURCE, DELIBERATELY ─────────────────────────────────────────────────────
 *
 * There is a tempting second source: KiCad's `lib_id` spells the order in the symbol name (`_BCE`).
 * It is not used here, and that is a decision rather than an omission. Two mechanisms answering one
 * question is how they come to disagree, and the disagreement would surface as a circuit that
 * simulates differently depending on which one was consulted first. Pin names are carried by every
 * symbol, are the same across pinout variants, and are what a human reads off the schematic.
 *
 * The output pin of most KiCad opamp symbols is named `~`, which is the symbol editor's "no name".
 * That is why {@link resolveOpamp} also reads `pinType`: `output` is a TYPE, it is unambiguous, and
 * exactly one pin of an amplifier carries it. Name first, type only where the name is absent by
 * construction — not as a second guess at a name that was present and unrecognised.
 *
 * ── A DUAL OPAMP IS REFUSED, AND THE REFUSAL IS THE CORRECT ANSWER ──────────────────────────────────
 *
 * An `LM358` presents eight pins under one reference: two amplifiers and a supply pair. Two pins are
 * named `+`. Nothing in a `Netlist` says which amplifier a pin belongs to — the unit number lives on
 * the symbol instance and is not carried through connectivity — so picking by pin number would be
 * choosing a package convention out of the air. The duplicate is reported as what it is.
 *
 * PURE: names and indices. No DOM, no IO, no physics.
 */

import type { Index } from "./mna";

/** One connected pin of one component, as the converter knows it. */
export interface ConnectedPin {
  /** Pin NUMBER — the package position. Never used to identify a terminal. */
  readonly pin: string;
  /** Pin NAME from the symbol (`C`, `B`, `E`, `+`, `V+`, `~`). The identifying field. */
  readonly name?: string;
  /** KiCad electrical type (`input`, `output`, `power_in`, `passive`, …). */
  readonly type?: string;
  readonly node: Index;
}

/** A resolution that failed, carrying the sentence the report will show. */
export interface TerminalFailure {
  readonly ok: false;
  readonly reason: string;
}

export interface Resolved<T> {
  readonly ok: true;
  readonly terminals: T;
}

export type Resolution<T> = Resolved<T> | TerminalFailure;

/**
 * Normalize a pin name for matching: upper case, whitespace and underscores removed.
 *
 * `~` is NOT stripped and `~` is not an alias of anything. It is KiCad's marker for "this pin has no
 * name", so treating it as a name would let one unnamed pin match whichever terminal happened to be
 * looked up first.
 */
function normalizeName(raw: string | undefined): string {
  if (raw === undefined) return "";
  return raw.replace(/[\s_]/g, "").toUpperCase();
}

/**
 * Find the ONE pin whose name is in `aliases`.
 *
 * Returns `undefined` for no match and `null` for several, because those are different facts and the
 * caller says different things about them. A device is never built from either.
 */
function unique(pins: readonly ConnectedPin[], aliases: readonly string[]): ConnectedPin | undefined | null {
  const want = new Set(aliases);
  let found: ConnectedPin | undefined;
  for (const p of pins) {
    if (!want.has(normalizeName(p.name))) continue;
    if (found) return null;
    found = p;
  }
  return found;
}

/** The same, over the electrical TYPE rather than the name. */
function uniqueByType(pins: readonly ConnectedPin[], type: string): ConnectedPin | undefined | null {
  let found: ConnectedPin | undefined;
  for (const p of pins) {
    if ((p.type ?? "").toLowerCase() !== type) continue;
    if (found) return null;
    found = p;
  }
  return found;
}

/** What the pins of this reference are actually called, for a message that can be acted on. */
function seen(pins: readonly ConnectedPin[]): string {
  return pins.map((p) => `${p.pin}:${p.name ?? "(unnamed)"}`).join(", ");
}

function missing(ref: string, terminal: string, aliases: readonly string[], pins: readonly ConnectedPin[]): TerminalFailure {
  return {
    ok: false,
    reason:
      `no pin of ${ref} is named ${aliases.map((a) => `"${a}"`).join(" or ")}, so its ${terminal} ` +
      `cannot be identified. Pins present: ${seen(pins)}. Pin NUMBER is not usable here — KiCad ships ` +
      `four pinout variants of the same transistor and the numbering follows the package, so ordering ` +
      `by number would silently wire some designs backwards.`,
  };
}

function duplicated(ref: string, terminal: string, pins: readonly ConnectedPin[]): TerminalFailure {
  return {
    ok: false,
    reason:
      `${ref} has more than one pin that names the ${terminal} (${seen(pins)}). That is what a dual or ` +
      `quad package looks like through a netlist: several amplifiers under one reference, with nothing ` +
      `stating which unit a pin belongs to. This converter builds one device per reference and will ` +
      `not choose a unit by pin number.`,
  };
}

export interface BjtTerminals {
  readonly collector: Index;
  readonly base: Index;
  readonly emitter: Index;
}

const BJT_ALIASES = {
  collector: ["C", "COLLECTOR", "COL"],
  base: ["B", "BASE"],
  emitter: ["E", "EMITTER", "EMIT"],
} as const;

export function resolveBjt(ref: string, pins: readonly ConnectedPin[]): Resolution<BjtTerminals> {
  const out: Record<string, Index> = {};
  for (const [terminal, aliases] of Object.entries(BJT_ALIASES)) {
    const hit = unique(pins, aliases);
    if (hit === null) return duplicated(ref, terminal, pins);
    if (hit === undefined) return missing(ref, terminal, aliases, pins);
    out[terminal] = hit.node;
  }
  return { ok: true, terminals: out as unknown as BjtTerminals };
}

export interface MosfetTerminals {
  readonly drain: Index;
  readonly gate: Index;
  readonly source: Index;
  /** The well. Absent from most discrete symbols, where the die ties it to the source internally. */
  readonly bulk: Index;
  /** True when `bulk` came from the source because the symbol has no bulk pin. */
  readonly bulkTiedToSource: boolean;
}

const MOSFET_ALIASES = {
  drain: ["D", "DRAIN"],
  gate: ["G", "GATE"],
  source: ["S", "SOURCE"],
} as const;

/**
 * A discrete power MOSFET has three pins because the body diode is already committed inside the
 * package: the manufacturer bonded the well to the source. So a missing bulk pin is not missing
 * information — it is the part telling you where its well is, and tying `bulk` to `source` reproduces
 * the die. That is why this one absence is not a refusal while every other one is.
 */
export function resolveMosfet(ref: string, pins: readonly ConnectedPin[]): Resolution<MosfetTerminals> {
  const out: Record<string, Index> = {};
  for (const [terminal, aliases] of Object.entries(MOSFET_ALIASES)) {
    const hit = unique(pins, aliases);
    if (hit === null) return duplicated(ref, terminal, pins);
    if (hit === undefined) return missing(ref, terminal, aliases, pins);
    out[terminal] = hit.node;
  }
  const bulkAliases = ["B", "BULK", "BODY", "SUB", "SUBSTRATE"];
  const bulk = unique(pins, bulkAliases);
  if (bulk === null) return duplicated(ref, "bulk", pins);
  return {
    ok: true,
    terminals: {
      drain: out.drain!,
      gate: out.gate!,
      source: out.source!,
      bulk: bulk === undefined ? out.source! : bulk.node,
      bulkTiedToSource: bulk === undefined,
    },
  };
}

export interface OpampTerminals {
  readonly inP: Index;
  readonly inN: Index;
  readonly out: Index;
  /** The supply pins, when the symbol carries them. Used to place the output swing limits. */
  readonly railPos?: Index;
  readonly railNeg?: Index;
  /** True when the output was identified by its electrical TYPE because its name was `~`. */
  readonly outFromPinType: boolean;
}

const OPAMP_IN_P = ["+", "IN+", "+IN", "INP", "VIN+", "NONINVERTING", "NON-INVERTING"];
const OPAMP_IN_N = ["-", "IN-", "-IN", "INN", "VIN-", "INVERTING"];
const OPAMP_OUT = ["OUT", "O", "VOUT", "OUTPUT"];
const OPAMP_RAIL_POS = ["V+", "VCC", "VDD", "VS+", "VCC+", "VDD+"];
const OPAMP_RAIL_NEG = ["V-", "VEE", "VSS", "VS-", "VCC-", "VDD-"];

export function resolveOpamp(ref: string, pins: readonly ConnectedPin[]): Resolution<OpampTerminals> {
  const inP = unique(pins, OPAMP_IN_P);
  if (inP === null) return duplicated(ref, "non-inverting input", pins);
  if (inP === undefined) return missing(ref, "non-inverting input", OPAMP_IN_P, pins);
  const inN = unique(pins, OPAMP_IN_N);
  if (inN === null) return duplicated(ref, "inverting input", pins);
  if (inN === undefined) return missing(ref, "inverting input", OPAMP_IN_N, pins);

  // The name first. Most KiCad amplifier symbols leave the output pin named `~`, which is not a name,
  // so the electrical type answers instead — and it answers about the SAME field the symbol author
  // filled in deliberately, rather than guessing at an unrecognised string.
  let outFromPinType = false;
  let out = unique(pins, OPAMP_OUT);
  if (out === null) return duplicated(ref, "output", pins);
  if (out === undefined) {
    const byType = uniqueByType(pins, "output");
    if (byType === null) return duplicated(ref, "output", pins);
    if (byType === undefined)
      return {
        ok: false,
        reason:
          `no pin of ${ref} is named ${OPAMP_OUT.map((a) => `"${a}"`).join(" or ")} and none has the ` +
          `electrical type "output", so its output cannot be identified. Pins present: ${seen(pins)}.`,
      };
    out = byType;
    outFromPinType = true;
  }

  const railPos = unique(pins, OPAMP_RAIL_POS);
  if (railPos === null) return duplicated(ref, "positive supply", pins);
  const railNeg = unique(pins, OPAMP_RAIL_NEG);
  if (railNeg === null) return duplicated(ref, "negative supply", pins);

  return {
    ok: true,
    terminals: {
      inP: inP.node,
      inN: inN.node,
      out: out.node,
      railPos: railPos?.node,
      railNeg: railNeg?.node,
      outFromPinType,
    },
  };
}
