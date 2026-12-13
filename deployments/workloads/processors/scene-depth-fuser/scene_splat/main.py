"""CommandAGI point-cloud service runtime.

An agentless derived-stream service. It connects to its OWN session (as a runtime, to publish) and
SUBSCRIBES to one or more source camera streams (as a viewer, for input). For each input frame it:

  1. recovers a camera pose via monocular VO (pose.py),
  2. estimates depth (Depth-Anything-V2) and publishes a colorized depth display per input,
  3. back-projects the depth into a shared fused point cloud (depth.py), and
  4. periodically publishes the fused cloud as a `data` artifact on the `pointcloud` channel.

If ``COMMANDAGI_SPLAT=1`` and a CUDA gsplat host is present, it also runs the live Gaussian-splat
world model and publishes a `.ply` on the `splat` channel. Everything degrades cleanly: no depth model
→ no cloud (still streams); no CUDA/gsplat → no splat (still ships the cloud).

Wire protocol mirrors the computer/sim runtimes (`{type:"status"|"channels"|"frame"|"data"|...}`).
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import random as _random
import time as _time
from pathlib import Path
from urllib.request import Request, urlopen

import websockets

from .cloud import PointCloud
from .depth import DepthBackprojector
from . import collider as collider_mod
from . import depth as depth_mod
from . import quality as quality_mod
from . import splat as splat_mod
from .encode import bytes_data_url, pointcloud_data_url
from .intrinsics import intrinsics_from_config
from .pose import MonocularVO, vo_available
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
WORLD_ID = os.environ.get("COMMANDAGI_WORLD_ID", "")
EMBODIMENT_ID = os.environ.get("COMMANDAGI_EMBODIMENT_ID", "")
CONTROL_BASE = os.environ.get("COMMANDAGI_CONTROL_BASE", "")
SUBSCRIBE_TOKEN = os.environ.get("COMMANDAGI_SUBSCRIBE_TOKEN", "")
SPLAT_ENABLED = os.environ.get("COMMANDAGI_SPLAT", "") not in ("", "0", "false")

try:
    INPUTS = json.loads(os.environ.get("COMMANDAGI_INPUTS", "[]")) or []
except json.JSONDecodeError:
    INPUTS = []

POINTCLOUD_PUBLISH_SEC = 1.0
POINTCLOUD_MAX_POINTS = 150_000
SPLAT_PUBLISH_SEC = 4.0

# Collider builds are OFF the hot path — a coarse cadence (or an explicit trigger), never per-frame.
COLLIDER_ENABLED = os.environ.get("COMMANDAGI_COLLIDER", "") not in ("0", "false")
COLLIDER_PUBLISH_SEC = float(os.environ.get("COMMANDAGI_COLLIDER_SEC", "45") or "45")
# Nav collider = the INSTANT, coarse, dependency-free tier (collide-on-cloud): pure-numpy heightfield/
# voxel straight off the fused cloud, so a freshly-captured place is walkable in seconds while the
# high-fidelity CoACD mesh above reconstructs. Always available (no open3d/CoACD); a fast cadence.
NAV_COLLIDER_ENABLED = os.environ.get("COMMANDAGI_NAV_COLLIDER", "") not in ("0", "false")
NAV_COLLIDER_SEC = float(os.environ.get("COMMANDAGI_NAV_COLLIDER_SEC", "5") or "5")
NAV_COLLIDER_METHOD = os.environ.get("COMMANDAGI_NAV_COLLIDER_METHOD", "heightfield")
# When these are set the operator has mounted a durable, HTTP-served directory: the service writes
# the STL there and POSTs its durable URL to /matrix/scene. Absent → live channel only (degrade).
COLLIDER_PUBLISH_DIR = os.environ.get("COMMANDAGI_COLLIDER_DIR", "")
COLLIDER_PUBLISH_BASE = os.environ.get("COMMANDAGI_COLLIDER_PUBLISH_BASE", "")
# Bearer for POST /matrix/scene (ops secret or a staff bearer). Absent → skip the POST honestly.
SCENE_TOKEN = os.environ.get("COMMANDAGI_SCENE_TOKEN", "") or os.environ.get("COMMANDAGI_OPS_SECRET", "")

cloud = PointCloud()
backprojector = DepthBackprojector(cloud=cloud)
vos: dict[str, MonocularVO] = {}
splat_engine = None


def _input_id(i: int, inp: dict) -> str:
    return f"in{i}"


def _decode_gray(jpeg: bytes):
    try:
        import cv2
        import numpy as np

        arr = np.frombuffer(jpeg, dtype=np.uint8)
        return cv2.imdecode(arr, cv2.IMREAD_GRAYSCALE)
    except Exception:
        return None


def ws_url() -> str:
    base = CONTROL_URL.replace("https://", "wss://").replace("http://", "ws://")
    sep = "&" if "?" in base else "?"
    return f"{base}{sep}runtime=1&role=agent&token={TOKEN}"


def _channels() -> list[dict]:
    chans: list[dict] = []
    for i, inp in enumerate(INPUTS):
        chans.append({"channelId": f"depth-{_input_id(i, inp)}", "label": f"Depth · input {i + 1}", "kind": "depth"})
    chans.append({"channelId": "pointcloud", "label": "Point cloud", "kind": "pointcloud"})
    if splat_engine is not None:
        chans.append({"channelId": "splat", "label": "Gaussian splat", "kind": "splat"})
    # The collider channel is advertised whenever ANY tier can produce geometry — the nav tier is
    # numpy-only (always available), so it carries the channel even when open3d/CoACD are absent.
    if COLLIDER_ENABLED and (collider_mod.available() or NAV_COLLIDER_ENABLED):
        chans.append({"channelId": "collider", "label": "Collision mesh", "kind": "collider"})
    return chans


async def _process_frame(ws, input_id: str, intrinsics_cfg: dict | None, jpeg: bytes) -> None:
    """Heavy per-frame work (VO + depth + back-projection) off the event loop, then publish depth."""

    def work() -> bytes | None:
        gray = _decode_gray(jpeg)
        # Intrinsics need the native frame size — read it from the decoded gray (h, w).
        if gray is not None:
            h, w = gray.shape[:2]
        else:
            from PIL import Image
            import io as _io

            with Image.open(_io.BytesIO(jpeg)) as im:
                w, h = im.size
        intr = intrinsics_from_config(w, h, intrinsics_cfg)
        vo = vos.get(input_id)
        if vo is None:
            vo = MonocularVO()
            vos[input_id] = vo
        pose = vo.update(gray, intr.K()) if gray is not None else vo.pose()
        depth_jpeg = backprojector.process(input_id, jpeg, pose, intr)
        if splat_engine is not None:
            try:
                splat_engine.ingest(input_id, jpeg, pose)
            except Exception:
                pass
        return depth_jpeg

    depth_jpeg = await asyncio.to_thread(work)
    if depth_jpeg:
        import base64

        url = "data:image/jpeg;base64," + base64.b64encode(depth_jpeg).decode("ascii")
        await _safe_send(
            ws,
            {
                "type": "frame",
                "channelId": f"depth-{input_id}",
                "kind": "depth",
                "url": url,
            },
        )


#: ONE clock for this whole service, shared by every channel it publishes (docs/architecture/platform/TIME.md).
#: A scene-splat instance derives depth, a point cloud and a splat from the SAME camera inputs, so those
#: three are only comparable to each other — and to the cameras — if they are stamped from one monotonic
#: source. `time.monotonic()` and not `time.time()`: a wall clock steps under NTP, and a freshly-booted
#: cloud VM is routinely seconds out until chrony settles, which is exactly when a thread's first frames
#: are captured.
_CLOCK_EPOCH = f"{int(_time.time()):x}-{_random.randrange(0xFFFFFFFF):x}"
_SEQ: dict[str, int] = {}


def _clock_ref() -> dict:
    device = os.environ.get("COMMANDAGI_EMBODIMENT_ID") or os.environ.get("COMMANDAGI_WORLD_ID") or "scene-splat"
    return {"id": f"device:{device}", "domain": "monotonic", "epoch": _CLOCK_EPOCH}


def _now_micros() -> int:
    return int(_time.monotonic() * 1_000_000)


def _stamp(channel_id: str) -> dict:
    """A POINT SAMPLE at the current reading.

    Zero duration is the honest answer, not a placeholder: a derived cloud or splat is the reconstruction
    as of an instant, and how long it stands is a consumer's declared policy rather than this service's
    silent claim.
    """
    seq = _SEQ.get(channel_id, 0)
    _SEQ[channel_id] = seq + 1
    return {"clock": _clock_ref(), "timebase": {"num": 1, "den": 1_000_000}, "start": _now_micros(), "duration": 0, "seq": seq}


async def _safe_send(ws, payload: dict) -> None:
    # Stamp HERE, once. Every frame/data this service publishes leaves through this function, so minting
    # the capture stamp in one place is what guarantees the whole service shares one clock and that no
    # publisher can forget. Without it the DO stamps arrival time and the derived streams are placed by
    # the network rather than by the capture.
    if payload.get("type") in ("frame", "data") and "stamp" not in payload:
        payload = {**payload, "stamp": _stamp(str(payload.get("channelId") or ""))}
    try:
        await ws.send(json.dumps(payload))
    except Exception:
        pass


async def publish_pointcloud(ws) -> None:
    while True:
        await asyncio.sleep(POINTCLOUD_PUBLISH_SEC)
        try:
            xyz, rgb = cloud.latest(POINTCLOUD_MAX_POINTS)
            if xyz.shape[0] == 0:
                continue
            url = await asyncio.to_thread(pointcloud_data_url, xyz, rgb)
            await _safe_send(
                ws,
                {"type": "data", "channelId": "pointcloud", "kind": "pointcloud", "format": "cagipcd1", "url": url},
            )
        except Exception as e:  # noqa: BLE001
            await _safe_send(ws, {"type": "agent_message", "text": f"[pointcloud publish error] {e}"})


async def publish_splat(ws) -> None:
    if splat_engine is None:
        return
    while True:
        await asyncio.sleep(SPLAT_PUBLISH_SEC)
        try:
            blob = await asyncio.to_thread(splat_engine.export_ply_bytes)
            if not blob:
                continue
            url = bytes_data_url(blob, "model/vnd.gaussian-splat")
            await _safe_send(
                ws,
                {"type": "data", "channelId": "splat", "kind": "splat", "format": "ply-3dgs", "url": url},
            )
        except Exception:
            pass


# Build a collision mesh from the live fused cloud, publish it on the `collider` channel, and (when a
# durable served path is configured) POST its durable URL to /matrix/scene. Kept off the hot path.
_collider_degrade_noted = False
# Flipped True once a high-fidelity CoACD/mesh collider has shipped — the coarse nav tier stops
# promoting to /matrix/scene (and stops looping) once fidelity is live, so it never clobbers it.
_mesh_collider_ready = False


def _build_collider_blob() -> dict:
    """Build the collider from the current cloud (in a worker thread). Returns the build result dict."""
    out_dir = COLLIDER_PUBLISH_DIR or "/tmp/scene-splat-collider"
    return collider_mod.build_collider(cloud, out_dir=out_dir, basename="collider")


def _build_nav_collider_blob() -> dict:
    """Build the instant, coarse nav collider (pure numpy) from the current cloud. Never raises."""
    out_dir = COLLIDER_PUBLISH_DIR or "/tmp/scene-splat-collider"
    return collider_mod.build_nav_collider(cloud, out_dir=out_dir, basename="nav", method=NAV_COLLIDER_METHOD)


def _post_matrix_scene(collider_uri: str) -> bool:
    """POST {colliderUri} to the platform's /matrix/scene (Bearer). Best-effort; never raises."""
    if not (CONTROL_BASE and SCENE_TOKEN):
        return False
    url = CONTROL_BASE.rstrip("/") + "/matrix/scene"
    body = json.dumps({"colliderUri": collider_uri}).encode("utf-8")
    req = Request(url, data=body, method="POST")
    req.add_header("content-type", "application/json")
    req.add_header("authorization", f"Bearer {SCENE_TOKEN}")
    try:
        with urlopen(req, timeout=15) as resp:  # noqa: S310 - trusted platform origin
            return 200 <= resp.status < 300
    except Exception:
        return False


