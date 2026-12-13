"""Exact live-control contract for steering one VLA policy host.

The runtime session is the authority boundary.  This module only accepts an acknowledgement-bearing
``control`` envelope addressed to the exact VLA embodiment and ``policy`` channel, validates its
bounded ``set_policy`` payload, applies it, publishes the resulting current-policy document, and then
answers with the same private request id.  It deliberately owns no WebSocket or policy state so the
wire contract stays independently testable.
"""

from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from math import isfinite
from typing import Any

POLICY_CHANNEL_ID = "policy"
SET_POLICY_ACTION = "set_policy"
MAX_REQUEST_ID_CHARS = 200
MAX_INSTRUCTION_CHARS = 8_192
MAX_CHECKPOINT_ID_CHARS = 160
MAX_CHECKPOINT_NAME_CHARS = 240
MAX_CHECKPOINT_SOURCE_CHARS = 2_048
MAX_WORKSPACE_ACTUATORS = 64
MAX_ACTUATOR_NAME_CHARS = 160
MAX_POLICY_PAYLOAD_CHARS = 24_000

_BACKENDS = ("openpi", "pi05", "smolvla", "groot", "test")

# Action-keyed on purpose: consumers must not infer one schema for unrelated actions on the same
# channel.  Keep this within the platform's bounded JSON-Schema subset.
SET_POLICY_PAYLOAD_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "instruction": {
            "type": "string",
            "maxLength": MAX_INSTRUCTION_CHARS,
        },
        "paused": {"type": "boolean"},
        "checkpoint": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "maxLength": MAX_CHECKPOINT_ID_CHARS},
                "name": {"type": "string", "maxLength": MAX_CHECKPOINT_NAME_CHARS},
                "backend": {"type": "string", "enum": list(_BACKENDS)},
                "source": {"type": "string", "maxLength": MAX_CHECKPOINT_SOURCE_CHARS},
            },
            "additionalProperties": False,
        },
        "limits": {
            "type": "object",
            "properties": {
                "maxRate": {"type": "number", "minimum": 0, "maximum": 1_000},
                "watchdogSec": {"type": "number", "minimum": 0.5, "maximum": 3_600},
                "workspace": {
                    "type": "array",
                    "maxItems": MAX_WORKSPACE_ACTUATORS,
                    "items": {
                        "type": "object",
                        "properties": {
                            "name": {"type": "string", "minLength": 1, "maxLength": MAX_ACTUATOR_NAME_CHARS},
                            "lo": {"type": "number", "minimum": -1e12, "maximum": 1e12},
                            "hi": {"type": "number", "minimum": -1e12, "maximum": 1e12},
                        },
                        "required": ["name", "lo", "hi"],
                        "additionalProperties": False,
                    },
                },
            },
            "additionalProperties": False,
        },
    },
    "required": ["instruction", "paused"],
    "additionalProperties": False,
}


def control_declaration(embodiment_id: str) -> dict[str, Any]:
    """One exact affordance: ``set_policy`` on the ``policy`` channel."""
    return {
        "type": "controls",
        "embodimentId": embodiment_id,
        "controls": [
            {
                "channelId": POLICY_CHANNEL_ID,
                "kind": "policy",
                "label": "Policy",
                "actions": [SET_POLICY_ACTION],
                "payloadSchema": {SET_POLICY_ACTION: SET_POLICY_PAYLOAD_SCHEMA},
            }
        ],
    }


def _bounded_string(value: object, maximum: int, *, allow_empty: bool = True) -> str | None:
    if not isinstance(value, str) or len(value) > maximum or (not allow_empty and not value):
        return None
    return value


def _finite_number(value: object, minimum: float, maximum: float) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        number = float(value)
    except (OverflowError, ValueError):
        return None
    return number if isfinite(number) and minimum <= number <= maximum else None


