import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";
import {
  COMMAND_STREAM_KIND,
  childRef,
  type ChildResourceDef,
  type ResourceRef,
} from "./resource-ref";

/**
 * THE RECEIVING CONTROLLER — the half of a command stream that an ACL is not allowed to be.
 *
 * `resource-ref.ts` says where authority lives: a controllable surface is its own resource, and
 * "may drive the base but not the arm" is `operator` on the base stream and no grant on the arm
 * stream. It then says, in one paragraph, where authority DOES NOT live:
 *
 * > Geofences, speed limits, altitude ceilings, order limits, collision avoidance: these are
 * > state-dependent and belong to the CONTROLLER that receives the command, not to the ACL.
 *
 * That paragraph was the whole of the mechanism. This module is the controller it describes, and
 * the reason it has to exist as code rather than as prose is that "no safety rule lives in the ACL"
 * is trivially true of a system with no controllers at all — which is exactly what the acceptance
 * gate graded (`docs/architecture/economy/ACCEPTANCE_GATES.md` B4: *designed and documented, not built*).
 *
 * The platform had already written down that this layer was missing and whose job it was.
 * `robot-action-gateway.ts` opens by disclaiming it: *"It deliberately does not claim physical IK,
 * torque calibration, collision avoidance, rate limiting, or an emergency stop. Those remain
 * controller/driver responsibilities."* Nothing on the server was that controller.
 *
 * ## One declaration, two readers, and neither can see the other's half
 *
 * A receiver declares its control plane ONCE — {@link ControlPlaneDecl}. Two independent consumers
 * read disjoint halves of it:
 *
 *  - the **ACL** reads `name`/`label`/`operational` through {@link controlSurfaceChildren}, which
 *    produces the {@link ChildResourceDef}s `inheritsTo` and `resolveAuthority` already consume;
 *  - the **controller** reads `bounds`/`interlocks`/`minIntervalMs` through {@link admitCommand}.
 *
 * `ChildResourceDef` has no field a limit could be written into, and {@link ControlSurfaceDecl}'s
 * limit half has no field a subject, a capability or a verb could be written into. That is the
 * separation asserted structurally rather than promised: the two halves cannot be confused because
 * neither type can spell the other's vocabulary.
 *
 * ## Every refusal names the bound that produced it
 *
 * A controller that answers "no" and nothing else is indistinguishable from an outage, and an
 * operator who cannot see what stopped them will route around it. {@link CommandRefusal} is a
 * discriminated union in which every arm carries the declared datum it was decided by — the
 * interlock's name, the interval, the quantity and its declared min/max. {@link explainSurface}
 * renders the same declaration for a human, so "what am I allowed to do here" and "why was that
 * refused" are answered from one source.
 *
 * ## There is no permissive default anywhere in here
 *
 * A command naming a quantity the surface does not bound is REFUSED
 * ({@link CommandRefusal} `quantity_not_declared`), never executed on the grounds that no limit
 * was found. An empty command is refused rather than admitted vacuously. A non-finite value is
 * refused EXPLICITLY rather than left to the comparison, because `NaN < min` and `NaN > max` are
 * both false and a range check alone therefore admits `NaN` — the one hole in this module that a
 * reader would not predict, and the one its negative-control test exists for.
 *
 * ## Units are an IDENTITY, and the controller never converts
 *
 * A bound declared in `m/s` accepts a command in `m/s` and refuses one in `km/h`. It does not
 * convert it. `packages/domain/units`' own header names the scale error — "a value entered in millimetres
 * and read as metres… silent, off by 1000, and in CAD or robotics catastrophic" — as the error
 * worth designing against, and prescribes the remedy: "a domain whose own storage unit differs
 * converts at ITS boundary". A controller that converts is a second place scale errors can be
 * introduced, at the exact moment nobody is watching; a controller that refuses is one that cannot.
 *
 * (So this module does not depend on `@commandagi/units`, and it does not restate its constants
 * either. It compares two strings.)
 */

// ─── The declaration a receiver publishes ────────────────────────────────────

