/**
 * THE LM358, FROM ITS DATASHEET — the fixture the multi-unit claims are anchored on.
 *
 * Not from this code and not from a KiCad file: the pinout below is the DIP-8 LM358 as TI's
 * datasheet (SLOS068) prints it, and the unit split is what the part IS rather than what any library
 * happens to say.
 *
 *     1  1OUT      amplifier A output        8  V+     supply, COMMON to both amplifiers
 *     2  1IN-      amplifier A inverting     7  2OUT   amplifier B output
 *     3  1IN+      amplifier A non-inverting 6  2IN-   amplifier B inverting
 *     4  V-        supply, COMMON            5  2IN+   amplifier B non-inverting
 *
 * The two amplifiers are INDEPENDENT — nothing but the supply is shared — so a netlist in which
 * 1OUT and 2OUT are on one net is wrong about the part, not about the design. That is exactly what
 * this tree produced until 2026-09-02.
 *
 * ── AND EVERY UNIT IS DRAWN AT IDENTICAL LOCAL COORDINATES ──────────────────────────────────────
 *
 * That is the property the whole hazard rests on, so the fixture states it EXPLICITLY: pins 3 and 5
 * share a symbol-local point, as do 2 and 6, and 1 and 7. A library that did not do this would make
 * these tests pass for the wrong reason. The rails are unit 0 — common to every unit — which is what
 * makes them ONE pin seen from both placements rather than two pins that happen to be called 8.
 */

import type { EdaPartParams, EdaPin } from "../circuit";

/** 1.27 mm. Every coordinate here is a whole number of these, and the tests check it. */
const P = 1.27;

/** A pin of the amplifier body: `at` is where it meets the body, `rot` points AWAY from it. */
function pin(
  id: string,
  number: string,
  name: string,
  unit: number,
  at: { x: number; y: number },
  rot: number,
  type: string,
): EdaPin {
  return { id, number, name, sym: { unit, style: 0, at, rot, length: 2 * P, type } };
}

/** The two inputs and the output of one amplifier, at the coordinates EVERY unit is drawn at. */
const IN_P = { x: -4 * P, y: 2 * P };
const IN_N = { x: -4 * P, y: -2 * P };
const OUT = { x: 4 * P, y: 0 };

/**
 * An LM358 as a part: eight pins, two placeable units, rails common to both.
 *
 * The output pins are named `~` on purpose. That is KiCad's marker for "this pin has no name", it is
 * what real amplifier symbols carry, and it is why `part-pins.ts` reads the electrical TYPE for an
 * opamp's output — a fixture that helpfully named them `OUT` would test a path no real symbol takes.
 */
export function lm358(ref = "U1"): EdaPartParams {
  return {
    ref,
    value: "LM358",
    symbol: "Amplifier_Operational:LM358",
    units: 2,
    pins: [
      pin("1", "1", "~", 1, OUT, 0, "output"),
      pin("2", "2", "-", 1, IN_N, 180, "input"),
      pin("3", "3", "+", 1, IN_P, 180, "input"),
      pin("7", "7", "~", 2, OUT, 0, "output"),
      pin("6", "6", "-", 2, IN_N, 180, "input"),
      pin("5", "5", "+", 2, IN_P, 180, "input"),
      // unit 0 — COMMON TO EVERY UNIT. These are the rails, and they are the reason the obvious
      // filter `pin.unit === placement.unit` is wrong in a way no LM358 fixture can reveal.
      pin("8", "8", "V+", 0, { x: 0, y: 4 * P }, 90, "power_in"),
      pin("4", "4", "V-", 0, { x: 0, y: -4 * P }, 270, "power_in"),
    ],
  };
}

/**
 * A PLAIN RESISTOR, whose two pins are unit 0.
 *
 * This fixture is the whole point of its own existence. `pin.unit === placement.unit` passed every
 * test a dual-opamp file started with — no LM358 pin is common — and failed ten elsewhere in the
 * suite, because KiCad puts a two-terminal part's pins in `R_0_1`. A multi-unit test file that does
 * not carry a single-unit part is borrowing coverage it has not named.
 */
export function resistor(ref = "R1", value = "10k"): EdaPartParams {
  return {
    ref,
    value,
    symbol: "Device:R",
    pins: [
      pin("1", "1", "~", 0, { x: 0, y: 2 * P }, 90, "passive"),
      pin("2", "2", "~", 0, { x: 0, y: -2 * P }, 270, "passive"),
    ],
  };
}

/** A power symbol: one power-input pin (as KiCad's power library has it), and its VALUE is the net name it forces. */
export function powerSymbol(ref: string, value: string): EdaPartParams {
  return {
    ref,
    value,
    symbol: `power:${value}`,
    powerSymbol: true,
    pins: [pin("1", "1", value, 0, { x: 0, y: 0 }, 270, "power_in")],
  };
}

/** A 2N3904 whose pin NAMES identify its terminals, and one whose names do not. */
export function transistor(ref: string, names: readonly [string, string, string], value = "2N3904"): EdaPartParams {
  return {
    ref,
    value,
    symbol: "Transistor_BJT:Q_NPN_BCE",
    pins: [
      pin("1", "1", names[0], 0, { x: -2 * P, y: 0 }, 180, "input"),
      pin("2", "2", names[1], 0, { x: 2 * P, y: 2 * P }, 90, "passive"),
      pin("3", "3", names[2], 0, { x: 2 * P, y: -2 * P }, 270, "passive"),
    ],
  };
}

/**
 * THE SAME LM358, FROM A LIBRARY THAT FLATTENED ITS UNITS — the defect, as a DOCUMENT.
 *
 * Every pin is unit 0, i.e. "common to every unit", so one placement draws all eight. That is not a
 * hand-hacked graph: it is what a real symbol looks like when its sub-symbols were merged into the
 * common body (`LM358_0_1` holding everything), and it is the shape the 2026-09-02 finding describes
 * — "a quad NAND drew all four gate bodies superimposed at every placement", which reads as a
 * z-order glitch and is a netlist bug.
 *
 * Because every unit is drawn at IDENTICAL local coordinates, this part draws 1OUT and 2OUT on one
 * point. `terminalsAt` therefore returns two hits there, and `snapAt` must REFUSE rather than pick
 * one — picking one would be a coincidence deciding electricity, through the one door in this
 * package that legitimately has coordinates in it.
 */
export function lm358Flattened(ref = "U1"): EdaPartParams {
  const p = lm358(ref);
  return { ...p, units: 1, pins: p.pins.map((pin) => ({ ...pin, sym: { ...pin.sym!, unit: 0 } })) };
}

/**
 * AN LM358 WHOSE SOCKET IDS ARE NOT ITS PIN NUMBERS — which is the ordinary case, not a corner one.
 *
 * `kicad-import.ts` mints socket ids with `uniqueSlugId(number, …)` and its comment says why: the
 * same pin number legitimately appears twice on a multi-unit symbol, so "both need distinct
 * sockets". A binding names the SOCKET (`TerminalRef.terminal`), and a fixture whose ids happen to
 * equal its numbers cannot tell the two apart — which is exactly how the hit test came to return a
 * pin NUMBER that `resolveSnap` then refused with `snap-terminal-unknown`.
 */
export function lm358Sockets(ref = "U1"): EdaPartParams {
  const p = lm358(ref);
  return { ...p, pins: p.pins.map((pin) => ({ ...pin, id: `s_${pin.number}` })) };
}
