import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";

/**
 * A small, total predicate language for structured stream observations.
 *
 * This deliberately is not JSONPath, JavaScript, or a regular-expression evaluator. Triggers run on
 * untrusted producer data in hot source/runtime paths, so the language has bounded recursion, bounded
 * wildcard expansion, and only deterministic comparisons. JSON Pointer keeps field addressing
 * substrate-neutral: a detector, ASR model, force sensor, compiler, or document parser can all publish
 * ordinary JSON and use the same matcher.
 */

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export const MAX_PREDICATE_DEPTH = 8;
export const MAX_PREDICATE_NODES = 64;
export const MAX_POINTER_RESULTS = 64;
export const MAX_PROJECTION_ITEMS = 32;
export const MAX_PROJECTION_CHARS = 4_000;
export const MAX_OBSERVATION_DEPTH = 32;
export const MAX_OBSERVATION_NODES = 10_000;
export const OBSERVATION_TEXT_LIMITS = Object.freeze({
  address: 200,
  pointer: 512,
  predicateText: 512,
  jsonString: 16_000,
  jsonKey: 512,
  jsonTotal: 64 * 1_024,
  originRef: 2_048,
  summary: 2_000,
  projectionTemplate: 2_000,
  projectionSeparator: 64,
});

/** Validate JSON iteratively so adversarial nesting cannot overflow Zod/the JS call stack. */
export function isBoundedJsonValue(value: unknown): value is JsonValue {
  const pending: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  const seen = new Set<object>();
  let nodes = 0;
  let textChars = 0;
  while (pending.length) {
    const current = pending.pop()!;
    if (++nodes > MAX_OBSERVATION_NODES || current.depth > MAX_OBSERVATION_DEPTH) return false;
    const item = current.value;
    if (item === null || typeof item === "boolean") continue;
    if (typeof item === "string") {
      textChars += item.length;
      if (
        item.length > OBSERVATION_TEXT_LIMITS.jsonString ||
        textChars > OBSERVATION_TEXT_LIMITS.jsonTotal
      ) {
        return false;
      }
      continue;
    }
    if (typeof item === "number") {
      if (!Number.isFinite(item)) return false;
      continue;
    }
    if (!item || typeof item !== "object" || seen.has(item)) return false;
    seen.add(item);
    if (Array.isArray(item)) {
      for (const child of item) pending.push({ value: child, depth: current.depth + 1 });
      continue;
    }
    for (const [key, child] of Object.entries(item as Record<string, unknown>)) {
      textChars += key.length;
      if (
        key.length > OBSERVATION_TEXT_LIMITS.jsonKey ||
        textChars > OBSERVATION_TEXT_LIMITS.jsonTotal
      ) {
        return false;
      }
      pending.push({ value: child, depth: current.depth + 1 });
    }
  }
  return true;
}

export const JsonValue: z.ZodType<JsonValue> = lazySchema(() => z.custom<JsonValue>(isBoundedJsonValue, {
  message: `must be JSON with at most ${MAX_OBSERVATION_NODES} values and depth ${MAX_OBSERVATION_DEPTH}`,
}));

/** RFC 6901 JSON Pointer with one extension: a `*` segment expands every array item/object value. */
export const ObservationPointer = lazySchema(() => z
  .string()
  .max(OBSERVATION_TEXT_LIMITS.pointer)
  .refine(
    (value) => /^(?:\/(?:[^~]|~[01])*)*$/.test(value),
    "must be an RFC 6901 JSON Pointer (with optional * segments)",
  ));

export type ObservationPredicate =
  | { op: "exists"; path: string }
  | { op: "eq"; path: string; value: JsonValue }
  | { op: "in"; path: string; values: JsonValue[] }
  | { op: "text_contains"; path: string; value: string; caseSensitive?: boolean }
  | { op: "gt" | "gte" | "lt" | "lte"; path: string; value: number }
  | { op: "all" | "any"; predicates: ObservationPredicate[] }
  | { op: "not"; predicate: ObservationPredicate };