/**
 * A DECLARED BOUND on one named quantity of one surface.
 *
 * `unit` is compared, never converted — see this module's header. Physical quantities are ordinary
 * IEEE doubles here and that is deliberate: `decimal.ts`'s exact arithmetic exists because money and
 * traded quantity need value IDENTITY (two spellings of one price must compare equal, and a
 * rounding must never create or destroy a cent). A speed limit has no identity to preserve — it is
 * an inequality against a measurement that arrives with its own error bar, and a decimal `1.5 m/s`
 * bound would be a false precision over a sensor that cannot report to it.
 */
/**
 * NOT exported as a value, and the reason is a rule this repo enforces mechanically
 * (`scripts/checks/check-orphan-exports.mjs`): a validator nothing validates with is the shape the guard
 * hunts. Nothing outside this module parses a single bound — a receiver publishes a whole
 * {@link ControlPlaneDecl} — so the schema stays private and only the TYPE is part of the contract.
 * Export it the day something calls it.
 */
const QuantityBound = lazySchema(() => z.object({
  /** The name the command uses for this quantity (`linear.x`, `joint.shoulder`). */
  quantity: z.string().min(1),
  /** The unit BOTH the bound and the command must be expressed in. An identity, not a scale. */
  unit: z.string().min(1),
  min: z.number().finite(),
  max: z.number().finite(),
}));
export type QuantityBound = z.infer<typeof QuantityBound>;

/**
 * WHERE ONE QUANTITY LIVES IN A WIRE PAYLOAD, and what unit that number is in.
 *
 * `path` is a dotted path into the verb's `payload` with an optional single `*` segment meaning
 * "every own key of this object / every index of this array". When `*` matches, the matched key is
 * substituted into `quantity` wherever a `*` appears there — so one line,
 * `{ path: "targets.*", quantity: "joint.*", unit: "normalized" }`, declares the whole servo bus
 * without naming the joints twice.
 *
 * `unit` is on the MAP rather than on the value because the wire carries no unit: a robot's `ctrl`
 * payload is bare numbers. Somebody has to say what they are, and the receiver is the only party
 * that knows — `RobotActionCapability.unit` is the literal `"normalized"` on the physical side while
 * a simulation on a thread emits `rad` and `mm` for the SAME `commandagi/robot-action@1` schema. Declaring it here is
 * what lets {@link admitCommand}'s unit-identity rule reach a path that never carried one.
 */
/**
 * NOT exported as a value, for the reason {@link QuantityBound} is not: nothing outside this module
 * parses one map — a receiver publishes a whole {@link ControlPlaneDecl} — and
 * `scripts/checks/check-orphan-exports.mjs` hunts a validator nothing validates with.
 */
const CommandQuantityMap = lazySchema(() => z.object({
  /** Dotted path into the verb's payload; one `*` segment allowed. */
  path: z.string().min(1),
  /** The declared quantity this number IS. A `*` here is filled from the path's matched key. */
  quantity: z.string().min(1),
  /** The unit the number at `path` is expressed in. Compared, never converted. */
  unit: z.string().min(1),
}));
export type CommandQuantityMap = z.infer<typeof CommandQuantityMap>;

/**
 * ONE WIRE VERB a surface admits — the bridge between `{action, payload}` and a {@link ControlCommand}.
 *
 * A verb with an EMPTY `quantities` is a lifecycle verb: it carries no setpoint and is judged by the
 * surface's interlocks and rate bound alone. `printer_start` is the case — it commits a whole
 * toolpath and there is no scalar in it to bound — and it is why an empty map means "declared, and
 * it names no quantity", never "unchecked". The command such a verb produces names the verb itself
 * as its single quantity so it is not the vacuous empty command {@link admitCommand} refuses.
 */
/** Not exported as a value — see {@link CommandQuantityMap}. */
const CommandVerbDecl = lazySchema(() => z.object({
  /** The wire `action` — `ctrl`, `pose`, `printer_set_temp`. */
  action: z.string().min(1),
  /**
   * The out-channel this verb rides (`ctrl`), when the surface is channel-specific. Absent = the
   * verb is admitted on whichever channel carries it, which is the right answer for the fabricators:
   * they declare `out: []` and their verbs are request/response, riding no channel at all.
   */
  channel: z.string().min(1).optional(),
  /** Where this verb's numbers are. Empty = a lifecycle verb; see this type's header. */
  quantities: z.array(CommandQuantityMap).default([]),
}));
export type CommandVerbDecl = z.infer<typeof CommandVerbDecl>;

