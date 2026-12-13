/** Exact control declaration and admission for the standalone hosted-browser producer. */

export const CONTROL_ACTIONS = [
  "click",
  "double_click",
  "right_click",
  "move",
  "type",
  "key",
  "scroll",
  "wait",
  "exec",
];

const xySchema = {
  type: "object",
  properties: { x: { type: "number" }, y: { type: "number" } },
  required: ["x", "y"],
  additionalProperties: false,
};

export const CONTROL_SCHEMAS = {
  click: xySchema,
  double_click: xySchema,
  right_click: xySchema,
  move: xySchema,
  type: {
    type: "object",
    properties: { text: { type: "string", maxLength: 16_000 } },
    required: ["text"],
    additionalProperties: false,
  },
  key: {
    type: "object",
    properties: { key: { type: "string", minLength: 1, maxLength: 256 } },
    required: ["key"],
    additionalProperties: false,
  },
  scroll: {
    type: "object",
    properties: { dy: { type: "number", minimum: -1000, maximum: 1000 } },
    additionalProperties: false,
  },
  wait: { type: "object", additionalProperties: false },
  exec: {
    type: "object",
    properties: {
      command: {
        type: "string",
        minLength: 1,
        maxLength: 8192,
        pattern: "^(?:https?://|back$|forward$|reload$)",
      },
    },
    required: ["command"],
    additionalProperties: false,
  },
};

const exactKeys = (payload, allowed, required = allowed) => {
  const keys = Object.keys(payload);
  return (
    required.every((key) => Object.hasOwn(payload, key)) &&
    keys.every((key) => allowed.includes(key))
  );
};

const finite = (value) => typeof value === "number" && Number.isFinite(value);

/** Return a validated copy or a stable refusal reason; the Playwright executor never sees raw input. */
export function validateBrowserControl(action, rawPayload) {
  if (!CONTROL_ACTIONS.includes(action)) return { ok: false, error: "unsupported browser action" };
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload))
    return { ok: false, error: "control payload must be an object" };
  const payload = { ...rawPayload };
  if (["click", "double_click", "right_click", "move"].includes(action)) {
    if (!exactKeys(payload, ["x", "y"]) || !finite(payload.x) || !finite(payload.y))
      return { ok: false, error: "pointer payload must contain finite x and y only" };
  } else if (action === "type") {
    if (
      !exactKeys(payload, ["text"]) ||
      typeof payload.text !== "string" ||
      payload.text.length > 16_000
    )
      return { ok: false, error: "type payload requires bounded text only" };
  } else if (action === "key") {
    if (
      !exactKeys(payload, ["key"]) ||
      typeof payload.key !== "string" ||
      payload.key.length < 1 ||
      payload.key.length > 256
    )
      return { ok: false, error: "key payload requires one bounded key string" };
  } else if (action === "scroll") {
    if (
      !exactKeys(payload, ["dy"], []) ||
      (payload.dy !== undefined && (!finite(payload.dy) || payload.dy < -1000 || payload.dy > 1000))
    )
      return { ok: false, error: "scroll payload accepts only bounded dy" };
  } else if (action === "wait") {
    if (!exactKeys(payload, [], [])) return { ok: false, error: "wait payload must be empty" };
  } else if (action === "exec") {
    if (
      !exactKeys(payload, ["command"]) ||
      typeof payload.command !== "string" ||
      payload.command.length < 1 ||
      payload.command.length > 8192 ||
      !/^(?:https?:\/\/|back$|forward$|reload$)/.test(payload.command)
    )
      return { ok: false, error: "exec payload requires one bounded command" };
  }
  return { ok: true, payload };
}
