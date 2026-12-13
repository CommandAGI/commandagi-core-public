/**
 * Runtime-side scheduling for stream-source triggers.
 *
 * This module deliberately has no runtime dependencies. Capture hosts include phones, desktop
 * daemons, robots, and the standalone simulation service; all of them need the same cadence rules
 * without importing the schema/LLM half of core. The durable trigger remains authoritative. This
 * gate suppresses only resampleable visual snapshots governed by on-change rules and identifies
 * periodic / structured-match triggers that fired beside the source. These annotations never make
 * a shared structured stream lossy: a nonmatching sample still crosses. Evaluation receipts are
 * diagnostic only; the authoritative hub still evaluates the received value independently.
 */

import {
  matchObservation,
  ObservationPointer,
  ObservationPredicate as ObservationPredicateSchema,
  ObservationTransition as ObservationTransitionSchema,
  type ObservationPredicate,
  type ObservationTransition,
} from "./observation-match";

export const MAX_RUNTIME_SOURCE_TRIGGERS = 1_024;
const MAX_ADDRESS_CHARS = 200;
const MAX_TRIGGER_ID_CHARS = 200;
const MIN_INTERVAL_MS = 16;

export interface SourceTriggerRef {
  embodimentId: string;
  channelId: string;
}

export interface RuntimeSourceTrigger {
  /** Durable trigger identity. A fire is evidence only when the hub can find the row it names. */
  id: string;
  enabled: boolean;
  plane: "control" | "data";
  condition: {
    kind: string;
    source?: SourceTriggerRef;
    sensitivity?: number;
    minIntervalMs?: number;
    everyMs?: number;
    select?: string;
    where?: ObservationPredicate;
    transition?: ObservationTransition;
    cooldownMs?: number;
    [key: string]: unknown;
  };
  /** A periodic condition gets its source from the sample effect. */
  effect?: {
    kind: string;
    source?: SourceTriggerRef;
    into?: unknown;
    [key: string]: unknown;
  };
  /** Lets a reconnect continue the durable cadence instead of spuriously firing immediately. */
  lastFiredAt?: number;
}

export interface SourceGateDecision {
  emit: boolean;
  /** Periodic clocks that became due on this sample. The receiver must revalidate each durable row. */
  firedTriggerIds: string[];
  /** Predicates this source actually evaluated, including nonmatches; diagnostic, never authority. */
  evaluatedTriggerIds: string[];
}

type SourceRule =
  | {
      key: string;
      id: string;
      kind: "on_change";
      sensitivity: number;
      minIntervalMs: number;
      lastFiredAt: number;
    }
  | {
      key: string;
      id: string;
      kind: "periodic";
      everyMs: number;
      lastFiredAt: number;
    }
  | {
      key: string;
      id: string;
      kind: "on_match";
      select?: string;
      where: ObservationPredicate;
      transition: ObservationTransition;
      cooldownMs: number;
      lastFiredAt: number;
    };

/** Resolve the stream a runtime can locally schedule, if this trigger has one. */
export function runtimeTriggerSource(trigger: RuntimeSourceTrigger): SourceTriggerRef | null {
  if (trigger.condition.kind === "on_change") return trigger.condition.source ?? null;
  if (trigger.condition.kind === "on_match") return trigger.condition.source ?? null;
  if (trigger.condition.kind === "periodic" && trigger.effect?.kind === "sample") {
    return trigger.effect.source ?? null;
  }
  return null;
}

function finiteNonNegative(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function boundedAddress(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value === value.trim() &&
    value.length > 0 &&
    value.length <= MAX_ADDRESS_CHARS &&
    value !== "*"
  );
}

function boundedTriggerId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value === value.trim() &&
    value.length > 0 &&
    value.length <= MAX_TRIGGER_ID_CHARS
  );
}

function wholeAtLeast(value: unknown, minimum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;
}

function exactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = new Set(Object.keys(value));
  return (
    required.every((key) => keys.has(key)) &&
    [...keys].every((key) => required.includes(key) || optional.includes(key))
  );
}

/**
 * Union scheduler for every locally-addressable source trigger.
 *
 * Rules remain independent. Combining the lowest sensitivity with the shortest debounce would invent
 * a trigger nobody configured, so each on-change subscription keeps its own last-fire clock. Periodic
 * triggers annotate due samples with their ids but never suppress baseline transport; otherwise an
 * incremental/event publisher could be drained into silence between ticks. Unlike on-change
 * conditions, periodic due-ness cannot be reconstructed from a stream delta at the hub.
 */
