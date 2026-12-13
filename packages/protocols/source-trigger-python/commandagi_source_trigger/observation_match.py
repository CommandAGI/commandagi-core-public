"""Bounded structured-observation predicates shared by Python realtime producers.

This is the language-local port of ``packages/domain/core/src/observation-match.ts``. It supports only
JSON Pointer (+ ``*``), total comparisons, and bounded traversal: never eval, JSONPath, or regex.
"""

from __future__ import annotations

import math
from typing import Any, Optional

MAX_POINTER_RESULTS = 64
MAX_PREDICATE_DEPTH = 8
MAX_PREDICATE_NODES = 64
MAX_OBSERVATION_DEPTH = 32
MAX_OBSERVATION_NODES = 10_000
MAX_JSON_STRING_CHARS = 16_000
MAX_JSON_KEY_CHARS = 512
MAX_JSON_TOTAL_CHARS = 64 * 1_024
MAX_POINTER_CHARS = 512
MAX_PREDICATE_TEXT_CHARS = 512
MAX_ORIGIN_REF_CHARS = 2_048
MAX_ORIGIN_ADDRESS_CHARS = 200
MAX_SUMMARY_CHARS = 2_000


def _exact_keys(value: dict, required: set[str], optional: set[str] = set()) -> bool:
    keys = set(value)
    return required <= keys and keys <= required | optional


def _valid_pointer(pointer: Any) -> bool:
    if not isinstance(pointer, str) or len(pointer) > MAX_POINTER_CHARS:
        return False
    if pointer == "":
        return True
    if not pointer.startswith("/"):
        return False
    for index, char in enumerate(pointer):
        if char == "~" and (
            index + 1 >= len(pointer) or pointer[index + 1] not in ("0", "1")
        ):
            return False
    return True


def _bounded_address(value: object) -> bool:
    return (
        isinstance(value, str)
        and value == value.strip()
        and 0 < len(value) <= MAX_ORIGIN_ADDRESS_CHARS
        and value != "*"
    )


def valid_json(value: Any) -> bool:
    """Accept the same finite, bounded JSON domain as the TypeScript matcher."""
    pending = [(value, 0)]
    seen: set[int] = set()
    nodes = 0
    text_chars = 0
    while pending:
        item, depth = pending.pop()
        nodes += 1
        if nodes > MAX_OBSERVATION_NODES or depth > MAX_OBSERVATION_DEPTH:
            return False
        if item is None or isinstance(item, bool):
            continue
        if isinstance(item, str):
            text_chars += len(item)
            if len(item) > MAX_JSON_STRING_CHARS or text_chars > MAX_JSON_TOTAL_CHARS:
                return False
            continue
        if isinstance(item, (int, float)):
            if not math.isfinite(item):
                return False
            continue
        if not isinstance(item, (list, dict)):
            return False
        identity = id(item)
        if identity in seen:
            return False
        seen.add(identity)
        if isinstance(item, dict):
            for key, child in item.items():
                if not isinstance(key, str):
                    return False
                text_chars += len(key)
                if len(key) > MAX_JSON_KEY_CHARS or text_chars > MAX_JSON_TOTAL_CHARS:
                    return False
                pending.append((child, depth + 1))
        else:
            pending.extend((child, depth + 1) for child in item)
    return True


def _valid_origin(value: object) -> bool:
    if not isinstance(value, dict) or not _exact_keys(
        value, {"source", "ref"}, {"seq", "at"}
    ):
        return False
    source = value.get("source")
    if (
        not isinstance(source, dict)
        or not _exact_keys(source, {"embodimentId", "channelId"})
        or not _bounded_address(source.get("embodimentId"))
        or not _bounded_address(source.get("channelId"))
    ):
        return False
    ref = value.get("ref")
    if (
        not isinstance(ref, str)
        or ref != ref.strip()
        or not ref
        or len(ref) > MAX_ORIGIN_REF_CHARS
    ):
        return False
    seq = value.get("seq")
    if seq is not None and (
        not isinstance(seq, int) or isinstance(seq, bool) or seq < 0 or seq > 2**53 - 1
    ):
        return False
    at = value.get("at")
    return at is None or (
        isinstance(at, (int, float))
        and not isinstance(at, bool)
        and math.isfinite(at)
        and at >= 0
    )