const ObservationPredicateNode: z.ZodType<ObservationPredicate> = lazySchema(() => z.lazy(() =>
  z.discriminatedUnion("op", [
    z.object({ op: z.literal("exists"), path: ObservationPointer }).strict(),
    z.object({ op: z.literal("eq"), path: ObservationPointer, value: JsonValue }).strict(),
    z
      .object({
        op: z.literal("in"),
        path: ObservationPointer,
        values: z.array(JsonValue).min(1).max(64),
      })
      .strict(),
    z
      .object({
        op: z.literal("text_contains"),
        path: ObservationPointer,
        value: z.string().min(1).max(OBSERVATION_TEXT_LIMITS.predicateText),
        caseSensitive: z.boolean().optional(),
      })
      .strict(),
    z
      .object({ op: z.literal("gt"), path: ObservationPointer, value: z.number().finite() })
      .strict(),
    z
      .object({ op: z.literal("gte"), path: ObservationPointer, value: z.number().finite() })
      .strict(),
    z
      .object({ op: z.literal("lt"), path: ObservationPointer, value: z.number().finite() })
      .strict(),
    z
      .object({ op: z.literal("lte"), path: ObservationPointer, value: z.number().finite() })
      .strict(),
    z
      .object({
        op: z.literal("all"),
        predicates: z.array(ObservationPredicateNode).min(1).max(MAX_PREDICATE_NODES),
      })
      .strict(),
    z
      .object({
        op: z.literal("any"),
        predicates: z.array(ObservationPredicateNode).min(1).max(MAX_PREDICATE_NODES),
      })
      .strict(),
    z.object({ op: z.literal("not"), predicate: ObservationPredicateNode }).strict(),
  ]),
));

/** Reject adversarial depth/cycles iteratively before Zod enters the recursive union. */
function predicateShapeWithinBounds(value: unknown): boolean {
  const pending: Array<{ value: unknown; depth: number }> = [{ value, depth: 1 }];
  const seen = new Set<object>();
  let nodes = 0;
  while (pending.length) {
    const current = pending.pop()!;
    if (++nodes > MAX_PREDICATE_NODES || current.depth > MAX_PREDICATE_DEPTH) return false;
    if (!current.value || typeof current.value !== "object" || Array.isArray(current.value)) {
      return false;
    }
    if (seen.has(current.value)) return false;
    seen.add(current.value);
    const record = current.value as Record<string, unknown>;
    if (record.op === "all" || record.op === "any") {
      if (
        !Array.isArray(record.predicates) ||
        record.predicates.length < 1 ||
        record.predicates.length > MAX_PREDICATE_NODES
      ) {
        return false;
      }
      for (const child of record.predicates) {
        pending.push({ value: child, depth: current.depth + 1 });
      }
    } else if (record.op === "not") {
      pending.push({ value: record.predicate, depth: current.depth + 1 });
    }
  }
  return true;
}

/** Public schema bounds the raw tree before recursive parsing, so rejection itself is total. */
export const ObservationPredicate: z.ZodType<ObservationPredicate, z.ZodTypeDef, unknown> =
  lazySchema(() => z.preprocess(
    (value) => (predicateShapeWithinBounds(value) ? value : undefined),
    ObservationPredicateNode,
  ));

export const ObservationTransition = lazySchema(() => z.enum(["level", "enter", "exit", "change"]));
export type ObservationTransition = z.infer<typeof ObservationTransition>;

/** One source observation that a derived/transduced event depends on. */
const ObservationAddress = lazySchema(() => z
  .string()
  .trim()
  .min(1)
  .max(OBSERVATION_TEXT_LIMITS.address)
  .refine((value) => value !== "*", "wildcard observation origins are not supported"));
export const ObservationOrigin = lazySchema(() => z
  .object({
    source: z.object({ embodimentId: ObservationAddress, channelId: ObservationAddress }).strict(),
    ref: z
      .string()
      .min(1)
      .max(OBSERVATION_TEXT_LIMITS.originRef)
      .refine((value) => value === value.trim(), "origin ref must not contain edge whitespace"),
    seq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    at: z.number().finite().nonnegative().optional(),
  })
  .strict());
export type ObservationOrigin = z.infer<typeof ObservationOrigin>;

/**
 * Optional envelope for structured producers. Existing streams may keep publishing arbitrary JSON;
 * processors that need causal sampling wrap their value and name the exact source observations used.
 */
export const StructuredObservationEnvelope = lazySchema(() => z
  .object({
    $observation: z
      .object({
        summary: z.string().max(OBSERVATION_TEXT_LIMITS.summary).optional(),
        origins: z.array(ObservationOrigin).max(16).optional(),
      })
      .strict(),
    value: JsonValue,
  })
  .strict());
