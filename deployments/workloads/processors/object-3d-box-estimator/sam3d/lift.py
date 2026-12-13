"""Depth lift — turn 2D instance masks into per-object 3D point patches.

Depth-Anything-V2 estimates per-pixel relative depth; each segment's masked pixels back-project
through a pinhole model into a camera-frame point patch (subsampled, colored from RGB). The same
depth map feeds cuboid.py, the PRIMARY 3D path (7-DoF box estimation). The gated SAM 3D Objects
backend (objects3d.py) only swaps the per-object point-patch *visuals* when installed — it is no
longer the primary 3D path.
"""

from __future__ import annotations

import io
import threading

_DEPTH_MODEL = "depth-anything/Depth-Anything-V2-Small-hf"
_POINTS_PER_OBJECT = 2000

_lock = threading.Lock()
_state: dict = {"tried": False, "pipe": None, "reason": "not loaded"}


def _load() -> None:
    if _state["tried"]:
        return
    with _lock:
        if _state["tried"]:
            return
        _state["tried"] = True
        try:
            import torch
            from transformers import pipeline

            device = 0 if torch.cuda.is_available() else -1
            _state.update(pipe=pipeline(task="depth-estimation", model=_DEPTH_MODEL, device=device), reason="")
        except Exception as e:  # noqa: BLE001
            _state["reason"] = f"{type(e).__name__}: {e}"


def available() -> bool:
    _load()
    return _state["pipe"] is not None


def unavailable_reason() -> str:
    return _state["reason"] or "unknown"


def _intrinsics(w: int, h: int) -> tuple[float, float, float, float]:
    # Pinhole guess when the input declares none: ~60° horizontal FOV.
    fx = fy = 0.9 * max(w, h)
    return fx, fy, w / 2.0, h / 2.0


def intrinsics_for(w: int, h: int, cfg: dict | None = None) -> tuple[tuple[float, float, float, float], bool]:
    """((fx, fy, cx, cy), assumed) — per-input `intrinsics` override when the subscription
    declares one ({fx, fy, cx, cy} and/or {fovDeg}), else exactly the FOV assumption above
    (assumed=True → downstream box3d carries metricScale:"assumed")."""
    fx0, fy0, cx0, cy0 = _intrinsics(w, h)
    if not cfg:
        return (fx0, fy0, cx0, cy0), True
    import math

    if cfg.get("fovDeg") is not None:
        fx0 = fy0 = (w / 2.0) / math.tan(math.radians(float(cfg["fovDeg"]) / 2.0))
    K = (
        float(cfg.get("fx", fx0)),
        float(cfg.get("fy", fy0)),
        float(cfg.get("cx", cx0)),
        float(cfg.get("cy", cy0)),
    )
    return K, False


def depth_for(jpeg: bytes):
    """(z float32 [h,w] metric-ish meters, rgb uint8 [h,w,3]) or None when the model is off.

    Depth-Anything-V2 is RELATIVE depth — z is median-normalized to ~2 m, which gives correctly
    shaped geometry but assumed metric scale (callers must propagate metricScale:"assumed")."""
    import numpy as np
    from PIL import Image

    _load()
    pipe = _state["pipe"]
    if pipe is None:
        return None
    with Image.open(io.BytesIO(jpeg)) as im:
        image = im.convert("RGB")
        w, h = image.size
    depth = np.array(pipe(image)["depth"], dtype=np.float32)
    if depth.shape != (h, w):
        from PIL import Image as _I

        depth = np.array(_I.fromarray(depth).resize((w, h)), dtype=np.float32)
    # Relative depth → a stable metric-ish scale (median-normalized to ~2 m).
    med = float(np.median(depth)) or 1.0
    z = (depth / med) * 2.0
    return z, np.array(image, dtype=np.uint8)


def patches(rgb_arr, z, segments, K) -> tuple["object", "object"]:
    """Per-object point patches from a precomputed depth map (xyz float32, rgb uint8)."""
    import numpy as np

    empty = (np.zeros((0, 3), dtype=np.float32), np.zeros((0, 3), dtype=np.uint8))
    if z is None or not segments:
        return empty
    fx, fy, cx, cy = K
    xyz_all, rgb_all = [], []
    for s in segments:
        ys, xs = np.nonzero(s.mask)
        if xs.size == 0:
            continue
        if xs.size > _POINTS_PER_OBJECT:
            idx = np.random.default_rng(s.id).choice(xs.size, _POINTS_PER_OBJECT, replace=False)
            xs, ys = xs[idx], ys[idx]
        zz = z[ys, xs]
        xyz = np.stack([(xs - cx) * zz / fx, (ys - cy) * zz / fy, zz], axis=1).astype(np.float32)
        xyz_all.append(xyz)
        rgb_all.append(rgb_arr[ys, xs])
    if not xyz_all:
        return empty
    return np.concatenate(xyz_all), np.concatenate(rgb_all)


def lift(jpeg: bytes, segments) -> tuple["object", "object"]:
    """(xyz float32 [N,3], rgb uint8 [N,3]) for all segments' patches; empty arrays when off."""
    import numpy as np

    empty = (np.zeros((0, 3), dtype=np.float32), np.zeros((0, 3), dtype=np.uint8))
    if not segments:
        return empty
    pack = depth_for(jpeg)
    if pack is None:
        return empty
    z, rgb_arr = pack
    h, w = z.shape
    K, _assumed = intrinsics_for(w, h)
    return patches(rgb_arr, z, segments, K)