def decode_observation(value: Any) -> Optional[tuple[Any, Optional[str], list[dict]]]:
    """Return ``(value, summary, origins)`` for a strict envelope, or a raw bounded JSON value."""
    if not valid_json(value):
        return None
    if not isinstance(value, dict) or "$observation" not in value:
        return value, None, []
    if not _exact_keys(value, {"$observation", "value"}):
        return None
    metadata = value.get("$observation")
    if not isinstance(metadata, dict) or not _exact_keys(
        metadata, set(), {"summary", "origins"}
    ):
        return None
    summary = metadata.get("summary")
    if summary is not None and (
        not isinstance(summary, str) or len(summary) > MAX_SUMMARY_CHARS
    ):
        return None
    origins = metadata.get("origins", [])
    if (
        not isinstance(origins, list)
        or len(origins) > 16
        or not all(_valid_origin(x) for x in origins)
    ):
        return None
    return value["value"], summary, origins


def resolve_pointer(value: Any, pointer: str) -> list[Any]:
    if pointer == "":
        return [value]
    if not _valid_pointer(pointer) or not pointer.startswith("/"):
        return []
    segments = [
        part.replace("~1", "/").replace("~0", "~") for part in pointer[1:].split("/")
    ]
    current = [value]
    for segment in segments:
        next_values: list[Any] = []
        for candidate in current:
            if segment == "*":
                values = (
                    candidate
                    if isinstance(candidate, list)
                    else list(candidate.values()) if isinstance(candidate, dict) else []
                )
                next_values.extend(values[: MAX_POINTER_RESULTS - len(next_values)])
            elif isinstance(candidate, list) and (
                segment == "0"
                or (
                    len(segment) >= 1
                    and segment[0] in "123456789"
                    and (len(segment) == 1 or segment[1:].isdigit())
                )
            ):
                index = int(segment)
                if 0 <= index < len(candidate):
                    next_values.append(candidate[index])
            elif isinstance(candidate, dict) and segment in candidate:
                next_values.append(candidate[segment])
            if len(next_values) >= MAX_POINTER_RESULTS:
                break
        current = next_values[:MAX_POINTER_RESULTS]
        if not current:
            break
    return current


def valid_predicate(predicate: Any) -> bool:
    """Validate iteratively so an attacker cannot overflow rejection itself."""
    pending = [(predicate, 1)]
    seen: set[int] = set()
    nodes = 0
    while pending:
        node, depth = pending.pop()
        nodes += 1
        if (
            nodes > MAX_PREDICATE_NODES
            or depth > MAX_PREDICATE_DEPTH
            or not isinstance(node, dict)
        ):
            return False
        identity = id(node)
        if identity in seen:
            return False
        seen.add(identity)
        op = node.get("op")
        if op in ("all", "any"):
            if not _exact_keys(node, {"op", "predicates"}):
                return False
            children = node.get("predicates")
            if (
                not isinstance(children, list)
                or not children
                or len(children) > MAX_PREDICATE_NODES
            ):
                return False
            pending.extend((child, depth + 1) for child in children)
            continue
        if op == "not":
            if not _exact_keys(node, {"op", "predicate"}):
                return False
            pending.append((node.get("predicate"), depth + 1))
            continue
        if not _valid_pointer(node.get("path")):
            return False
        if op == "exists":
            if not _exact_keys(node, {"op", "path"}):
                return False
            continue
        if op == "eq":
            if not _exact_keys(node, {"op", "path", "value"}) or not valid_json(
                node.get("value")
            ):
                return False
            continue
        if op == "in":
            values = node.get("values")
            if (
                not _exact_keys(node, {"op", "path", "values"})
                or not isinstance(values, list)
                or not values
                or len(values) > 64
                or not all(valid_json(item) for item in values)
            ):
                return False
            continue
        if op == "text_contains":
            needle = node.get("value")
            sensitive = node.get("caseSensitive")
            if (
                not _exact_keys(node, {"op", "path", "value"}, {"caseSensitive"})
                or not isinstance(needle, str)
                or not 1 <= len(needle) <= MAX_PREDICATE_TEXT_CHARS
                or (sensitive is not None and not isinstance(sensitive, bool))
            ):
                return False
            continue
        expected = node.get("value")
        if (
            op not in ("gt", "gte", "lt", "lte")
            or not _exact_keys(node, {"op", "path", "value"})
            or not isinstance(expected, (int, float))
            or isinstance(expected, bool)
            or not math.isfinite(expected)
        ):
            return False
    return True