export type StructuredObservationEnvelope = z.infer<typeof StructuredObservationEnvelope>;

export interface DecodedObservation {
  value: JsonValue;
  summary?: string;
  origins: ObservationOrigin[];
}

/** Interpret the explicit envelope when present; otherwise the entire JSON value is the observation. */
export function decodeObservation(value: unknown): DecodedObservation | null {
  if (!isBoundedJsonValue(value)) return null;
  const record =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, JsonValue>)
      : null;
  if (record && Object.hasOwn(record, "$observation")) {
    const parsedEnvelope = StructuredObservationEnvelope.safeParse(record);
    if (!parsedEnvelope.success) return null;
    return {
      value: parsedEnvelope.data.value,
      summary: parsedEnvelope.data.$observation.summary,
      origins: parsedEnvelope.data.$observation.origins ?? [],
    };
  }
  return { value, origins: [] };
}

function pointerSegments(pointer: string): string[] | null {
  if (pointer === "") return [];
  if (!pointer.startsWith("/")) return null;
  return pointer
    .slice(1)
    .split("/")
    .map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
}

/** Resolve a pointer without consulting prototypes. Wildcards are capped to keep hot-path work bounded. */
export function resolveObservationPointer(value: unknown, pointer: string): unknown[] {
  const segments = pointerSegments(pointer);
  if (!segments) return [];
  let current: unknown[] = [value];
  for (const segment of segments) {
    const next: unknown[] = [];
    for (const candidate of current) {
      if (segment === "*") {
        const values = Array.isArray(candidate)
          ? candidate
          : candidate && typeof candidate === "object"
            ? Object.values(candidate as Record<string, unknown>)
            : [];
        for (const item of values) {
          next.push(item);
          if (next.length >= MAX_POINTER_RESULTS) break;
        }
      } else if (Array.isArray(candidate) && /^(0|[1-9]\d*)$/.test(segment)) {
        const item = candidate[Number(segment)];
        if (item !== undefined) next.push(item);
      } else if (
        candidate &&
        typeof candidate === "object" &&
        Object.prototype.hasOwnProperty.call(candidate, segment)
      ) {
        next.push((candidate as Record<string, unknown>)[segment]);
      }
      if (next.length >= MAX_POINTER_RESULTS) break;
    }
    current = next;
    if (!current.length) break;
  }
  return current.slice(0, MAX_POINTER_RESULTS);
}

function jsonEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length && left.every((value, index) => jsonEqual(value, right[index]))
    );
  }
  if (left && right && typeof left === "object" && typeof right === "object") {
    const leftKeys = Object.keys(left as Record<string, unknown>).sort();
    const rightKeys = Object.keys(right as Record<string, unknown>).sort();
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every(
        (key, index) =>
          key === rightKeys[index] &&
          jsonEqual(
            (left as Record<string, unknown>)[key],
            (right as Record<string, unknown>)[key],
          ),
      )
    );
  }
  return false;
}

/** Evaluate one bounded predicate against a candidate observation. */
export function evaluateObservationPredicate(
  predicate: ObservationPredicate,
  observation: unknown,
): boolean {
  if (predicate.op === "all") {
    return predicate.predicates.every((child) => evaluateObservationPredicate(child, observation));
  }
  if (predicate.op === "any") {
    return predicate.predicates.some((child) => evaluateObservationPredicate(child, observation));
  }
  if (predicate.op === "not")
    return !evaluateObservationPredicate(predicate.predicate, observation);

  if (!("path" in predicate)) return false;
  const values = resolveObservationPointer(observation, predicate.path);
  if (predicate.op === "exists") return values.length > 0;
  if (predicate.op === "eq") return values.some((value) => jsonEqual(value, predicate.value));
  if (predicate.op === "in") {
    return values.some((value) => predicate.values.some((expected) => jsonEqual(value, expected)));
  }
  if (predicate.op === "text_contains") {
    const needle = predicate.caseSensitive ? predicate.value : predicate.value.toLowerCase();
    return values.some((value) => {
      if (typeof value !== "string") return false;
      const haystack = predicate.caseSensitive ? value : value.toLowerCase();
      return haystack.includes(needle);
    });
  }
  if (!("value" in predicate) || typeof predicate.value !== "number") return false;
  return values.some((value) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return false;
    if (predicate.op === "gt") return value > predicate.value;
    if (predicate.op === "gte") return value >= predicate.value;
    if (predicate.op === "lt") return value < predicate.value;
    return value <= predicate.value;
  });
}

