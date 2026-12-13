"""CommandAGI `stt` service runtime — the STREAMING PRODUCER.

Subscribes to one or more source **audio** channels of a session and publishes a rolling
speech-to-text transcript (``transcript-v1``) back onto the data plane of its OWN service session —
closing the "agent can hear physical mics" loop (docs/PRESENCE.md §2e, docs/SURFACES.md §2f). The
DO already maps an ``audio``/``transcript`` channel to a ``transcript`` representation
(``deployments/platform/cloudflare/api-worker/src/agent-session-do.ts`` ``representationFor`` → ``"transcript"``), so this lights up as
the planned Transcript surface with no platform change.

════════════════════════════════════════════════════════════════════════════════════════════════
CONNECTION CONTRACT — verified against the sibling ``deployments/workloads/processors/video-object-indexer`` runtime (which IS
checked out in-repo and implements the same platform service contract), plus docs/SERVICES.md
§3d/§3e and docs/STREAMS.md §2. ``scene-splat`` (the canonical reference in the docs) is a private
git submodule that is NOT checked out here; semantic-video is its in-repo twin, so the shapes below
are copied from working code, not guessed. Evidence anchors are cited inline.
════════════════════════════════════════════════════════════════════════════════════════════════

PUBLISH (our OWN session DO) — a runtime WebSocket, ``role=agent`` (mirrors
``semantic_video/runtime.py`` ``runtime_ws_url`` + ``Runtime.run``):

    wss://{COMMANDAGI_CONTROL_URL}{?|&}runtime=1&role=agent&token={COMMANDAGI_TOKEN}

  then, in order:
    {"type": "status",   "status": "live"}
    {"type": "channels", "channels": [{"channelId": "transcript", "label": "Transcript",
                                       "kind": "transcript"}]}
    {"type": "agent_message", "text": "<status line>"}
  and thereafter, whenever the transcript changes (throttled):
    {"type": "data", "channelId": "transcript", "kind": "transcript", "format": "transcript-v1",
     "url": "data:application/json;base64,<transcript-v1 json>", "at": <epoch ms>}

  The DO ingests this at its ``/internal/publish-data`` handler and re-broadcasts
  ``{t:"data", embodimentId, channelId, kind, url, format, at}`` to viewers + records it
  (``deployments/platform/cloudflare/api-worker/src/agent-session-do.ts`` ~L1219/L1230). ServerMessage's ``data`` carries only a
  ``url`` (no ``inline`` field), so — exactly like semantic-video's small structured payloads — we
  inline the transcript JSON as a ``data:application/json;base64,…`` url (:func:`_json_data_url`)
  rather than uploading a tiny blob to R2. The announced channel kind ``transcript`` matches
  ``serviceChannels("stt")`` in ``packages/domain/core/src/ontology.ts``.

SUBSCRIBE (each source audio channel) — an authenticated VIEWER WebSocket, reusing the existing
broadcast (SERVICES.md §3d — no DO-to-DO plumbing; mirrors ``SourceSubscription`` in
semantic-video):

    wss://{COMMANDAGI_CONTROL_BASE}/rt/run/{sourceThreadId}?role=viewer&token={COMMANDAGI_SUBSCRIBE_TOKEN}

  Audio rides the NON-VISUAL ``data`` message (docs/STREAMS.md §2 — screens/cameras use ``frame``;
  audio/lidar/depth use ``data``). A mic host publishes clips as
  (``packages/runtime/host-core/src/client.ts`` ``pullSensorOnce`` → ``publishData`` → the DO broadcast):
    {"t": "data", "embodimentId": "...", "channelId": "audio", "kind": "audio",
     "url": "data:audio/webm;base64,…", "format": "opus", "at": <ms>}
  We filter to the subscribed ``(embodimentId, channelId)`` from ``COMMANDAGI_INPUTS`` and decode
  ``url`` — a ``data:`` url (base64 clip bytes) inline, or an ``https`` artifact we fetch.
  (NB: this differs from a camera consumer — we key on ``t == "data"``, not ``"frame"``.)

Honest degrade: the faster-whisper import/model is lazy (:mod:`stt.transcribe`). If it can't load,
the runtime publishes a ``degraded`` status + an ``agent_message`` and emits NO transcript text — it
never fabricates words. A silent clip (VAD) likewise yields no text, which is correct, not an error.
``python -c "import stt.runtime"`` works on a bare interpreter (no faster-whisper).
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import math
import os
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Awaitable, Callable, List, Optional

# `async for ws in websockets.connect(...)` (below) is a RECONNECTING iterator: a handshake rejected
# with a 500/502/503/504 status is treated as transient and retried forever, and the library's own nod
# to operator visibility for that case is a single `INFO`-level log via
# `logging.getLogger("websockets.client")` — invisible on this container's default logging config
# (Python's last-resort handler only surfaces WARNING+), so a container stuck retrying a rejected
# handshake looked exactly as silent as the cloud simulation host's `unexpected-response` bug once did. (A rejected
# handshake with any OTHER status — the 401/403 class an auth/contract bug actually produces — is
# already FATAL and crashes this process with a traceback; this only closes the narrower "retries
# forever, says nothing" gap.) See
# docs/records/findings/2026-09-09-runtime-control-url-eight-hand-spellings-one-owner.md.
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")

from commandagi_sample_sink import (
    ValidatedSample,
    backpressure_result,
    normalize_sample_sink_specs,
    refusal_result,
    success_result,
    validate_sample_request,
)

from commandagi_source_trigger import (
    SourceTriggerGate,
    apply_source_trigger_config,
    gate_data_message,
)

from . import transcribe
from .schemas import Transcript, TranscriptSegment

# --- env (the provisioned service container's runtime contract) -------------

CONTROL_URL = os.environ.get("COMMANDAGI_CONTROL_URL", "")
TOKEN = os.environ.get("COMMANDAGI_TOKEN", "")
CONTROL_BASE = os.environ.get("COMMANDAGI_CONTROL_BASE", "")
SUBSCRIBE_TOKEN = os.environ.get("COMMANDAGI_SUBSCRIBE_TOKEN", "")
SERVICE = os.environ.get("COMMANDAGI_SERVICE", "stt")
EMBODIMENT_ID = os.environ.get("COMMANDAGI_EMBODIMENT_ID", "")

# Max utterances kept in the rolling window (the durable history lives in the platform recording).
MAX_SEGMENTS = max(
    1, int(os.environ.get("COMMANDAGI_STT_MAX_SEGMENTS", "200") or "200")
)

# Publish the transcript at most this often, even under a burst of clips (coalescing).
PUBLISH_MIN_INTERVAL_SEC = 0.4
# Heartbeat: re-announce the status line this often so an idle "no audio yet" stays legible.
STATUS_HEARTBEAT_SEC = 30.0
MAX_AUDIO_ARTIFACT_BYTES = 16 * 1024 * 1024
MAX_AUDIO_ARTIFACT_URL_CHARS = 24_000_000
MAX_TRANSCRIPT_SEGMENT_CHARS = 16_000
MAX_TRANSCRIPT_JSON_BYTES = 60_000
SAMPLE_SINK_ID = "transcribe"
SAMPLE_MAX_IN_FLIGHT = 4
SAMPLE_RETRY_MS = 100
SAMPLE_SINKS = normalize_sample_sink_specs(
    [
        {
            "sinkId": SAMPLE_SINK_ID,
            "label": "Transcription input",
            # These are the formats actually emitted by first-party desktop and phone capture.
            "accepts": [
                {"artifactKind": "audio", "artifactFormat": "opus"},
                {"artifactKind": "audio", "artifactFormat": "wav"},
                {"artifactKind": "audio", "artifactFormat": "aac"},
            ],
            "maxInFlight": SAMPLE_MAX_IN_FLIGHT,
        }
    ]
)

try:
    INPUTS: List[dict] = json.loads(os.environ.get("COMMANDAGI_INPUTS", "[]")) or []
except json.JSONDecodeError:
    INPUTS = []


# --- WS URL builders --------------------------------------------------------


def runtime_ws_url() -> str:
    base = CONTROL_URL.replace("https://", "wss://").replace("http://", "ws://")
    sep = "&" if "?" in base else "?"
    return f"{base}{sep}runtime=1&role=agent&token={TOKEN}"


def _origin_from_control_url() -> str:
    """CONTROL_URL is ``<origin>/rt/run/<key>…``; strip back to the origin for the subscribe base."""
    marker = "/rt/run/"
    idx = CONTROL_URL.find(marker)
    return CONTROL_URL[:idx] if idx > 0 else CONTROL_URL


def _source_label(inp: dict) -> str:
    """Human/source id for a clip's ``segment.source`` — ``<embodimentId>/<channelId>``."""
    return f"{inp.get('embodimentId', '?')}/{inp.get('channelId', '?')}"


