"""CommandAGI sam3d service runtime — 3D object understanding over any camera stream.

An agentless derived-stream processor (the perception plane, docs/OBSERVATION.md). It connects to
its OWN session (as a runtime, to publish) and SUBSCRIBES to one or more source camera streams (as
a viewer, for input). Per input frame it:

  1. runs instance segmentation (Mask2Former) → masks + classes + boxes,
  2. estimates depth (Depth-Anything-V2) and fits a 7-DoF cuboid per object — (x, y, z, w, h, l,
     yaw) in the camera frame, tracked over time — the PRIMARY 3D output (cuboid.py),
  3. publishes a mask/label/3D-wireframe overlay frame on `seg-in{N}` (the human tile),
  4. publishes the object inventory (with per-object `box3d`) as `segments-v1` JSON on `segments`
     (the agent's text surface),
  5. publishes per-object point patches periodically as `cagipcd1` on `objects` (SAM 3D Objects
     reconstructions when that gated backend happens to be installed — optional visuals only,
     explicitly NOT the primary 3D path).

Everything degrades cleanly: no models → segments report off in the status line (still streams);
no depth → segments-v1 stays 2D-only with `box3d` carrying an off reason; no declared camera
intrinsics → the FOV assumption + metricScale:"assumed" on every box (monocular scale drift is
the known killer — we are explicit, never silently metric).

Wire protocol mirrors scene-splat (`{type:"status"|"channels"|"frame"|"data"|...}`).
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time

import websockets

from . import box3d_backends
from . import cuboid as cuboid_mod
from . import lift as lift_mod
from . import gated
from . import objects3d as o3d_mod
from . import segment as seg_mod
from .encode import jpeg_data_url, json_data_url, pointcloud_data_url
from .subscribe import SourceSubscription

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

try:
    INPUTS = json.loads(os.environ.get("COMMANDAGI_INPUTS", "[]")) or []
except json.JSONDecodeError:
    INPUTS = []

SEGMENT_MIN_INTERVAL_SEC = 1.0  # per input — segmentation is the expensive step
OBJECTS_PUBLISH_SEC = 2.0
OBJECTS_MAX_POINTS = 120_000

_last_run: dict[str, float] = {}
_latest_patches: dict[str, tuple] = {}  # input_id → (xyz, rgb)
_trackers: dict[str, "cuboid_mod.TrackManager"] = {}  # input_id → temporal box tracker


def ws_url() -> str:
    base = CONTROL_URL.replace("https://", "wss://").replace("http://", "ws://")
    sep = "&" if "?" in base else "?"
    return f"{base}{sep}runtime=1&role=agent&token={TOKEN}"


def _channels() -> list[dict]:
    chans: list[dict] = []
    for i in range(len(INPUTS)):
        chans.append({"channelId": f"seg-in{i}", "label": f"Objects · input {i + 1}", "kind": "view"})
    chans.append({"channelId": "segments", "label": "Object inventory", "kind": "segments"})
    chans.append({"channelId": "objects", "label": "3D objects", "kind": "pointcloud"})
    return chans


async def _safe_send(ws, payload: dict) -> None:
    try:
        await ws.send(json.dumps(payload))
    except Exception:
        pass


async def _process_frame(ws, input_id: str, jpeg: bytes, intrinsics_cfg: dict | None = None) -> None:
    now = time.monotonic()
    if now - _last_run.get(input_id, 0.0) < SEGMENT_MIN_INTERVAL_SEC:
        return
    _last_run[input_id] = now

    def work():
        segments, (w, h) = seg_mod.segment(jpeg)

        # PRIMARY 3D path: depth-backed 7-DoF cuboid fitting (cuboid.py). Honest degradation:
        # no depth → segments-v1 stays 2D-only with a status reason; intrinsics absent → the
        # FOV assumption + metricScale:"assumed" on every box (never silently metric).
        K, k_assumed = lift_mod.intrinsics_for(w, h, intrinsics_cfg)
        fits: list = []
        box3d_status = "ok"
        depth_pack = lift_mod.depth_for(jpeg) if segments and lift_mod.available() else None
        if segments and depth_pack is None:
            box3d_status = f"off (no depth: {lift_mod.unavailable_reason()})" if not lift_mod.available() else "off (no depth)"
        backend = box3d_backends.active()
        if depth_pack is not None:
            zmap, rgb_arr = depth_pack
            tracker = _trackers.setdefault(input_id, cuboid_mod.TrackManager())
            # Depth-Anything-V2 is relative depth → metric=False; scale is assumed, flagged.
            # The configured backend decides HOW boxes are estimated (cuboid default, refiner
            # when a checkpoint ships, learned detectors as audited options) — the agent core may
            # prefer different estimators for different purposes (box3d_backends.py).
            fits = backend.fit(
                zmap, segments, K, metric=False, intrinsics_assumed=k_assumed, tracker=tracker, now=time.time(), frame_wh=(w, h)
            )

        # Per-object point patches (unchanged output): SAM 3D Objects when its gated backend is
        # installed (optional, NOT the primary 3D path), else the same depth map as the cuboids.
        if o3d_mod.available():
            patch = o3d_mod.reconstruct(jpeg, segments)
        elif depth_pack is not None:
            patch = lift_mod.patches(rgb_arr, zmap, segments, K)
        else:
            patch = lift_mod.lift(jpeg, segments)

        fit_by_id = {f.segment_id: f for f in fits}
        objects = []
        for s in segments:
            o = {
                "id": s.id,
                "label": s.label,
                "score": s.score,
                "bbox": list(s.bbox),
                "center": [s.bbox[0] + s.bbox[2] // 2, s.bbox[1] + s.bbox[3] // 2],
                "area": int(s.bbox[2] * s.bbox[3]),
            }
            f = fit_by_id.get(s.id)
            if f is not None and f.box is not None:
                o["box3d"] = {**cuboid_mod.box3d_json(f.box), "backend": backend.name}
            elif f is not None and f.reason:
                o["box3dReason"] = f.reason
            objects.append(o)
        doc = {
            "input": input_id,
            "frame": {"w": w, "h": h},
            "t": int(time.time() * 1000),
            "box3d": box3d_status,
            "objects": objects,
        }
        over = seg_mod.overlay(jpeg, segments, boxes3d=cuboid_mod.overlay_boxes(fits, K)) if segments else None
        return over, doc, patch

    over, doc, patch = await asyncio.to_thread(work)
    if patch[0].shape[0]:
        _latest_patches[input_id] = patch
    if over:
        await _safe_send(
            ws,
            {
                "type": "frame",
                "channelId": f"seg-{input_id}",
                "kind": "view",
                "url": jpeg_data_url(over),
            },
        )
    await _safe_send(
        ws,
        {"type": "data", "channelId": "segments", "kind": "segments", "format": "segments-v1", "url": json_data_url(doc)},
    )


async def publish_objects(ws) -> None:
    import numpy as np

    while True:
        await asyncio.sleep(OBJECTS_PUBLISH_SEC)
        try:
            patches = list(_latest_patches.values())
            if not patches:
                continue
            xyz = np.concatenate([p[0] for p in patches])
            rgb = np.concatenate([p[1] for p in patches])
            if xyz.shape[0] > OBJECTS_MAX_POINTS:
                idx = np.random.default_rng(0).choice(xyz.shape[0], OBJECTS_MAX_POINTS, replace=False)
                xyz, rgb = xyz[idx], rgb[idx]
            url = await asyncio.to_thread(pointcloud_data_url, xyz, rgb)
            await _safe_send(ws, {"type": "data", "channelId": "objects", "kind": "pointcloud", "format": "cagipcd1", "url": url})
        except Exception as e:  # noqa: BLE001
            await _safe_send(ws, {"type": "agent_message", "text": f"[objects publish error] {e}"})


async def run_subscriptions(ws) -> None:
    tasks = []
    for i, inp in enumerate(INPUTS):
        input_id = f"in{i}"
        intrinsics_cfg = inp.get("intrinsics")  # optional {fx, fy, cx, cy, fovDeg} per input

        async def on_frame(jpeg: bytes, _id=input_id, _cfg=intrinsics_cfg) -> None:
            await _process_frame(ws, _id, jpeg, _cfg)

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
    bits.append("segmentation: " + ("ready" if seg_mod.available() else f"off ({seg_mod.unavailable_reason()})"))
    if box3d_backends.status_note():
        bits.append(box3d_backends.status_note())
    if lift_mod.available():
        bits.append("3D: cuboid box3d (depth-lift)")
    else:
        bits.append(f"3D: off ({lift_mod.unavailable_reason()})")
    if refine_mod.active():
        bits.append("refiner: on")
    if o3d_mod.available():
        bits.append("patches: sam-3d-objects (optional)")
    return "Service online — " + ", ".join(bits)


async def run() -> None:
    gated.kickoff()  # install-time gated backend (HF_TOKEN) — background, upgrades in place
    async for ws in websockets.connect(ws_url(), user_agent_header="commandagi-runtime/1.0", ping_interval=20, max_size=32 * 1024 * 1024):
        try:
            await ws.send(json.dumps({"type": "status", "status": "live"}))
            await ws.send(json.dumps({"type": "channels", "channels": _channels()}))
            await ws.send(json.dumps({"type": "agent_message", "text": _status_text()}))
            await asyncio.gather(run_subscriptions(ws), publish_objects(ws), _drain_incoming(ws))
        except websockets.ConnectionClosed:
            await asyncio.sleep(2)


async def _drain_incoming(ws) -> None:
    async for _raw in ws:
        pass


if __name__ == "__main__":
    asyncio.run(run())
