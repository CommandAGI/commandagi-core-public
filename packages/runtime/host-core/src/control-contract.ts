import type { ControlSpec } from "./protocol.js";

type Schema = Record<string, unknown>;

export interface MergedControlSpecs {
  controls: ControlSpec[];
  /** A conflicted address is omitted entirely: advertising a weakened union would be unsafe. */
  conflicts: string[];
}

function record(value: unknown): Schema | undefined {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? (value as Schema)
    : undefined;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const obj = record(value);
  if (!obj) return JSON.stringify(value);
  return `{${Object.keys(obj)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(obj[key])}`)
    .join(",")}}`;
}

/** Resolve either a root payload schema or an action-keyed schema map to one exact action schema. */
export function schemaForControlAction(spec: ControlSpec, action: string): unknown {
  const root = record(spec.payloadSchema);
  if (!root) return undefined;
  const entries = Object.entries(root);
  const isActionMap =
    entries.length > 0 &&
    entries.every(([key, schema]) => spec.actions.includes(key) && !!record(schema));
  return isActionMap ? root[action] : root;
}

/**
 * Merge independently installed executors sharing a wire address without dropping metadata.
 * Duplicate action schemas must be identical. A disagreement poisons the whole address, because a
 * caller cannot know which executor's contract would win after dispatch.
 */
export function mergeControlSpecs(specs: readonly ControlSpec[]): MergedControlSpecs {
  const byChannel = new Map<
    string,
    {
      actions: string[];
      labels: string[];
      kinds: string[];
      schemas: Map<string, unknown>;
      poisoned: boolean;
    }
  >();
  const conflicts: string[] = [];
  for (const spec of specs) {
    const channelId = spec.channelId.trim();
    const actions = [
      ...new Set(spec.actions.map((action) => action.trim()).filter(Boolean)),
    ].filter((action) => action !== "*");
    if (!channelId || !actions.length) continue;
    const entry = byChannel.get(channelId) ?? {
      actions: [],
      labels: [],
      kinds: [],
      schemas: new Map<string, unknown>(),
      poisoned: false,
    };
    byChannel.set(channelId, entry);
    if (spec.label?.trim() && !entry.labels.includes(spec.label.trim()))
      entry.labels.push(spec.label.trim());
    if (spec.kind?.trim() && !entry.kinds.includes(spec.kind.trim()))
      entry.kinds.push(spec.kind.trim());
    for (const action of actions) {
      if (!entry.actions.includes(action)) entry.actions.push(action);
      const incoming = schemaForControlAction(spec, action);
      if (incoming === undefined) continue;
      const prior = entry.schemas.get(action);
      if (prior !== undefined && canonical(prior) !== canonical(incoming)) {
        entry.poisoned = true;
        conflicts.push(`${channelId}:${action}`);
      } else {
        entry.schemas.set(action, incoming);
      }
    }
  }

  const controls: ControlSpec[] = [];
  for (const [channelId, entry] of byChannel) {
    if (entry.kinds.length > 1) {
      entry.poisoned = true;
      conflicts.push(`${channelId}:kind`);
    }
    if (entry.poisoned) continue;
    const payloadSchema = Object.fromEntries(
      entry.actions
        .filter((action) => entry.schemas.has(action))
        .map((action) => [action, entry.schemas.get(action)]),
    );
    controls.push({
      channelId,
      actions: entry.actions,
      ...(entry.kinds.length === 1 ? { kind: entry.kinds[0] } : {}),
      ...(entry.labels.length ? { label: entry.labels.join(" · ") } : {}),
      ...(Object.keys(payloadSchema).length ? { payloadSchema } : {}),
    });
  }
  return { controls, conflicts: [...new Set(conflicts)] };
}

function deepEqual(left: unknown, right: unknown): boolean {
  return canonical(left) === canonical(right);
}

function validate(schemaValue: unknown, value: unknown): boolean {
  const schema = record(schemaValue);
  if (!schema) return false;
  if (schema.const !== undefined && !deepEqual(value, schema.const)) return false;
  if (Array.isArray(schema.enum) && !schema.enum.some((candidate) => deepEqual(candidate, value)))
    return false;
  switch (schema.type) {
    case undefined:
      break;
    case "null":
      if (value !== null) return false;
      break;
    case "boolean":
      if (typeof value !== "boolean") return false;
      break;
    case "string": {
      if (typeof value !== "string") return false;
      const min = typeof schema.minLength === "number" ? schema.minLength : undefined;
      const max = typeof schema.maxLength === "number" ? schema.maxLength : undefined;
      if (min !== undefined && value.length < min) return false;
      if (max !== undefined && value.length > max) return false;
      break;
    }
    case "number":
    case "integer": {
      if (typeof value !== "number" || !Number.isFinite(value)) return false;
      if (schema.type === "integer" && !Number.isInteger(value)) return false;
      const min = typeof schema.minimum === "number" ? schema.minimum : undefined;
      const max = typeof schema.maximum === "number" ? schema.maximum : undefined;
      if (min !== undefined && value < min) return false;
      if (max !== undefined && value > max) return false;
      break;
    }
    case "array": {
      if (!Array.isArray(value)) return false;
      const min = typeof schema.minItems === "number" ? schema.minItems : undefined;
      const max = typeof schema.maxItems === "number" ? schema.maxItems : undefined;
      if (min !== undefined && value.length < min) return false;
      if (max !== undefined && value.length > max) return false;
      if (schema.items !== undefined && !value.every((item) => validate(schema.items, item)))
        return false;
      break;
    }
    case "object": {
      const obj = record(value);
      if (!obj) return false;
      const properties = record(schema.properties) ?? {};
      const required = Array.isArray(schema.required)
        ? schema.required.filter((key): key is string => typeof key === "string")
        : [];
      if (required.some((key) => !Object.prototype.hasOwnProperty.call(obj, key))) return false;
      if (schema.additionalProperties === false) {
        for (const key of Object.keys(obj)) if (!(key in properties)) return false;
      }
      for (const [key, propertySchema] of Object.entries(properties)) {
        if (Object.prototype.hasOwnProperty.call(obj, key) && !validate(propertySchema, obj[key]))
          return false;
      }
      break;
    }
    default:
      return false;
  }
  return true;
}

/** Validate the semantic payload; the transport address (`channelId`) is deliberately excluded. */
export function validateControlPayload(
  spec: ControlSpec,
  action: string,
  payload: Record<string, unknown>,
): boolean {
  if (!spec.actions.includes(action)) return false;
  const schema = schemaForControlAction(spec, action);
  if (schema === undefined) return true;
  const { channelId: _address, ...semanticPayload } = payload;
  return validate(schema, semanticPayload);
}