# --- payload encode / audio decode -----------------------------------------


def _json_data_url(obj: object) -> str:
    """Encode a small JSON payload as a ``data:application/json;base64,…`` url — the ServerMessage
    ``data`` message carries a ``url`` (never an inline blob), and the platform viewers decode this
    synchronously (same convention as semantic-video's objects/events)."""
    raw = json.dumps(obj, separators=(",", ":")).encode("utf-8")
    return "data:application/json;base64," + base64.b64encode(raw).decode("ascii")


def _decode_data_url(url: str) -> Optional[bytes]:
    """Decode a ``data:`` url's payload to raw bytes (base64 or literal). None for non-``data:``."""
    if not url.startswith("data:") or len(url) > MAX_AUDIO_ARTIFACT_URL_CHARS:
        return None
    head, _, payload = url.partition(",")
    if not _:
        return None
    if ";base64" in head:
        try:
            blob = base64.b64decode(payload, validate=True)
        except Exception:
            return None
    else:
        try:
            blob = urllib.parse.unquote_to_bytes(payload)
        except Exception:
            return None
    return blob if 0 < len(blob) <= MAX_AUDIO_ARTIFACT_BYTES else None


def _normalized_http_origin(url: str) -> Optional[tuple[str, str, int]]:
    try:
        parsed = urllib.parse.urlsplit(url)
        scheme = parsed.scheme.lower()
        if scheme not in {"http", "https"} or not parsed.hostname:
            return None
        if parsed.username is not None or parsed.password is not None:
            return None
        return (
            scheme,
            parsed.hostname.lower(),
            parsed.port or (443 if scheme == "https" else 80),
        )
    except (TypeError, ValueError):
        return None


