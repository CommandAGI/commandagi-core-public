/**
 * **Rail monitor** — `Demos/Rail monitor.sch.tsx`, the public EDA demo, as an authored circuit document.
 *
 * ── WHY THIS EXISTS ─────────────────────────────────────────────────────────────────────────────────
 *
 * Measured 2026-09-03: the whole repository held ONE circuit — `user-mock-linus/hardware/Sensor
 * board`, in a MOCK user's folder, with two copper layers, 20 net nodes and **zero conductors** —
 * and `Demos/` held no electrical document at all. Nineteen work packages had
 * built a substrate that nothing seeded exercised. This is the board that exercises it, and it lives in
 * the product's shop window rather than in a fixture population.
 *
 * It is chosen so each of the four viewer surfaces has something TRUE to show:
 *
 *   (a) SCHEMATIC — an authored native sheet (`model/schematic/`), with a MULTI-UNIT part on it (the
 *       LM358's two amplifiers are two placements of one part, and its rails are unit 0, on both).
 *       Flatten the units onto one placement and `documentNetlist` shorts, which is the whole point.
 *   (b) MULTI-LAYER PCB — FOUR copper layers on JLCPCB's published JLC04161H-7628 cross-section, so
 *       W4's generated planes, tag groups, ordering and colours all have something to order.
 *   (c) ROUTING CROSSHAIRS — **SENSE is deliberately left UNROUTED.** A fully routed board shows
 *       nothing for surface (c), and a demo that shows nothing has not demonstrated it. Every other
 *       net carries real copper as `eda.conductor` nodes with DECLARED terminals, so the ratsnest's
 *       difference is a real difference and not "this document declares no bindings".
 *   (d) SIMULATION OVERLAY — U2 is a linear regulator dropping 5 V to 3.3 V, so it dissipates, and the
 *       thermal overlay has a hot spot to put over the body the electrical solve used.
 *
 * ── WHAT IS REAL HERE AND WHAT IS INVENTED ──────────────────────────────────────────────────────────
 *
 * A demo is a CLAIM, and a false one is worse than none. So:
 *
 *   • **The design is invented** and it is deliberately small: a 5 V harness, a 3.3 V LDO, and one
 *     LM358 doing a ×2 gain stage plus a unity buffer. It is not a published reference board and does
 *     not pretend to be. Every part in it, however, is a real part and **every pinout below is the
 *     datasheet's**, exactly as `scripts/drive/accounts/mock/sensorBoard.ts` holds itself to — an
 *     accelerometer whose fourteen pins are right beats an IMU whose fourteen pins are guessed.
 *   • **The cross-section is JLCPCB's published JLC04161H-7628** four-layer 1.6 mm process. The plies
 *     sum to exactly 1.600 mm, which is the check that they are the real table rather than plausible
 *     numbers: 0.0069 + 0.035 + 0.2104 + 0.0152 + 1.065 + 0.0152 + 0.2104 + 0.035 + 0.0069.
 *   • **Dk/Df are the generic FR-4 figures** (4.4 / 0.02 at 1 GHz, ±0.2 across weave and lot), NOT a
 *     per-lot measurement, and they say so in the material name. An extraction that uses them reports
 *     its own validity window; see `lib/engine/parasitics.ts`.
 *   • **The land patterns are nominal IPC-7351B density-B**, the same convention `sensorBoard.ts`
 *     states. They are geometry a fabricator would recognise, not a footprint library entry copied.
 *   • **The routing is hand-authored and is checked, not asserted.** `demoBoard.test.ts` intersects
 *     every pair of track segments on the same layer belonging to different nets and fails on a
 *     crossing — so "this board is not shorted by its own picture" is measured rather than claimed.
 *     A POUR is excluded from that check on purpose: a pour is a BOUNDARY, and the fill result is
 *     deliberately not modelled (`EdaConductor`'s pour arm says so), so a via passing through a plane
 *     is what an antipad is for and is not a short in this representation.
 *
 * ── WHY IT IS A PACKAGE MODULE AND NOT A SCRIPT ─────────────────────────────────────────────────────
 *
 * Same reason `@commandagi/app-3d-design/demoProject`'s fan rotor is: the demo tree is EMITTED by the
 * product's own builders (`deployments/platform/cloudflare/web-app-worker/scripts/author-demo-documents.ts`, guarded by
 * `make check-authors`), and a builder lives beside the engine that reads what it makes. A
 * hand-edited circuit is one `make author AUTHOR=demo-documents` away from silently losing the
 * edit — which this repository has already paid for once (`21a9c0a58`).
 *
 * PURE: builds an `OpGraph` and returns it. No DOM, no IO, no clock, no randomness — the same call
 * produces byte-identical bytes, which is what lets `--check` compare.
 */

import type { OpGraph } from "@commandagi/document/graph";
import {
  buildCircuit,
  type EdaConductor,
  type EdaPad,
  type EdaPin,
  type EdaSymPin,
  type PartSpec,
} from "./model/circuit";
import type { LayerStack } from "./model/layer-stack";
import { connectPins, nameNet, placeSymbolUnit } from "./model/schematic/commands";
import { node as sform, sym } from "./lib/core/sexpr";