/**
 * ONE CONTROLLABLE SURFACE, as its receiver declares it.
 *
 * The ACL half (`name`, `label`, `operational`) and the safety half (`bounds`, `interlocks`,
 * `minIntervalMs`) sit in one object because they describe one surface — and they are read by two
 * consumers that never see each other's fields.
 *
 * `bounds` may be EMPTY, and an empty envelope is not a permissive one: with nothing declared,
 * every quantity a command names is undeclared, so every non-empty command is refused and the empty
 * command is refused too. A surface with no bounds accepts nothing, which is the correct reading of
 * "we have not said what is safe here".
 */
export const ControlSurfaceDecl = lazySchema(() => z.object({
  /** The surface's name within the control plane (`base`, `arm`, `taxi`). */
  name: z
    .string()
    .min(1)
    .regex(/^[a-z0-9][a-z0-9._-]*$/i, "a surface name is a single path segment"),
  label: z.string().min(1),
  /**
   * Is this a surface an OPERATOR drives, or one only a MANAGER reaches?
   *
   * Carried straight through to {@link ChildResourceDef.operational}, which is what
   * `resource-ref.ts` `inheritsTo` reads. Defaulting to `true` would make a surface nobody thought
   * about reachable by every operator of the parent — so it defaults to false and a surface earns
   * operator reach by saying so.
   */
  operational: z.boolean().default(false),
  /** What this surface accepts. Not a filter over a larger vocabulary: it IS the vocabulary. */
  bounds: z.array(QuantityBound).default([]),
  /**
   * Named interlocks that must be CLEAR on the receiver for this surface to accept anything.
   *
   * The rule an ACL provably cannot express: it depends on the receiver's state right now, and a
   * grant does not change when an enclosure is opened. Two sibling surfaces routinely differ here —
   * a mobile base may run with the enclosure open, an arm may not — which is also why this is
   * per-surface data rather than a property of the machine.
   */
  interlocks: z.array(z.string().min(1)).default([]),
  /** The minimum wall-clock gap between two ACCEPTED commands. 0 = no rate bound declared. */
  minIntervalMs: z.number().int().nonnegative().default(0),
  /**
   * THE WIRE VERBS THIS SURFACE ADMITS, and where in each verb's payload its quantities are.
   *
   * Named `admits` and NOT `verbs`, and that is not cosmetic: `verbs`, `operations`, `subject`,
   * `capability`, `grant` and `principal` are keys this type is asserted never to carry, because a
   * surface that could spell the ACL's vocabulary is a second authority model. A {@link
   * CommandVerbDecl} names an action and where its numbers are; it has nowhere to write WHO may send
   * it, and the test that walks these keys is what keeps it that way.
   *
   * The live actuation path does not speak {@link ControlCommand}: it speaks
   * `{action, payload}` — `{action:"ctrl", payload:{robotId, targets:{shoulder_pan: 0.4}}}` — and a
   * controller handed that has no way to know which number is a setpoint. Guessing (\"anything
   * numeric under `targets`\") would be the controller INVENTING the envelope it then enforces,
   * which is the failure mode this whole module exists to make impossible.
   *
   * So the receiver says it. A verb nobody declared is refused
   * ({@link CommandRefusal} `verb_not_declared`) exactly as a quantity nobody bounded is, and for
   * the same reason: an undeclared thing does not exist.
   */
  admits: z.array(CommandVerbDecl).default([]),
}));
export type ControlSurfaceDecl = z.infer<typeof ControlSurfaceDecl>;

/**
 * A RECEIVER'S WHOLE CONTROL PLANE — the document that makes a machine controllable.
 *
 * It is DATA on the receiver (an embodiment's `details`), not a table in the platform: adding a
 * surface, tightening a limit or retiring a control is an edit to the machine's own declaration,
 * with no code change and no deploy. That is the same test `APPLET_SPEC.md` applies to an applet —
 * a fact about ONE thing belongs on that thing's declaration — and it is what lets an operator read
 * the limits that will judge them before they send anything.
 */
