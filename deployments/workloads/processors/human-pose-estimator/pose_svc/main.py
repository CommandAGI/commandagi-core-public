"""CommandAGI human-pose service runtime — per-person keypoints over any camera stream.

An agentless derived-stream processor (the perception plane, docs/OBSERVATION.md). It connects to
its OWN session (as a runtime, to publish) and SUBSCRIBES to one or more source camera streams (as
a viewer, for input). Per input frame it:

  1. detects people (RT-DETR) and estimates COCO-17 keypoints (ViTPose),
  2. optionally augments with 3D SMPL bodies (MAMMA backend, when installed),
  3. publishes a skeleton overlay frame on `pose-in{N}` (the human tile), and
  4. publishes the per-person feed as `pose-v1` JSON on `pose` (the agent's text surface; the
     `pose` kind maps to the shoppable `motion` modality).

Everything degrades cleanly: no models → pose reports off in the status line (still streams).
Wire protocol mirrors scene-splat (`{type:"status"|"channels"|"frame"|"data"|...}`).
"""

from __future__ import annotations

import asyncio
import dataclasses
import json
import logging
import os
import time

import websockets

from . import body3d as b3d_mod
from . import gated
from . import estimate as est_mod
from .draw import overlay
from .subscribe import SourceSubscription

# `async for ws in websockets.connect(...)` (in `run()`, below) is a RECONNECTING iterator: a
# handshake rejected with a 500/502/503/504 status is treated as transient and retried forever, and
# the library's own nod to operator visibility for that case is a single `INFO`-level log via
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

try:
    INPUTS = json.loads(os.environ.get("COMMANDAGI_INPUTS", "[]")) or []
except json.JSONDecodeError:
    INPUTS = []

POSE_MIN_INTERVAL_SEC = 0.5  # per input
_last_run: dict[str, float] = {}


def ws_url() -> str:
    base = CONTROL_URL.replace("https://", "wss://").replace("http://", "ws://")
    sep = "&" if "?" in base else "?"
    return f"{base}{sep}runtime=1&role=agent&token={TOKEN}"


def _channels() -> list[dict]:
    chans: list[dict] = []
    for i in range(len(INPUTS)):
        chans.append({"channelId": f"pose-in{i}", "label": f"Pose · input {i + 1}", "kind": "view"})
    chans.append({"channelId": "pose", "label": "Human pose", "kind": "pose"})
    return chans


def _jpeg_data_url(jpeg: bytes) -> str:
    import base64

    return "data:image/jpeg;base64," + base64.b64encode(jpeg).decode("ascii")


def _json_data_url(obj: dict) -> str:
    import base64

    raw = json.dumps(obj, separators=(",", ":")).encode("utf-8")
    return "data:application/json;base64," + base64.b64encode(raw).decode("ascii")


async def _safe_send(ws, payload: dict) -> None:
    try:
        await ws.send(json.dumps(payload))
    except Exception:
        pass


async def _process_frame(ws, input_id: str, jpeg: bytes) -> None:
    now = time.monotonic()
    if now - _last_run.get(input_id, 0.0) < POSE_MIN_INTERVAL_SEC:
        return
    _last_run[input_id] = now

    def work():
        people, (w, h) = est_mod.estimate(jpeg)
        if people:
            b3d_mod.augment(jpeg, people)
        over = overlay(jpeg, people) if people else None
        doc = {
            "input": input_id,
            "frame": {"w": w, "h": h},
            "t": int(time.time() * 1000),
            "people": [dataclasses.asdict(p) for p in people],
        }
        return over, doc

    over, doc = await asyncio.to_thread(work)
    if over:
        await _safe_send(
            ws,
            {
                "type": "frame",
                "channelId": f"pose-{input_id}",
                "kind": "view",
                "url": _jpeg_data_url(over),
            },
        )
    await _safe_send(ws, {"type": "data", "channelId": "pose", "kind": "pose", "format": "pose-v1", "url": _json_data_url(doc)})


async def run_subscriptions(ws) -> None:
    tasks = []
    for i, inp in enumerate(INPUTS):
        input_id = f"in{i}"

        async def on_frame(jpeg: bytes, _id=input_id) -> None:
            await _process_frame(ws, _id, jpeg)

        sub = SourceSubscription(
            control_base=CONTROL_BASE or _origin_from_control_url(),
            source_thread_id=str(inp["sourceThreadId"]),
            embodiment_id=str(inp["embodimentId"]),
            channel_id=str(inp["channelId"]),
            token=SUBSCRIBE_TOKEN,
            on_frame=on_frame,
        )
        tasks.append(asyncio.create_task(sub.run()))
    if tasks:
        await asyncio.gather(*tasks)


def _origin_from_control_url() -> str:
    marker = "/rt/run/"
    idx = CONTROL_URL.find(marker)
    return CONTROL_URL[:idx] if idx > 0 else CONTROL_URL


def _status_text() -> str:
    bits = [f"{len(INPUTS)} input(s)"]
    bits.append("pose: " + ("ready" if est_mod.available() else f"off ({est_mod.unavailable_reason()})"))
    bits.append("3D body: " + ("mamma" if b3d_mod.available() else f"off ({b3d_mod.unavailable_reason()})"))
    return "Service online — " + ", ".join(bits)


async def run() -> None:
    gated.kickoff()  # install-time gated backend (MAMMA license URLs) — background, upgrades in place
    async for ws in websockets.connect(ws_url(), user_agent_header="commandagi-runtime/1.0", ping_interval=20, max_size=32 * 1024 * 1024):
        try:
            await ws.send(json.dumps({"type": "status", "status": "live"}))
            await ws.send(json.dumps({"type": "channels", "channels": _channels()}))
            await ws.send(json.dumps({"type": "agent_message", "text": _status_text()}))
            await asyncio.gather(run_subscriptions(ws), _drain_incoming(ws))
        except websockets.ConnectionClosed:
            await asyncio.sleep(2)


async def _drain_incoming(ws) -> None:
    async for _raw in ws:
        pass


if __name__ == "__main__":
    asyncio.run(run())