import { literals } from "@commandagi/document/graph";
// ── The board ────────────────────────────────────────────────────────────────────────────────────────

/** Outline, in mm. */
export const BOARD = { w: 40, h: 30 } as const;

/** KiCad's canonical layer ordinals. In1/In2 are 1 and 2; the technical layers run from 32 up. */
const LAYERS = [
  { ordinal: 0, name: "F.Cu", type: "signal" },
  { ordinal: 1, name: "In1.Cu", type: "power" },
  { ordinal: 2, name: "In2.Cu", type: "power" },
  { ordinal: 31, name: "B.Cu", type: "signal" },
  { ordinal: 34, name: "B.Paste", type: "user" },
  { ordinal: 35, name: "F.Paste", type: "user" },
  { ordinal: 36, name: "B.SilkS", type: "user" },
  { ordinal: 37, name: "F.SilkS", type: "user" },
  { ordinal: 38, name: "B.Mask", type: "user" },
  { ordinal: 39, name: "F.Mask", type: "user" },
  { ordinal: 44, name: "Edge.Cuts", type: "user" },
  { ordinal: 46, name: "B.CrtYd", type: "user" },
  { ordinal: 47, name: "F.CrtYd", type: "user" },
];

/**
 * THE CROSS-SECTION — JLCPCB's published **JLC04161H-7628** four-layer 1.6 mm process.
 *
 * A four-layer stack is the thing surface (b) exists to render, and it is the one part of this
 * document that must not be invented: `layerElevations` REFUSES a ply with no thickness rather than
 * assuming one, and every elevation on the board — every datum plane, every pad's Z, the via barrels'
 * spans — is arithmetic over these numbers.
 *
 * The plies sum to exactly the finished 1.600 mm the board states, which is the check that this is a
 * real process table and not a plausible one:
 *
 *     0.0069 + 0.035 + 0.2104 + 0.0152 + 1.065 + 0.0152 + 0.2104 + 0.035 + 0.0069 = 1.6000
 *
 * Outer copper is 1 oz (0.035 mm), inner is 0.5 oz (0.0152 mm), which is what "1 oz outer / 0.5 oz
 * inner" means in the quote. `demoBoard.test.ts` asserts the sum against the stated thickness rather
 * than restating it here.
 */
/**
 * Annealed copper at 300 K — CRC Handbook. The same pair `COPPER_CONDUCTIVITY_S_PER_M` states.
 *
 * `relativePermeability` is copper's own, and it is here because a thin-conductor sheet boundary
 * condition cannot be admitted without it: its window is a SKIN DEPTH, `δ = sqrt(1/(π f µ_r µ₀ σ))`,
 * and an absent µ_r is a MISSING fact rather than an assumed 1 — `checkPrecondition` refuses a
 * specialised method admitted on a fact nobody supplied. Copper is diamagnetic: the CRC Handbook's
 * volume susceptibility is χ = −9.63e−6, so µ_r = 1 + χ = 0.99999037. It is stated to six figures
 * rather than rounded to 1 so the number in the file is the measurement and not a convention.
 */
const COPPER = {
  name: "electrodeposited copper",
  conductivity: 5.8e7,
  thermalConductivity: 401,
  relativePermeability: 0.99999037,
  density: 8960,
} as const;

/**
 * FR-4, as a laminate datasheet quotes it. Dk/Df are the GENERIC figures at 1 GHz (+/-0.2 across weave
 * and lot), not a per-lot measurement — the layer names say so. 0.3 W/(m.K) is the THROUGH-PLANE
 * thermal conductivity, which is the one a board-level thermal solve integrates; in-plane is ~0.8 and
 * the difference is a factor of nearly three, so the axis is stated rather than implied.
 */
const FR4 = { df: 0.02, dkAtHz: 1e9, thermalConductivity: 0.3, density: 1850 } as const;

export const STACKUP: LayerStack = {
  id: "rail-monitor-stack",
  domain: "pcb",
  units: "mm",
  process: { name: "JLCPCB JLC04161H-7628, 1.6 mm 4-layer" },
  layers: [
    { name: "F.SilkS", role: "silkscreen" },
    { name: "F.Paste", role: "paste" },
    { name: "F.Mask", role: "mask", thickness: 0.0069 },
    // Copper's own numbers, so a thermal or IR-drop stage has something to integrate rather than a
    // silence: 5.8e7 S/m and 401 W/(m·K) are annealed copper at 300 K (CRC Handbook), and they are the
    // same pair `COPPER_CONDUCTIVITY_S_PER_M` already states one package over.
    { name: "F.Cu", role: "conductor", thickness: 0.035, copperWeightOz: 1, material: COPPER },
    {
      name: "prepreg 1",
      role: "dielectric",
      thickness: 0.2104,
      ply: "prepreg",
      // Dk/Df are the GENERIC FR-4 figures at 1 GHz, not a per-lot measurement — said in the name,
      // because a number a reader believes is worse than one they can weigh.
      material: { ...FR4, name: "FR-4 7628 prepreg (generic Dk)", dk: 4.4 },
    },
    { name: "In1.Cu", role: "conductor", thickness: 0.0152, copperWeightOz: 0.5, material: COPPER },
    {
      name: "core",
      role: "dielectric",
      thickness: 1.065,
      ply: "core",
      material: { ...FR4, name: "FR-4 core (generic Dk)", dk: 4.6 },
    },
    { name: "In2.Cu", role: "conductor", thickness: 0.0152, copperWeightOz: 0.5, material: COPPER },
    {
      name: "prepreg 2",
      role: "dielectric",
      thickness: 0.2104,
      ply: "prepreg",
      material: { ...FR4, name: "FR-4 7628 prepreg (generic Dk)", dk: 4.4 },
    },
    { name: "B.Cu", role: "conductor", thickness: 0.035, copperWeightOz: 1, material: COPPER },
    { name: "B.Mask", role: "mask", thickness: 0.0069 },
    { name: "B.Paste", role: "paste" },
    { name: "B.SilkS", role: "silkscreen" },
  ],
};

