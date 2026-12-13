/** Dependency-free source trigger gate for the standalone JavaScript browser producer. */

export const MAX_RUNTIME_SOURCE_TRIGGERS = 1024;
const MAX_ADDRESS_CHARS = 200;
const MAX_TRIGGER_ID_CHARS = 200;
const MAX_PREDICATE_NODES = 64;
const MAX_PREDICATE_DEPTH = 8;
const MAX_JSON_NODES = 10_000;
const MAX_JSON_DEPTH = 32;
const MAX_JSON_STRING_CHARS = 16_000;
const MAX_JSON_KEY_CHARS = 512;
const MAX_JSON_TOTAL_CHARS = 64 * 1024;

const boundedAddress = (value) =>
  typeof value === "string" &&
  value === value.trim() &&
  value.length > 0 &&
  value.length <= MAX_ADDRESS_CHARS &&
  value !== "*";

function boundedJson(value) {
  const pending = [{ value, depth: 0 }];
  const seen = new Set();
  let nodes = 0;
  let text = 0;
  while (pending.length) {
    const current = pending.pop();
    if (++nodes > MAX_JSON_NODES || current.depth > MAX_JSON_DEPTH) return false;
    const item = current.value;
    if (item === null || typeof item === "boolean") continue;
    if (typeof item === "number") {
      if (!Number.isFinite(item)) return false;
      continue;
    }
    if (typeof item === "string") {
      text += item.length;
      if (item.length > MAX_JSON_STRING_CHARS || text > MAX_JSON_TOTAL_CHARS) return false;
      continue;
    }
    if (!item || typeof item !== "object" || seen.has(item)) return false;
    seen.add(item);
    if (Array.isArray(item)) {
      for (const child of item) pending.push({ value: child, depth: current.depth + 1 });
    } else {
      for (const [key, child] of Object.entries(item)) {
        text += key.length;
        if (key.length > MAX_JSON_KEY_CHARS || text > MAX_JSON_TOTAL_CHARS) return false;
        pending.push({ value: child, depth: current.depth + 1 });
      }
    }
  }
  return true;
}

function decodedObservation(value) {
  if (!boundedJson(value)) return { ok: false };
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Object.hasOwn(value, "$observation")
  ) {
    return { ok: true, value };
  }
  if (!exactKeys(value, ["$observation", "value"])) return { ok: false };
  const metadata = value.$observation;
  if (
    !metadata ||
    typeof metadata !== "object" ||
    Array.isArray(metadata) ||
    !exactKeys(metadata, [], ["summary", "origins"])
  )
    return { ok: false };
  if (
    metadata.summary !== undefined &&
    (typeof metadata.summary !== "string" || metadata.summary.length > 2000)
  )
    return { ok: false };
  if (
    metadata.origins !== undefined &&
    (!Array.isArray(metadata.origins) ||
      metadata.origins.length > 16 ||
      !metadata.origins.every(validOrigin))
  )
    return { ok: false };
  return { ok: true, value: value.value };
}

function pointerValid(pointer) {
  return (
    typeof pointer === "string" && pointer.length <= 512 && /^(?:\/(?:[^~]|~[01])*)*$/.test(pointer)
  );
}

function exactKeys(value, required, optional = []) {
  const allowed = new Set([...required, ...optional]);
  const keys = Object.keys(value);
  return (
    required.every((key) => Object.hasOwn(value, key)) && keys.every((key) => allowed.has(key))
  );
}

function validOrigin(origin) {
  if (
    !origin ||
    typeof origin !== "object" ||
    Array.isArray(origin) ||
    !exactKeys(origin, ["source", "ref"], ["seq", "at"])
  )
    return false;
  const source = origin.source;
  return (
    source &&
    typeof source === "object" &&
    !Array.isArray(source) &&
    exactKeys(source, ["embodimentId", "channelId"]) &&
    boundedAddress(source.embodimentId) &&
    boundedAddress(source.channelId) &&
    typeof origin.ref === "string" &&
    origin.ref.length <= 2048 &&
    (origin.seq === undefined || (Number.isSafeInteger(origin.seq) && origin.seq >= 0)) &&
    (origin.at === undefined || (typeof origin.at === "number" && Number.isFinite(origin.at)))
  );
}