def _data_url_media_type(url: str) -> Optional[str]:
    if not url.startswith("data:"):
        return None
    media_type = url[5:].partition(",")[0].split(";", 1)[0].strip().lower()
    return media_type or None


def _format_accepts_media_type(
    artifact_format: Optional[str], media_type: Optional[str]
) -> bool:
    if artifact_format is None:
        return True
    accepted = {
        "opus": {"audio/webm", "audio/ogg", "audio/opus"},
        "wav": {"audio/wav", "audio/x-wav", "audio/wave"},
        "aac": {"audio/mp4", "audio/aac", "audio/x-m4a"},
    }
    return media_type in accepted.get(artifact_format, set())


def _audio_bytes_match_format(blob: bytes, artifact_format: Optional[str]) -> bool:
    """Check the actual container signature for every representation the sink declares."""
    if artifact_format is None:
        return True
    if artifact_format == "wav":
        return len(blob) >= 12 and blob.startswith(b"RIFF") and blob[8:12] == b"WAVE"
    if artifact_format == "opus":
        return (
            (blob.startswith(b"OggS") and b"OpusHead" in blob[:512])
            or (blob.startswith(b"\x1aE\xdf\xa3") and b"A_OPUS" in blob[:16_384])
            or blob.startswith(b"OpusHead")
        )
    if artifact_format == "aac":
        return (len(blob) >= 12 and blob[4:8] == b"ftyp") or (
            len(blob) >= 2 and blob[0] == 0xFF and (blob[1] & 0xF6) == 0xF0
        )
    return False


def _fetch_url_bytes(
    url: str,
    timeout: float = 15.0,
    allowed_http_origin: Optional[str] = None,
    artifact_format: Optional[str] = None,
) -> Optional[bytes]:
    """Fetch a bounded, same-origin audio artifact with redirects disabled."""
    if (
        len(url) > MAX_AUDIO_ARTIFACT_URL_CHARS
        or _normalized_http_origin(url) is None
        or _normalized_http_origin(url)
        != _normalized_http_origin(allowed_http_origin or "")
    ):
        return None

    class _NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            return None

    try:
        req = urllib.request.Request(url, method="GET")
        req.add_header("user-agent", "commandagi-stt/1.0")
        opener = urllib.request.build_opener(_NoRedirect())
        with opener.open(req, timeout=timeout) as response:
            length = response.headers.get("content-length")
            if length is not None and int(length) > MAX_AUDIO_ARTIFACT_BYTES:
                return None
            media_type = response.headers.get_content_type().lower()
            if not _format_accepts_media_type(artifact_format, media_type):
                return None
            blob = response.read(MAX_AUDIO_ARTIFACT_BYTES + 1)
            return (
                blob
                if 0 < len(blob) <= MAX_AUDIO_ARTIFACT_BYTES
                and _audio_bytes_match_format(blob, artifact_format)
                else None
            )
    except Exception as e:
        print(
            f"[stt] audio fetch failed for {url[:64]}… ({type(e).__name__}: {e})",
            flush=True,
        )
        return None