export const ControlPlaneDecl = lazySchema(() => z.object({
  surfaces: z.array(ControlSurfaceDecl).default([]),
}));
export type ControlPlaneDecl = z.infer<typeof ControlPlaneDecl>;

/** The path a surface's command stream has beneath its parent — `controls/<name>.jsonl`. */
export function controlSurfacePath(name: string): string {
  return `controls/${name}.jsonl`;
}

/** The surface a `controls/<name>.jsonl` path names, or null when the path is not one. */
export function controlSurfaceName(path: string): string | null {
  const m = /^controls\/([a-z0-9][a-z0-9._-]*)\.jsonl$/i.exec(path);
  return m ? m[1]! : null;
}

/**
 * THE ACL'S VIEW of a declared control plane: the `declaredChildren` `resolveAuthority` takes.
 *
 * This is the ONLY function that crosses from the controller's declaration to the authority model,
 * and it deliberately drops every limit on the way. `inheritsTo` refuses a descendant nobody
 * declared, so a receiver that invents a surface at runtime inherits no authority over it — and a
 * receiver that TIGHTENS a limit changes nothing about who may write, which is the property the
 * whole split exists to have.
 */
export function controlSurfaceChildren(plane: ControlPlaneDecl): ChildResourceDef[] {
  return plane.surfaces.map((s) => ({
    path: controlSurfacePath(s.name),
    kind: COMMAND_STREAM_KIND,
    label: s.label,
    operational: s.operational,
  }));
}

/** The ref of one declared surface of `receiver` — `res:command_stream:<kind>:<id>/controls/<name>.jsonl`. */
export function controlSurfaceRef(receiver: ResourceRef, name: string): ResourceRef {
  return childRef(receiver, controlSurfacePath(name));
}

/** The declared surface by that name, or null. Declaration-first: an undeclared surface does not exist. */
export function findControlSurface(
  plane: ControlPlaneDecl,
  name: string,
): ControlSurfaceDecl | null {
  return plane.surfaces.find((s) => s.name === name) ?? null;
}

// ─── The command, and the receiver's state ───────────────────────────────────

/** One named quantity, with the unit it is expressed in. Both halves are required — see the header. */
const CommandQuantity = lazySchema(() => z.object({
  value: z.number(),
  unit: z.string().min(1),
}));
export type CommandQuantity = z.infer<typeof CommandQuantity>;

/**
 * WHAT A WRITER SENDS.
 *
 * `at` is the writer's timestamp and is NOT what the rate bound is measured against — the receiver
 * measures against its own clock, because a rate limit a caller can defeat by lying about the time
 * is not a rate limit.
 */
export const ControlCommand = lazySchema(() => z.object({
  quantities: z.record(z.string(), CommandQuantity),
  /** Free-form note carried onto the frame. Never read by the controller. */
  note: z.string().max(512).optional(),
}));
export type ControlCommand = z.infer<typeof ControlCommand>;

/**
 * WHAT THE RECEIVER KNOWS ABOUT ITSELF at the moment the command arrives.
 *
 * Every field here is state, and none of it is expressible on a grant. That is the point of the
 * type: a rule that reads any of it cannot be moved into the ACL, and a rule that reads none of it
 * probably should not be a rule at this layer.
 */
export interface ReceiverState {
  /** Interlocks currently ENGAGED — reported by the receiver, not by the caller. */
  engagedInterlocks: readonly string[];
  /** When this surface last ACCEPTED a command, on the receiver's clock. Null = never. */
  lastAcceptedAt: number | null;
  /** The receiver's clock now. Passed in so this module is pure and a test can name the instant. */
  now: number;
}

// ─── The decision ────────────────────────────────────────────────────────────

/** Why a command was refused, and BY WHAT — every arm carries the declared datum that decided it. */
export type CommandRefusal =
  | { reason: "command_empty" }
  /** The receiver publishes no control plane at all, so it has no surface this could be judged by. */
  | { reason: "control_plane_not_declared" }
  /** No declared surface admits this wire verb on this channel. */
  | { reason: "verb_not_declared"; action: string; channel?: string }
  /** A declared quantity's payload path holds nothing, or holds something that is not a number. */
  | { reason: "quantity_absent"; quantity: string; path: string }
  | { reason: "interlock_engaged"; interlock: string }
  | { reason: "rate_limited"; minIntervalMs: number; elapsedMs: number }
  | { reason: "quantity_not_declared"; quantity: string }
  | { reason: "unit_mismatch"; quantity: string; declared: string; received: string }
  | { reason: "value_not_finite"; quantity: string }
  | {
      reason: "out_of_envelope";
      quantity: string;
      unit: string;
      value: number;
      min: number;
      max: number;
    };