/** The finished thickness the board states, and what {@link STACKUP}'s plies must sum to. */
export const BOARD_THICKNESS_MM = 1.6;

/** Native board-coordinate Edge.Cuts, independent of any exchange document. */
function edgeCuts(): import("./model/board-graphics").BoardGraphic[] {
  const corners: [number, number, number, number][] = [
    [0, 0, BOARD.w, 0],
    [BOARD.w, 0, BOARD.w, BOARD.h],
    [BOARD.w, BOARD.h, 0, BOARD.h],
    [0, BOARD.h, 0, 0],
  ];
  return corners.map(([x1, y1, x2, y2], i) => ({
    kind: "line",
    id: `3f2a0b00-0000-4000-8000-00000000ed${String(i).padStart(2, "0")}`,
    points: [
      { x: x1, y: y1 },
      { x: x2, y: y2 },
    ],
    widthMm: 0.1,
    layer: "Edge.Cuts",
    exchangeExtras: [sform("stroke", sform("type", sym("solid")))],
  }));
}

// ── Pads (nominal IPC-7351B density-B land patterns, footprint-local mm) ────────────────────────────

const SMD_LAYERS = ["F.Cu", "F.Paste", "F.Mask"];
const TH_LAYERS = ["*.Cu", "*.Mask"];

function smd(x: number, y: number, w: number, h: number): EdaPad {
  return { type: "smd", shape: "roundrect", at: { x, y }, size: { w, h }, layers: SMD_LAYERS, roundrectRatio: 0.25 };
}

function through(x: number, y: number, pad: number, drill: number, first = false): EdaPad {
  return {
    type: "thru_hole",
    shape: first ? "rect" : "circle",
    at: { x, y },
    size: { w: pad, h: pad },
    drill: { w: drill, h: drill, oval: false },
    layers: TH_LAYERS,
  };
}

const CHIP = {
  "0402": { dx: 0.51, w: 0.6, h: 0.65 },
  "0603": { dx: 0.7875, w: 0.9, h: 0.95 },
  "0805": { dx: 0.9125, w: 1.15, h: 1.4 },
} as const;

/** SOIC-8, 3.9 x 4.9 mm, 1.27 mm pitch. Pins 1-4 down the left, 5-8 up the right. */
function soic8Pad(index: number): EdaPad {
  const y = -1.905 + (index % 4) * 1.27;
  return index < 4 ? smd(-2.475, y, 1.95, 0.6) : smd(2.475, -y, 1.95, 0.6);
}

// ── Schematic symbol geometry (library-local mm, y-up, on the 1.27 mm pitch) ────────────────────────
//
// EVERY COORDINATE HERE IS A MULTIPLE OF 1.27 AND EVERY `length` IS TOO, which is what makes every pin
// TIP land on the sheet pitch for any of the four legal placement rotations. `sheetGridReport` reports
// an off-grid pin and `resolveSnap` REFUSES to bind one — connectivity here is structural, so binding
// would WORK, and that is exactly why it is refused: a design only this editor can read is worse than
// one that cannot be drawn until its library is fixed.

const G = 1.27;

function symPin(unit: number, x: number, y: number, rot: number, type: string, length = 2 * G): EdaSymPin {
  return { unit, style: 0, at: { x, y }, rot, length, type };
}

/** A pin: the socket the graph wires, the number printed on the part, its name, its pad, its symbol. */
function pin(number: number | string, name: string, pad: EdaPad, sym?: EdaSymPin): EdaPin {
  return { id: `p${number}`, number: String(number), name, pad, ...(sym ? { sym } : {}) };
}

/** A two-terminal chip passive, drawn vertically: pin 1 on top, pin 2 below. */
function chipPins(size: keyof typeof CHIP, aName: string, bName: string, type = "passive"): EdaPin[] {
  const g = CHIP[size];
  return [
    pin(1, aName, smd(-g.dx, 0, g.w, g.h), symPin(1, 0, 2 * G, 90, type)),
    pin(2, bName, smd(g.dx, 0, g.w, g.h), symPin(1, 0, -2 * G, 270, type)),
  ];
}

// ── The roster ───────────────────────────────────────────────────────────────────────────────────────

