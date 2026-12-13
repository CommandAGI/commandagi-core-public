"""Bounded Python implementation of the live sampled-artifact sink wire contract.

The TypeScript source of truth is ``packages/domain/core/src/sample-sinks.ts``. This module deliberately
has no model/runtime dependencies so every Python processor can validate the same exact address,
artifact representation, and correlated receipt before invoking its expensive backend.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, Sequence, Tuple

MAX_DECLARED_SINKS = 64
MAX_ADDRESS_CHARS = 200
MAX_LABEL_CHARS = 240
MAX_ACCEPTS = 64
MAX_KIND_CHARS = 160
MAX_FORMAT_CHARS = 255
MAX_REF_CHARS = 4_096
MAX_URL_CHARS = 24_000_000
MAX_ARTIFACT_BYTES = 512 * 1024 * 1024
MAX_DETAIL_CHARS = 1_000
MAX_RETRY_MS = 300_000


def _text(value: object, limit: int, *, wildcard: bool = False) -> Optional[str]:
    if not isinstance(value, str):
        return None
    normalized = value.strip()
    if (
        not normalized
        or len(normalized) > limit
        or (not wildcard and normalized == "*")
    ):
        return None
    return normalized


def _integer(value: object, low: int, high: int) -> Optional[int]:
    if (
        isinstance(value, bool)
        or not isinstance(value, int)
        or value < low
        or value > high
    ):
        return None
    return value


def _only(record: dict, keys: set[str]) -> bool:
    return all(isinstance(key, str) and key in keys for key in record)


def _has(record: dict, keys: set[str]) -> bool:
    return keys.issubset(record)


def _normalize_spec(value: object) -> Optional[dict]:
    if (
        not isinstance(value, dict)
        or not _only(
            value, {"sinkId", "label", "accepts", "maxArtifactBytes", "maxInFlight"}
        )
        or not _has(value, {"sinkId", "accepts"})
    ):
        return None
    sink_id = _text(value.get("sinkId"), MAX_ADDRESS_CHARS)
    raw_accepts = value.get("accepts")
    if (
        not sink_id
        or not isinstance(raw_accepts, list)
        or not 1 <= len(raw_accepts) <= MAX_ACCEPTS
    ):
        return None
    accepts: list[dict] = []
    seen: set[Tuple[str, Optional[str]]] = set()
    for candidate in raw_accepts:
        if (
            not isinstance(candidate, dict)
            or not _only(candidate, {"artifactKind", "artifactFormat"})
            or not _has(candidate, {"artifactKind", "artifactFormat"})
        ):
            return None
        artifact_kind = _text(candidate.get("artifactKind"), MAX_KIND_CHARS)
        raw_format = candidate.get("artifactFormat")
        artifact_format = (
            None if raw_format is None else _text(raw_format, MAX_FORMAT_CHARS)
        )
        if not artifact_kind or (raw_format is not None and artifact_format is None):
            return None
        pair = (artifact_kind, artifact_format)
        if pair not in seen:
            accepts.append(
                {"artifactKind": artifact_kind, "artifactFormat": artifact_format}
            )
            seen.add(pair)
    label = (
        None
        if "label" not in value
        else _text(value.get("label"), MAX_LABEL_CHARS, wildcard=True)
    )
    if "label" in value and label is None:
        return None
    max_bytes = (
        None
        if "maxArtifactBytes" not in value
        else _integer(value.get("maxArtifactBytes"), 1, MAX_ARTIFACT_BYTES)
    )
    if "maxArtifactBytes" in value and max_bytes is None:
        return None
    max_in_flight = _integer(value.get("maxInFlight", 1), 1, 256)
    if max_in_flight is None:
        return None
    return {
        "sinkId": sink_id,
        **({"label": label} if label else {}),
        "accepts": accepts,
        **({"maxArtifactBytes": max_bytes} if max_bytes is not None else {}),
        "maxInFlight": max_in_flight,
    }


def normalize_sample_sink_specs(value: object) -> list[dict]:
    """Normalize a bounded replacement announcement; duplicate addresses are poisoned."""
    if not isinstance(value, list) or len(value) > MAX_DECLARED_SINKS:
        return []
    by_id: dict[str, dict] = {}
    poisoned: set[str] = set()
    for candidate in value:
        spec = _normalize_spec(candidate)
        if spec is None or spec["sinkId"] in poisoned:
            continue
        sink_id = spec["sinkId"]
        if sink_id in by_id:
            del by_id[sink_id]
            poisoned.add(sink_id)
            continue
        by_id[sink_id] = spec
    return list(by_id.values())


@dataclass(frozen=True)
class ValidatedSample:
    request_id: str
    embodiment_id: str
    sink_id: str
    artifact: dict


def sample_result(sample: ValidatedSample, result: dict) -> dict:
    """Build a receipt which preserves the request's exact correlation and sink address."""
    return {
        "type": "sample_result",
        "requestId": sample.request_id,
        "embodimentId": sample.embodiment_id,
        "sinkId": sample.sink_id,
        "result": result,
    }


def success_result(sample: ValidatedSample) -> dict:
    return sample_result(sample, {"ok": True})


def refusal_result(sample: ValidatedSample, detail: str) -> dict:
    return sample_result(
        sample,
        {"ok": False, "code": "refused", "detail": str(detail)[:MAX_DETAIL_CHARS]},
    )