export type CommandAdmission =
  | { admitted: true; surface: string }
  | { admitted: false; surface: string; refusal: CommandRefusal };

/** One line an operator can read: what refused this, and what it was bound by. */
export function explainRefusal(r: CommandRefusal): string {
  switch (r.reason) {
    case "command_empty":
      return "the command names no quantity, so there is nothing to check against a bound";
    case "control_plane_not_declared":
      return "this receiver declares no control plane, so nothing here is a declared limit and nothing is accepted";
    case "verb_not_declared":
      return `no declared surface admits "${r.action}"${r.channel ? ` on channel "${r.channel}"` : ""}`;
    case "quantity_absent":
      return `"${r.quantity}" is declared at payload path "${r.path}", and the command carries no number there`;
    case "interlock_engaged":
      return `interlock "${r.interlock}" is engaged`;
    case "rate_limited":
      return `commands are bounded to one per ${r.minIntervalMs} ms; ${r.elapsedMs} ms elapsed`;
    case "quantity_not_declared":
      return `"${r.quantity}" is not a quantity this surface declares a bound for`;
    case "unit_mismatch":
      return `"${r.quantity}" is bounded in ${r.declared}; the command sent ${r.received}. This controller does not convert`;
    case "value_not_finite":
      return `"${r.quantity}" is not a finite number`;
    case "out_of_envelope":
      return `"${r.quantity}" = ${r.value} ${r.unit} is outside the declared [${r.min}, ${r.max}] ${r.unit}`;
  }
}

/** The declared limits of one surface, rendered for a human — what an operator sees before sending. */
export function explainSurface(s: ControlSurfaceDecl): string[] {
  const out: string[] = [
    `${s.label} (controls/${s.name}.jsonl) — ${s.operational ? "operator" : "manager only"}`,
  ];
  for (const b of s.bounds) out.push(`  ${b.quantity}: [${b.min}, ${b.max}] ${b.unit}`);
  if (s.bounds.length === 0) out.push("  no quantity is declared, so nothing is accepted");
  for (const i of s.interlocks) out.push(`  requires interlock "${i}" clear`);
  if (s.minIntervalMs > 0) out.push(`  at most one accepted command per ${s.minIntervalMs} ms`);
  return out;
}

/**
 * THE ADMISSION DECISION — pure, total, and downstream of authorization rather than a part of it.
 *
 * The caller has ALREADY established that the writer may write here. Nothing in this function knows
 * who the writer is, and that is not an omission to be fixed later: the moment a subject reaches
 * this code, the safety envelope has become a second ACL and the two models can disagree about the
 * same command with nothing to say which is right. The owner of a machine is refused by an engaged
 * interlock exactly as a renter is.
 *
 * Order of the checks is the order in which a refusal is most informative: the surface-wide state
 * first (an e-stopped machine refuses everything, and saying "your speed was too high" would be a
 * lie about why), then the rate bound, then the command itself.
 */