async def resolve_audio_bytes(
    url: str,
    *,
    allowed_http_origin: Optional[str] = None,
    artifact_format: Optional[str] = None,
) -> Optional[bytes]:
    """Turn a clip ``url`` into raw encoded audio bytes — inline ``data:`` (sync) or ``https`` (fetch)."""
    if not url:
        return None
    if url.startswith("data:"):
        if not _format_accepts_media_type(artifact_format, _data_url_media_type(url)):
            return None
        blob = _decode_data_url(url)
        return (
            blob if blob and _audio_bytes_match_format(blob, artifact_format) else None
        )
    if url.startswith("http://") or url.startswith("https://"):
        return await asyncio.to_thread(
            _fetch_url_bytes,
            url,
            15.0,
            allowed_http_origin,
            artifact_format,
        )
    return None


# --- viewer subscription (input) -------------------------------------------


@dataclass(frozen=True)
class SourceAudioObservation:
    source_label: str
    url: str
    origin: dict
    artifact_kind: str
    artifact_format: Optional[str]


def _source_audio_observation_from_message(
    message: object,
    *,
    embodiment_id: str,
    channel_id: str,
) -> Optional[SourceAudioObservation]:
    """Accept only exact source-authored identity; never bind a clip to a newer/latest artifact."""
    if not isinstance(message, dict) or message.get("t") != "data":
        return None
    source_embodiment_id = message.get("embodimentId")
    if source_embodiment_id != embodiment_id or message.get("channelId") != channel_id:
        return None
    ref = message.get("ref")
    url = message.get("url")
    seq = message.get("seq")
    at = message.get("at")
    if (
        not isinstance(ref, str)
        or ref != ref.strip()
        or not ref
        or len(ref) > 2_048
    ):
        return None
    if not isinstance(url, str) or not url or len(url) > MAX_AUDIO_ARTIFACT_URL_CHARS:
        return None
    if (
        not isinstance(seq, int)
        or isinstance(seq, bool)
        or seq <= 0
        or seq > 2**53 - 1
        or not isinstance(at, (int, float))
        or isinstance(at, bool)
        or not math.isfinite(at)
        or int(at) != at
        or at < 0
    ):
        return None
    kind = message.get("kind")
    artifact_kind = kind if isinstance(kind, str) and 0 < len(kind) <= 128 else "audio"
    raw_format = message.get("format")
    artifact_format = (
        raw_format
        if isinstance(raw_format, str) and 0 < len(raw_format) <= 128
        else None
    )
    origin = {
        "source": {"embodimentId": embodiment_id, "channelId": channel_id},
        "ref": ref,
        "seq": seq,
        "at": int(at),
    }
    return SourceAudioObservation(
        source_label=f"{embodiment_id}/{channel_id}",
        url=url,
        origin=origin,
        artifact_kind=artifact_kind,
        artifact_format=artifact_format,
    )


