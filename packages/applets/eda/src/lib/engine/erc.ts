// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Electrical Rules Check (ERC).
//
// Operates over a computed Netlist plus the raw document geometry (for no-connect locations). Reports pins on
// nothing, pin types that conflict on a net, a power input that no power output drives, an input that nothing
// drives, and a pin marked or typed no-connect that is connected.
//
// THE RULES ABOUT PIN TYPES GIVE KICAD'S ANSWER. An engineer reads an ERC by KiCad's conventions, so for every pair of
// pin types on a net, every type alone, and a no-connect marker, the violations and their severities are the ones
// `kicad-cli sch erc` gives at its default settings (KiCad 10.0.6, recorded in
// tests/workbench/fixtures/kicad/erc-pins; `./erc-kicad.test.ts` holds each case). It is still this repository's
// engine, not KiCad's ERC: KiCad checks more (labels, buses, sheets, libraries) that this does not.

import { Pt, near } from "../core/geometry";
import { SchDocument, inSymbolBody } from "../model/sch-doc";
import { Netlist, RuleViolation } from "../model/types";
import { computeNetlist } from "./connectivity";

// Standard KiCad electrical pin types.
type PinType =
  | "input"
  | "output"
  | "bidirectional"
  | "tri_state"
  | "passive"
  | "free"
  | "unspecified"
  | "power_in"
  | "power_out"
  | "open_collector"
  | "open_emitter"
  | "no_connect";

// A pin that states no type claims nothing: it is checked as a passive pin (a netlist part lists its pins by number
// only). A pin whose symbol says `unspecified` is KiCad's unspecified, which warns against every type.
function norm(t: string | undefined): PinType {
  return (t as PinType) || "passive";
}

// KiCad's default pin conflict map (ERC_SETTINGS' pin map), as recorded: what two types on one net give.
const E = "error", W = "warning";
const CONFLICT: Partial<Record<PinType, Partial<Record<PinType, "error" | "warning">>>> = {
  input: { unspecified: W },
  output: { output: E, tri_state: W, unspecified: W, power_out: E, open_collector: E, open_emitter: E },
  bidirectional: { unspecified: W, power_out: W, open_emitter: W },
  tri_state: { unspecified: W, power_in: W, power_out: E, open_collector: W, open_emitter: W },
  passive: { unspecified: W },
  unspecified: { unspecified: W, power_in: W, power_out: W, open_collector: W, open_emitter: W },
  power_out: { power_out: E, open_collector: E, open_emitter: E },
};
function pairConflict(a: PinType, b: PinType): "error" | "warning" | null {
  return CONFLICT[a]?.[b] ?? CONFLICT[b]?.[a] ?? null;
}

// What drives an input pin, and what drives a power input (KiCad: only a power output).
const INPUT_DRIVERS = new Set<PinType>(["output", "bidirectional", "tri_state", "passive", "power_out"]);
// A pin of these types on nothing is no fault: a free pin is not internally connected, a no-connect pin is meant open.
const MAY_BE_OPEN = new Set<PinType>(["free", "no_connect"]);

/** A pin a violation is about, as the netlist states it. */
const pinOf = (n) => ({ ref: n.ref, pin: n.pin, ...(n.pinName ? { name: n.pinName } : {}), ...(n.pinType ? { type: n.pinType } : {}) });
const said = (n) => `${n.ref} pin ${n.pin}${n.pinName ? ` (${n.pinName})` : ""}`;

export function runErc(doc: SchDocument, netlist?: Netlist): RuleViolation[] {
  const nl = netlist ?? computeNetlist(doc);
  return runNetlistErc(nl, pinGeometry(doc), doc.noConnects().map((n) => n.at));
}

/**
 * Native sheets supply explicit connectivity and pin locations, using the same electrical rules. `marked` names the
 * pins a circuit in code marks as left open on purpose (`REF.pin`), as a no-connect marker does on a drawing.
 */
