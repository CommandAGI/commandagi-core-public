"""Dependency-free source-trigger scheduling and data-message annotation."""

from __future__ import annotations

import base64
import json
import math
import time
import urllib.parse
from typing import Optional

from .observation_match import (
    decode_observation,
    match_observation,
    valid_match_condition,
)

MAX_RUNTIME_SOURCE_TRIGGERS = 1_024
MAX_ADDRESS_CHARS = 200
MAX_TRIGGER_ID_CHARS = 200
MIN_INTERVAL_MS = 16
MAX_INLINE_STRUCTURED_BYTES = 2_000_000
MAX_INLINE_DATA_URL_CHARS = MAX_INLINE_STRUCTURED_BYTES * 3 + 512


def _finite_nonnegative(value: object, fallback: float) -> float:
    return (
        float(value)
        if isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
        and value >= 0
        else fallback
    )


def _bounded_address(value: object) -> bool:
    return (
        isinstance(value, str)
        and value == value.strip()
        and 0 < len(value) <= MAX_ADDRESS_CHARS
        and value != "*"
    )


def _bounded_trigger_id(value: object) -> bool:
    return (
        isinstance(value, str)
        and value == value.strip()
        and 0 < len(value) <= MAX_TRIGGER_ID_CHARS
    )


def _integer_at_least(value: object, minimum: int) -> bool:
    return (
        isinstance(value, int)
        and not isinstance(value, bool)
        and minimum <= value <= 2**53 - 1
    )


def frame_change_score(previous: str, current: str) -> float:
    """Bounded O(1) encoded-artifact delta, biased toward forwarding uncertain changes."""
    if previous == current:
        return 0.0
    largest = max(len(previous), len(current), 1)
    smallest = min(len(previous), len(current))
    length_delta = abs(len(previous) - len(current)) / largest
    samples = min(1024, smallest)
    if samples == 0:
        return 1.0
    different = 0
    for index in range(samples):
        offset = index * smallest // samples
        if previous[offset] != current[offset]:
            different += 1
    return min(1.0, length_delta + (different / samples) * (1.0 - length_delta))


def _source(trigger: dict) -> Optional[dict]:
    condition = trigger.get("condition")
    condition = condition if isinstance(condition, dict) else {}
    if condition.get("kind") in ("on_change", "on_match"):
        source = condition.get("source")
        return source if isinstance(source, dict) else None
    effect = trigger.get("effect")
    effect = effect if isinstance(effect, dict) else {}
    if condition.get("kind") == "periodic" and effect.get("kind") == "sample":
        source = effect.get("source")
        return source if isinstance(source, dict) else None
    return None


class SourceTriggerGate:
    """Union scheduler for periodic, change, and structured-match rules on arbitrary channels."""

    def __init__(self) -> None:
        self._rules: dict[str, list[dict]] = {}
        self._last_fired: dict[str, int] = {}
        self._last_frame: dict[str, str] = {}
        self._last_value: dict[str, object] = {}

    def set_triggers(
        self, triggers: list[dict], embodiment_id: Optional[str] = None
    ) -> None:
        rules: dict[str, list[dict]] = {}
        next_last_fired: dict[str, int] = {}
        if (
            not isinstance(triggers, list)
            or len(triggers) > MAX_RUNTIME_SOURCE_TRIGGERS
            or (embodiment_id is not None and not _bounded_address(embodiment_id))
        ):
            self._clear()
            return
        for trigger in triggers:
            if not isinstance(trigger, dict):
                self._clear()
                return
            condition = trigger.get("condition")
            if not isinstance(condition, dict):
                self._clear()
                return
            if trigger.get("enabled") is False:
                continue
            if trigger.get("enabled") is not True or trigger.get("plane") not in (
                "control",
                "data",
            ):
                self._clear()
                return
            source = _source(trigger)
            if (
                not source
                or not _bounded_address(source.get("embodimentId"))
                or not _bounded_address(source.get("channelId"))
                or (
                    embodiment_id is not None
                    and source.get("embodimentId") != embodiment_id
                )
            ):
                self._clear()
                return
            trigger_id = trigger.get("id")
            if not _bounded_trigger_id(trigger_id):
                self._clear()
                return
            kind = condition.get("kind")
            if kind not in ("on_change", "on_match", "periodic"):
                self._clear()
                return
            if kind == "on_match" and not valid_match_condition(condition):
                self._clear()
                return
            if kind == "on_change" and (
                set(condition) - {"kind", "source", "sensitivity", "minIntervalMs"}
                or not isinstance(condition.get("sensitivity"), (int, float))
                or isinstance(condition.get("sensitivity"), bool)
                or not math.isfinite(condition["sensitivity"])
                or not 0 <= condition["sensitivity"] <= 1
                or (
                    "minIntervalMs" in condition
                    and not _integer_at_least(
                        condition.get("minIntervalMs"), MIN_INTERVAL_MS
                    )
                )
            ):
                self._clear()
                return
            if kind == "periodic" and (
                set(condition) - {"kind", "everyMs"}
                or not _integer_at_least(condition.get("everyMs"), MIN_INTERVAL_MS)
            ):
                self._clear()
                return
            key = str(trigger_id)
            durable_last = _finite_nonnegative(trigger.get("lastFiredAt", 0), 0)
            last = max(self._last_fired.get(key, 0), int(durable_last))
            next_last_fired[key] = last
            rule = {"key": key, "id": trigger_id, "kind": kind, "last": last}
            if kind == "on_change":
                rule["sensitivity"] = float(condition["sensitivity"])
                rule["interval"] = condition.get("minIntervalMs", 0)
            elif kind == "on_match":
                rule["condition"] = condition
                rule["interval"] = int(
                    _finite_nonnegative(condition.get("cooldownMs"), 0)
                )
            else:
                rule["interval"] = condition["everyMs"]
            rules.setdefault(source["channelId"], []).append(rule)
        self._rules = rules
        self._last_fired = next_last_fired
        self._last_value = {
            channel_id: value
            for channel_id, value in self._last_value.items()
            if any(rule["kind"] == "on_match" for rule in rules.get(channel_id, []))
        }

    def _clear(self) -> None:
        self._rules = {}
        self._last_fired = {}
        self._last_value = {}
        self._last_frame = {}

    def has_gate(self, channel_id: str) -> bool:
        return bool(self._rules.get(channel_id))

    def gate(
        self,
        channel_id: str,
        now_ms: int,
        change_score: Optional[float] = None,
        value: object = None,
        has_value: bool = False,
    ) -> tuple[bool, list[str], list[str]]:
        rules = self._rules.get(channel_id)
        if not rules:
            return True, [], []
        emit = False
        has_on_change = False
        fired: list[str] = []
        evaluated: list[str] = []
        has_previous = channel_id in self._last_value
        previous = self._last_value.get(channel_id)
        for rule in rules:
            elapsed = rule["last"] == 0 or now_ms - rule["last"] >= rule["interval"]
            if rule["kind"] == "on_change":
                has_on_change = True
                changed = change_score is None or change_score >= rule["sensitivity"]
                if not changed or not elapsed:
                    continue
                emit = True
            elif rule["kind"] == "on_match":
                if not has_value:
                    continue
                evaluated.append(str(rule["id"]))
                if (
                    not match_observation(
                        rule["condition"], value, previous, has_previous
                    )
                    or not elapsed
                ):
                    continue
                fired.append(str(rule["id"]))
            else:
                if not elapsed:
                    continue
                emit = True
                fired.append(str(rule["id"]))
            rule["last"] = now_ms
            self._last_fired[rule["key"]] = now_ms
        if not has_on_change or change_score is None:
            emit = True
        if has_value:
            self._last_value[channel_id] = value
        return emit, fired, evaluated

    def gate_frame(
        self, channel_id: str, encoded: str, now_ms: int
    ) -> tuple[bool, float, list[str]]:
        previous = self._last_frame.get(channel_id)
        score = 1.0 if previous is None else frame_change_score(previous, encoded)
        emit, fired, _evaluated = self.gate(channel_id, now_ms, score)
        if emit:
            self._last_frame[channel_id] = encoded
        return emit, score, fired