class AudioSubscription:
    """Consume one source session's AUDIO channel as an authenticated viewer (SERVICES.md §3d).

    Opens a viewer WebSocket to the source session DO with the scoped subscribe token, filters to the
    subscribed ``(embodimentId, channelId)`` on ``t == "data"`` messages (audio is a non-visual ``data``
    stream, docs/STREAMS.md §2), and hands each clip's ``url`` to a callback. Auto-reconnects.
    """

    def __init__(
        self,
        *,
        control_base: str,
        source_thread_id: str,
        embodiment_id: str,
        channel_id: str,
        token: str,
        on_clip: Callable[[SourceAudioObservation], Awaitable[None]],
    ) -> None:
        self.control_base = control_base.rstrip("/")
        self.source_thread_id = source_thread_id
        self.embodiment_id = embodiment_id
        self.channel_id = channel_id
        self.token = token
        self.on_clip = on_clip
        self.clips_seen = 0

    def ws_url(self) -> str:
        base = self.control_base.replace("https://", "wss://").replace(
            "http://", "ws://"
        )
        return f"{base}/rt/run/{self.source_thread_id}?role=viewer&token={self.token}"

    async def run(self) -> None:
        import websockets

        async for ws in websockets.connect(
            self.ws_url(),
            user_agent_header="commandagi-runtime/1.0",
            ping_interval=20,
            max_size=32 * 1024 * 1024,
        ):
            try:
                async for raw in ws:
                    try:
                        msg = json.loads(raw)
                    except (json.JSONDecodeError, TypeError):
                        continue
                    # One exact validator matches the address and keeps the envelope's immutable ref.
                    observation = _source_audio_observation_from_message(
                        msg,
                        embodiment_id=self.embodiment_id,
                        channel_id=self.channel_id,
                    )
                    if observation is not None:
                        self.clips_seen += 1
                        await self.on_clip(observation)
            except websockets.ConnectionClosed:
                await asyncio.sleep(2)


# --- the runtime ------------------------------------------------------------