def normalize_policy_payload(value: object) -> tuple[dict[str, Any] | None, str | None]:
    """Validate and snapshot one semantic payload (the routing-only channelId is ignored).

    This mirrors ``SET_POLICY_PAYLOAD_SCHEMA`` instead of trusting the hub to have validated it: a
    producer remains fail-closed if it is connected to an older or faulty control plane.
    """
    if not isinstance(value, dict):
        return None, "set_policy payload must be an object"
    try:
        if len(json.dumps(value, separators=(",", ":"), allow_nan=False)) > MAX_POLICY_PAYLOAD_CHARS:
            return None, "set_policy payload is too large"
    except (TypeError, ValueError):
        return None, "set_policy payload must be finite JSON"

    semantic = {key: item for key, item in value.items() if key != "channelId"}
    unknown = set(semantic) - {"instruction", "paused", "checkpoint", "limits"}
    if unknown:
        return None, f"set_policy payload has undeclared field '{sorted(unknown)[0]}'"
    instruction = _bounded_string(semantic.get("instruction"), MAX_INSTRUCTION_CHARS)
    if instruction is None:
        return None, "set_policy instruction must be a bounded string"
    paused = semantic.get("paused")
    if not isinstance(paused, bool):
        return None, "set_policy paused must be a boolean"
    normalized: dict[str, Any] = {"instruction": instruction, "paused": paused}

    if "checkpoint" in semantic:
        checkpoint = semantic["checkpoint"]
        if not isinstance(checkpoint, dict):
            return None, "set_policy checkpoint must be an object"
        unknown = set(checkpoint) - {"id", "name", "backend", "source"}
        if unknown:
            return None, f"set_policy checkpoint has undeclared field '{sorted(unknown)[0]}'"
        normalized_checkpoint: dict[str, str] = {}
        for key, maximum in (
            ("id", MAX_CHECKPOINT_ID_CHARS),
            ("name", MAX_CHECKPOINT_NAME_CHARS),
            ("source", MAX_CHECKPOINT_SOURCE_CHARS),
        ):
            if key not in checkpoint:
                continue
            item = _bounded_string(checkpoint[key], maximum)
            if item is None:
                return None, f"set_policy checkpoint.{key} must be a bounded string"
            normalized_checkpoint[key] = item
        if "backend" in checkpoint:
            backend = checkpoint["backend"]
            if backend not in _BACKENDS:
                return None, "set_policy checkpoint.backend is unsupported"
            normalized_checkpoint["backend"] = str(backend)
        normalized["checkpoint"] = normalized_checkpoint

    if "limits" in semantic:
        limits = semantic["limits"]
        if not isinstance(limits, dict):
            return None, "set_policy limits must be an object"
        unknown = set(limits) - {"maxRate", "watchdogSec", "workspace"}
        if unknown:
            return None, f"set_policy limits has undeclared field '{sorted(unknown)[0]}'"
        normalized_limits: dict[str, Any] = {}
        if "maxRate" in limits:
            maximum_rate = _finite_number(limits["maxRate"], 0, 1_000)
            if maximum_rate is None:
                return None, "set_policy limits.maxRate must be finite and between 0 and 1000"
            normalized_limits["maxRate"] = maximum_rate
        if "watchdogSec" in limits:
            watchdog = _finite_number(limits["watchdogSec"], 0.5, 3_600)
            if watchdog is None:
                return None, "set_policy limits.watchdogSec must be between 0.5 and 3600"
            normalized_limits["watchdogSec"] = watchdog
        if "workspace" in limits:
            workspace = limits["workspace"]
            if not isinstance(workspace, list) or len(workspace) > MAX_WORKSPACE_ACTUATORS:
                return None, "set_policy limits.workspace must be a bounded array"
            normalized_workspace: list[dict[str, Any]] = []
            for index, bound in enumerate(workspace):
                if not isinstance(bound, dict) or set(bound) != {"name", "lo", "hi"}:
                    return None, f"set_policy limits.workspace[{index}] must contain only name, lo, hi"
                name = _bounded_string(bound.get("name"), MAX_ACTUATOR_NAME_CHARS, allow_empty=False)
                lo = _finite_number(bound.get("lo"), -1e12, 1e12)
                hi = _finite_number(bound.get("hi"), -1e12, 1e12)
                if name is None or lo is None or hi is None or lo > hi:
                    return None, f"set_policy limits.workspace[{index}] is invalid"
                normalized_workspace.append({"name": name, "lo": lo, "hi": hi})
            normalized_limits["workspace"] = normalized_workspace
        normalized["limits"] = normalized_limits
    return normalized, None


def parse_control_envelope(
    message: object,
    embodiment_id: str,
) -> tuple[str | None, dict[str, Any] | None, str | None]:
    """Return ``(request_id, update, error)`` for an exact addressed control envelope."""
    if not isinstance(message, dict):
        return None, None, "control envelope must be an object"
    request_id = message.get("requestId")
    valid_request_id = (
        request_id
        if isinstance(request_id, str) and 0 < len(request_id) <= MAX_REQUEST_ID_CHARS
        else None
    )
    if valid_request_id is None:
        return None, None, "set_policy requires a bounded requestId"
    if message.get("type") != "control":
        return valid_request_id, None, "set_policy requires a control envelope"
    if message.get("embodimentId") != embodiment_id:
        return valid_request_id, None, "set_policy embodiment address mismatch"
    if message.get("channelId") != POLICY_CHANNEL_ID:
        return valid_request_id, None, "set_policy channel address mismatch"
    action = message.get("action")
    if action != SET_POLICY_ACTION:
        return valid_request_id, None, "control action is not declared by this policy host"
    payload = message.get("payload")
    if isinstance(payload, dict) and "channelId" in payload and payload["channelId"] != POLICY_CHANNEL_ID:
        return valid_request_id, None, "set_policy payload address mismatch"
    update, error = normalize_policy_payload(payload)
    return valid_request_id, update, error


async def dispatch_control(
    message: object,
    *,
    embodiment_id: str,
    apply: Callable[[dict[str, Any]], Awaitable[dict[str, Any] | None]],
    publish_current: Callable[[], Awaitable[None]],
    send: Callable[[dict[str, Any]], Awaitable[None]],
) -> bool:
    """Handle one exact action and send its private acknowledgement.

    A positive result is sent only after both application and current-state publication complete.
    ``False`` means the input was not a control envelope; malformed control envelopes are consumed and negatively acknowledged when possible.
    """
    if not isinstance(message, dict) or message.get("type") != "control":
        return False
    request_id, update, error = parse_control_envelope(message, embodiment_id)
    action = message.get("action")
    response_action = action if isinstance(action, str) and len(action) <= 160 else SET_POLICY_ACTION
    if request_id is None:
        return True
    result: dict[str, Any]
    if error is not None or update is None:
        result = {"ok": False, "error": error or "invalid set_policy payload"}
    else:
        try:
            detail = await apply(update)
            await publish_current()
            result = {"ok": True, **(detail or {})}
        except Exception as exc:  # noqa: BLE001 - runtime errors are part of the negative wire result
            result = {"ok": False, "error": f"policy application failed: {type(exc).__name__}: {exc}"[:512]}
    await send(
        {
            "type": "action_result",
            "requestId": request_id,
            "action": response_action,
            "result": result,
        }
    )
    return True