function predicateValid(root) {
  const pending = [{ value: root, depth: 1 }];
  const seen = new Set();
  let nodes = 0;
  while (pending.length) {
    const { value, depth } = pending.pop();
    if (
      ++nodes > MAX_PREDICATE_NODES ||
      depth > MAX_PREDICATE_DEPTH ||
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      seen.has(value)
    )
      return false;
    seen.add(value);
    if (value.op === "all" || value.op === "any") {
      if (
        !exactKeys(value, ["op", "predicates"]) ||
        !Array.isArray(value.predicates) ||
        value.predicates.length < 1 ||
        value.predicates.length > MAX_PREDICATE_NODES
      )
        return false;
      for (const child of value.predicates) pending.push({ value: child, depth: depth + 1 });
      continue;
    }
    if (value.op === "not") {
      if (!exactKeys(value, ["op", "predicate"])) return false;
      pending.push({ value: value.predicate, depth: depth + 1 });
      continue;
    }
    if (!pointerValid(value.path)) return false;
    if (value.op === "exists") {
      if (!exactKeys(value, ["op", "path"])) return false;
    } else if (value.op === "eq") {
      if (!exactKeys(value, ["op", "path", "value"]) || !boundedJson(value.value)) return false;
    } else if (value.op === "in") {
      if (
        !exactKeys(value, ["op", "path", "values"]) ||
        !Array.isArray(value.values) ||
        value.values.length < 1 ||
        value.values.length > 64 ||
        !value.values.every(boundedJson)
      )
        return false;
    } else if (value.op === "text_contains") {
      if (
        !exactKeys(value, ["op", "path", "value"], ["caseSensitive"]) ||
        typeof value.value !== "string" ||
        value.value.length < 1 ||
        value.value.length > 512 ||
        (value.caseSensitive !== undefined && typeof value.caseSensitive !== "boolean")
      )
        return false;
    } else if (
      !["gt", "gte", "lt", "lte"].includes(value.op) ||
      !exactKeys(value, ["op", "path", "value"]) ||
      typeof value.value !== "number" ||
      !Number.isFinite(value.value)
    ) {
      return false;
    }
  }
  return true;
}

function resolvePointer(value, pointer) {
  if (!pointerValid(pointer)) return [];
  if (!pointer) return [value];
  let current = [value];
  for (const segment of pointer
    .slice(1)
    .split("/")
    .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))) {
    const next = [];
    for (const candidate of current) {
      if (segment === "*") {
        const values = Array.isArray(candidate)
          ? candidate
          : candidate && typeof candidate === "object"
            ? Object.values(candidate)
            : [];
        for (const item of values) {
          next.push(item);
          if (next.length >= 64) break;
        }
      } else if (Array.isArray(candidate) && /^(0|[1-9]\d*)$/.test(segment)) {
        if (Number(segment) < candidate.length) next.push(candidate[Number(segment)]);
      } else if (candidate && typeof candidate === "object" && Object.hasOwn(candidate, segment)) {
        next.push(candidate[segment]);
      }
      if (next.length >= 64) break;
    }
    current = next;
    if (!current.length) break;
  }
  return current;
}

function jsonEqual(left, right) {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right))
    return (
      left.length === right.length && left.every((value, index) => jsonEqual(value, right[index]))
    );
  if (
    left &&
    right &&
    typeof left === "object" &&
    typeof right === "object" &&
    !Array.isArray(left) &&
    !Array.isArray(right)
  ) {
    const lk = Object.keys(left).sort();
    const rk = Object.keys(right).sort();
    return (
      lk.length === rk.length &&
      lk.every((key, index) => key === rk[index] && jsonEqual(left[key], right[key]))
    );
  }
  return false;
}

function evaluate(predicate, observation) {
  if (predicate.op === "all")
    return predicate.predicates.every((child) => evaluate(child, observation));
  if (predicate.op === "any")
    return predicate.predicates.some((child) => evaluate(child, observation));
  if (predicate.op === "not") return !evaluate(predicate.predicate, observation);
  const values = resolvePointer(observation, predicate.path);
  if (predicate.op === "exists") return values.length > 0;
  if (predicate.op === "eq") return values.some((value) => jsonEqual(value, predicate.value));
  if (predicate.op === "in")
    return values.some((value) => predicate.values.some((item) => jsonEqual(value, item)));
  if (predicate.op === "text_contains") {
    const needle = predicate.caseSensitive ? predicate.value : predicate.value.toLowerCase();
    return values.some(
      (value) =>
        typeof value === "string" &&
        (predicate.caseSensitive ? value : value.toLowerCase()).includes(needle),
    );
  }
  return values.some((value) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return false;
    return predicate.op === "gt"
      ? value > predicate.value
      : predicate.op === "gte"
        ? value >= predicate.value
        : predicate.op === "lt"
          ? value < predicate.value
          : value <= predicate.value;
  });
}

function match(condition, current, previous, hasPrevious) {
  const selected = resolvePointer(current, condition.select ?? "");
  const prior = hasPrevious ? resolvePointer(previous, condition.select ?? "") : [];
  const currentMatch = selected.some((value) => evaluate(condition.where, value));
  const previousMatch = prior.some((value) => evaluate(condition.where, value));
  const transition = condition.transition ?? "level";
  if (transition === "enter") return currentMatch && !previousMatch;
  if (transition === "exit") return !currentMatch && previousMatch;
  if (transition === "change") return hasPrevious && currentMatch !== previousMatch;
  return currentMatch;
}

