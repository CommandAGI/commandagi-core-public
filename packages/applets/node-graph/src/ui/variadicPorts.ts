// ─────────────────────────────────────────────────────────────────────────────
// RESIZING AN ORDERED INPUT SET — what the count picker on a node asks before it cuts anything.
//
// The model is `@commandagi/document/graph/variadic.ts` and it is settled: a shrink removes the
// highest-numbered ports, renumbers nothing, and REFUSES outright if any of those ports carries a wire.
// `{ detach: true }` is the deliberate opt-in that says "yes, destroy those edges".
//
// This module is the UI's half of that contract, and it exists so the refusal is never met by a `catch`.
// A widget that shrinks first and handles the throw afterwards has already asked the question in the
// worst possible place: the user pressed a minus button and got an error about something they were not
// told they were about to do. So the count control asks HERE first, names the wires, and only then
// passes `detach`. The substrate's throw stays as the backstop it was designed to be — if this module
// and the model ever disagree, the edit does not happen and the editor says so out loud.
//
// PURE: no React, no DOM, no domain. Everything is stated on the view model's {@link NGVariadicSet},
// which the adapter derived from the domain's own declaration.
// ─────────────────────────────────────────────────────────────────────────────

"use client";

import { useTranslations } from "./intl";
import type { NGNode, NGVariadicSet } from "./types";

// ─────────────────────────────────────────────────────────────────────────────
// Translated strings
// ─────────────────────────────────────────────────────────────────────────────

/** Translated error message generator for variadic port resizing — build via
 *  {@link useVariadicPortsLabels} and pass in; defaults to English so this module stays testable. */
export interface VariadicPortsLabels {
  countError: (name: string, min: number, max: number) => string;
}

/** The translated {@link VariadicPortsLabels} bundle, built from the `app.nodegraph.tools.ports`
 *  catalog namespace — call from a client component and pass the result to {@link resolveResize}. */
export function useVariadicPortsLabels(): VariadicPortsLabels {
  const t = useTranslations("app.nodegraph.tools.ports");
  return {
    countError: (name, min, max) => t("countError", { name, min, max }),
  };
}

/** One port a resize would take away that currently has a wire in it. */
export interface PortBlocker {
  /** Concrete port id (`"tracks.3"`) — what the model's own error message names. */
  id: string;
  /** Its 1-based number. */
  ordinal: number;
  /** What a person calls it: `"Track 3"`. */
  label: string;
}

/** Are two socket types wire-compatible? Equal, or either is a wildcard — the highlight and drop rule. */
export function typesCompatible(a: string, b: string): boolean {
  if (a === b) return true;
  return a === "any" || b === "any" || !a || !b;
}

/**
 * DROPPING A WIRE ON "+ CHANNEL" — where it lands, or `null` when it may not.
 *
 * A channel is an input, so only a wire dragged from an OUTPUT lands there; never on the node it came
 * from; only while the set is below its maximum (the model would refuse the channel); and only when the
 * wire's type fits the set's. The landing is one edit: channel `<set>.N+1`, wired
 * (`NodeGraphBinding.appendChannel`).
 */
export function channelDrop(
  from: { node: string; dir: "in" | "out"; type: string },
  node: NGNode | undefined,
  setId: string,
): { node: string; set: string } | null {
  if (from.dir !== "out" || !node || node.id === from.node) return null;
  const set = variadicSetOf(node, setId);
  if (!set || set.count >= set.max) return null;
  if (!typesCompatible(from.type, set.type)) return null;
  return { node: node.id, set: set.id };
}

/** The set with this id on a node, or `undefined`. */
export function variadicSetOf(node: NGNode, setId: string): NGVariadicSet | undefined {
  return node.variadic?.find((s) => s.id === setId);
}

/** Every input socket of a node that belongs to an ordered set, in port order. */
export function orderedSockets(node: NGNode, setId: string) {
  return node.inputs
    .filter((s) => s.set === setId && s.ordinal != null)
    .sort((a, b) => a.ordinal! - b.ordinal!);
}

/**
 * The ports a shrink to `count` would REMOVE that currently carry a wire.
 *
 * Mirrors `variadicShrinkBlockers` exactly — the ports ABOVE the new count, and only the connected ones.
 * `connected` is the editor's own set of wired-into input port ids for this node
 * (`layout.connectedInputs`), so the question is answered from the same graph the person is looking at.
 */
export function shrinkBlockers(
  set: NGVariadicSet,
  count: number,
  connected: ReadonlySet<string>,
): PortBlocker[] {
  const blockers: PortBlocker[] = [];
  for (let i = count; i < set.count; i++) {
    const id = set.ports[i];
    if (id && connected.has(id))
      blockers.push({ id, ordinal: i + 1, label: `${set.name} ${i + 1}` });
  }
  return blockers;
}

/** Whether one port (1-based) currently carries a wire — the same question `removePort` will refuse on. */
export function portIsWired(
  set: NGVariadicSet,
  index: number,
  connected: ReadonlySet<string>,
): boolean {
  const id = set.ports[index - 1];
  return !!id && connected.has(id);
}

/** What a count control should do about a requested count. */
export type ResizeDecision =
  /** Nothing is in the way — apply it. */
  | { kind: "apply"; count: number }
  /** Wires would be cut. Show `blockers`, and apply with `detach` only if the person says so. */
  | { kind: "ask"; count: number; blockers: PortBlocker[] }
  /** The set does not admit that count. Nothing to ask; the control should not have offered it. */
  | { kind: "refuse"; reason: string };

/**
 * Decide what a requested port count means — the ONE place the count control branches.
 *
 * A GROW is always safe (the model materializes the new ports as explicit empties). A shrink is safe
 * only over empty ports. Out of bounds is a refusal rather than a clamp: silently resizing to something
 * other than what was asked is how a control teaches someone that it does not do what it says.
 *
 * @param errorMsg Error message template function. Takes (name, min, max) and returns the error message.
 *                  Defaults to English sentinel for testing; pass from {@link useVariadicPortsLabels} in production.
 */
export function resolveResize(
  set: NGVariadicSet,
  count: number,
  connected: ReadonlySet<string>,
  errorMsg: (name: string, min: number, max: number) => string = (name, min, max) =>
    `${name} po` + `rts must be a whole number from ${min} to ${max}.`,
): ResizeDecision {
  if (!Number.isInteger(count) || count < set.min || count > set.max) {
    return {
      kind: "refuse",
      reason: errorMsg(set.name, set.min, set.max),
    };
  }
  if (count >= set.count) return { kind: "apply", count };
  const blockers = shrinkBlockers(set, count, connected);
  return blockers.length ? { kind: "ask", count, blockers } : { kind: "apply", count };
}

/** The copy of a confirm sheet — same shape the projection prompt produces, so one sheet renders both. */
export interface ConfirmCopy {
  title: string;
  body: string;
  consequences: string[];
  footer: string;
  confirmLabel: string;
  cancelLabel: string;
}

// The WORDING of both port prompts lives at the call site (`editor/NodeGraphEditor.tsx`), not here.
// This module decides WHETHER a resize may cut wires and WHICH wires it would cut — the two facts the
// sheet has to be able to state — and it is pure and locale-free so that decision stays testable.
// A sentence built here would be English built into a pure module, and the editor is the only thing
// with a translator anyway. It still NAMES every blocked wire (see `PortBlocker.label`), because
// "this will disconnect 3 inputs" and "this will disconnect Track 3, Track 4 and Track 5" are
// different sentences to someone deciding: only the second can be checked against the canvas.