export function admitCommand(
  surface: ControlSurfaceDecl,
  command: ControlCommand,
  state: ReceiverState,
): CommandAdmission {
  const refuse = (refusal: CommandRefusal): CommandAdmission => ({
    admitted: false,
    surface: surface.name,
    refusal,
  });

  const engaged = [...surface.interlocks].filter((i) => state.engagedInterlocks.includes(i)).sort();
  if (engaged.length > 0) return refuse({ reason: "interlock_engaged", interlock: engaged[0]! });

  if (surface.minIntervalMs > 0 && state.lastAcceptedAt !== null) {
    const elapsedMs = state.now - state.lastAcceptedAt;
    if (elapsedMs < surface.minIntervalMs)
      return refuse({ reason: "rate_limited", minIntervalMs: surface.minIntervalMs, elapsedMs });
  }

  const names = Object.keys(command.quantities);
  if (names.length === 0) return refuse({ reason: "command_empty" });

  const bounds = new Map(surface.bounds.map((b) => [b.quantity, b]));
  // Sorted, so a command that violates two bounds always names the same one — a refusal that varies
  // with object key order is one an operator cannot reproduce.
  for (const name of [...names].sort()) {
    const bound = bounds.get(name);
    if (!bound) return refuse({ reason: "quantity_not_declared", quantity: name });
    const q = command.quantities[name]!;
    if (q.unit !== bound.unit)
      return refuse({
        reason: "unit_mismatch",
        quantity: name,
        declared: bound.unit,
        received: q.unit,
      });
    // EXPLICIT, and not redundant with the range check below: `NaN < min` and `NaN > max` are both
    // false, so a range check alone ADMITS NaN. See this module's header.
    if (!Number.isFinite(q.value)) return refuse({ reason: "value_not_finite", quantity: name });
    if (q.value < bound.min || q.value > bound.max)
      return refuse({
        reason: "out_of_envelope",
        quantity: name,
        unit: bound.unit,
        value: q.value,
        min: bound.min,
        max: bound.max,
      });
  }

  return { admitted: true, surface: surface.name };
}

// ─── The frame a decision becomes ────────────────────────────────────────────

/**
 * A DECISION IS A FRAME, whether or not it was admitted.
 *
 * A refusal that is not written down is a refusal nobody can audit, and the interesting incident is
 * always the refused command rather than the accepted one — "who kept trying to drive this at four
 * times its declared limit" is unanswerable from a log of successes. So the stream records both,
 * and its `.jsonl` address renders both.
 */
export const CONTROL_FRAME_ACCEPTED = "command.accepted";
export const CONTROL_FRAME_REFUSED = "command.refused";
/** Recorded when the WRITER was refused before the controller ever saw the command. */
export const CONTROL_FRAME_UNAUTHORIZED = "command.unauthorized";

export interface ControlFrame {
  /** The command stream this frame belongs to, in canonical `res:` form. */
  stream: string;
  type:
    | typeof CONTROL_FRAME_ACCEPTED
    | typeof CONTROL_FRAME_REFUSED
    | typeof CONTROL_FRAME_UNAUTHORIZED;
  at: number;
  /** The principal that wrote. `type:id`, matching `PrincipalRef`. */
  by: string;
  /** The capability the ACL resolved for this writer — null when it resolved none. */
  authorized: string | null;
  command: ControlCommand;
  /** Present exactly on a `command.refused` frame. */
  refusal?: CommandRefusal;
  /**
   * The rung the surface required, present exactly on a `command.unauthorized` frame.
   *
   * `authorized` alone says what the writer held and leaves "held instead of WHAT" unanswerable from
   * the stream — so a reader has to go and find the declaration standing now, which is not the one
   * the refusal was decided against. Recording both makes the frame self-explaining, which is the
   * same property {@link CommandRefusal} has for the safety half: every refusal names the datum it
   * was decided by.
   */
  required?: string;
  /**
   * THE AUTHORIZATION THIS FRAME FINISHES, when something other than a person asked for it — an
   * effect outbox key, and the thing that makes the frame's identity derivable without reading any
   * receiver state.
   *
   * Absent for a person's own PUT, which is a new act every time it is made. Present, it is BOTH
   * the audit answer to "what authorized this command" and the at-most-once key: the row id is
   * derived from this string alone, so a retry after a crash resolves to the frame already on the
   * stream instead of driving the machine a second time. See `command-streams.ts`
   * `causedControlFrameId`.
   */
  cause?: string;
}

// ─── The wire half: what the LIVE path actually carries ──────────────────────

