"""Dependency-free mirror of the physical robot action wire contract.

This service intentionally does not import TypeScript. The JSON schema id and field names are the wire
contract. Keep this module small enough to compare directly with
``packages/domain/core/src/robot-action-gateway.ts``.
"""

from __future__ import annotations

import base64
import json
from math import isfinite
from urllib.parse import unquote_to_bytes

ROBOT_ACTION_SCHEMA = "commandagi/robot-action@1"
STRUCTURED_KINDS = frozenset({"pose", "joints", "joint", "proprio", "proprioception"})
MAX_SAFE_INTEGER = 9_007_199_254_740_991


def decode_json_url(url: str) -> dict | None:
    """Decode a structured `data:` frame with stdlib only."""
    if not url.startswith("data:"):
        return None
    head, separator, payload = url.partition(",")
    if not separator:
        return None
    try:
        raw = base64.b64decode(payload) if ";base64" in head else unquote_to_bytes(payload)
        value = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError, json.JSONDecodeError):
        return None
    return value if isinstance(value, dict) else None


def control_descriptor(target: dict) -> dict | None:
    """Return an advertised robot-action descriptor, or None for a target that advertises none."""
    candidates = (target.get("control"), target.get("actionSpace"), target.get("action_space"))
    for value in candidates:
        if isinstance(value, dict) and value.get("schema") == ROBOT_ACTION_SCHEMA:
            return value
    return None


def control_mode(target: dict) -> str:
    """How to command the target.

    `robot_action` when it advertises the frame-referenced robot-action schema (the host's robot sessions);
    `ctrl` when it advertises none, so its declared `ctrl` action takes named targets (the simulation's
    robot bus); `unsupported` for an explicitly different advertised schema.
    """
    for value in (target.get("control"), target.get("actionSpace"), target.get("action_space")):
        if isinstance(value, dict) and value.get("schema"):
            return "robot_action" if value.get("schema") == ROBOT_ACTION_SCHEMA else "unsupported"
    return "ctrl"


def descriptor_actuators(descriptor: dict) -> list[dict]:
    """Project the common descriptor onto the VLA mapper's name/lo/hi table."""
    indexed = []
    for position, item in enumerate(descriptor.get("actuators") or []):
        if not isinstance(item, dict) or not item.get("name"):
            continue
        index = item.get("index", position)
        if isinstance(index, bool) or not isinstance(index, int) or index < 0:
            continue
        bounds = item.get("range")
        if not isinstance(bounds, list) or len(bounds) != 2:
            continue
        try:
            lo, hi = float(bounds[0]), float(bounds[1])
        except (TypeError, ValueError):
            continue
        if isfinite(lo) and isfinite(hi) and lo <= hi:
            indexed.append((index, position, {"name": str(item["name"]), "lo": lo, "hi": hi}))
    indexed.sort(key=lambda value: (value[0], value[1]))
    return [item for _, _, item in indexed]


def frame_reference(value: object) -> dict | None:
    """Validate and preserve one transport-neutral ControlFrameReference."""
    if not isinstance(value, dict):
        return None
    domain = value.get("sourceDomain")
    path = value.get("streamPath")
    epoch = value.get("epoch")
    monotonic = value.get("monotonicTime")
    sequence = value.get("frameSequence")
    if domain not in {"simulation", "device", "recording"}:
        return None
    if not isinstance(path, str) or not path.endswith(".jsonl") or path.endswith(".jsonl.stream"):
        return None
    if not isinstance(epoch, str) or not epoch:
        return None
    if (
        isinstance(sequence, bool)
        or not isinstance(sequence, int)
        or sequence < 0
        or sequence > MAX_SAFE_INTEGER
    ):
        return None
    try:
        monotonic = float(monotonic)
    except (TypeError, ValueError):
        return None
    if not isfinite(monotonic) or monotonic < 0:
        return None
    return {
        "sourceDomain": domain,
        "streamPath": path,
        "epoch": epoch,
        "monotonicTime": monotonic,
        "frameSequence": sequence,
    }