def _durable_collider_uri(build: dict) -> str | None:
    """A durable URL only exists when the STL was written under a served base dir (else None)."""
    if not (COLLIDER_PUBLISH_BASE and COLLIDER_PUBLISH_DIR):
        return None
    path = build.get("stlPath") or (build.get("stlPaths") or [None])[0]
    if not path:
        return None
    try:
        rel = Path(path).relative_to(COLLIDER_PUBLISH_DIR)
    except Exception:
        rel = Path(path).name
    return COLLIDER_PUBLISH_BASE.rstrip("/") + "/" + str(rel).lstrip("/")


async def _publish_collider_once(ws) -> dict:
    global _mesh_collider_ready
    build = await asyncio.to_thread(_build_collider_blob)
    if not build.get("ok"):
        return build
    blob = collider_mod.collider_stl_bytes(build)
    if blob:
        url = bytes_data_url(blob, "model/stl")
        await _safe_send(
            ws,
            {"type": "data", "channelId": "collider", "kind": "collider", "format": "stl", "url": url,
             "variant": "mesh", "tier": "mesh", "method": build.get("method"),
             "hulls": build.get("hulls"), "tris": build.get("tris")},
        )
    # Promote to the Matrix scene when a durable URL exists.
    uri = _durable_collider_uri(build)
    if uri:
        posted = await asyncio.to_thread(_post_matrix_scene, uri)
        build["postedMatrixScene"] = posted
        build["colliderUri"] = uri
    # Fidelity tier is live — retire the coarse nav tier (it stops overwriting the scene).
    _mesh_collider_ready = True
    return build