def valid_match_condition(condition: Any) -> bool:
    if (
        not isinstance(condition, dict)
        or condition.get("kind") != "on_match"
        or not _exact_keys(
            condition,
            {"kind", "source", "where"},
            {"select", "transition", "cooldownMs"},
        )
    ):
        return False
    source = condition.get("source")
    if (
        not isinstance(source, dict)
        or not _exact_keys(source, {"embodimentId", "channelId"})
        or not _bounded_address(source.get("embodimentId"))
        or not _bounded_address(source.get("channelId"))
    ):
        return False
    if "select" in condition and not _valid_pointer(condition["select"]):
        return False
    if condition.get("transition", "level") not in ("level", "enter", "exit", "change"):
        return False
    cooldown = condition.get("cooldownMs", 0)
    if (
        not isinstance(cooldown, int)
        or isinstance(cooldown, bool)
        or cooldown < 0
        or cooldown > 2**53 - 1
    ):
        return False
    return valid_predicate(condition.get("where"))


def evaluate_predicate(predicate: Any, observation: Any) -> bool:
    if not valid_predicate(predicate) or not valid_json(observation):
        return False
    return _evaluate(predicate, observation)


def _evaluate(predicate: dict, observation: Any) -> bool:
    op = predicate.get("op")
    if op == "all":
        return all(_evaluate(child, observation) for child in predicate["predicates"])
    if op == "any":
        return any(_evaluate(child, observation) for child in predicate["predicates"])
    if op == "not":
        return not _evaluate(predicate["predicate"], observation)
    values = resolve_pointer(observation, predicate.get("path", "#invalid"))
    if op == "exists":
        return bool(values)
    if op == "eq":
        return any(_json_equal(value, predicate.get("value")) for value in values)
    if op == "in":
        expected = predicate.get("values")
        return isinstance(expected, list) and any(
            _json_equal(value, item) for value in values for item in expected
        )
    if op == "text_contains":
        needle = predicate.get("value")
        if not isinstance(needle, str) or not needle:
            return False
        sensitive = predicate.get("caseSensitive") is True
        if not sensitive:
            needle = needle.lower()
        return any(
            (value if sensitive else value.lower()).find(needle) >= 0
            for value in values
            if isinstance(value, str)
        )
    expected_number = predicate.get("value")
    if (
        not isinstance(expected_number, (int, float))
        or isinstance(expected_number, bool)
        or not math.isfinite(expected_number)
    ):
        return False
    for value in values:
        if (
            not isinstance(value, (int, float))
            or isinstance(value, bool)
            or not math.isfinite(value)
        ):
            continue
        if op == "gt" and value > expected_number:
            return True
        if op == "gte" and value >= expected_number:
            return True
        if op == "lt" and value < expected_number:
            return True
        if op == "lte" and value <= expected_number:
            return True
    return False


def _json_equal(left: Any, right: Any) -> bool:
    """JSON equality matching JS Object.is semantics (not Python's ``True == 1``)."""
    pending = [(left, right)]
    compared = 0
    while pending:
        a, b = pending.pop()
        compared += 1
        if compared > MAX_OBSERVATION_NODES:
            return False
        if a is None or b is None:
            if a is not None or b is not None:
                return False
        elif isinstance(a, bool) or isinstance(b, bool):
            if not (isinstance(a, bool) and isinstance(b, bool) and a is b):
                return False
        elif isinstance(a, (int, float)) or isinstance(b, (int, float)):
            if (
                isinstance(a, bool)
                or isinstance(b, bool)
                or not isinstance(a, (int, float))
                or not isinstance(b, (int, float))
                or a != b
            ):
                return False
        elif isinstance(a, str) or isinstance(b, str):
            if not (isinstance(a, str) and isinstance(b, str) and a == b):
                return False
        elif isinstance(a, list) or isinstance(b, list):
            if not (isinstance(a, list) and isinstance(b, list) and len(a) == len(b)):
                return False
            pending.extend(zip(a, b))
        elif isinstance(a, dict) or isinstance(b, dict):
            if not (
                isinstance(a, dict) and isinstance(b, dict) and a.keys() == b.keys()
            ):
                return False
            pending.extend((a[key], b[key]) for key in a)
        else:
            return False
    return True


def match_observation(
    condition: dict, current: Any, previous: Any = None, has_previous: bool = False
) -> bool:
    selected = resolve_pointer(current, condition.get("select", ""))
    prior = (
        resolve_pointer(previous, condition.get("select", "")) if has_previous else []
    )
    current_match = any(
        evaluate_predicate(condition.get("where"), item) for item in selected
    )
    previous_match = any(
        evaluate_predicate(condition.get("where"), item) for item in prior
    )
    transition = condition.get("transition", "level")
    if transition == "enter":
        return current_match and not previous_match
    if transition == "exit":
        return not current_match and previous_match
    if transition == "change":
        return has_previous and current_match != previous_match
    return current_match