/**
 * THE VERBS THAT MOVE MATTER — the platform's own closed control vocabulary, classified once.
 *
 * This is a platform table and not a per-device declaration, and that asymmetry is deliberate. The
 * ENVELOPE is the device's to declare (nobody else knows what its joints can reach); which of our
 * wire verbs COMMIT MOTION is ours, because a device allowed to answer that question could declare
 * that nothing it does is motion and gate itself out of the gate. The device says how far; the
 * platform says what counts as far.
 *
 * The set is the robot verbs a runtime declares (the simulation engine's `ROBOT_VERBS` that move a
 * joint, `runtime/adapters/sim-engine.js`, and the host's frame-referenced `robot_action`) plus
 * `host-core` `client.ts`'s `printer_*` fabricator verbs. Everything else on that wire — `click`/`type`/`key`
 * (HID on a computer), `exec`/`stream_terminal` (a shell), `camera`/`pick`/`scene_graph`/`snapshot`
 * (observation and editing) — is not this gate's business, and
 * saying so explicitly is what stops someone later inventing `mouse.x` as a bounded quantity.
 */
export const MOTION_VERBS: readonly string[] = [
  // the actuator bus of an arm / a body
  "ctrl",
  "actuator",
  "ik",
  "trajectory",
  "pose",
  "grip",
  "robot_action",
  // the fabricators: request/response, no streaming bus (`out: []`), same gate
  "printer_start",
  "printer_resume",
  "printer_home",
  "printer_set_temp",
  "printer_set_spindle",
  "printer_set_laser",
  "printer_set_feed",
] as const;

/**
 * THE VERBS THAT CAN ONLY TAKE ENERGY OUT, and are therefore never refused.
 *
 * A gate that can refuse a stop is worse than no gate. `printer_pause` and `printer_cancel` reduce
 * what the machine is doing and cannot increase it, so an undeclared control plane — the state in
 * which every motion verb refuses — must not also be the state in which a running machine cannot be
 * stopped. They are listed rather than pattern-matched because "which verbs can only reduce energy"
 * is a safety claim somebody has to make one verb at a time.
 */
export const SAFING_VERBS: readonly string[] = ["printer_pause", "printer_cancel"] as const;

/** Does this wire verb commit motion, i.e. must it pass the receiver's gate? */
export function isMotionVerb(action: string): boolean {
  return MOTION_VERBS.includes(action);
}

/** May this wire verb pass ungated because it can only reduce the machine's energy? */
export function isSafingVerb(action: string): boolean {
  return SAFING_VERBS.includes(action);
}

/** The surface + verb declaration that admits this wire action, or null. Declaration-first. */
export function findDeclaredVerb(
  plane: ControlPlaneDecl,
  action: string,
  channel?: string,
): { surface: ControlSurfaceDecl; verb: CommandVerbDecl } | null {
  for (const surface of plane.surfaces) {
    for (const verb of surface.admits) {
      if (verb.action !== action) continue;
      // A verb that names a channel is admitted only on it. A verb that names none rides any — the
      // fabricators declare `out: []` and their verbs travel on no channel at all.
      if (verb.channel !== undefined && channel !== undefined && verb.channel !== channel) continue;
      return { surface, verb };
    }
  }
  return null;
}