async def _publish_nav_collider_once(ws) -> dict:
    build = await asyncio.to_thread(_build_nav_collider_blob)
    if not build.get("ok"):
        return build
    blob = collider_mod.collider_stl_bytes(build)
    if blob:
        url = bytes_data_url(blob, "model/stl")
        await _safe_send(
            ws,
            {"type": "data", "channelId": "collider", "kind": "collider", "format": "stl", "url": url,
             "variant": "nav", "tier": "nav", "method": build.get("method"),
             "hulls": build.get("hulls"), "tris": build.get("tris")},
        )
    # Promote the coarse collider to the Matrix scene so the place is walkable NOW — but only until the
    # high-fidelity mesh lands (then _mesh_collider_ready gates this off so nav never clobbers fidelity).
    uri = _durable_collider_uri(build)
    if uri and not _mesh_collider_ready:
        posted = await asyncio.to_thread(_post_matrix_scene, uri)
        build["postedMatrixScene"] = posted
        build["colliderUri"] = uri
    return build


async def publish_nav_collider(ws) -> None:
    """The instant coarse tier: ship a walkable collider within seconds of the first points, refresh on
    a fast cadence, and retire once the high-fidelity CoACD mesh is live (or run forever as the CPU-only
    fallback when open3d/CoACD are absent)."""
    if not (COLLIDER_ENABLED and NAV_COLLIDER_ENABLED):
        return
    while True:
        await asyncio.sleep(NAV_COLLIDER_SEC)
        if _mesh_collider_ready:
            return  # fidelity tier took over — stop the coarse tier
        if cloud.live_count < 1:
            continue
        try:
            await _publish_nav_collider_once(ws)
        except Exception as e:  # noqa: BLE001
            await _safe_send(ws, {"type": "agent_message", "text": f"[nav collider error] {e}"})