/** Fixed, well-formed uuids — the author script re-emits and byte-compares, so nothing may be minted. */
const UUID = (n: number): string => `3f2a0b10-0000-4000-8000-${String(n).padStart(12, "0")}`;

interface Placed {
  x: number;
  y: number;
  rot?: number;
}

let uuidSeq = 0;
function part(
  ref: string,
  value: string,
  footprint: string,
  symbol: string,
  pins: EdaPin[],
  at: Placed,
  attr: string[],
  units?: number,
): PartSpec {
  return {
    ref,
    value,
    footprint,
    symbol,
    uuid: UUID(++uuidSeq),
    pins,
    placement: { x: at.x, y: at.y, rot: at.rot ?? 0, side: "top" },
    attr,
    ...(units !== undefined ? { units } : {}),
  };
}

function chip(
  ref: string,
  value: string,
  kind: "R" | "C",
  size: keyof typeof CHIP,
  at: Placed,
): PartSpec {
  const metric = size === "0402" ? "0402_1005Metric" : size === "0603" ? "0603_1608Metric" : "0805_2012Metric";
  return part(
    ref,
    value,
    kind === "R" ? `Resistor_SMD:R_${metric}` : `Capacitor_SMD:C_${metric}`,
    kind === "R" ? "Device:R" : "Device:C",
    chipPins(size, "1", "2"),
    at,
    ["smd"],
  );
}

/**
 * THE PARTS.
 *
 * **U1 — LM358, SOIC-8.** THE multi-unit part, and the reason it is here. KiCad's own library splits it
 * into `LM358_1_1` (amplifier A), `LM358_2_1` (amplifier B) and `LM358_3_1` (the supply pair), and the
 * datasheet says the two amplifiers are independent: the ONLY pins common to both halves are 8 (V+) and
 * 4 (V−). So pins 1/2/3 are unit 1, pins 5/6/7 are unit 2, and pins 4/8 are **unit 0** — common to
 * every unit, one physical package pin seen from both placements. Anything that merges the other six is
 * describing a different part, and under a coincidence-derived netlist that merge happens by itself,
 * because every unit of a library symbol is drawn at identical local coordinates.
 *
 * **U2 — AP2112K-3.3, SOT-23-5.** The 3.3 V LDO, and the part that DISSIPATES: it drops 5 V to 3.3 V at
 * the load current, which is what surface (d)'s hot spot is of. EN is tied to VIN (always on); pin 4 is
 * NC on the datasheet and is drawn and left unconnected rather than quietly omitted.
 *
 * **J1 — 1x04 2.54 mm header**: +5 V, GND, SENSE, MON. The harness.
 *
 * **R1 / R2 — 10 k each.** The non-inverting gain pair on amplifier A: G = 1 + R1/R2 = 2.
 * **C1 10 µF / C2 1 µF** — the LDO's input and output capacitors. **C3 100 nF** — U1's decoupling, on
 * the rail it decouples, beside the pin it serves.
 */
function parts(): PartSpec[] {
  const LM358_UNIT_OF: Record<number, number> = { 1: 1, 2: 1, 3: 1, 4: 0, 5: 2, 6: 2, 7: 2, 8: 0 };
  const LM358_NAME: Record<number, string> = {
    1: "~",
    2: "-",
    3: "+",
    4: "V-",
    5: "+",
    6: "-",
    7: "~",
    8: "V+",
  };
  const LM358_TYPE: Record<number, string> = {
    1: "output",
    2: "input",
    3: "input",
    4: "power_in",
    5: "input",
    6: "input",
    7: "output",
    8: "power_in",
  };
  /** The amplifier triangle: `+` above `-` on the left, the output on the right, rails on the axis. */
  const lm358Sym = (number: number): EdaSymPin => {
    const unit = LM358_UNIT_OF[number]!;
    const type = LM358_TYPE[number]!;
    switch (number) {
      case 1:
      case 7:
        return symPin(unit, 4 * G, 0, 0, type);
      case 2:
      case 6:
        return symPin(unit, -4 * G, -2 * G, 180, type);
      case 3:
      case 5:
        return symPin(unit, -4 * G, 2 * G, 180, type);
      case 8:
        return symPin(0, 0, 4 * G, 90, type);
      default:
        return symPin(0, 0, -4 * G, 270, type);
    }
  };

  return [
    part(
      "U1",
      "LM358",
      "Package_SO:SOIC-8_3.9x4.9mm_P1.27mm",
      "Amplifier_Operational:LM358",
      [1, 2, 3, 4, 5, 6, 7, 8].map((n) => pin(n, LM358_NAME[n]!, soic8Pad(n - 1), lm358Sym(n))),
      { x: 28, y: 18 },
      ["smd"],
      2,
    ),
    part(
      "U2",
      "AP2112K-3.3",
      "Package_TO_SOT_SMD:SOT-23-5",
      "Regulator_Linear:AP2112K-3.3",
      [
        pin(1, "VIN", smd(-0.95, 1.1375, 0.6, 1.1), symPin(1, -4 * G, 2 * G, 180, "power_in")),
        pin(2, "GND", smd(0, 1.1375, 0.6, 1.1), symPin(1, 0, -4 * G, 270, "power_in")),
        pin(3, "EN", smd(0.95, 1.1375, 0.6, 1.1), symPin(1, -4 * G, 0, 180, "input")),
        pin(4, "NC", smd(0.95, -1.1375, 0.6, 1.1), symPin(1, 4 * G, -2 * G, 0, "unconnected")),
        pin(5, "VOUT", smd(-0.95, -1.1375, 0.6, 1.1), symPin(1, 4 * G, 2 * G, 0, "power_out")),
      ],
      { x: 14, y: 7 },
      ["smd"],
    ),
    part(
      "J1",
      "Harness +5V / SENSE / MON",
      "Connector_PinHeader_2.54mm:PinHeader_1x04_P2.54mm_Vertical",
      "Connector_Generic:Conn_01x04",
      [
        pin(1, "+5V", through(-3.81, 0, 1.7, 1.0, true), symPin(1, 4 * G, 3 * G, 0, "passive")),
        pin(2, "GND", through(-1.27, 0, 1.7, 1.0), symPin(1, 4 * G, 1 * G, 0, "passive")),
        pin(3, "SENSE", through(1.27, 0, 1.7, 1.0), symPin(1, 4 * G, -1 * G, 0, "passive")),
        pin(4, "MON", through(3.81, 0, 1.7, 1.0), symPin(1, 4 * G, -3 * G, 0, "passive")),
      ],
      { x: 6, y: 15 },
      ["through_hole"],
    ),
    chip("C1", "10uF", "C", "0805", { x: 14, y: 12 }),
    chip("C2", "1uF", "C", "0603", { x: 19, y: 7 }),
    chip("C3", "100nF", "C", "0402", { x: 24, y: 12 }),
    chip("R1", "10k", "R", "0603", { x: 20, y: 24 }),
    chip("R2", "10k", "R", "0603", { x: 24, y: 26 }),
  ];
}

