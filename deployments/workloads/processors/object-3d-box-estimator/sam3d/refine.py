"""v1 SCAFFOLD — learned residual refiner over the v0 geometric cuboid fit.

Honest status: NO trained model ships today. This module defines the feature contract and a tiny
MLP that predicts residuals (Δcenter, Δdims, Δyaw, conf) on top of the deterministic v0 fit. It is
loaded ONLY when `SAM3D_REFINER_CHECKPOINT` points at a checkpoint produced by
`train_refiner.py`; otherwise every call is the identity and costs nothing. The day labeled
(features, gt_box) data exists, training is one command — until then, zero pretense.

Feature contract (FEATURE_VERSION=1) — a `row` is a plain JSON-able dict (the same shape the
training JSONL uses), vectorized by `vectorize(row)` into (class_bucket, float32[VEC_DIM]):

  label        str   — COCO class name (hashed into N_CLASS_BUCKETS for an embedding)
  bbox         [x, y, w, h] pixels;   frame [W, H]
  maskFrac     mask pixels / frame pixels;   fillRatio  mask pixels / bbox pixels
  depth        {med, mad, p05, p95, validFrac} of the masked depth crop (meters)
  box          {center:[3], dims:[3], yaw, yawSigma, conf} — the raw v0 fit
  vel          [vx, vy, vz] m/s from the tracker (zeros when untracked)
  K            [fx, fy, cx, cy];   metric  0|1 (depth source metric vs relative-normalized)
"""

from __future__ import annotations

import hashlib
import math
import os
import threading

import numpy as np

FEATURE_VERSION = 1
N_CLASS_BUCKETS = 256
EMBED_DIM = 16
VEC_DIM = 30
OUT_DIM = 8  # Δcenter(3) + Δlog-dims(3) + Δyaw(1) + conf-logit(1)
HIDDEN = 128

_lock = threading.Lock()
_state: dict = {"tried": False, "model": None, "norm": None, "reason": "SAM3D_REFINER_CHECKPOINT not set"}


def class_bucket(label: str) -> int:
    return int(hashlib.md5(label.encode("utf-8")).hexdigest(), 16) % N_CLASS_BUCKETS


def build_row(label, bbox, frame_wh, mask_frac, fill_ratio, depth_stats, box, vel, K, metric) -> dict:
    """Assemble the feature row from live pipeline values (same shape as the training JSONL)."""
    return {
        "label": str(label),
        "bbox": [float(v) for v in bbox],
        "frame": [float(frame_wh[0]), float(frame_wh[1])],
        "maskFrac": float(mask_frac),
        "fillRatio": float(fill_ratio),
        "depth": {k: float(v) for k, v in depth_stats.items()},
        "box": {
            "center": [float(v) for v in box.center],
            "dims": [float(v) for v in box.dims],
            "yaw": float(box.yaw),
            "yawSigma": float(box.yaw_sigma),
            "conf": float(box.conf),
        },
        "vel": [float(v) for v in (vel if vel is not None else (0.0, 0.0, 0.0))],
        "K": [float(v) for v in K],
        "metric": 1.0 if metric else 0.0,
    }


def vectorize(row: dict) -> tuple[int, np.ndarray]:
    """row → (class_bucket, float32[VEC_DIM]). The single source of truth for feature order —
    train_refiner.py and the live service both go through here."""
    W, H = row["frame"]
    bx, by, bw, bh = row["bbox"]
    d = row["depth"]
    b = row["box"]
    fx, fy, cx, cy = row["K"]
    v = np.array(
        [
            bx / W, by / H, bw / W, bh / H,
            min(bw / max(bh, 1.0), 8.0),
            row["maskFrac"], row["fillRatio"],
            d.get("med", 0.0), d.get("mad", 0.0), d.get("p05", 0.0), d.get("p95", 0.0), d.get("validFrac", 0.0),
            b["center"][0], b["center"][1], b["center"][2],
            b["dims"][0], b["dims"][1], b["dims"][2],
            math.sin(2.0 * b["yaw"]), math.cos(2.0 * b["yaw"]),
            b["yawSigma"], b["conf"],
            row["vel"][0], row["vel"][1], row["vel"][2],
            fx / W, fy / H, cx / W, cy / H,
            row["metric"],
        ],
        dtype=np.float32,
    )
    assert v.shape[0] == VEC_DIM
    return class_bucket(row["label"]), v