def apply_source_trigger_config(
    gate: SourceTriggerGate, raw: object, embodiment_id: object
) -> None:
    """Atomically replace authority, bound to this producer; malformed/missing identity clears it."""
    if not _bounded_address(embodiment_id) or not isinstance(raw, list):
        gate.set_triggers([])
        return
    gate.set_triggers(raw, str(embodiment_id))


def _decode_inline_value(url: object) -> tuple[bool, object]:
    if (
        not isinstance(url, str)
        or not url.startswith("data:")
        or len(url) > MAX_INLINE_DATA_URL_CHARS
    ):
        return False, None
    comma = url.find(",")
    if comma < 0:
        return False, None
    header = url[5:comma]
    mime = header.split(";", 1)[0].lower()
    if not (
        mime == "application/json" or mime.endswith("+json") or mime.startswith("text/")
    ):
        return False, None
    try:
        payload = url[comma + 1 :]
        if "base64" in header.split(";"):
            raw = base64.b64decode(payload, validate=True)
            if len(raw) > MAX_INLINE_STRUCTURED_BYTES:
                return False, None
            text = raw.decode("utf-8")
        else:
            text = urllib.parse.unquote_to_bytes(payload).decode("utf-8")
        if len(text.encode("utf-8")) > MAX_INLINE_STRUCTURED_BYTES:
            return False, None
        try:
            decoded = decode_observation(json.loads(text))
            return (False, None) if decoded is None else (True, decoded[0])
        except json.JSONDecodeError:
            return (True, text) if mime.startswith("text/") else (False, None)
    except (ValueError, UnicodeDecodeError):
        return False, None


def gate_data_message(
    gate: SourceTriggerGate, message: dict, now_ms: Optional[int] = None
) -> Optional[dict]:
    """Evaluate one generic data message and attach diagnostic receipts without changing payload."""
    if message.get("type") != "data":
        return message
    channel_id = message.get("channelId")
    if not _bounded_address(channel_id):
        return None
    has_value, value = _decode_inline_value(message.get("url"))
    emit, fired, evaluated = gate.gate(
        str(channel_id),
        int(time.time() * 1000) if now_ms is None else now_ms,
        value=value,
        has_value=has_value,
    )
    if not emit:
        return None
    routed = dict(message)
    # Producer-supplied receipts are not composable authority. Replacing them with this gate's
    # bounded local results prevents an adapter from smuggling arbitrary ids through a trusted
    # source runtime. A second gate must evaluate the observation itself.
    routed.pop("firedTriggerIds", None)
    routed.pop("evaluatedTriggerIds", None)
    if fired:
        routed["firedTriggerIds"] = fired
    if evaluated:
        routed["evaluatedTriggerIds"] = evaluated
    return routed