// ── The copper ───────────────────────────────────────────────────────────────────────────────────────
//
// EVERY CONDUCTOR DECLARES WHICH TERMINALS IT TOUCHES. `EdaConductorTerminal` is the circuit spelling
// of the binding `bindTraceEndpoint` writes one level down, and it is what makes this board REALISE
// anything: `realisedNets` is a union-find over declared bindings, so copper that declares none joins
// nothing however much of it there is. Nothing here is derived from a coordinate.
//
// THE VIAS COME FIRST so their node ids are stable and referable: `buildCircuit` mints `cu_<index+1>`
// from the roster position, so via `i` is `cu_${i + 1}` and a run names it by that id.

/** The four copper layers a through via joins. */
const ALL_CU = ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"];

/** Node id of the conductor at roster index `i` — `buildCircuit`'s own rule, stated once. */
const cu = (index: number): string => `cu_${index + 1}`;

/** Stitching / signal vias, in roster order. `[x, y, what it is for]`. */
const VIAS: [number, number, string][] = [
  [4.73, 19, "GND at J1 pin 2"],
  [14.9125, 15, "GND at C1"],
  [16.5, 10, "GND at U2"],
  [19.7875, 4, "GND at C2"],
  [24.51, 9, "GND at C3"],
  [25.525, 22, "GND at U1 pin 4"],
  [27, 26, "GND at R2"],
  [27, 14.6, "+3V3 down to the In2.Cu plane"],
  [24, 16.095, "AMP_OUT down to B.Cu at U1 pin 1"],
  [32, 19.905, "AMP_OUT back up at U1 pin 5"],
  [17.5, 24, "AMP_OUT back up at R1 pin 1"],
];

/** Index into {@link VIAS}, by what it is called above. Keeps the routing readable. */
const V = {
  gndJ1: 0,
  gndC1: 1,
  gndU2: 2,
  gndC2: 3,
  gndC3: 4,
  gndU1: 5,
  gndR2: 6,
  p3v3: 7,
  ampU1a: 8,
  ampU1b: 9,
  ampR1: 10,
} as const;

type Pt = [number, number];
/** A declared terminal, in the shorthand the routing table below is written in. */
type Term = { at: number; ref: string; pin: number } | { at: number; via: number };

function run(layer: string, widthMm: number, points: Pt[], terminals: Term[]): EdaConductor {
  return {
    kind: "run",
    layer,
    widthMm,
    rule: "any",
    points: points.map(([x, y]) => ({ x, y })),
    terminals: terminals.map((t) =>
      "via" in t
        ? { point: t.at, via: cu(t.via) }
        : { point: t.at, ref: t.ref, pin: `p${t.pin}` },
    ),
  };
}

/** A power/ground plane, whose boundary corners ARE its stitching vias. */
function pour(layers: string[], points: Pt[], vias: number[]): EdaConductor {
  return {
    kind: "pour",
    layers,
    points: points.map(([x, y]) => ({ x, y })),
    terminals: vias.map((via, index) => ({ point: index, via: cu(via) })),
  };
}

