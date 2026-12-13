/**
 * A FIRMWARE'S PINS, FROM THE SCHEMATIC (docs/eda-authoring.md § a firmware's pins from the schematic). The part that
 * carries a microcontroller's pins (the chip, or a module or a board seated on this one) has a net on each pin it
 * uses; that is the firmware's pin table. `pinMap` reads it from the circuit, `pinHeaderC` and `pinModuleRust` write
 * it as a C/C++ header and a Rust module that a firmware build makes and includes, never edits.
 *
 * A pin's name says its GPIO and its functions: `IO13`, `GPIO13`, `D13` (an Arduino pin number, as PJRC prints) or
 * `P13` is GPIO 13, and further names after a `/` are the pin's other functions as the part's library states them
 * (`IO13/HSPID/HS2_DATA3/ADC2_CH4/TOUCH4`, the form KiCad's MCU symbols name pins in). A pin named by its function
 * first says its GPIO in a later name (`U0RXD/GPIO44`). An Espressif chip's UART0 pins named with no number (`RXD0`,
 * `TXD0`, `U0RXD`, `U0TXD`) have the GPIO of the chip its value or symbol names (`UART0`). A Nordic nRF chip's port
 * pins (`P0.13`, `P1.02/AIN0`) are GPIO 32 × port + pin, the number its SDK's `NRF_GPIO_PIN_MAP` gives (`PORT_PIN`).
 * A pin with no GPIO number (a supply, `GND/R`, a UART0 pin of a chip with no table, a port pin of a chip whose
 * firmware names a pin by port and bit, as an STM32's `PA9`) is listed with its net and has no constant. A pin left open (marked `noConnect`, or on
 * nothing but the one-pin net a tool names for it, `Net-(U1-Pad21)`) is on no net: it gets no constant and no warning.
 *
 * Pure.
 */
import type { OpGraph } from "@commandagi/document/graph";
import { boardParams, documentNetlist, readParts, splitUnconnected } from "./circuit";
import { projectBoard } from "../lib/model/board-view";

export interface PinAssignment {
  /** The pad number. */
  number: string;
  /** The pin's name (its first name), or its number when it has none. */
  name: string;
  /** The net on it, or null when nothing is (a pin left open). */
  net: string | null;
  /** Left open on purpose: the part marks it `noConnect`. */
  noConnect?: true;
  /** Its pad's centre on the board (mm, the board's frame), when the part is placed. */
  at?: [number, number];
  gpio: number | null;
  /** Its other functions, from its name (`HSPID`, `ADC2_CH4`). */
  functions: string[];
  /** Its electrical type, when the symbol gives one. */
  type?: string;
}
export interface PinMap {
  ref: string;
  value?: string;
  pins: PinAssignment[];
}

const GPIO = /^(?:GPIO|IO|D|P)(\d+)$/i;
const round = (v: number) => Math.round(v * 1e4) / 1e4;

/**
 * The UART0 pins Espressif's modules name with no number (`RXD0`, `TXD0`, `U0RXD`, `U0TXD`), by the chip the part's
 * value or symbol names, from each chip's datasheet (pin definitions): their GPIO (microfab EDA-12). The most specific
 * name is first: `ESP32-S3` before `ESP32`.
 */
const UART0: readonly { chip: RegExp; rx: number; tx: number }[] = [
  { chip: /ESP32[-_]?S3/i, rx: 44, tx: 43 },
  { chip: /ESP32[-_]?S2/i, rx: 44, tx: 43 },
  { chip: /ESP32[-_]?C3/i, rx: 20, tx: 21 },
  { chip: /ESP32[-_]?C6/i, rx: 17, tx: 16 },
  { chip: /ESP32(?![-_]?[A-Z]\d)/i, rx: 3, tx: 1 },
];
const UART0_PIN = /^(?:U0)?(RX|TX)D0?$|^U0(RX|TX)D$/i;
function uart0Gpio(name: string, part: { value?: string; symbol?: string }): number | null {
  const m = UART0_PIN.exec(name);
  if (!m || !/0/.test(name)) return null;
  const chip = UART0.find((c) => c.chip.test(part.value ?? "") || c.chip.test(part.symbol ?? ""));
  if (!chip) return null;
  return (m[1] ?? m[2])!.toUpperCase() === "RX" ? chip.rx : chip.tx;
}