def backpressure_result(
    sample: ValidatedSample, detail: str, retry_after_ms: Optional[int] = None
) -> dict:
    result: dict = {
        "ok": False,
        "code": "backpressure",
        "detail": str(detail)[:MAX_DETAIL_CHARS],
    }
    retry = _integer(retry_after_ms, 1, MAX_RETRY_MS)
    if retry is not None:
        result["retryAfterMs"] = retry
    return sample_result(sample, result)


def _correlation(raw: object) -> Optional[ValidatedSample]:
    if not isinstance(raw, dict) or not _has(
        raw, {"requestId", "embodimentId", "sinkId"}
    ):
        return None
    raw_request_id = raw.get("requestId")
    request_id = (
        raw_request_id
        if isinstance(raw_request_id, str)
        and raw_request_id.strip() == raw_request_id
        and 0 < len(raw_request_id) <= MAX_ADDRESS_CHARS
        else None
    )
    embodiment_id = _text(raw.get("embodimentId"), MAX_ADDRESS_CHARS)
    sink_id = _text(raw.get("sinkId"), MAX_ADDRESS_CHARS)
    if not request_id or not embodiment_id or not sink_id:
        return None
    return ValidatedSample(request_id, embodiment_id, sink_id, {})


def _normalize_artifact(value: object) -> Optional[dict]:
    if (
        not isinstance(value, dict)
        or not _only(
            value,
            {
                "source",
                "ref",
                "url",
                "artifactKind",
                "artifactFormat",
                "capturedAt",
                "seq",
                "sizeBytes",
            },
        )
        or not _has(
            value,
            {"source", "ref", "url", "artifactKind", "artifactFormat", "capturedAt"},
        )
    ):
        return None
    source = value.get("source")
    if (
        not isinstance(source, dict)
        or not _only(source, {"embodimentId", "channelId"})
        or not _has(source, {"embodimentId", "channelId"})
    ):
        return None
    source_embodiment_id = _text(source.get("embodimentId"), MAX_ADDRESS_CHARS)
    source_channel_id = _text(source.get("channelId"), MAX_ADDRESS_CHARS)
    ref = _text(value.get("ref"), MAX_REF_CHARS, wildcard=True)
    url = value.get("url")
    artifact_kind = _text(value.get("artifactKind"), MAX_KIND_CHARS)
    raw_format = value.get("artifactFormat")
    artifact_format = (
        None if raw_format is None else _text(raw_format, MAX_FORMAT_CHARS)
    )
    captured_at = _integer(value.get("capturedAt"), 0, 2**53 - 1)
    seq = None if "seq" not in value else _integer(value.get("seq"), 0, 2**53 - 1)
    size_bytes = (
        None
        if "sizeBytes" not in value
        else _integer(value.get("sizeBytes"), 0, MAX_ARTIFACT_BYTES)
    )
    if (
        not source_embodiment_id
        or not source_channel_id
        or not ref
        or not isinstance(url, str)
        or not url
        or len(url) > MAX_URL_CHARS
        or not artifact_kind
        or (raw_format is not None and artifact_format is None)
        or captured_at is None
        or ("seq" in value and seq is None)
        or ("sizeBytes" in value and size_bytes is None)
    ):
        return None
    return {
        "source": {
            "embodimentId": source_embodiment_id,
            "channelId": source_channel_id,
        },
        "ref": ref,
        "url": url,
        "artifactKind": artifact_kind,
        "artifactFormat": artifact_format,
        "capturedAt": captured_at,
        **({"seq": seq} if seq is not None else {}),
        **({"sizeBytes": size_bytes} if size_bytes is not None else {}),
    }


def validate_sample_request(
    raw: object, expected_embodiment_id: str, declarations: Sequence[dict]
) -> tuple[Optional[ValidatedSample], Optional[dict]]:
    """Return ``(sample, None)`` or ``(None, correlated refusal)``.

    ``(None, None)`` is reserved for an envelope with no bounded correlation/address tuple, which
    cannot be answered without inventing identity.
    """
    correlation = _correlation(raw)
    if correlation is None:
        return None, None
    assert isinstance(raw, dict)
    if not _only(
        raw, {"type", "requestId", "embodimentId", "sinkId", "artifact"}
    ) or not _has(raw, {"type", "requestId", "embodimentId", "sinkId", "artifact"}):
        return None, refusal_result(correlation, "sample request envelope is invalid")
    if (
        raw.get("type") != "sample"
        or correlation.embodiment_id != expected_embodiment_id
    ):
        return None, refusal_result(
            correlation, "sample request target is not this runtime"
        )
    specs = normalize_sample_sink_specs(list(declarations))
    matches = [spec for spec in specs if spec["sinkId"] == correlation.sink_id]
    if len(matches) != 1:
        return None, refusal_result(correlation, "sample sink is not uniquely declared")
    artifact = _normalize_artifact(raw.get("artifact"))
    if artifact is None:
        return None, refusal_result(
            correlation, "sample artifact is invalid or unbounded"
        )
    spec = matches[0]
    accepted = any(
        pair["artifactKind"] == artifact["artifactKind"]
        and pair["artifactFormat"] == artifact["artifactFormat"]
        for pair in spec["accepts"]
    )
    if not accepted:
        return None, refusal_result(
            correlation, "artifact representation is not accepted"
        )
    if "maxArtifactBytes" in spec and (
        "sizeBytes" not in artifact or artifact["sizeBytes"] > spec["maxArtifactBytes"]
    ):
        return None, refusal_result(
            correlation, "artifact size is missing or exceeds the sink limit"
        )
    return (
        ValidatedSample(
            correlation.request_id,
            correlation.embodiment_id,
            correlation.sink_id,
            artifact,
        ),
        None,
    )