function triggerSource(trigger) {
  const condition = trigger?.condition;
  if (condition?.kind === "on_change" || condition?.kind === "on_match") return condition.source;
  return condition?.kind === "periodic" && trigger?.effect?.kind === "sample"
    ? trigger.effect.source
    : null;
}

export function frameChangeScore(previous, current) {
  if (previous === current) return 0;
  const largest = Math.max(previous.length, current.length, 1);
  const smallest = Math.min(previous.length, current.length);
  const lengthDelta = Math.abs(previous.length - current.length) / largest;
  const samples = Math.min(1024, smallest);
  if (!samples) return 1;
  let different = 0;
  for (let index = 0; index < samples; index++) {
    const offset = Math.floor((index * smallest) / samples);
    if (previous[offset] !== current[offset]) different++;
  }
  return Math.min(1, lengthDelta + (different / samples) * (1 - lengthDelta));
}

export class SourceTriggerGate {
  #rules = new Map();
  #lastFired = new Map();
  #lastValue = new Map();
  #lastFrame = new Map();

  setTriggers(raw, embodimentId) {
    const next = new Map();
    if (
      !boundedAddress(embodimentId) ||
      !Array.isArray(raw) ||
      raw.length > MAX_RUNTIME_SOURCE_TRIGGERS
    ) {
      this.#rules = next;
      this.#lastFired.clear();
      this.#lastValue.clear();
      this.#lastFrame.clear();
      return;
    }
    let invalid = false;
    raw.forEach((trigger) => {
      if (invalid) return;
      if (!trigger || typeof trigger !== "object" || Array.isArray(trigger)) {
        invalid = true;
        return;
      }
      if (!trigger.condition || typeof trigger.condition !== "object" || Array.isArray(trigger.condition)) {
        invalid = true;
        return;
      }
      if (trigger.enabled === false) return;
      if (trigger.enabled !== true || !["control", "data"].includes(trigger.plane)) {
        invalid = true;
        return;
      }
      const source = triggerSource(trigger);
      if (
        !source ||
        !boundedAddress(source.embodimentId) ||
        !boundedAddress(source.channelId) ||
        source.embodimentId !== embodimentId
      ) {
        invalid = true;
        return;
      }
      if (
        typeof trigger.id !== "string" ||
        trigger.id !== trigger.id.trim() ||
        !trigger.id ||
        trigger.id.length > MAX_TRIGGER_ID_CHARS
      ) {
        invalid = true;
        return;
      }
      const condition = trigger.condition;
      if (condition.kind === "on_change") {
        if (
          !exactKeys(condition, ["kind", "source", "sensitivity"], ["minIntervalMs"]) ||
          typeof condition.sensitivity !== "number" ||
          !Number.isFinite(condition.sensitivity) ||
          condition.sensitivity < 0 ||
          condition.sensitivity > 1 ||
          (condition.minIntervalMs !== undefined &&
            (!Number.isSafeInteger(condition.minIntervalMs) || condition.minIntervalMs < 16))
        ) {
          invalid = true;
          return;
        }
      } else if (condition.kind === "periodic") {
        if (
          !exactKeys(condition, ["kind", "everyMs"]) ||
          !Number.isSafeInteger(condition.everyMs) ||
          condition.everyMs < 16
        ) {
          invalid = true;
          return;
        }
      } else if (condition.kind === "on_match") {
        if (
          !exactKeys(
            condition,
            ["kind", "source", "where"],
            ["select", "transition", "cooldownMs"],
          ) ||
          !predicateValid(condition.where) ||
          (condition.select !== undefined && !pointerValid(condition.select)) ||
          !["level", "enter", "exit", "change"].includes(condition.transition ?? "level") ||
          (condition.cooldownMs !== undefined &&
            (!Number.isSafeInteger(condition.cooldownMs) || condition.cooldownMs < 0))
        ) {
          invalid = true;
          return;
        }
      } else {
        invalid = true;
        return;
      }
      const key = trigger.id;
      const durableLast =
        Number.isFinite(trigger.lastFiredAt) && trigger.lastFiredAt >= 0 ? trigger.lastFiredAt : 0;
      const rule = {
        key,
        id: trigger.id,
        condition,
        last: Math.max(this.#lastFired.get(key) ?? 0, durableLast),
      };
      this.#lastFired.set(key, rule.last);
      next.set(source.channelId, [...(next.get(source.channelId) ?? []), rule]);
    });
    if (invalid) {
      this.#rules.clear();
      this.#lastFired.clear();
      this.#lastValue.clear();
      this.#lastFrame.clear();
      return;
    }
    this.#rules = next;
    const liveKeys = new Set([...next.values()].flat().map((rule) => rule.key));
    for (const key of this.#lastFired.keys()) if (!liveKeys.has(key)) this.#lastFired.delete(key);
    for (const channelId of this.#lastValue.keys())
      if (!next.get(channelId)?.some((rule) => rule.condition.kind === "on_match"))
        this.#lastValue.delete(channelId);
  }

  hasGate(channelId) {
    return (this.#rules.get(channelId)?.length ?? 0) > 0;
  }

  gate(channelId, now, { changeScore, value, hasValue = false } = {}) {
    const rules = this.#rules.get(channelId);
    if (!rules?.length) return { emit: true, firedTriggerIds: [], evaluatedTriggerIds: [] };
    let emit = false;
    let hasOnChange = false;
    const firedTriggerIds = [];
    const evaluatedTriggerIds = [];
    const hasPrevious = this.#lastValue.has(channelId);
    const previous = this.#lastValue.get(channelId);
    for (const rule of rules) {
      const condition = rule.condition;
      const interval =
        condition.kind === "on_change"
          ? (condition.minIntervalMs ?? 0)
          : condition.kind === "on_match"
            ? (condition.cooldownMs ?? 0)
            : condition.everyMs;
      const elapsed = rule.last === 0 || now - rule.last >= interval;
      let fired = false;
      if (condition.kind === "on_change") {
        hasOnChange = true;
        fired = (changeScore === undefined || changeScore >= condition.sensitivity) && elapsed;
        emit ||= fired;
      } else if (condition.kind === "on_match") {
        if (!hasValue) continue;
        evaluatedTriggerIds.push(rule.id);
        fired = match(condition, value, previous, hasPrevious) && elapsed;
      } else {
        fired = elapsed;
        emit ||= fired;
      }
      if (fired) {
        rule.last = now;
        this.#lastFired.set(rule.key, now);
        if (condition.kind !== "on_change") firedTriggerIds.push(rule.id);
      }
    }
    if (!hasOnChange || changeScore === undefined) emit = true;
    if (hasValue) this.#lastValue.set(channelId, value);
    return { emit, firedTriggerIds, evaluatedTriggerIds };
  }

  gateMessage(message, now = Date.now()) {
    if (
      !message ||
      typeof message !== "object" ||
      !["frame", "data"].includes(message.type) ||
      !boundedAddress(message.channelId)
    )
      return message;
    let decision;
    if (message.type === "frame") {
      const previous = this.#lastFrame.get(message.channelId);
      const encoded = String(message.url ?? "");
      const score = previous === undefined ? 1 : frameChangeScore(previous, encoded);
      decision = this.gate(message.channelId, now, { changeScore: score });
      if (decision.emit) this.#lastFrame.set(message.channelId, encoded);
      if (!decision.emit) return null;
      message = { ...message, changeScore: score };
    } else {
      const decoded = decodeStructuredValue(message.url);
      decision = this.gate(message.channelId, now, { value: decoded.value, hasValue: decoded.ok });
      if (!decision.emit) return null;
    }
    const routed = { ...message };
    // Receipts are evidence from this exact local evaluation, never producer-composable authority.
    delete routed.firedTriggerIds;
    delete routed.evaluatedTriggerIds;
    const fired = [...new Set(decision.firedTriggerIds)];
    const evaluated = [...new Set(decision.evaluatedTriggerIds)];
    if (fired.length) routed.firedTriggerIds = fired;
    if (evaluated.length) routed.evaluatedTriggerIds = evaluated;
    return routed;
  }
}

export function decodeStructuredValue(url) {
  if (typeof url !== "string" || !url.startsWith("data:") || url.length > 6_000_512)
    return { ok: false };
  const comma = url.indexOf(",");
  if (comma < 0) return { ok: false };
  const header = url.slice(5, comma);
  const mime = header.split(";")[0].toLowerCase();
  if (!(mime === "application/json" || mime.endsWith("+json") || mime.startsWith("text/")))
    return { ok: false };
  try {
    const text = header.split(";").includes("base64")
      ? Buffer.from(url.slice(comma + 1), "base64").toString("utf8")
      : decodeURIComponent(url.slice(comma + 1));
    if (Buffer.byteLength(text) > 2_000_000) return { ok: false };
    try {
      const value = JSON.parse(text);
      return decodedObservation(value);
    } catch {
      return mime.startsWith("text/") && boundedJson(text)
        ? { ok: true, value: text }
        : { ok: false };
    }
  } catch {
    return { ok: false };
  }
}