/**
 * The chips whose port pins (`P<port>.<pin>`) a firmware names by one number, and that number: Nordic's nRF51, nRF52
 * and nRF53 (`NRF_GPIO_PIN_MAP(port, pin)` = 32 × port + pin, nrfx `nrf_gpio.h`). Other chips that name pins
 * `P1.2` (an MSP430, an 8051) are read by port and bit, so they get no number here.
 */
const PORT_PIN: readonly { chip: RegExp; gpio: (port: number, pin: number) => number }[] = [
  { chip: /NRF5[123]/i, gpio: (port, pin) => 32 * port + pin },
];
const PORT_NAME = /^P(\d)\.(\d{1,2})$/i;
function portGpio(names: string[], part: { value?: string; symbol?: string }): { gpio: number; name: string } | null {
  const chip = PORT_PIN.find((c) => c.chip.test(part.value ?? "") || c.chip.test(part.symbol ?? ""));
  if (!chip) return null;
  for (const name of names) {
    const m = PORT_NAME.exec(name);
    if (m && Number(m[2]) < 32) return { gpio: chip.gpio(Number(m[1]), Number(m[2])), name };
  }
  return null;
}

/** The pins of part `ref` with their nets, in pad order. Throws when the circuit has no such part. */
export function pinMap(graph: OpGraph, ref: string): PinMap {
  const part = readParts(graph).find((p) => p.params.ref === ref);
  if (!part) throw new Error(`the circuit has no part ${ref} (its parts: ${readParts(graph).map((p) => p.params.ref).join(", ")})`);
  const netOf = new Map<string, string>();
  for (const net of splitUnconnected(documentNetlist(graph).nets).nets) for (const node of net.nodes) if (node.ref === ref) netOf.set(node.pin, net.name);
  const open = new Set(part.params.noConnect ?? []);
  const pads = new Map<string, [number, number]>();
  if (boardParams(graph) && part.params.placement)
    for (const pad of projectBoard(graph).footprints().find((f) => f.ref === ref)?.pads ?? []) if (!pads.has(pad.number)) pads.set(pad.number, [round(pad.at.x), round(pad.at.y)]);
  const pins = part.params.pins.filter((pin) => pin.padOf === undefined && pin.number !== "").map((pin): PinAssignment => {
    const full = pin.name && pin.name !== "~" ? pin.name : pin.number;
    const names = full.split("/").map((s) => s.trim()).filter(Boolean);
    const [first, ...functions] = names;
    const m = GPIO.exec(first ?? "");
    // A pin named by its function first says its GPIO later (`U0RXD/GPIO44`), or is a UART0 pin of a known chip.
    const later = m ? null : names.slice(1).map((n) => GPIO.exec(n)).find(Boolean);
    const port = m || later ? null : portGpio(names, part.params);
    const uart = m || later || port ? null : uart0Gpio(first ?? "", part.params);
    const gpio = m ? Number(m[1]) : later ? Number(later[1]) : port ? port.gpio : uart;
    const at = pads.get(pin.number);
    // Only a GPIO's name lists functions after a `/`; another name with a `/` is one name (`GND/R`).
    return {
      number: pin.number,
      name: m || later || port ? first! : full,
      net: open.has(pin.number) ? null : (netOf.get(pin.number) ?? null),
      gpio,
      functions: m ? functions : later ? names.filter((n) => n !== first && !GPIO.test(n)) : port ? names.filter((n) => n !== port.name) : [],
      ...(pin.sym?.type ? { type: pin.sym.type } : {}),
      ...(open.has(pin.number) ? { noConnect: true as const } : {}),
      ...(at ? { at } : {}),
    };
  });
  return { ref, ...(part.params.value ? { value: part.params.value } : {}), pins };
}