async def publish_collider(ws) -> None:
    global _collider_degrade_noted
    if not COLLIDER_ENABLED:
        return
    if not collider_mod.available():
        if not _collider_degrade_noted:
            _collider_degrade_noted = True
            await _safe_send(ws, {"type": "agent_message", "text": f"[collider] off ({collider_mod.unavailable_reason()}) — shipping point cloud only"})
        return
    while True:
        await asyncio.sleep(COLLIDER_PUBLISH_SEC)
        try:
            await _publish_collider_once(ws)
        except Exception as e:  # noqa: BLE001
            await _safe_send(ws, {"type": "agent_message", "text": f"[collider build error] {e}"})


async def run_subscriptions(ws) -> None:
    """Open a viewer subscription per input; feed each frame through the pipeline."""
    tasks = []
    for i, inp in enumerate(INPUTS):
        input_id = _input_id(i, inp)
        intrinsics_cfg = inp.get("intrinsics")

        async def on_frame(jpeg: bytes, _id=input_id, _cfg=intrinsics_cfg) -> None:
            await _process_frame(ws, _id, _cfg, jpeg)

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
    # CONTROL_URL is "<origin>/rt/run/<key>..."; strip back to the origin for the subscribe base.
    marker = "/rt/run/"
    idx = CONTROL_URL.find(marker)
    return CONTROL_URL[:idx] if idx > 0 else CONTROL_URL