// 0.4 mm, not 0.25 — see docs/records/decisions/2026-09-09-nineteen-open-calls-taken-at-once.md and the two
// findings it resolves. The board's copper is 35 µm (0.035 mm) finished, and the sheet-conductance
// method the thermal solve uses to mesh copper (`field.ts`'s `sheet-thin-vs-width` precondition) is
// published admissible only at t/w ≤ 0.1. At 0.25 mm that is 0.035/0.25 = 0.14 — outside the method's
// own window, at ANY grid resolution, because the physical trace itself is too thin relative to its
// width for the approximation, not because the mesh is too coarse. At 0.4 mm it is 0.035/0.4 = 0.0875,
// clear of the limit with margin. This is a MATERIALS answer, not a solver one: the kernel gained no
// new method, and none should — the fixture's own geometry moved to where the published method applies.
const SIG = 0.4;
const PWR = 0.4;

/**
 * THE ROUTING.
 *
 * `SENSE` — J1 pin 3 to U1 pin 3, the amplifier's own input — has **NO conductor at all**, on purpose:
 * it is the net surface (c) draws its crosshair for, and a board with nothing left to route shows
 * nothing for that surface. Everything else is routed and the ratsnest says so.
 *
 * Two layer changes earn their vias rather than decorating the board: `AMP_OUT` has to get from U1 pin
 * 1 (left of the package) to U1 pin 5 (right of it) and to R1, which cannot be done on F.Cu without
 * crossing FB — so it drops to B.Cu. And GND and +3V3 are PLANES on the two inner layers, reached by
 * stitching vias, which is what a four-layer board is for.
 */
function conductors(): EdaConductor[] {
  const vias: EdaConductor[] = VIAS.map(([x, y]) => ({
    kind: "via",
    points: [{ x, y }],
    drillMm: 0.3,
    padDiameterMm: 0.6,
    layers: ALL_CU,
  }));

  const routes: EdaConductor[] = [
    // +5V — the harness rail, the LDO's input, and EN tied to VIN.
    run("F.Cu", PWR, [[2.19, 15], [2.19, 10.5], [13.0875, 10.5], [13.0875, 12]], [
      { at: 0, ref: "J1", pin: 1 },
      { at: 3, ref: "C1", pin: 1 },
    ]),
    run("F.Cu", PWR, [[13.0875, 12], [13.05, 8.1375]], [
      { at: 0, ref: "C1", pin: 1 },
      { at: 1, ref: "U2", pin: 1 },
    ]),
    // Around the GND pin rather than through it: VIN and EN are the outer two of one row.
    run("F.Cu", SIG, [[13.05, 8.1375], [13.05, 7.0], [14.95, 7.0], [14.95, 8.1375]], [
      { at: 0, ref: "U2", pin: 1 },
      { at: 3, ref: "U2", pin: 3 },
    ]),

    // +3V3 — the LDO's output, its capacitor, U1's decoupling, U1's rail, and the In2.Cu plane.
    run("F.Cu", PWR, [[13.05, 5.8625], [13.05, 3.5], [18.2125, 3.5], [18.2125, 7]], [
      { at: 0, ref: "U2", pin: 5 },
      { at: 3, ref: "C2", pin: 1 },
    ]),
    run("F.Cu", PWR, [[18.2125, 7], [23.49, 12]], [
      { at: 0, ref: "C2", pin: 1 },
      { at: 1, ref: "C3", pin: 1 },
    ]),
    // Away from C3's own ground pad FIRST, then across: a diagonal straight out of C3 pin 1 passes
    // 0.07 mm from C3 pin 2, which is GND. Measured by `demoBoard.test.ts`'s clearance check.
    run("F.Cu", PWR, [[23.49, 12], [23.49, 14.6], [27, 14.6]], [
      { at: 0, ref: "C3", pin: 1 },
      { at: 2, via: V.p3v3 },
    ]),
    run("F.Cu", PWR, [[27, 14.6], [30.475, 16.095]], [
      { at: 0, via: V.p3v3 },
      { at: 1, ref: "U1", pin: 8 },
    ]),

    // GND — one stub per pad, down to the In1.Cu plane.
    run("F.Cu", PWR, [[4.73, 15], [4.73, 19]], [
      { at: 0, ref: "J1", pin: 2 },
      { at: 1, via: V.gndJ1 },
    ]),
    run("F.Cu", PWR, [[14.9125, 12], [14.9125, 15]], [
      { at: 0, ref: "C1", pin: 2 },
      { at: 1, via: V.gndC1 },
    ]),
    run("F.Cu", PWR, [[14, 8.1375], [14, 10], [16.5, 10]], [
      { at: 0, ref: "U2", pin: 2 },
      { at: 2, via: V.gndU2 },
    ]),
    run("F.Cu", PWR, [[19.7875, 7], [19.7875, 4]], [
      { at: 0, ref: "C2", pin: 2 },
      { at: 1, via: V.gndC2 },
    ]),
    run("F.Cu", PWR, [[24.51, 12], [24.51, 9]], [
      { at: 0, ref: "C3", pin: 2 },
      { at: 1, via: V.gndC3 },
    ]),
    run("F.Cu", PWR, [[25.525, 19.905], [25.525, 22]], [
      { at: 0, ref: "U1", pin: 4 },
      { at: 1, via: V.gndU1 },
    ]),
    run("F.Cu", PWR, [[24.7875, 26], [27, 26]], [
      { at: 0, ref: "R2", pin: 2 },
      { at: 1, via: V.gndR2 },
    ]),

    // FB — the gain pair's tap into the inverting input.
    run("F.Cu", SIG, [[25.525, 17.365], [22.2, 17.365], [22.2, 24], [20.7875, 24]], [
      { at: 0, ref: "U1", pin: 2 },
      { at: 3, ref: "R1", pin: 2 },
    ]),
    run("F.Cu", SIG, [[20.7875, 24], [23.2125, 26]], [
      { at: 0, ref: "R1", pin: 2 },
      { at: 1, ref: "R2", pin: 1 },
    ]),

    // AMP_OUT — amplifier A's output, to the gain pair and to amplifier B's input, on B.Cu.
    run("F.Cu", SIG, [[25.525, 16.095], [24, 16.095]], [
      { at: 0, ref: "U1", pin: 1 },
      { at: 1, via: V.ampU1a },
    ]),
    run("F.Cu", SIG, [[30.475, 19.905], [32, 19.905]], [
      { at: 0, ref: "U1", pin: 5 },
      { at: 1, via: V.ampU1b },
    ]),
    run("F.Cu", SIG, [[19.2125, 24], [17.5, 24]], [
      { at: 0, ref: "R1", pin: 1 },
      { at: 1, via: V.ampR1 },
    ]),
    run("B.Cu", SIG, [[24, 16.095], [32, 19.905]], [
      { at: 0, via: V.ampU1a },
      { at: 1, via: V.ampU1b },
    ]),
    run("B.Cu", SIG, [[24, 16.095], [17.5, 24]], [
      { at: 0, via: V.ampU1a },
      { at: 1, via: V.ampR1 },
    ]),

    // MON — amplifier B wired as a unity buffer, out to the harness.
    run("F.Cu", SIG, [[30.475, 17.365], [30.475, 18.635]], [
      { at: 0, ref: "U1", pin: 7 },
      { at: 1, ref: "U1", pin: 6 },
    ]),
    run("F.Cu", SIG, [[30.475, 17.365], [33.5, 17.365], [33.5, 28], [9.81, 28], [9.81, 15]], [
      { at: 0, ref: "U1", pin: 7 },
      { at: 4, ref: "J1", pin: 4 },
    ]),

    // THE TWO PLANES. A pour's boundary corners are its stitching vias, which is what binds it: a pour
    // that cannot be in a net is not a conductor (see `EdaConductor`'s pour arm), and the fill result
    // is deliberately not modelled — so a via of another net passing through a plane is what an
    // antipad is for, and it is not a short in this representation.
    pour(
      ["In1.Cu"],
      [
        [24.51, 9],
        [19.7875, 4],
        [16.5, 10],
        [14.9125, 15],
        [4.73, 19],
        [27, 26],
        [25.525, 22],
      ],
      [V.gndC3, V.gndC2, V.gndU2, V.gndC1, V.gndJ1, V.gndR2, V.gndU1],
    ),
    pour(["In2.Cu"], [[27, 14.6], [36, 14.6], [36, 22.5], [27, 22.5]], [V.p3v3]),
  ];

  return [...vias, ...routes];
}