/** A net's name as a C and Rust identifier: `+3V3` → `P3V3`, `GND/R` → `GND_R`. */
export function pinSymbol(net: string): string {
  const s = net.replace(/^\+/, "P").replace(/^-/, "N").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase();
  return /^[0-9]/.test(s) ? `_${s}` : s;
}

/** Each GPIO pin with a net, by the constant's name: one per net, or `<NET>_<PIN>` for a net on two GPIOs. */
export function pinConstants(map: PinMap): { symbol: string; net: string; pin: PinAssignment }[] {
  const used = map.pins.filter((p) => p.net && p.gpio !== null);
  const count = new Map<string, number>();
  for (const p of used) count.set(p.net!, (count.get(p.net!) ?? 0) + 1);
  return used.map((p) => ({ symbol: count.get(p.net!)! > 1 ? `${pinSymbol(p.net!)}_${pinSymbol(p.name)}` : pinSymbol(p.net!), net: p.net!, pin: p }));
}

const describe = (p: PinAssignment) => `${p.name} (pad ${p.number})${p.functions.length ? `: ${p.functions.join(", ")}` : ""}`;

/**
 * The C/C++ header: `CAGI_PIN_<NET>` per GPIO, and `CAGI_PIN_IS(value, NET)`, which stops the build when a pin of the
 * firmware's own table is not the schematic's (or the schematic has no such net). `source` says where it is from.
 */
export function pinHeaderC(map: PinMap, source: string): string {
  const lines = [
    `// The pins of ${map.ref}${map.value ? ` (${map.value})` : ""}, from ${source}.`,
    "// Made by `commandagi pins` at each build; do not edit it: change the schematic.",
    "#pragma once",
    "",
    `#define CAGI_PINS_PART "${map.ref}"`,
  ];
  for (const c of pinConstants(map)) lines.push(`#define CAGI_PIN_${c.symbol} ${c.pin.gpio}  // ${c.net}: ${describe(c.pin)}`);
  const other = map.pins.filter((p) => p.net && p.gpio === null);
  if (other.length) lines.push("", "// Pins with a net and no GPIO:", ...other.map((p) => `//   ${describe(p)}: ${p.net}`));
  const open = map.pins.filter((p) => !p.net);
  if (open.length) lines.push(`// Pins on no net: ${open.map((p) => p.name).join(", ")}`);
  lines.push(
    "",
    "// A firmware's own pin table, checked: CAGI_PIN_IS(MY_PIN, NET) stops the build when MY_PIN is not the schematic's",
    "// GPIO of NET, and when the schematic has no NET on this part.",
    "#ifdef __cplusplus",
    '#define CAGI_PIN_IS(value, net) static_assert((value) == CAGI_PIN_##net, #value " is not the schematic\'s " #net " pin (" CAGI_PINS_PART ")")',
    "#else",
    '#define CAGI_PIN_IS(value, net) _Static_assert((value) == CAGI_PIN_##net, #value " is not the schematic\'s " #net " pin (" CAGI_PINS_PART ")")',
    "#endif",
    "",
  );
  return lines.join("\n");
}

/** The Rust module: a `u8` constant per GPIO, and `PINS`, every one by its net. */
export function pinModuleRust(map: PinMap, source: string): string {
  const constants = pinConstants(map);
  const lines = [
    `//! The pins of ${map.ref}${map.value ? ` (${map.value})` : ""}, from ${source}.`,
    "//! Made by `commandagi pins` at each build; do not edit it: change the schematic.",
    "",
    `pub const PART: &str = "${map.ref}";`,
  ];
  for (const c of constants) lines.push(`/// ${c.net}: ${describe(c.pin)}`, `pub const ${c.symbol}: u8 = ${c.pin.gpio};`);
  lines.push("", "/// Every GPIO with a net: (net, GPIO).", "pub const PINS: &[(&str, u8)] = &[", ...constants.map((c) => `    (${JSON.stringify(c.net)}, ${c.pin.gpio}),`), "];", "");
  return lines.join("\n");
}