class Runtime:
    def __init__(self) -> None:
        self.transcript = Transcript()
        # Bounded queue of exact source observations awaiting transcription — a burst can't grow it
        # without bound; when full we drop the OLDEST (a stale ~1s clip is worthless) so we stay live.
        self.queue: "asyncio.Queue[tuple[str, SourceAudioObservation]]" = asyncio.Queue(
            maxsize=64
        )
        self._dirty = False  # transcript changed since last publish
        self._last_publish = 0.0
        self._clips_transcribed = 0
        self._degraded = False
        self._backend_ready = transcribe.available()
        self._transcribe_lock = asyncio.Lock()
        self._source_gate = SourceTriggerGate()
        self._pending_evidence: list[tuple[dict, dict]] = []
        self._sample_queue: "asyncio.Queue[tuple[object, ValidatedSample]]" = (
            asyncio.Queue(maxsize=SAMPLE_MAX_IN_FLIGHT)
        )

    # ---- publish helpers (own session DO) ----

    async def _safe_send(self, ws, payload: dict) -> bool:
        try:
            await ws.send(json.dumps(payload))
            return True
        except Exception:
            return False

    def _channels(self) -> List[dict]:
        # Matches serviceChannels("stt") in packages/domain/core/src/ontology.ts.
        return [
            {"channelId": "transcript", "label": "Transcript", "kind": "transcript"}
        ]

    def _sample_sinks(self) -> List[dict]:
        return (
            [dict(spec) for spec in SAMPLE_SINKS]
            if EMBODIMENT_ID and self._backend_ready and not self._degraded
            else []
        )

    def _status_text(self) -> str:
        reason = transcribe.unavailable_reason()
        ready = (
            "ready"
            if transcribe.available()
            else (f"off ({reason})" if reason else "loading…")
        )
        bits = [
            f"{len(INPUTS)} audio input(s)",
            f"model: {transcribe.MODEL_SIZE} ({transcribe.DEVICE}/{transcribe.COMPUTE_TYPE})",
            f"whisper: {ready}",
            f"clips: {self._clips_transcribed}",
            f"segments: {len(self.transcript.segments)}",
        ]
        return "Transcripts online — " + ", ".join(bits)

    def _apply_config(self, message: object) -> None:
        if (
            isinstance(message, dict)
            and message.get("type") == "config"
            and "triggers" in message
        ):
            apply_source_trigger_config(
                self._source_gate, message.get("triggers"), EMBODIMENT_ID
            )

    def _trim_transcript(self) -> None:
        """Keep every published transcript inside the shared structured-observation budget."""
        if self.transcript.segments:
            self.transcript.segments[-1].text = self.transcript.segments[-1].text[
                :MAX_TRANSCRIPT_SEGMENT_CHARS
            ]
        while (
            len(self.transcript.segments) > 1
            and len(
                json.dumps(
                    self.transcript.to_dict(updated_at=int(time.time() * 1000)),
                    separators=(",", ":"),
                ).encode("utf-8")
            )
            > MAX_TRANSCRIPT_JSON_BYTES
        ):
            self.transcript.segments.pop(0)

    async def _publish_transcript(
        self, ws, sample: Optional[ValidatedSample] = None
    ) -> bool:
        if sample is not None:
            self._remember_sample_evidence(sample)
        updated_at = int(time.time() * 1000)
        message = {
            "type": "data",
            "channelId": "transcript",
            "kind": "transcript",
            "format": "transcript-v1",
            "url": _json_data_url(self.transcript.to_dict(updated_at=updated_at)),
            "at": updated_at,
        }
        if self._pending_evidence:
            message["origins"] = [
                origin for origin, _evidence in self._pending_evidence
            ]
            message["originArtifacts"] = [
                evidence for _origin, evidence in self._pending_evidence
            ]
        routed = gate_data_message(self._source_gate, message, updated_at)
        if routed is None or not await self._safe_send(ws, routed):
            return False
        self._last_publish = time.monotonic()
        self._dirty = False
        self._pending_evidence.clear()
        return True

    def _remember_evidence(
        self,
        *,
        origin: dict,
        url: str,
        artifact_kind: str,
        artifact_format: Optional[str],
    ) -> None:
        evidence = {"origin": origin, "url": url, "kind": artifact_kind}
        if artifact_format is not None:
            evidence["format"] = artifact_format
        key = (
            origin["source"]["embodimentId"],
            origin["source"]["channelId"],
            origin["ref"],
            origin.get("seq"),
        )
        self._pending_evidence = [
            item
            for item in self._pending_evidence
            if (
                item[0]["source"]["embodimentId"],
                item[0]["source"]["channelId"],
                item[0]["ref"],
                item[0].get("seq"),
            )
            != key
        ][-15:]
        self._pending_evidence.append((origin, evidence))

    def _remember_sample_evidence(self, sample: ValidatedSample) -> None:
        artifact = sample.artifact
        origin = {
            "source": dict(artifact["source"]),
            "ref": artifact["ref"],
            "at": artifact["capturedAt"],
            **({"seq": artifact["seq"]} if "seq" in artifact else {}),
        }
        self._remember_evidence(
            origin=origin,
            url=artifact["url"],
            artifact_kind=artifact["artifactKind"],
            artifact_format=artifact["artifactFormat"],
        )

    # ---- clip intake + transcription ----

    async def _on_clip(
        self, source_label: str, observation: SourceAudioObservation
    ) -> None:
        """A source audio clip arrived — enqueue it (drop-oldest when saturated)."""
        if self._degraded:
            return  # no backend — don't buffer clips we can't transcribe
        try:
            self.queue.put_nowait((source_label, observation))
        except asyncio.QueueFull:
            try:
                self.queue.get_nowait()  # drop the oldest stale clip
                self.queue.task_done()
            except asyncio.QueueEmpty:
                pass
            try:
                self.queue.put_nowait((source_label, observation))
            except asyncio.QueueFull:
                pass

    async def _transcribe_worker(self, ws) -> None:
        """Single serial worker: dequeue clips, decode → transcribe (in a thread), append segments.
        Serial so the CPU model isn't oversubscribed; the queue absorbs bursts."""
        while True:
            source_label, observation = await self.queue.get()
            try:
                processed, _reason = await self._process_clip(
                    ws,
                    source_label,
                    observation.url,
                    observation.artifact_format,
                )
                if processed and self._dirty:
                    self._remember_evidence(
                        origin=observation.origin,
                        url=observation.url,
                        artifact_kind=observation.artifact_kind,
                        artifact_format=observation.artifact_format,
                    )
            finally:
                self.queue.task_done()

    async def _process_clip(
        self,
        ws,
        source_label: str,
        url: str,
        artifact_format: Optional[str] = None,
    ) -> tuple[bool, str]:
        audio = await resolve_audio_bytes(
            url,
            allowed_http_origin=CONTROL_BASE or _origin_from_control_url(),
            artifact_format=artifact_format,
        )
        if not audio:
            return False, "audio artifact could not be resolved within bounds"
        try:
            # Subscription and exact-sample inputs share one model admission lock. Separate bounded
            # queues cannot accidentally turn into concurrent GPU/CPU inference.
            async with self._transcribe_lock:
                result = await asyncio.to_thread(transcribe.transcribe_clip, audio)
        except transcribe.ModelUnavailableError as error:
            await self._enter_degraded(ws, str(error))
            return False, "speech-to-text backend is unavailable"
        except transcribe.ClipProcessingError:
            return (
                False,
                "audio artifact could not be decoded by the speech-to-text backend",
            )
        self._clips_transcribed += 1
        text = (result.text or "").strip()
        if not text:
            return (
                True,
                "",
            )  # silence is a successful, non-fabricated transcription result
        self.transcript.segments.append(
            TranscriptSegment(
                t=int(time.time() * 1000),
                text=text,
                source=source_label,
                speaker=None,
                lang=result.lang,
                conf=result.conf,
            )
        )
        if len(self.transcript.segments) > MAX_SEGMENTS:
            self.transcript.segments = self.transcript.segments[-MAX_SEGMENTS:]
        self._trim_transcript()
        self._dirty = True
        return True, ""

    async def _enqueue_sample(self, ws, raw: object) -> None:
        sample, refusal = validate_sample_request(
            raw, EMBODIMENT_ID, self._sample_sinks()
        )
        if refusal is not None:
            await self._safe_send(ws, refusal)
            return
        if sample is None:
            return
        try:
            self._sample_queue.put_nowait((ws, sample))
        except asyncio.QueueFull:
            await self._safe_send(
                ws,
                backpressure_result(
                    sample,
                    "transcription sample queue is full",
                    SAMPLE_RETRY_MS,
                ),
            )

    async def _sample_worker(self, ws) -> None:
        queue = self._sample_queue
        while True:
            destination, sample = await queue.get()
            try:
                source = sample.artifact["source"]
                source_label = f"{source['embodimentId']}/{source['channelId']}"
                processed, reason = await self._process_clip(
                    ws,
                    source_label,
                    sample.artifact["url"],
                    sample.artifact["artifactFormat"],
                )
                if processed:
                    if self._dirty:
                        published = await self._publish_transcript(ws, sample)
                        result = (
                            success_result(sample)
                            if published
                            else refusal_result(sample, "transcript publication failed")
                        )
                    else:
                        result = success_result(sample)
                else:
                    result = refusal_result(sample, reason)
                await self._safe_send(destination, result)
            except Exception as exc:
                await self._safe_send(
                    destination,
                    refusal_result(
                        sample, f"transcription sample failed: {type(exc).__name__}"
                    ),
                )
            finally:
                queue.task_done()

    async def _enter_degraded(self, ws, reason: str) -> None:
        if self._degraded:
            return
        self._degraded = True
        self._backend_ready = False
        print(f"[stt] model_unavailable — {reason}", flush=True)
        await self._safe_send(ws, {"type": "status", "status": "degraded"})
        await self._safe_send(
            ws,
            {
                "type": "agent_message",
                "text": f"[model_unavailable] speech-to-text backend unavailable: {reason}",
            },
        )
        await self._safe_send(ws, {"type": "sample_sinks", "sinks": []})

    async def _publish_loop(self, ws) -> None:
        """Publish the transcript when it changes, coalesced to PUBLISH_MIN_INTERVAL_SEC."""
        while True:
            await asyncio.sleep(PUBLISH_MIN_INTERVAL_SEC)
            if self._dirty:
                await self._publish_transcript(ws)

    async def _status_loop(self, ws) -> None:
        while True:
            await asyncio.sleep(STATUS_HEARTBEAT_SEC)
            await self._safe_send(
                ws, {"type": "agent_message", "text": self._status_text()}
            )

    # ---- subscriptions ----

    async def _run_subscriptions(self) -> None:
        tasks = []
        base = CONTROL_BASE or _origin_from_control_url()
        for inp in INPUTS:
            label = _source_label(inp)

            async def on_clip(
                observation: SourceAudioObservation, _label=label
            ) -> None:
                await self._on_clip(_label, observation)

            sub = AudioSubscription(
                control_base=base,
                source_thread_id=str(inp["sourceThreadId"]),
                embodiment_id=str(inp["embodimentId"]),
                channel_id=str(inp["channelId"]),
                token=SUBSCRIBE_TOKEN,
                on_clip=on_clip,
            )
            tasks.append(asyncio.create_task(sub.run()))
        if tasks:
            await asyncio.gather(*tasks)

    async def _drain_incoming(self, ws) -> None:
        async for raw in ws:
            if not isinstance(raw, str):
                continue
            try:
                message = json.loads(raw)
            except (json.JSONDecodeError, TypeError):
                continue
            if isinstance(message, dict) and message.get("type") == "sample":
                await self._enqueue_sample(ws, message)
            elif isinstance(message, dict) and message.get("type") == "config":
                self._apply_config(message)

    async def run(self) -> None:
        import websockets

        if not CONTROL_URL or not TOKEN:
            raise RuntimeError(
                "stt.runtime requires COMMANDAGI_CONTROL_URL + COMMANDAGI_TOKEN (publish), and "
                "COMMANDAGI_INPUTS + COMMANDAGI_SUBSCRIBE_TOKEN (subscribe to source audio channels)."
            )
        # Prove the backend before declaring an executable sink. A declaration is live authority,
        # not an optimistic readiness hint, so a cold model load completes before the socket advertises it.
        await asyncio.to_thread(transcribe.probe)
        self._backend_ready = transcribe.available()
        self._degraded = not self._backend_ready

        async for ws in websockets.connect(
            runtime_ws_url(),
            user_agent_header="commandagi-runtime/1.0",
            ping_interval=20,
            max_size=32 * 1024 * 1024,
        ):
            try:
                self._sample_queue = asyncio.Queue(maxsize=SAMPLE_MAX_IN_FLIGHT)
                apply_source_trigger_config(self._source_gate, [], EMBODIMENT_ID)
                await ws.send(
                    json.dumps(
                        {
                            "type": "status",
                            "status": "live" if self._backend_ready else "degraded",
                        }
                    )
                )
                await ws.send(
                    json.dumps({"type": "channels", "channels": self._channels()})
                )
                await ws.send(
                    json.dumps({"type": "sample_sinks", "sinks": self._sample_sinks()})
                )
                await ws.send(
                    json.dumps({"type": "agent_message", "text": self._status_text()})
                )
                tasks = [
                    asyncio.create_task(self._transcribe_worker(ws)),
                    asyncio.create_task(self._publish_loop(ws)),
                    asyncio.create_task(self._status_loop(ws)),
                    asyncio.create_task(self._sample_worker(ws)),
                    asyncio.create_task(self._drain_incoming(ws)),
                ]
                if INPUTS:
                    tasks.append(asyncio.create_task(self._run_subscriptions()))
                closed = asyncio.create_task(ws.wait_closed())
                try:
                    done, _ = await asyncio.wait(
                        [closed, *tasks], return_when=asyncio.FIRST_COMPLETED
                    )
                    for task in done:
                        if task is not closed:
                            task.result()
                finally:
                    for task in [closed, *tasks]:
                        task.cancel()
                    await asyncio.gather(closed, *tasks, return_exceptions=True)
            except websockets.ConnectionClosed:
                await asyncio.sleep(2)


