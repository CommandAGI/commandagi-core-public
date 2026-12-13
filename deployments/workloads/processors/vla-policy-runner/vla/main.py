"""CommandAGI VLA policy host — the action plane (docs/ACTION.md).

Runs a vision-language-action policy over the target robot's camera stream and emits low-level
control directly at policy rate, under the LLM agent's supervision:

  camera frames ──▶ policy backend (π0.5 / SmolVLA / GR00T) ──▶ action chunk
                                                            └──▶ named actuator targets
                                                                 → guardrails → {t:"control"} on the robot session

The agent turns this on/off and re-instructs it through one exact, session-bound live control:
`policy` / `set_policy`. Every request is schema-validated, applied, published as `policy-v1`, and
then answered by its private `requestId`.

A2 — checkpoints: `options.checkpoint` (and the live message) names a registered checkpoint
{id, name, backend, source}; hf: sources download via huggingface_hub (HF_TOKEN when present),
anything unloadable degrades honestly down the backend ladder.

A3 — guardrails (control.Guardrails): actuator-table clamping, workspace tightening, per-actuator
rate limiting, and an observation watchdog — stale camera ⇒ hold + pause with a visible reason.

A4 — learning loop (recorder.EpisodeRecorder): every emitted tick is buffered (bounded,
drop-oldest); on stop/pause/re-instruction/checkpoint-change the episode flushes as JSONL to
POST /threads/:id/episodes under the policy token.

Action chunking: one inference yields N actions; we replay them at `hz` and re-infer when the
chunk is half drained — the 2026 serving norm that keeps effective inference rate low.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import logging
import os
import time

import websockets

from . import policy as policy_mod
from .contract import (
    STRUCTURED_KINDS,
    control_descriptor,
    control_mode,
    descriptor_actuators,
    proprio_vector,
    reference_from_structured,
    reference_within_descriptor_window,
)
from .control import ControlChannel, Guardrails, map_action
from .policy_control import (
    control_declaration,
    dispatch_control,
)
from .recorder import EpisodeRecorder
from .sample_sink import (
    MAX_IN_FLIGHT as SAMPLE_MAX_IN_FLIGHT,
    RETRY_AFTER_MS as SAMPLE_RETRY_AFTER_MS,
    ValidatedSample,
    backpressure_result,
    declarations as sample_sink_declarations,
    refusal_result,
    resolve_frame_artifact,
    success_result,
    validate_sample_request,
)
from .subscribe import SourceSubscription

from commandagi_source_trigger import (
    SourceTriggerGate,
    apply_source_trigger_config,
    gate_data_message,
)

# `async for ws in websockets.connect(...)` (below) is a RECONNECTING iterator: a handshake rejected
# with a 500/502/503/504 status is treated as transient and retried forever, and the library's own nod
# to operator visibility for that case is a single `INFO`-level log via
# `logging.getLogger("websockets.client")` — invisible on this container's default logging config
# (Python's last-resort handler only surfaces WARNING+), so a container stuck retrying a rejected
# handshake looked exactly as silent as the cloud simulation host's `unexpected-response` bug once did. (A rejected
# handshake with any OTHER status — the 401/403 class an auth/contract bug like that one actually
# produces — is already FATAL and crashes this process with a traceback; this only closes the
# narrower "retries forever, says nothing" gap.) See the commandagi parent repo's
# docs/records/findings/2026-09-09-runtime-control-url-eight-hand-spellings-one-owner.md.
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")

CONTROL_URL = os.environ["COMMANDAGI_CONTROL_URL"]
TOKEN = os.environ["COMMANDAGI_TOKEN"]
CONTROL_BASE = os.environ.get("COMMANDAGI_CONTROL_BASE", "")
SUBSCRIBE_TOKEN = os.environ.get("COMMANDAGI_SUBSCRIBE_TOKEN", "")
POLICY_TOKEN = os.environ.get("COMMANDAGI_POLICY_TOKEN", "")
EMBODIMENT_ID = os.environ.get("COMMANDAGI_EMBODIMENT_ID", "")

try:
    INPUTS = json.loads(os.environ.get("COMMANDAGI_INPUTS", "[]")) or []
except json.JSONDecodeError:
    INPUTS = []
try:
    OPTIONS = json.loads(os.environ.get("COMMANDAGI_OPTIONS", "{}")) or {}
except json.JSONDecodeError:
    OPTIONS = {}

TARGET = OPTIONS.get("target") or {}
TARGET_THREAD_ID = str(TARGET.get("threadId") or TARGET.get("sessionId") or "")
CONTROL_DESCRIPTOR = control_descriptor(TARGET)
CONTROL_MODE = control_mode(TARGET)
ROBOT_ID = str((CONTROL_DESCRIPTOR or {}).get("robotId") or TARGET.get("robotId") or "")
ACTUATORS = (
    descriptor_actuators(CONTROL_DESCRIPTOR)
    if CONTROL_DESCRIPTOR
    else (TARGET.get("actuators") or [])
)
ACTION_SPACE = str(TARGET.get("policyActionSpace") or os.environ.get("ACTION_SPACE", "normalized"))
HZ = max(1.0, min(30.0, float(OPTIONS.get("hz") or 10)))
STATUS_PUBLISH_SEC = 1.0
API_BASE = (CONTROL_BASE or CONTROL_URL.split("/rt/run/")[0]).rstrip("/")

state = {
    "instruction": str(OPTIONS.get("instruction") or ""),
    "paused": False,
    "latest_jpeg": None,  # newest input frame
    "frame_at": 0,  # source capture epoch ms of the newest frame
    "frame_received_at": 0,  # local epoch ms used only by the liveness watchdog
    "frame_sha1": "",  # short content hash of the newest frame (episode obs refs)
    "frame_origin": None,  # exact source/ref/seq for sampled frames; never a latest-value guess
    "frame_artifact": None,  # exact representation paired with frame_origin
    "structured": {},  # channel id → latest structured pose/joints/proprio document
    "structured_at": 0,  # receive wall time for watchdog only
    "based_on": None,  # preserved ControlFrameReference from the authoritative structured stream
    "proprio": None,  # ordered finite joint/proprio vector supplied to compatible policy backends
    "chunk": [],  # remaining actions of the current chunk
    "chunk_size": 0,
    "chunk_based_on": None,  # observation frame used for the current action chunk
    "action_sequence": None,
    "last_action_based_on": None,
    "policy_generation": 0,  # invalidates inference started under an older instruction/checkpoint
    "last_targets": {},
    "checkpoint": dict(OPTIONS.get("checkpoint") or {}),  # {id, name, backend, source}
    "watchdog": False,  # currently holding because observations went stale
    "reason": "",  # human-readable status reason (watchdog / kill switch); "" = nominal
}

# A3: guardrails configured from provisioning options, re-configurable live via `limits`.
guard = Guardrails(ACTUATORS, HZ, OPTIONS.get("limits") or {})
# A4: the episode recorder — flushes to the platform under the policy token.
recorder = EpisodeRecorder(
    control_base=API_BASE,
    session_id=TARGET_THREAD_ID,
    token=POLICY_TOKEN,
    checkpoint=str(
        state["checkpoint"].get("name")
        or state["checkpoint"].get("id")
        or OPTIONS.get("model")
        or ""
    ),
    hz=HZ,
)
policy_update_lock = asyncio.Lock()
policy_applying = False
sample_queue: "asyncio.Queue[tuple[object, ValidatedSample]]" = asyncio.Queue(
    maxsize=SAMPLE_MAX_IN_FLIGHT
)
source_trigger_gate = SourceTriggerGate()
MAX_POLICY_OBSERVATION_BYTES = 60_000
MAX_SOURCE_ARTIFACT_URL_CHARS = 16 * 1024 * 1024


def ws_url() -> str:
    base = CONTROL_URL.replace("https://", "wss://").replace("http://", "ws://")
    sep = "&" if "?" in base else "?"
    return f"{base}{sep}runtime=1&role=agent&token={TOKEN}"


def _json_data_url(obj: dict) -> str:
    raw = json.dumps(obj, separators=(",", ":")).encode("utf-8")
    if len(raw) > MAX_POLICY_OBSERVATION_BYTES:
        raise ValueError(
            "policy observation exceeds the source-trigger evaluation budget"
        )
    return "data:application/json;base64," + base64.b64encode(raw).decode("ascii")


async def _safe_send(ws, payload: dict) -> bool:
    try:
        await ws.send(json.dumps(payload))
        return True
    except Exception:
        return False


def _sample_sinks() -> list[dict]:
    return sample_sink_declarations(
        EMBODIMENT_ID,
        backend_ready=policy_mod.available(),
    )


def _set_latest_frame(
    jpeg: bytes,
    origin: dict | None,
    *,
    captured_at: int | None = None,
    artifact: dict | None = None,
) -> None:
    frame_at = (
        int(origin["at"])
        if origin is not None
        else int(captured_at or time.time() * 1000)
    )
    state["latest_jpeg"] = jpeg
    state["frame_at"] = frame_at
    state["frame_received_at"] = int(time.time() * 1000)
    state["frame_sha1"] = hashlib.sha1(jpeg).hexdigest()[:12]
    state["frame_origin"] = (
        {
            "source": dict(origin["source"]),
            "ref": origin["ref"],
            "at": int(origin["at"]),
            **({"seq": int(origin["seq"])} if "seq" in origin else {}),
        }
        if origin is not None
        else None
    )
    state["frame_artifact"] = (
        dict(artifact) if origin is not None and artifact is not None else None
    )


def _source_frame_identity(
    message: object,
    embodiment_id: str,
    channel_id: str,
) -> tuple[dict, dict] | None:
    """Validate the immutable viewer identity paired with frame bytes; never synthesize a cursor."""
    if not isinstance(message, dict) or message.get("t") != "frame":
        return None
    if (message.get("embodimentId")) != embodiment_id:
        return None
    if message.get("channelId") != channel_id:
        return None
    if not all(
        value == value.strip() and 0 < len(value) <= 200 and value != "*"
        for value in (embodiment_id, channel_id)
    ):
        return None
    capture_at = message.get("at")
    ref = message.get("ref")
    seq = message.get("seq")
    url = message.get("url")
    if (
        isinstance(capture_at, bool)
        or not isinstance(capture_at, int)
        or not 0 <= capture_at <= 2**53 - 1
        or not isinstance(ref, str)
        or not 0 < len(ref) <= 2_048
        or not isinstance(seq, int)
        or isinstance(seq, bool)
        or not 0 < seq <= 2**53 - 1
        or not isinstance(url, str)
        or not 0 < len(url) <= MAX_SOURCE_ARTIFACT_URL_CHARS
    ):
        return None
    kind = message.get("kind")
    artifact_kind = kind if isinstance(kind, str) and 0 < len(kind) <= 128 else "visual"
    raw_format = message.get("format")
    artifact_format = (
        raw_format
        if isinstance(raw_format, str) and 0 < len(raw_format) <= 128
        else None
    )
    origin = {
        "source": {"embodimentId": embodiment_id, "channelId": channel_id},
        "ref": ref,
        "at": capture_at,
        "seq": seq,
    }
    artifact = {
        "url": url,
        "kind": artifact_kind,
        **({"format": artifact_format} if artifact_format else {}),
    }
    return origin, artifact


async def _enqueue_sample(ws, raw: object) -> None:
    sample, refusal = validate_sample_request(raw, EMBODIMENT_ID, _sample_sinks())
    if refusal is not None:
        await _safe_send(ws, refusal)
        return
    if sample is None:
        return
    try:
        sample_queue.put_nowait((ws, sample))
    except asyncio.QueueFull:
        await _safe_send(
            ws,
            backpressure_result(
                sample,
                "VLA observation queue is full",
                SAMPLE_RETRY_AFTER_MS,
            ),
        )


async def _consume_sample(sample: ValidatedSample) -> dict:
    if not policy_mod.available():
        return refusal_result(sample, "VLA policy backend is unavailable")
    jpeg = await asyncio.to_thread(
        resolve_frame_artifact,
        sample.artifact,
        API_BASE,
    )
    if jpeg is None:
        return refusal_result(
            sample, "visual artifact could not be decoded within bounds"
        )
    artifact = sample.artifact
    _set_latest_frame(
        jpeg,
        {
            "source": artifact["source"],
            "ref": artifact["ref"],
            "at": artifact["capturedAt"],
            **({"seq": artifact["seq"]} if "seq" in artifact else {}),
        },
        artifact={
            "url": artifact["url"],
            "kind": artifact["artifactKind"],
            **(
                {"format": artifact["artifactFormat"]}
                if artifact["artifactFormat"] is not None
                else {}
            ),
        },
    )
    return success_result(sample)


async def _sample_worker() -> None:
    queue = sample_queue
    while True:
        destination, sample = await queue.get()
        try:
            result = await _consume_sample(sample)
            await _safe_send(destination, result)
        except Exception as exc:
            await _safe_send(
                destination,
                refusal_result(sample, f"VLA sample failed: {type(exc).__name__}"),
            )
        finally:
            queue.task_done()


async def run_subscriptions() -> None:
    tasks = []
    for inp in INPUTS:
        source_thread_id = str(
            inp.get("sourceThreadId") or ""
        )
        if not source_thread_id or not inp.get("embodimentId") or not inp.get("channelId"):
            continue
        channel_id = str(inp["channelId"])

        async def on_frame(
            jpeg: bytes,
            message: dict,
            _embodiment_id: str = str(inp["embodimentId"]),
            _channel_id: str = channel_id,
        ) -> None:
            identity = _source_frame_identity(message, _embodiment_id, _channel_id)
            if identity is None:
                return
            origin, artifact = identity
            _set_latest_frame(
                jpeg,
                origin,
                artifact=artifact,
            )

        async def on_data(
            document: dict, message: dict, _channel_id: str = channel_id
        ) -> None:
            kind = str(message.get("kind") or _channel_id).lower()
            if (
                kind not in STRUCTURED_KINDS
                and _channel_id.lower() not in STRUCTURED_KINDS
            ):
                return
            ref = reference_from_structured(document, message)
            if ref is None:
                return
            expected = (CONTROL_DESCRIPTOR or {}).get("reference")
            if isinstance(expected, dict) and any(
                ref[key] != expected.get(key) for key in ("sourceDomain", "streamPath")
            ):
                return
            previous_reference = state["based_on"]
            if (
                previous_reference is not None
                and previous_reference["epoch"] != ref["epoch"]
            ):
                # A reset/reconnect is a coordinated-time boundary. Results inferred from the former
                # epoch cannot be dispatched into the new one.
                state["policy_generation"] += 1
                state["chunk"] = []
                state["chunk_based_on"] = None
            state["structured"][_channel_id] = document
            state["structured_at"] = int(time.time() * 1000)
            state["based_on"] = ref
            vector = proprio_vector(
                document,
                [str(actuator["name"]) for actuator in ACTUATORS],
                ROBOT_ID or None,
            )
            if vector is not None:
                state["proprio"] = vector

        sub = SourceSubscription(
            control_base=API_BASE,
            source_thread_id=source_thread_id,
            embodiment_id=str(inp["embodimentId"]),
            channel_id=str(inp["channelId"]),
            token=SUBSCRIBE_TOKEN,
            on_frame=on_frame,
            on_data=on_data,
        )
        tasks.append(asyncio.create_task(sub.run()))
    if tasks:
        await asyncio.gather(*tasks)


def flush_episode(reason: str) -> None:
    """Serialize + reset on the loop thread (cheap), POST in a worker thread (blocking I/O)."""
    payload = recorder.build_and_reset(reason)
    if payload is not None:
        asyncio.ensure_future(asyncio.to_thread(recorder.post, payload))


async def policy_loop(channel: ControlChannel | None) -> None:
    """Replay the current chunk at HZ; re-infer when it half-drains and a fresh frame exists."""
    period = 1.0 / HZ
    inflight: asyncio.Task | None = None
    while True:
        await asyncio.sleep(period)
        if (
            state["paused"]
            or not state["instruction"]
            or channel is None
            or not policy_mod.available()
        ):
            continue
        if CONTROL_MODE == "unsupported":
            state["reason"] = "target advertises an unsupported robot action schema"
            continue
        # A3 watchdog: no fresh observation within watchdogSec → emit one explicit hold (the last
        # targets, re-clamped) and stop acting, with a visible reason, until frames return.
        now_ms = time.time() * 1000
        camera_fresh = (
            state["frame_received_at"] > 0
            and (now_ms - state["frame_received_at"]) <= guard.watchdog_sec * 1000
        )
        structured_fresh = CONTROL_DESCRIPTOR is None or (
            state["based_on"] is not None
            and state["structured_at"] > 0
            and (now_ms - state["structured_at"]) <= guard.watchdog_sec * 1000
        )
        fresh = camera_fresh and structured_fresh
        if not fresh:
            if not state["watchdog"]:
                state["watchdog"] = True
                missing = (
                    "camera" if not camera_fresh else "pose/joints/proprio reference"
                )
                state["reason"] = (
                    f"watchdog: no fresh {missing} in {guard.watchdog_sec:g}s — holding"
                )
                state["chunk"] = []
                state["chunk_based_on"] = None
                if state["last_targets"]:
                    await channel.send_targets(
                        guard.apply(state["last_targets"]),
                        based_on=state["based_on"],
                    )
            continue
        if state["watchdog"]:
            state["watchdog"] = False
            state["reason"] = ""
        # Refill: kick one inference when the chunk is half drained (never two in flight).
        if (len(state["chunk"]) <= max(1, state["chunk_size"] // 2)) and (
            inflight is None or inflight.done()
        ):
            jpeg = state["latest_jpeg"]
            if jpeg is not None:
                instruction = state["instruction"]
                based_on = (
                    dict(state["based_on"]) if state["based_on"] is not None else None
                )
                proprio = (
                    list(state["proprio"]) if state["proprio"] is not None else None
                )
                generation = state["policy_generation"]

                async def infer(
                    _jpeg: bytes = jpeg,
                    _instruction: str = instruction,
                    _proprio: list[float] | None = proprio,
                    _based_on: dict | None = based_on,
                    _generation: int = generation,
                ) -> None:
                    try:
                        chunk = await asyncio.to_thread(
                            policy_mod.infer,
                            _jpeg,
                            _instruction,
                            _proprio,
                        )
                    except (
                        Exception
                    ) as exc:  # a backend mismatch must not crash the host loop
                        if _generation == state["policy_generation"]:
                            state["reason"] = (
                                f"policy inference failed: {type(exc).__name__}: {exc}"
                            )
                        return
                    if (
                        chunk is not None
                        and len(chunk)
                        and _generation == state["policy_generation"]
                        and not state["paused"]
                        and state["instruction"] == _instruction
                    ):
                        state["chunk"] = [list(map(float, row)) for row in chunk]
                        state["chunk_size"] = len(state["chunk"])
                        state["chunk_based_on"] = _based_on
                        if state["reason"].startswith(
                            ("policy inference failed:", "policy action chunk expired;")
                        ):
                            state["reason"] = ""

                inflight = asyncio.create_task(infer())
        if state["chunk"]:
            if (
                CONTROL_DESCRIPTOR is not None
                and not reference_within_descriptor_window(
                    state["chunk_based_on"],
                    state["based_on"],
                    CONTROL_DESCRIPTOR,
                )
            ):
                # Preserve causal truth: never relabel an old policy result with the newest frame.
                state["chunk"] = []
                state["chunk_based_on"] = None
                state["reason"] = (
                    "policy action chunk expired; refreshing from the latest state"
                )
                continue
            action = state["chunk"].pop(0)
            targets = guard.apply(map_action(action, ACTUATORS, ACTION_SPACE))
            if targets:
                state["last_targets"] = targets
                emitted = await channel.send_targets(
                    targets,
                    based_on=state["chunk_based_on"],
                )
                if emitted is not None:
                    state["action_sequence"] = emitted["payload"].get("actionSequence")
                    state["last_action_based_on"] = emitted["payload"].get("basedOn")
                    recorder.record(
                        frame_at=state["frame_at"],
                        frame_sha1=state["frame_sha1"],
                        frame_origin=state["frame_origin"],
                        based_on=state["chunk_based_on"],
                        action=action,
                        targets=targets,
                        command=emitted,
                    )


def _policy_doc() -> dict:
    ck = state["checkpoint"]
    return {
        "backend": policy_mod.name(),
        "checkpoint": str(ck.get("name") or ck.get("id") or ""),
        "instruction": state["instruction"],
        "paused": state["paused"],
        "reason": state["reason"],
        "hz": HZ,
        "chunk": {
            "size": state["chunk_size"],
            "age": state["chunk_size"] - len(state["chunk"]),
        },
        "lastTargets": state["last_targets"],
        "control": {
            "schema": (
                CONTROL_DESCRIPTOR.get("schema")
                if CONTROL_DESCRIPTOR
                else ("ctrl" if CONTROL_MODE == "ctrl" else "unsupported")
            ),
            "actionSequence": state.get("action_sequence"),
            "basedOn": state["last_action_based_on"],
            "structuredChannels": sorted(state["structured"]),
            "proprioSize": len(state["proprio"]) if state["proprio"] is not None else 0,
        },
        "guardrails": {
            "maxRate": guard.max_rate,
            "workspace": guard.tightened(),
            "watchdogSec": guard.watchdog_sec,
        },
        "episode": {
            "active": recorder.active,
            "steps": len(recorder.steps),
            "flushed": recorder.flushed,
        },
        "t": int(time.time() * 1000),
    }


def _policy_data_message() -> dict:
    message = {
        "type": "data",
        "channelId": "policy",
        "kind": "policy",
        "format": "policy-v1",
        "url": _json_data_url(_policy_doc()),
    }
    origin = state.get("frame_origin")
    artifact = state.get("frame_artifact")
    if isinstance(origin, dict):
        message["origins"] = [origin]
        if isinstance(artifact, dict):
            message["originArtifacts"] = [{"origin": origin, **artifact}]
    return message


async def _publish_now(ws, *, strict: bool = False) -> None:
    # Never expose a half-applied checkpoint/instruction while a live control is awaiting its backend.
    if policy_applying:
        return
    payload = gate_data_message(source_trigger_gate, _policy_data_message())
    if payload is None:
        if strict:
            raise RuntimeError("policy observation was refused by its source gate")
        return
    if strict:
        await ws.send(json.dumps(payload))
    else:
        await _safe_send(ws, payload)


def _apply_source_config(message: object) -> None:
    if (
        isinstance(message, dict)
        and message.get("type") == "config"
        and "triggers" in message
    ):
        apply_source_trigger_config(
            source_trigger_gate, message.get("triggers"), EMBODIMENT_ID
        )


async def _publish_current_contract(ws) -> None:
    """Publish live sink authority and policy state before acknowledging a control update."""
    await ws.send(json.dumps({"type": "sample_sinks", "sinks": _sample_sinks()}))
    await _publish_now(ws, strict=True)


async def publish_status(ws) -> None:
    while True:
        await asyncio.sleep(STATUS_PUBLISH_SEC)
        await _publish_now(ws)


async def _apply_policy_update(update: dict, *, stop: bool = False) -> dict:
    """Apply one already-validated policy update and return bounded acknowledgement detail.

    Checkpoint loading is awaited rather than detached. Combined with ``policy_applying`` this makes
    the publication immediately before a positive acknowledgement the first externally visible copy
    of the newly current configuration.
    """
    global policy_applying
    async with policy_update_lock:
        policy_applying = True
        try:
            ck = update.get("checkpoint")
            checkpoint_changed = isinstance(ck, dict) and (
                ck.get("id") != state["checkpoint"].get("id")
                or ck.get("source") != state["checkpoint"].get("source")
                or ck.get("backend") != state["checkpoint"].get("backend")
            )
            if checkpoint_changed:
                # Invalidate old inference before awaiting a possibly slow model load. The requested
                # checkpoint is not made current in state until the load attempt itself has completed.
                state["policy_generation"] += 1
                state["chunk"] = []
                state["chunk_based_on"] = None
                flush_episode("checkpoint_change")
                backend = str(ck.get("backend") or "smolvla")
                source = str(ck.get("source") or "") or None
                await asyncio.to_thread(policy_mod.reload, backend, source)
                state["checkpoint"] = dict(ck)
                recorder.checkpoint = str(ck.get("name") or ck.get("id") or "")

            # Guardrails reconfigure live and idempotently after the requested backend application.
            if isinstance(update.get("limits"), dict):
                guard.configure(update["limits"])

            new_inst = str(update["instruction"])
            new_paused = bool(update["paused"])
            if recorder.active and (new_paused or new_inst != state["instruction"]):
                flush_episode(
                    "stop"
                    if stop
                    else ("pause" if new_paused else "instruction_change")
                )
            if new_inst != state["instruction"] or new_paused:
                state["policy_generation"] += 1
                state["chunk"] = []
                state["chunk_based_on"] = None
            state["instruction"] = new_inst
            state["paused"] = new_paused
            if stop:
                state["reason"] = "stopped by platform (kill switch)"
            elif new_paused:
                state["reason"] = "paused"
            else:
                state["reason"] = ""
                if new_inst and not recorder.active:
                    recorder.start(new_inst)
            return {
                "embodimentId": EMBODIMENT_ID,
                "channelId": "policy",
                "backend": policy_mod.name(),
                "paused": state["paused"],
            }
        finally:
            policy_applying = False


async def handle_incoming(ws) -> None:
    """Exact live controls, plus a receive-only rolling bridge for retired policy envelopes."""
    async for raw in ws:
        try:
            msg = json.loads(raw)
        except Exception:
            continue
        if not isinstance(msg, dict):
            continue
        if msg.get("type") == "sample":
            await _enqueue_sample(ws, msg)
            continue
        if msg.get("type") == "config":
            _apply_source_config(msg)
            continue
        if await dispatch_control(
            msg,
            embodiment_id=EMBODIMENT_ID,
            apply=_apply_policy_update,
            publish_current=lambda: _publish_current_contract(ws),
            send=lambda payload: ws.send(json.dumps(payload)),
        ):
            continue


def _status_text() -> str:
    bits = [
        f"{len(INPUTS)} input(s)",
        f"target: {TARGET.get('embodimentId', '?')} ({len(ACTUATORS)} actuator(s))",
        f"{HZ:g} Hz",
    ]
    bits.append(
        "backend: "
        + (
            policy_mod.name()
            if policy_mod.available()
            else f"off ({policy_mod.unavailable_reason()})"
        )
    )
    ck = state["checkpoint"]
    if ck:
        bits.append(f"checkpoint: {ck.get('name') or ck.get('id') or '?'}")
    if guard.max_rate > 0 or guard.tightened():
        bits.append(
            f"guardrails: maxRate={guard.max_rate:g}, workspace on {guard.tightened()} actuator(s)"
        )
    return "VLA host online — " + ", ".join(bits)


async def run() -> None:
    global sample_queue
    ck = state["checkpoint"]
    policy_mod.load(
        str(ck.get("backend") or OPTIONS.get("model") or "smolvla"),
        str(ck.get("source") or "") or None,
    )
    channel: ControlChannel | None = None
    if POLICY_TOKEN and TARGET_THREAD_ID and TARGET.get("embodimentId"):
        channel = ControlChannel(
            control_base=API_BASE,
            session_id=TARGET_THREAD_ID,
            embodiment_id=str(TARGET["embodimentId"]),
            robot_id=ROBOT_ID,
            token=POLICY_TOKEN,
            descriptor=CONTROL_DESCRIPTOR,
            ctrl_targets=CONTROL_MODE == "ctrl",
        )
        asyncio.get_event_loop()  # ensure loop exists before create_task in 3.12
        asyncio.ensure_future(channel.run())
    asyncio.ensure_future(run_subscriptions())
    asyncio.ensure_future(policy_loop(channel))
    if state["instruction"]:
        recorder.start(state["instruction"])

    async for ws in websockets.connect(
        ws_url(),
        user_agent_header="commandagi-runtime/1.0",
        ping_interval=20,
        max_size=32 * 1024 * 1024,
    ):
        try:
            # A declaration and its work queue belong to this one authenticated live session.
            sample_queue = asyncio.Queue(maxsize=SAMPLE_MAX_IN_FLIGHT)
            apply_source_trigger_config(source_trigger_gate, [], EMBODIMENT_ID)
            await ws.send(json.dumps({"type": "status", "status": "live"}))
            await ws.send(
                json.dumps(
                    {
                        "type": "channels",
                        "channels": [
                            {"channelId": "policy", "label": "Policy", "kind": "policy"}
                        ],
                    }
                )
            )
            if EMBODIMENT_ID:
                await ws.send(json.dumps(control_declaration(EMBODIMENT_ID)))
            await ws.send(
                json.dumps({"type": "sample_sinks", "sinks": _sample_sinks()})
            )
            await ws.send(json.dumps({"type": "agent_message", "text": _status_text()}))
            await _publish_now(ws, strict=True)
            tasks = [
                asyncio.create_task(publish_status(ws)),
                asyncio.create_task(handle_incoming(ws)),
                asyncio.create_task(_sample_worker()),
            ]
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


if __name__ == "__main__":
    asyncio.run(run())