def reference_from_structured(document: dict, message: dict | None = None) -> dict | None:
    """Find an explicitly-carried frame ref; never invent one from receive wall time."""
    message = message or {}
    for value in (
        document.get("reference"),
        document.get("frameReference"),
        document.get("basedOn"),
        message.get("reference"),
        message.get("frameReference"),
    ):
        ref = frame_reference(value)
        if ref is not None:
            return ref
    return None


def reference_within_descriptor_window(
    based_on: object,
    current: object,
    descriptor: dict,
) -> bool:
    """Whether an inference frame is still admissible against the latest target frame.

    The VLA must never "rebase" a policy result onto a state the policy did not observe. Instead it
    drops an expired action chunk and infers again. Epoch changes are a hard boundary.
    """
    based = frame_reference(based_on)
    latest = frame_reference(current)
    if based is None or latest is None:
        return False
    if any(
        based[key] != latest[key]
        for key in ("sourceDomain", "streamPath", "epoch")
    ):
        return False
    time_lag = latest["monotonicTime"] - based["monotonicTime"]
    frame_lag = latest["frameSequence"] - based["frameSequence"]
    try:
        max_seconds = float(descriptor.get("maxObservationLagSec", 0.5))
        max_frames = int(descriptor.get("maxObservationLagFrames", 60))
    except (TypeError, ValueError):
        return False
    return (
        isfinite(max_seconds)
        and max_seconds >= 0
        and max_frames >= 0
        and time_lag >= -1e-9
        and frame_lag >= 0
        and time_lag <= max_seconds
        and frame_lag <= max_frames
    )


def proprio_vector(
    document: dict,
    actuator_names: list[str] | None = None,
    robot_id: str | None = None,
) -> list[float] | None:
    """Extract a finite ordered state vector from common joints/proprio frame shapes."""
    candidates: list[object] = []
    robots = document.get("robots")
    if isinstance(robots, list):
        robot_documents = [value for value in robots if isinstance(value, dict)]
        selected = next(
            (
                value
                for value in robot_documents
                if robot_id and str(value.get("id") or "") == robot_id
            ),
            robot_documents[0] if len(robot_documents) == 1 else None,
        )
        if selected is not None:
            # Encoder-bearing gateways should publish actuatorPositions/joints/proprio. A simulator may
            # instead publish a measured dense link-pose vector under values. Never consume
            # controlTargets here: those are commands, not observations.
            candidates.extend(
                [
                    selected.get("actuatorPositions"),
                    selected.get("joints"),
                    selected.get("proprio"),
                    selected.get("state"),
                    selected.get("values"),
                ]
            )
    candidates.extend((
        document.get("values"),
        document.get("positions"),
        document.get("joints"),
        document.get("proprio"),
        document.get("state"),
    ))
    for value in candidates:
        if isinstance(value, dict):
            if actuator_names and all(name in value for name in actuator_names):
                value = [value[name] for name in actuator_names]
            else:
                value = list(value.values())
        if not isinstance(value, list):
            continue
        if value and all(isinstance(item, dict) and item.get("name") for item in value):
            by_name = {
                str(item["name"]): item.get("position", item.get("value"))
                for item in value
            }
            if actuator_names and all(name in by_name for name in actuator_names):
                value = [by_name[name] for name in actuator_names]
            else:
                value = list(by_name.values())
        try:
            vector = [float(item) for item in value]
        except (TypeError, ValueError):
            continue
        if vector and all(isfinite(item) for item in vector):
            return vector
    return None


def robot_action(
    *,
    robot_id: str,
    targets: dict[str, float],
    based_on: dict,
    action_sequence: int,
) -> dict:
    """Build the common named-pose token after local guardrails mapped into native units."""
    return {
        "schema": ROBOT_ACTION_SCHEMA,
        "robotId": robot_id,
        "actionSequence": action_sequence,
        "basedOn": based_on,
        "kind": "joint_pose",
        "valueSpace": "native",
        "values": {str(name): float(value) for name, value in targets.items()},
    }