# --- selfcheck / entrypoint -------------------------------------------------


def _selfcheck() -> None:
    """Prove the wire shapes without a model or a network (``python -m stt.runtime --selfcheck``)."""
    rt = Runtime()
    assert rt._channels() == [
        {"channelId": "transcript", "label": "Transcript", "kind": "transcript"}
    ]
    rt.transcript.segments.append(
        TranscriptSegment(
            t=1718000000000,
            text="hello there",
            source="dev1/audio",
            lang="en",
            conf=0.91,
        )
    )
    doc = rt.transcript.to_dict(updated_at=1718000000123)
    assert doc["format"] == "transcript-v1"
    assert doc["text"] == "hello there"
    assert doc["segments"][0]["source"] == "dev1/audio"
    assert doc["segments"][0]["speaker"] is None
    url = _json_data_url(doc)
    assert url.startswith("data:application/json;base64,")
    decoded = json.loads(base64.b64decode(url.split(",", 1)[1]))
    assert decoded == doc
    # Round-trip a data: audio url decode.
    clip = base64.b64encode(b"\x00\x01\x02").decode()
    assert _decode_data_url(f"data:audio/webm;base64,{clip}") == b"\x00\x01\x02"
    print(
        "[selfcheck] OK — transcript-v1 payload + channel + audio data: decode all valid"
    )


def main() -> None:
    asyncio.run(Runtime().run())


if __name__ == "__main__":
    import sys

    if "--selfcheck" in sys.argv:
        _selfcheck()
    else:
        main()