// ── The sheet ────────────────────────────────────────────────────────────────────────────────────────

/** Where each symbol sits on the sheet, mm, y-down. Every value is a multiple of the 1.27 mm pitch. */
const SHEET: Record<string, { x: number; y: number; unit?: number }> = {
  J1: { x: 25.4, y: 63.5 },
  U2: { x: 63.5, y: 38.1 },
  C1: { x: 44.45, y: 50.8 },
  C2: { x: 88.9, y: 50.8 },
  C3: { x: 114.3, y: 50.8 },
  U1a: { x: 139.7, y: 63.5, unit: 1 },
  U1b: { x: 177.8, y: 63.5, unit: 2 },
  R1: { x: 139.7, y: 101.6 },
  R2: { x: 165.1, y: 101.6 },
};

/** A wire, as `(holder, pin) ↔ (holder, pin)` in the sheet's own placement names. */
const WIRES: [string, number, string, number][] = [
  // SENSE — the only net with no copper, and the one surface (c) draws.
  ["J1", 3, "U1a", 3],
  // FB — the feedback tap.
  ["U1a", 2, "R1", 2],
  ["R1", 2, "R2", 1],
  // AMP_OUT — amplifier A out, to the gain pair and across to amplifier B.
  ["U1a", 1, "R1", 1],
  ["U1a", 1, "U1b", 5],
  // MON — amplifier B as a unity buffer, out to the harness.
  ["U1b", 7, "U1b", 6],
  ["U1b", 7, "J1", 4],
];

/**
 * The net LABELS.
 *
 * The rails are authored as labels rather than as wires, which is what a schematic actually does: the
 * same text twice is the author DECLARING "these are one net", and it is structural (string identity),
 * exactly as `sheetNets`'s name merge treats it. The signal nets get one label each so they carry the
 * name the board's copper is filed under rather than a derived `Net-(U1-Pad1)`.
 *
 * `U1a` carries the GND and +3V3 labels because pins 4 and 8 are **unit 0** — one physical package pin
 * offered by both placements — so naming it once names it for both. That collapse is the multi-unit
 * property stated as a consequence rather than as a special case.
 */
