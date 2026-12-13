"""Exact, bounded sampled-frame ingress for the VLA runtime.

The routing address is modality-neutral at the platform boundary. This module is the deliberately
modality-specific adapter behind VLA's ``frames`` sink: it validates one concrete image
representation, resolves only inline or same-origin artifacts, and returns bytes only after Pillow
has decoded them successfully within a pixel bound.
"""

from __future__ import annotations

import base64
import io
import urllib.parse
import urllib.request

from PIL import Image

from commandagi_sample_sink import (
    ValidatedSample,
    backpressure_result,
    normalize_sample_sink_specs,
    refusal_result,
    success_result,
    validate_sample_request,
)

SINK_ID = "frames"
MAX_IN_FLIGHT = 4
RETRY_AFTER_MS = 100
MAX_ARTIFACT_BYTES = 16 * 1024 * 1024
MAX_ARTIFACT_URL_CHARS = 24_000_000
MAX_IMAGE_PIXELS = 16_777_216

_ACCEPTED_FORMATS = {"image/jpeg", "image/png", "image/webp"}
_SINKS = normalize_sample_sink_specs(
    [
        {
            "sinkId": SINK_ID,
            "label": "VLA observation input",
            "accepts": [
                {"artifactKind": "frame", "artifactFormat": None},
                *[
                    {"artifactKind": kind, "artifactFormat": format_}
                    for kind in ("frame", "visual")
                    for format_ in sorted(_ACCEPTED_FORMATS)
                ],
            ],
            "maxInFlight": MAX_IN_FLIGHT,
        }
    ]
)


def declarations(embodiment_id: str, *, backend_ready: bool) -> list[dict]:
    """Return executable live authority only when address and policy backend both exist."""
    if not embodiment_id or not backend_ready:
        return []
    return [
        {
            **spec,
            "accepts": [dict(accepted) for accepted in spec["accepts"]],
        }
        for spec in _SINKS
    ]


def _http_origin(url: str) -> tuple[str, str, int] | None:
    try:
        parsed = urllib.parse.urlsplit(url)
        scheme = parsed.scheme.lower()
        if scheme not in {"http", "https"} or not parsed.hostname:
            return None
        if parsed.username is not None or parsed.password is not None:
            return None
        return scheme, parsed.hostname.lower(), parsed.port or (443 if scheme == "https" else 80)
    except (TypeError, ValueError):
        return None


def _data_url(url: str) -> tuple[bytes, str | None] | None:
    head, comma, payload = url.partition(",")
    if not comma:
        return None
    media_type = head[5:].split(";", 1)[0].strip().lower() or None
    try:
        blob = (
            base64.b64decode(payload, validate=True)
            if ";base64" in head
            else urllib.parse.unquote_to_bytes(payload)
        )
    except (ValueError, TypeError):
        return None
    return (blob, media_type) if 0 < len(blob) <= MAX_ARTIFACT_BYTES else None


def _http_url(url: str, allowed_http_origin: str) -> tuple[bytes, str | None] | None:
    if _http_origin(url) is None or _http_origin(url) != _http_origin(allowed_http_origin):
        return None

    class _NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            return None

    try:
        request = urllib.request.Request(url, method="GET")
        request.add_header("user-agent", "commandagi-vla/1.0")
        with urllib.request.build_opener(_NoRedirect()).open(request, timeout=8) as response:
            length = response.headers.get("content-length")
            if length is not None and int(length) > MAX_ARTIFACT_BYTES:
                return None
            blob = response.read(MAX_ARTIFACT_BYTES + 1)
            if not 0 < len(blob) <= MAX_ARTIFACT_BYTES:
                return None
            media_type = response.headers.get_content_type().lower()
            return blob, media_type or None
    except Exception:
        return None


def _decoded_format(blob: bytes) -> str | None:
    try:
        with Image.open(io.BytesIO(blob)) as image:
            format_ = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}.get(
                str(image.format).upper()
            )
            width, height = image.size
            if (
                format_ not in _ACCEPTED_FORMATS
                or width <= 0
                or height <= 0
                or width * height > MAX_IMAGE_PIXELS
            ):
                return None
            image.load()
            return format_
    except Exception:
        return None


def decode_inline_frame(url: str) -> bytes | None:
    """Decode a live viewer data URL through the same byte/MIME/image bounds as the exact sink."""
    if not isinstance(url, str) or not url.startswith("data:") or len(url) > MAX_ARTIFACT_URL_CHARS:
        return None
    loaded = _data_url(url)
    if loaded is None:
        return None
    blob, reported_format = loaded
    decoded_format = _decoded_format(blob)
    if decoded_format is None or (
        reported_format is not None and reported_format != decoded_format
    ):
        return None
    return blob


def resolve_frame_artifact(artifact: dict, allowed_http_origin: str) -> bytes | None:
    """Resolve and fully decode one already contract-validated frame artifact."""
    url = artifact.get("url")
    if not isinstance(url, str) or not url or len(url) > MAX_ARTIFACT_URL_CHARS:
        return None
    loaded = (
        _data_url(url)
        if url.startswith("data:")
        else _http_url(url, allowed_http_origin)
        if url.startswith(("http://", "https://"))
        else None
    )
    if loaded is None:
        return None
    blob, reported_format = loaded
    decoded_format = _decoded_format(blob)
    declared_format = artifact.get("artifactFormat")
    if decoded_format is None:
        return None
    if reported_format is not None and reported_format != decoded_format:
        return None
    if declared_format is not None and declared_format != decoded_format:
        return None
    return blob


__all__ = [
    "MAX_IN_FLIGHT",
    "RETRY_AFTER_MS",
    "ValidatedSample",
    "backpressure_result",
    "decode_inline_frame",
    "declarations",
    "refusal_result",
    "resolve_frame_artifact",
    "success_result",
    "validate_sample_request",
]