def build_model():
    """The tiny residual MLP (torch). Shared by training and inference."""
    import torch.nn as nn

    class ResidualRefiner(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.embed = nn.Embedding(N_CLASS_BUCKETS, EMBED_DIM)
            self.mlp = nn.Sequential(
                nn.Linear(EMBED_DIM + VEC_DIM, HIDDEN),
                nn.ReLU(),
                nn.Linear(HIDDEN, HIDDEN),
                nn.ReLU(),
                nn.Linear(HIDDEN, OUT_DIM),
            )

        def forward(self, cls_idx, vec):
            import torch

            return self.mlp(torch.cat([self.embed(cls_idx), vec], dim=-1))

    return ResidualRefiner()


def _load() -> None:
    if _state["tried"]:
        return
    with _lock:
        if _state["tried"]:
            return
        _state["tried"] = True
        ckpt_path = os.environ.get("SAM3D_REFINER_CHECKPOINT", "")
        if not ckpt_path:
            return
        try:
            import torch

            ckpt = torch.load(ckpt_path, map_location="cpu", weights_only=True)
            if ckpt.get("feature_version") != FEATURE_VERSION:
                _state["reason"] = f"feature_version mismatch ({ckpt.get('feature_version')} != {FEATURE_VERSION})"
                return
            model = build_model()
            model.load_state_dict(ckpt["model"])
            model.eval()
            _state.update(model=model, norm=ckpt.get("norm"), reason="")
        except Exception as e:  # noqa: BLE001 — refiner failure must never kill v0
            _state["reason"] = f"{type(e).__name__}: {e}"


def active() -> bool:
    _load()
    return _state["model"] is not None


def inactive_reason() -> str:
    return _state["reason"] or "unknown"


def apply(row: dict, box) -> None:
    """Apply the learned residual to a cuboid.BoxFit IN PLACE. Identity when inactive."""
    _load()
    model = _state["model"]
    if model is None:
        return
    import torch

    cls_idx, vec = vectorize(row)
    norm = _state["norm"]
    if norm is not None:
        vec = (vec - np.asarray(norm["mean"], dtype=np.float32)) / (np.asarray(norm["std"], dtype=np.float32) + 1e-6)
        vec = np.clip(vec, -8.0, 8.0)  # out-of-distribution inputs must not explode the MLP
    with torch.no_grad():
        out = model(torch.tensor([cls_idx]), torch.tensor(vec[None, :])).numpy()[0]
    # this is a RESIDUAL refiner — corrections are small by construction, clamp them so a bad
    # checkpoint can degrade the box but never replace it with garbage
    box.center = box.center + np.clip(out[0:3], -0.5, 0.5).astype(np.float64)
    box.dims = box.dims * np.exp(np.clip(out[3:6], -0.7, 0.7)).astype(np.float64)
    from .cuboid import wrap_half_pi

    box.yaw = wrap_half_pi(box.yaw + float(np.clip(out[6], -0.5, 0.5)))
    learned_conf = 1.0 / (1.0 + math.exp(-float(out[7])))
    box.conf = float(np.clip(0.5 * box.conf + 0.5 * learned_conf, 0.02, 0.99))


def maybe_refine(results, segments, z, K, frame_wh) -> bool:
    """Refine every fitted box in a fit_frame() result list. No-op (and free) when inactive.
    Returns True when the refiner ran, so callers report the active backend honestly."""
    if not active():
        return False
    seg_by_id = {int(s.id): s for s in segments}
    W, H = frame_wh
    for r in results:
        if r.box is None:
            continue
        try:
            s = seg_by_id.get(r.segment_id)
            mask = getattr(s, "mask", None) if s is not None else None
            x, y, w, h = r.bbox
            if mask is not None:
                mask_px = float(mask.sum())
                zv = z[mask]
            else:
                mask_px = float(w * h)
                zv = z[max(0, y) : y + h, max(0, x) : x + w].ravel()
            ok = np.isfinite(zv) & (zv > 0.05)
            zok = zv[ok] if ok.any() else np.zeros(1)
            depth_stats = {
                "med": float(np.median(zok)),
                "mad": float(np.median(np.abs(zok - np.median(zok)))),
                "p05": float(np.quantile(zok, 0.05)),
                "p95": float(np.quantile(zok, 0.95)),
                "validFrac": float(ok.mean()) if zv.size else 0.0,
            }
            row = build_row(
                r.label, r.bbox, (W, H),
                mask_px / float(W * H), mask_px / max(float(w * h), 1.0),
                depth_stats, r.box, r.box.vel, K, metric=(r.box.metric_scale == "calibrated"),
            )
            apply(row, r.box)
        except Exception:  # noqa: BLE001 — one bad refine must not kill the frame
            continue
    return True