def _status_text() -> str:
    bits = [f"{len(INPUTS)} input(s)"]
    bits.append("depth: " + ("ready" if depth_mod.available() else f"off ({depth_mod.unavailable_reason()})"))
    bits.append("VO: " + ("ready" if vo_available() else "off"))
    if SPLAT_ENABLED:
        bits.append("splat: " + ("ready" if splat_engine is not None else f"off ({splat_mod.unavailable_reason()})"))
    if COLLIDER_ENABLED:
        if NAV_COLLIDER_ENABLED:
            bits.append(f"nav-collider: ready ({NAV_COLLIDER_METHOD}, instant)")
        if collider_mod.available():
            bits.append("collider: ready" + ("" if collider_mod.coacd_available() else " (single-hull; no coacd)"))
        else:
            bits.append(f"collider: off ({collider_mod.unavailable_reason()})")
    return "Service online — " + ", ".join(bits)


async def run() -> None:
    global splat_engine
    if SPLAT_ENABLED and splat_mod.available():
        try:
            splat_engine = splat_mod.LiveSplatEngine()
            splat_engine.start()
        except Exception:
            splat_engine = None

    async for ws in websockets.connect(ws_url(), user_agent_header="commandagi-runtime/1.0", ping_interval=20, max_size=32 * 1024 * 1024):
        try:
            await ws.send(json.dumps({"type": "status", "status": "live"}))
            await ws.send(json.dumps({"type": "channels", "channels": _channels()}))
            await ws.send(json.dumps({"type": "agent_message", "text": _status_text()}))
            await asyncio.gather(
                run_subscriptions(ws),
                publish_pointcloud(ws),
                publish_splat(ws),
                publish_nav_collider(ws),
                publish_collider(ws),
                _drain_incoming(ws),
            )
        except websockets.ConnectionClosed:
            await asyncio.sleep(2)


async def _drain_incoming(ws) -> None:
    # Mostly a derived-stream service (no agent loop), but it answers two control messages:
    #   {type:"build_collider"}          → build now + publish/promote, reply {type:"collider_result"}
    #   {type:"score", artifactUrl, id?} → score a delivered capture, reply {type:"score_result"}
    async for raw in ws:
        try:
            msg = json.loads(raw)
        except (json.JSONDecodeError, TypeError):
            continue
        mtype = msg.get("type") or msg.get("t")
        if mtype == "clock_ping":
            # THE CLOCK EXCHANGE (docs/architecture/platform/TIME.md). Answered first and unconditionally: until this
            # round trip completes, every derived stream this service sends is UNPLACEABLE on the thread
            # timeline — it still flows and still records, but nothing can align it to its own cameras.
            t2 = _now_micros()
            t3 = _now_micros()
            await _safe_send(ws, {"type": "clock_pong", "id": msg.get("id"), "t1": msg.get("t1"), "t2": t2, "t3": t3, "clock": _clock_ref()})
        elif mtype == "build_collider":
            try:
                build = await _publish_collider_once(ws)
                await _safe_send(ws, {"type": "collider_result", "requestId": msg.get("requestId"),
                                      "ok": bool(build.get("ok")), "hulls": build.get("hulls"),
                                      "tris": build.get("tris"), "colliderUri": build.get("colliderUri"),
                                      "status": build.get("status")})
            except Exception as e:  # noqa: BLE001
                await _safe_send(ws, {"type": "collider_result", "requestId": msg.get("requestId"), "ok": False, "error": str(e)})
        elif mtype == "build_nav_collider":
            try:
                build = await _publish_nav_collider_once(ws)
                await _safe_send(ws, {"type": "collider_result", "requestId": msg.get("requestId"),
                                      "variant": "nav", "ok": bool(build.get("ok")), "hulls": build.get("hulls"),
                                      "tris": build.get("tris"), "method": build.get("method"),
                                      "colliderUri": build.get("colliderUri"), "status": build.get("status")})
            except Exception as e:  # noqa: BLE001
                await _safe_send(ws, {"type": "collider_result", "requestId": msg.get("requestId"), "variant": "nav", "ok": False, "error": str(e)})
        elif mtype == "score":
            artifact = msg.get("artifactUrl") or msg.get("artifact")
            try:
                metrics = await asyncio.to_thread(quality_mod.score_capture, artifact)
                await _safe_send(ws, {"type": "score_result", "requestId": msg.get("requestId"), "metrics": metrics})
            except Exception as e:  # noqa: BLE001
                await _safe_send(ws, {"type": "score_result", "requestId": msg.get("requestId"), "error": str(e)})


if __name__ == "__main__":
    asyncio.run(run())