/** Read a dotted path out of a payload. Returns undefined for any segment that is not there. */
function atPath(payload: unknown, segments: readonly string[]): unknown {
  let cur: unknown = payload;
  for (const seg of segments) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

/**
 * THE WIRE PAYLOAD, READ AS A {@link ControlCommand} THROUGH THE RECEIVER'S OWN DECLARATION.
 *
 * Nothing here inspects the payload for numbers. It walks the DECLARED paths and reads exactly
 * those, so a payload field the receiver never declared is not silently carried into the envelope
 * check as an extra quantity — and, equally, is not silently executed either: the transport sends
 * the payload whole, and the gate's job is to decide whether this verb may run at all.
 *
 * A declared path that holds nothing is a REFUSAL rather than an omission. The alternative —
 * dropping it — turns "set the nozzle to 400" into an accepted command that names no nozzle, which
 * passes every bound by naming none of them.
 */
export function wireCommandFor(
  verb: CommandVerbDecl,
  payload: Record<string, unknown>,
): { ok: true; command: ControlCommand } | { ok: false; refusal: CommandRefusal } {
  const quantities: Record<string, CommandQuantity> = {};

  // A lifecycle verb names ITSELF, so the command is not the vacuous empty one. See CommandVerbDecl.
  if (verb.quantities.length === 0) {
    return { ok: true, command: { quantities: { [verb.action]: { value: 1, unit: "command" } } } };
  }

  for (const map of verb.quantities) {
    const segments = map.path.split(".");
    const star = segments.indexOf("*");
    if (star === -1) {
      const raw = atPath(payload, segments);
      if (typeof raw !== "number")
        return { ok: false, refusal: { reason: "quantity_absent", quantity: map.quantity, path: map.path } };
      quantities[map.quantity] = { value: raw, unit: map.unit };
      continue;
    }
    const container = atPath(payload, segments.slice(0, star));
    if (container === null || typeof container !== "object")
      return { ok: false, refusal: { reason: "quantity_absent", quantity: map.quantity, path: map.path } };
    const tail = segments.slice(star + 1);
    const keys = Array.isArray(container)
      ? container.map((_, i) => String(i))
      : Object.keys(container as Record<string, unknown>);
    for (const key of keys) {
      const raw = atPath(container, [key, ...tail]);
      // A wildcard match that is not a number is NOT skipped: the receiver said every member of this
      // map is a setpoint, and one that is not a number is a malformed command, not an absent one.
      const name = map.quantity.replace("*", key);
      if (typeof raw !== "number")
        return { ok: false, refusal: { reason: "quantity_absent", quantity: name, path: `${map.path}` } };
      quantities[name] = { value: raw, unit: map.unit };
    }
  }

  // Every declared map produced nothing — an empty `targets:{}` is a command that moves nothing, and
  // `admitCommand` refuses it as `command_empty` rather than admitting it vacuously.
  return { ok: true, command: { quantities } };
}

/** What the receiver decided about one WIRE command, and the {@link ControlCommand} it was read as. */
export type WireAdmission =
  | { admitted: true; surface: string; command: ControlCommand }
  | { admitted: false; surface: string | null; refusal: CommandRefusal };

/**
 * THE ONE RECEIVER DECISION for a live `{action, payload}` control — the function every actuation
 * path calls, whoever the writer was and whichever door they came through.
 *
 * `plane` is `null` when the receiver declares none, and that REFUSES. It is the single most
 * load-bearing line in this module: a machine with no declared envelope is not a machine with a
 * permissive one, and the moment "undeclared" is allowed to mean "allowed" the entire mechanism is
 * decorative. The refusal names its own reason so an operator sees `control_plane_not_declared`
 * rather than a bound they cannot find.
 *
 * Authorization has ALREADY happened upstream and is not visible here — same separation
 * {@link admitCommand} states: the owner of a machine is refused by an engaged interlock exactly as
 * a renter is.
 */
export function admitWireCommand(
  plane: ControlPlaneDecl | null,
  action: string,
  payload: Record<string, unknown>,
  state: ReceiverState,
  channel?: string,
): WireAdmission {
  if (!plane) return { admitted: false, surface: null, refusal: { reason: "control_plane_not_declared" } };
  const found = findDeclaredVerb(plane, action, channel);
  if (!found)
    return {
      admitted: false,
      surface: null,
      refusal: { reason: "verb_not_declared", action, ...(channel === undefined ? {} : { channel }) },
    };
  const read = wireCommandFor(found.verb, payload);
  if (!read.ok) return { admitted: false, surface: found.surface.name, refusal: read.refusal };
  // A LIFECYCLE VERB is judged by the surface's interlocks and rate bound and by nothing else, and
  // this is how that is said in the vocabulary {@link admitCommand} speaks. The verb's command names
  // itself at a fixed `1 command` (see {@link wireCommandFor}), so the bound appended here admits
  // EXACTLY the command the receiver declared and no other value — it restates the declaration
  // rather than adding a limit, and a surface with `bounds: []` still accepts nothing else.
  //
  // Without it, `printer_start` would be refused `quantity_not_declared` against its own surface,
  // which is a controller refusing a verb it just admitted.
  const judged =
    found.verb.quantities.length === 0
      ? {
          ...found.surface,
          bounds: [
            ...found.surface.bounds,
            { quantity: found.verb.action, unit: "command", min: 1, max: 1 },
          ],
        }
      : found.surface;
  const decision = admitCommand(judged, read.command, state);
  return decision.admitted
    ? { admitted: true, surface: decision.surface, command: read.command }
    : { admitted: false, surface: decision.surface, refusal: decision.refusal };
}