export interface ObservationMatchSpec {
  /** Select candidate roots first; `where` pointers are relative to each candidate. Default is root. */
  select?: string;
  where: ObservationPredicate;
  transition?: ObservationTransition;
}

export interface ObservationMatch {
  matched: boolean;
  phase: ObservationTransition;
  candidates: unknown[];
  currentMatched: boolean;
  previousMatched: boolean;
}

function matchingCandidates(spec: ObservationMatchSpec, value: unknown): unknown[] {
  if (value === undefined) return [];
  return resolveObservationPointer(value, spec.select ?? "").filter((candidate) =>
    evaluateObservationPredicate(spec.where, candidate),
  );
}

/** Evaluate level/edge semantics using the current and immediately previous value of this exact stream. */
export function matchObservation(
  spec: ObservationMatchSpec,
  currentValue: unknown,
  previousValue?: unknown,
): ObservationMatch {
  const current = matchingCandidates(spec, currentValue);
  const previous = matchingCandidates(spec, previousValue);
  const currentMatched = current.length > 0;
  const previousMatched = previous.length > 0;
  const phase = spec.transition ?? "level";
  const matched =
    phase === "level"
      ? currentMatched
      : phase === "enter"
        ? currentMatched && !previousMatched
        : phase === "exit"
          ? !currentMatched && previousMatched
          : previousValue !== undefined && currentMatched !== previousMatched;
  return {
    matched,
    phase,
    candidates: phase === "exit" || (!currentMatched && previousMatched) ? previous : current,
    currentMatched,
    previousMatched,
  };
}

export const ObservationProjection = lazySchema(() => z
  .object({
    /** `{{field}}` placeholders are resolved from `fields`; built-ins are source/ref/seq/at/phase. */
    template: z.string().min(1).max(OBSERVATION_TEXT_LIMITS.projectionTemplate),
    fields: z.record(ObservationPointer).default({}),
    separator: z.string().max(OBSERVATION_TEXT_LIMITS.projectionSeparator).default("\n"),
    maxItems: z.number().int().min(1).max(MAX_PROJECTION_ITEMS).default(8),
    maxChars: z.number().int().min(64).max(MAX_PROJECTION_CHARS).default(2_000),
  })
  .strict()
  .superRefine((projection, ctx) => {
    const names = Object.keys(projection.fields);
    if (names.length > 32) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "projection exceeds 32 fields" });
    }
    for (const name of names) {
      if (!/^[A-Za-z0-9_.-]+$/.test(name)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `projection field ${JSON.stringify(name)} is not a valid placeholder name`,
        });
      }
    }
  }));
export type ObservationProjection = z.infer<typeof ObservationProjection>;

export interface ProjectionContext {
  source?: { embodimentId: string; channelId: string };
  ref?: string;
  seq?: number;
  at?: number;
  phase?: string;
}

function displayValue(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

/** Render only declared fields; arbitrary payload keys can never become template syntax or code. */
export function renderObservationProjection(
  input: z.input<typeof ObservationProjection>,
  candidates: readonly unknown[],
  context: ProjectionContext = {},
): string {
  const projection = ObservationProjection.parse(input);
  const builtins: Record<string, unknown> = {
    "source.embodimentId": context.source?.embodimentId,
    "source.channelId": context.source?.channelId,
    ref: context.ref,
    seq: context.seq,
    at: context.at,
    phase: context.phase,
  };
  const values = candidates.length ? candidates : [null];
  const lines = values.slice(0, projection.maxItems).map((candidate) => {
    const fields: Record<string, unknown> = { ...builtins };
    for (const [name, pointer] of Object.entries(projection.fields)) {
      fields[name] = resolveObservationPointer(candidate, pointer)[0];
    }
    return projection.template.replace(/\{\{([A-Za-z0-9_.-]+)\}\}/g, (_whole, name: string) =>
      displayValue(fields[name]),
    );
  });
  const joined = lines.join(projection.separator);
  return joined.length <= projection.maxChars
    ? joined
    : `${joined.slice(0, Math.max(0, projection.maxChars - 12))}…(truncated)`;
}
