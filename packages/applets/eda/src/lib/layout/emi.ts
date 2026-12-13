/**
 * THE EMI FIELD — a noisy net emits a field, a sensitive net keeps away from it (docs/eda-layout.md § EMI).
 *
 * The board's net classes say which nets are which (`<netclass kind="noisy" current criticality>`,
 * `kind="sensitive"`). Each piece of copper of a noisy net emits `s / (d² + r0²)` at the distance d (mm), with s its
 * current (1 A when the class states none) times twice its criticality (1 at the default criticality, 0.5); r0 is
 * 1 mm. The placer pays for the field at each sensitive pin, the router for the field along each sensitive track, and
 * the layout score names the sum at the sensitive pins (`emi`). It is a proxy for coupling that orders layouts; it is
 * not a field solution, and no figure of it is an emission level.
 *
 * PURE.
 */
import type { Pt } from "../core/geometry";
import type { ConstraintModel, NetRule } from "./constraints";

/** The softening radius (mm): the field near an emitter stays finite. */
export const FIELD_R0 = 1;

/** A point of noisy copper and what it emits. `owner` is the part it is on, when it is a pin. */
export interface Emitter {
  at: Pt;
  strength: number;
  owner?: string;
}

/** What a noisy net's copper emits. */
export const emitterStrength = (rule: Pick<NetRule, "current" | "criticality">) => Math.max(rule.current ?? 1, 0.1) * rule.criticality * 2;

/** The field at `p` from every emitter, leaving out those of the part `skip`. */
export function fieldAt(p: Pt, emitters: readonly Emitter[], skip?: string): number {
  let f = 0;
  for (const e of emitters) {
    if (skip !== undefined && e.owner === skip) continue;
    f += e.strength / ((p.x - e.at.x) ** 2 + (p.y - e.at.y) ** 2 + FIELD_R0 * FIELD_R0);
  }
  return f;
}

/** Whether the model has both kinds of net the field is between. */
export const hasEmi = (model: ConstraintModel) => {
  const kinds = new Set([...model.rules.values()].map((r) => r.kind));
  return kinds.has("noisy") && kinds.has("sensitive");
};

/** The field at every sensitive pin from the noisy pins of the other parts: the layout score's `emi` term. */
export function emiExposure(pins: readonly { ref: string; at: Pt; net: string | null }[], model: ConstraintModel): number {
  if (!hasEmi(model)) return 0;
  const emitters: Emitter[] = [];
  const sensitive: { ref: string; at: Pt }[] = [];
  for (const pin of pins) {
    const rule = pin.net ? model.rules.get(pin.net) : undefined;
    if (rule?.kind === "noisy") emitters.push({ at: pin.at, strength: emitterStrength(rule), owner: pin.ref });
    else if (rule?.kind === "sensitive") sensitive.push(pin);
  }
  let total = 0;
  for (const s of sensitive) total += fieldAt(s.at, emitters, s.ref);
  return total;
}