const LABELS: [string, number, string][] = [
  ["J1", 1, "+5V"],
  ["U2", 1, "+5V"],
  ["U2", 3, "+5V"],
  ["C1", 1, "+5V"],

  ["J1", 2, "GND"],
  ["U2", 2, "GND"],
  ["C1", 2, "GND"],
  ["C2", 2, "GND"],
  ["C3", 2, "GND"],
  ["R2", 2, "GND"],
  ["U1a", 4, "GND"],

  ["U2", 5, "+3V3"],
  ["C2", 1, "+3V3"],
  ["C3", 1, "+3V3"],
  ["U1a", 8, "+3V3"],

  ["U1a", 3, "SENSE"],
  ["U1a", 2, "FB"],
  ["U1a", 1, "AMP_OUT"],
  ["U1b", 7, "MON"],
  ["U2", 4, "NC"],
];

/** The nets this board DECLARES it has, and what is on each. The assertion target, stated once. */
export const DECLARED_NETS: Record<string, string[]> = {
  "+5V": ["C1.1", "J1.1", "U2.1", "U2.3"],
  "+3V3": ["C2.1", "C3.1", "U1.8", "U2.5"],
  GND: ["C1.2", "C2.2", "C3.2", "J1.2", "R2.2", "U1.4", "U2.2"],
  SENSE: ["J1.3", "U1.3"],
  FB: ["R1.2", "R2.1", "U1.2"],
  AMP_OUT: ["R1.1", "U1.1", "U1.5"],
  MON: ["J1.4", "U1.6", "U1.7"],
  NC: ["U2.4"],
};

/** The net deliberately left with no copper, so surface (c) has a crosshair to draw. */
export const UNROUTED_NET = "SENSE";

/** Add the placements, the wires and the labels. Every gesture goes through the schematic law. */
function authorSheet(graph: OpGraph): OpGraph {
  const partNode = new Map<string, string>();
  for (const [id, node] of Object.entries(graph.nodes)) {
    const ref = (literals(node) as { ref?: string }).ref;
    if (typeof ref === "string" && node.type.startsWith("eda.part.")) partNode.set(ref, id);
  }

  let next = graph;
  /** Placement name (`U1a`) → the placement node id, so a wire can name its holder. */
  const placement = new Map<string, string>();
  for (const [name, at] of Object.entries(SHEET)) {
    const ref = name.replace(/[ab]$/, "");
    const part = partNode.get(ref);
    if (!part) throw new Error(`demoBoard: the sheet places "${name}" and there is no part "${ref}"`);
    const placed = placeSymbolUnit(next, { part, unit: at.unit ?? 1, at: { x: at.x, y: at.y } });
    if (placed.kind === "refused")
      throw new Error(`demoBoard: placing ${name}: ${placed.code}: ${placed.detail}`);
    placement.set(name, placed.placement);
    next = placed.graph;
  }

  const terminal = (holder: string, pinNumber: number) => {
    const node = placement.get(holder);
    if (!node) throw new Error(`demoBoard: no placement called "${holder}"`);
    return { kind: "terminal" as const, ref: { holder: node, terminal: `p${pinNumber}` } };
  };

  for (const [ah, ap, bh, bp] of WIRES) {
    const wired = connectPins(next, terminal(ah, ap), terminal(bh, bp));
    if (wired.kind === "refused")
      throw new Error(`demoBoard: wiring ${ah}.${ap} to ${bh}.${bp}: ${wired.code}: ${wired.detail}`);
    next = wired.graph;
  }

  for (const [holder, pinNumber, text] of LABELS) {
    const named = nameNet(next, terminal(holder, pinNumber), text);
    if (named.kind === "refused")
      throw new Error(`demoBoard: labelling ${holder}.${pinNumber} "${text}": ${named.code}: ${named.detail}`);
    next = named.graph;
  }
  return next;
}

// ── The document ─────────────────────────────────────────────────────────────────────────────────────

/**
 * The rail monitor, as the circuit op-graph.
 *
 * Deterministic: the same call returns a deep-equal graph, which is what lets
 * `author-demo-documents.ts --check` re-emit into memory and byte-compare.
 */
export function demoBoard(): OpGraph {
  uuidSeq = 0;
  const graph = buildCircuit({
    id: "rail-monitor",
    name: "Rail monitor",
    rung: "board",
    parts: parts(),
    // NO STORED NET NODES. The sheet AUTHORS the net relation and `readNets` synthesizes it per read;
    // a document holding both would be two accounts of one fact, and `readNets` refuses it by name.
    nets: [],
    conductors: conductors(),
    stack: STACKUP,
    board: {
      version: 20240108,
      generator: "commandagi-demo",
      layers: LAYERS,
      thicknessMm: BOARD_THICKNESS_MM,
      boardArtwork: { graphics: edgeCuts(), texts: [] },
    },
  });
  return authorSheet(graph);
}