export class SourceTriggerGate {
  private rules = new Map<string, SourceRule[]>();
  private lastFiredByKey = new Map<string, number>();
  private lastValueByChannel = new Map<string, unknown>();

  setTriggers(triggers: RuntimeSourceTrigger[], embodimentId?: string): void {
    const next = new Map<string, SourceRule[]>();
    const nextLastFiredByKey = new Map<string, number>();

    // A replacement declaration is one authority unit. Never authorize an arbitrary prefix of an
    // oversized list, and clear the former rules rather than accidentally retaining stale authority.
    if (
      !Array.isArray(triggers) ||
      triggers.length > MAX_RUNTIME_SOURCE_TRIGGERS ||
      (embodimentId !== undefined && !boundedAddress(embodimentId))
    ) {
      this.rules = next;
      this.lastFiredByKey.clear();
      this.lastValueByChannel.clear();
      return;
    }

    for (const candidate of triggers) {
      if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
        this.clear();
        return;
      }
      const trigger = candidate as RuntimeSourceTrigger;
      if (
        !trigger.condition ||
        typeof trigger.condition !== "object" ||
        Array.isArray(trigger.condition)
      ) {
        this.clear();
        return;
      }
      if (trigger.enabled === false) continue;
      if (trigger.enabled !== true || (trigger.plane !== "control" && trigger.plane !== "data")) {
        this.clear();
        return;
      }
      const source = runtimeTriggerSource(trigger);
      if (
        !source ||
        !boundedAddress(source.embodimentId) ||
        !boundedAddress(source.channelId) ||
        (embodimentId !== undefined && source.embodimentId !== embodimentId) ||
        !boundedTriggerId(trigger.id)
      ) {
        this.clear();
        return;
      }
      const condition = trigger.condition;
      if (
        condition.kind !== "on_change" &&
        condition.kind !== "on_match" &&
        condition.kind !== "periodic"
      ) {
        this.clear();
        return;
      }
      const exactCondition =
        condition.kind === "on_change"
          ? exactKeys(condition, ["kind", "source", "sensitivity"], ["minIntervalMs"])
          : condition.kind === "on_match"
            ? exactKeys(
                condition,
                ["kind", "source", "where"],
                ["select", "transition", "cooldownMs"],
              )
            : exactKeys(condition, ["kind", "everyMs"]);
      const parsedWhere =
        condition.kind === "on_match"
          ? ObservationPredicateSchema.safeParse(condition.where)
          : undefined;
      const parsedSelect =
        condition.kind === "on_match" && condition.select !== undefined
          ? ObservationPointer.safeParse(condition.select)
          : undefined;
      const parsedTransition =
        condition.kind === "on_match"
          ? ObservationTransitionSchema.safeParse(condition.transition ?? "level")
          : undefined;
      const validCooldown =
        condition.kind !== "on_match" ||
        condition.cooldownMs === undefined ||
        (typeof condition.cooldownMs === "number" &&
          Number.isInteger(condition.cooldownMs) &&
          Number.isSafeInteger(condition.cooldownMs) &&
          condition.cooldownMs >= 0);
      const validCadence =
        condition.kind === "on_change"
          ? typeof condition.sensitivity === "number" &&
            Number.isFinite(condition.sensitivity) &&
            condition.sensitivity >= 0 &&
            condition.sensitivity <= 1 &&
            (condition.minIntervalMs === undefined ||
              wholeAtLeast(condition.minIntervalMs, MIN_INTERVAL_MS))
          : condition.kind === "periodic"
            ? wholeAtLeast(condition.everyMs, MIN_INTERVAL_MS)
            : true;
      if (
        (parsedWhere && !parsedWhere.success) ||
        (parsedSelect && !parsedSelect.success) ||
        (parsedTransition && !parsedTransition.success) ||
        !exactCondition ||
        !validCooldown ||
        !validCadence
      ) {
        this.clear();
        return;
      }
      const key = trigger.id;
      const durableLastFiredAt = finiteNonNegative(trigger.lastFiredAt, 0);
      const lastFiredAt = Math.max(this.lastFiredByKey.get(key) ?? 0, durableLastFiredAt);
      nextLastFiredByKey.set(key, lastFiredAt);

      const rule: SourceRule =
        condition.kind === "on_change"
          ? {
              key,
              id: trigger.id,
              kind: "on_change",
              sensitivity: condition.sensitivity!,
              minIntervalMs: condition.minIntervalMs ?? 0,
              lastFiredAt,
            }
          : condition.kind === "on_match"
            ? {
                key,
                id: trigger.id,
                kind: "on_match",
                select: parsedSelect?.data,
                where: parsedWhere!.data,
                transition: parsedTransition!.data,
                cooldownMs: condition.cooldownMs ?? 0,
                lastFiredAt,
              }
            : {
                key,
                id: trigger.id,
                kind: "periodic",
                everyMs: condition.everyMs!,
                lastFiredAt,
              };
      const channelRules = next.get(source.channelId) ?? [];
      channelRules.push(rule);
      next.set(source.channelId, channelRules);
    }