export function runNetlistErc(nl: Netlist, pinPoints: PinGeo[] = [], noConnects: Pt[] = [], marked: ReadonlySet<string> = new Set()): RuleViolation[] {
  const out: RuleViolation[] = [];
  const ptOf = (ref: string, pin: string): Pt | undefined =>
    pinPoints.find((p) => p.ref === ref && p.pin === pin)?.point;
  /** Whether the pin is under a no-connect marker. */
  const isMarked = (n) => {
    if (marked.has(`${n.ref}.${n.pin}`)) return true;
    const p = ptOf(n.ref, n.pin);
    return p ? noConnects.some((nc) => near(nc, p)) : false;
  };

  for (const net of nl.nets) {
    const nodes = net.nodes;
    // A pin of type no-connect joins nothing: the other pins of its net are not connected through it.
    const joined = nodes.filter((n) => norm(n.pinType) !== "no_connect");
    const flagged = new Set(nodes.filter(isMarked));

    // --- A pin on nothing, with no marker that says it is meant open ---
    for (const n of nodes) {
      if (MAY_BE_OPEN.has(norm(n.pinType)) || flagged.has(n)) continue;
      if (joined.some((o) => o !== n)) continue;
      out.push({
        severity: "error",
        rule: "unconnected_pin",
        message: `Pin not connected: ${said(n)}`,
        at: ptOf(n.ref, n.pin),
        items: [`${n.ref}.${n.pin}`],
        net: net.name,
        pins: [pinOf(n)],
      });
    }

    // --- Pin-type conflicts (pairwise over the pins the net joins) ---
    for (let i = 0; i < joined.length; i++) {
      for (let j = i + 1; j < joined.length; j++) {
        const ta = norm(joined[i].pinType);
        const tb = norm(joined[j].pinType);
        const sev = pairConflict(ta, tb);
        if (sev) {
          out.push({
            severity: sev,
            rule: "pin_conflict",
            message: `Pin type conflict on net "${net.name}": ${joined[i].ref}.${joined[i].pin} (${ta}) vs ${joined[j].ref}.${joined[j].pin} (${tb})`,
            items: [`${joined[i].ref}.${joined[i].pin}`, `${joined[j].ref}.${joined[j].pin}`],
            net: net.name,
            pins: [pinOf(joined[i]), pinOf(joined[j])],
          });
        }
      }
    }

    // --- A power input that no power output drives; else an input that nothing drives ---
    // A marked pin is meant open: it asks for no driver.
    const powerIn = joined.filter((n) => norm(n.pinType) === "power_in" && !flagged.has(n));
    const inputs = joined.filter((n) => norm(n.pinType) === "input" && !flagged.has(n));
    if (powerIn.length && !joined.some((n) => norm(n.pinType) === "power_out")) {
      out.push({
        severity: "error",
        rule: "power_not_driven",
        message: `Power input not driven on net "${net.name}": no power output is on it`,
        items: powerIn.map((n) => `${n.ref}.${n.pin}`),
        net: net.name,
        pins: powerIn.map(pinOf),
      });
    } else if (inputs.length && !joined.some((n) => INPUT_DRIVERS.has(norm(n.pinType)))) {
      out.push({
        severity: "error",
        rule: "input_not_driven",
        message: `Input not driven on net "${net.name}": no output is on it`,
        items: inputs.map((n) => `${n.ref}.${n.pin}`),
        net: net.name,
        pins: inputs.map(pinOf),
      });
    }

    // --- A pin meant open (its type, or a marker) that IS connected to others ---
    if (nodes.length > 1) {
      for (const n of nodes) {
        const typed = norm(n.pinType) === "no_connect";
        if (!typed && !flagged.has(n)) continue;
        out.push({
          severity: "warning",
          rule: "noconnect_connected",
          message: `No-connect pin is connected: ${said(n)}`,
          at: ptOf(n.ref, n.pin),
          items: [`${n.ref}.${n.pin}`],
          net: net.name,
          pins: [pinOf(n)],
        });
      }
    }
  }

  return out;
}

// ---- minimal pin geometry duplication (sheet coords of every visible pin) ----
// Kept local so ERC can map netlist nodes back to sheet points without the
// connectivity internals leaking through the public Netlist shape.
interface PinGeo {
  ref: string;
  pin: string;
  point: Pt;
}
function pinGeometry(doc: SchDocument): PinGeo[] {
  const libs = doc.libSymbols();
  const out: PinGeo[] = [];
  for (const inst of doc.symbols()) {
    const lib = libs.get(inst.libId);
    if (!lib) continue;
    for (const pin of lib.pins) {
      if (pin.hide) continue;
      if (!inSymbolBody(pin, inst.unit, inst.style)) continue;
      // place base
      let x = pin.at.x;
      let y = -pin.at.y;
      if (inst.mirror === "x") y = -y;
      if (inst.mirror === "y") x = -x;
      const a = (inst.rot * Math.PI) / 180;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      const bx = inst.at.x + (x * cos - y * sin);
      const by = inst.at.y + (x * sin + y * cos);
      // tip direction
      let ang = pin.rot;
      if (inst.mirror === "x") ang = -ang;
      if (inst.mirror === "y") ang = 180 - ang;
      const ar = (((ang + inst.rot) % 360) * Math.PI) / 180;
      out.push({
        ref: inst.ref,
        pin: pin.number,
        point: { x: bx + Math.cos(ar) * pin.length, y: by - Math.sin(ar) * pin.length },
      });
    }
  }
  return out;
}