    this.rules = next;
    this.lastFiredByKey = nextLastFiredByKey;
    for (const channelId of this.lastValueByChannel.keys()) {
      if (!next.get(channelId)?.some((rule) => rule.kind === "on_match")) {
        this.lastValueByChannel.delete(channelId);
      }
    }
  }

  private clear(): void {
    this.rules.clear();
    this.lastFiredByKey.clear();
    this.lastValueByChannel.clear();
  }

  /** Whether transmission of this channel is governed by at least one source trigger. */
  hasGate(channelId: string): boolean {
    return (this.rules.get(channelId)?.length ?? 0) > 0;
  }

  /**
   * Evaluate one freshly-produced sample. `changeScore` is optional because not every source can
   * cheaply compare artifacts. In that case on-change rules fail open to the hub evaluator. Periodic
   * rules attach due ids at their exact cadence without dropping non-due baseline samples.
   */
  gate(channelId: string, now: number, changeScore?: number, value?: unknown): SourceGateDecision {
    const rules = this.rules.get(channelId);
    if (!rules?.length) return { emit: true, firedTriggerIds: [], evaluatedTriggerIds: [] };

    let emit = false;
    let hasOnChange = false;
    const firedTriggerIds: string[] = [];
    const evaluatedTriggerIds: string[] = [];
    const previousValue = this.lastValueByChannel.get(channelId);
    for (const rule of rules) {
      if (rule.kind === "on_change") {
        hasOnChange = true;
        // No trustworthy local delta: preserve the sample and let the hub's general artifact scorer
        // decide. Dropping it would silently turn an arbitrary data source into a visual-only system.
        const changed = changeScore == null || changeScore >= rule.sensitivity;
        const debounceElapsed =
          rule.lastFiredAt === 0 || now - rule.lastFiredAt >= rule.minIntervalMs;
        if (!changed || !debounceElapsed) continue;
        emit = true;
        rule.lastFiredAt = now;
        this.lastFiredByKey.set(rule.key, now);
        continue;
      }

      if (rule.kind === "on_match") {
        // No parsed structured value means this host cannot evaluate the predicate. Omit the receipt
        // and let the hub's bounded decoder/evaluator take over; never turn inability into nonmatch.
        if (value === undefined) continue;
        evaluatedTriggerIds.push(rule.id);
        const match = matchObservation(
          {
            select: rule.select,
            where: rule.where,
            transition: rule.transition,
          },
          value,
          previousValue,
        );
        const cooldownElapsed = rule.lastFiredAt === 0 || now - rule.lastFiredAt >= rule.cooldownMs;
        if (match.matched && cooldownElapsed) {
          rule.lastFiredAt = now;
          this.lastFiredByKey.set(rule.key, now);
          firedTriggerIds.push(rule.id);
        }
        continue;
      }

      const due = rule.lastFiredAt === 0 || now - rule.lastFiredAt >= rule.everyMs;
      if (!due) continue;
      emit = true;
      rule.lastFiredAt = now;
      this.lastFiredByKey.set(rule.key, now);
      firedTriggerIds.push(rule.id);
    }

    // Only a scored, resampleable on-change snapshot may suppress baseline transport. An unscored
    // stream (including incremental/event data) fails open, and a periodic clock by itself only
    // annotates due samples — it never drains shared transport between ticks.
    if (!hasOnChange || changeScore == null) emit = true;
    if (value !== undefined) this.lastValueByChannel.set(channelId, value);
    return { emit, firedTriggerIds, evaluatedTriggerIds };
  }
}
