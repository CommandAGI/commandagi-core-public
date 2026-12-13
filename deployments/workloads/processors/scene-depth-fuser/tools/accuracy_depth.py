"""Accuracy of the monocular depth flow (real Depth-Anything-V2) on a controlled scene.

Depth-Anything-V2 predicts *affine-invariant* relative depth (no metric scale), so the meaningful
accuracy questions are: (1) is the structure right — does near read as near? (ordinal/rank), and
(2) after the single global scale+shift the runtime would apply, how close is it metrically?

Protocol (the standard for affine-invariant models):
  * Build a textured ground-plane scene whose ground-truth z-depth is known exactly from the plane
    geometry (pixels above the horizon are sky → excluded).
  * Run the real model, then least-squares align its prediction to GT in disparity (1/z) space —
    one global (scale, shift), exactly what a metric-anchoring step would do.
  * Report Spearman rank corr (structure), AbsRel, RMSE, and δ<1.25 / δ<1.10 (the KITTI/NYU thresholds).

Run:  python tools/accuracy_depth.py
"""

from __future__ import annotations

import io
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np

from scene_splat.depth import DepthBackprojector, _load_pipeline, available, DEFAULT_MODEL
from scene_splat.intrinsics import estimate_intrinsics


def render_floor_scene(W=384, H=288, far=25.0):
    """A textured floor receding to a horizon, with exact GT z-depth. Returns (rgb_uint8, gt_z, valid)."""
    intr = estimate_intrinsics(W, H, fov_deg=70.0)
    fx, fy, cx, cy = intr.fx, intr.fy, intr.cx, intr.cy
    us = np.arange(W)[None, :].repeat(H, axis=0).astype(float)
    vs = np.arange(H)[:, None].repeat(W, axis=1).astype(float)
    mx = (us - cx) / fx
    my = (vs - cy) / fy
    # Floor plane in camera frame: camera 1.5 m above the floor, pitched down ~12°. The floor normal
    # (pointing up, toward the camera) and offset give z = c / (n·m) for rays that hit the floor.
    pitch = np.deg2rad(12.0)
    n = np.array([0.0, np.cos(pitch), np.sin(pitch)])  # "up" rotated by pitch into the camera frame
    c = 1.5  # camera height above the floor (metres)
    denom = n[0] * mx + n[1] * my + n[2]
    gt_z = np.where(denom > 1e-3, c / np.maximum(denom, 1e-3), np.inf)
    valid = np.isfinite(gt_z) & (gt_z > 0.6) & (gt_z < far)
    # Perspective-correct floor texture: sample a procedural pattern at the world hit point (X, Z),
    # so the texture is denser far away (a real depth cue). Plus mild distance shading.
    Xc = mx * gt_z
    Zc = gt_z
    tex = (
        0.5
        + 0.25 * np.sin(Xc * 2.0)
        + 0.25 * np.cos(Zc * 1.3)
        + 0.15 * np.sin(Xc * 7.0 + Zc * 3.0)
    )
    shade = np.clip(1.2 - Zc / far, 0.25, 1.0)
    gray = np.clip(tex * shade, 0, 1)
    rgb = np.zeros((H, W, 3), dtype=np.uint8)
    sky = ~valid
    base = (gray * 255).astype(np.uint8)
    for ch in range(3):
        rgb[..., ch] = base
    # Sky: a soft light-grey gradient so the model has a clear ground/sky boundary.
    sky_grad = (np.clip(0.75 + 0.0008 * (cy - vs), 0.6, 0.95) * 255).astype(np.uint8)
    for ch in range(3):
        rgb[..., ch] = np.where(sky, sky_grad, rgb[..., ch])
    return rgb, gt_z, valid


def spearman(a: np.ndarray, b: np.ndarray) -> float:
    ar = np.argsort(np.argsort(a))
    br = np.argsort(np.argsort(b))
    ar = ar - ar.mean()
    br = br - br.mean()
    denom = np.sqrt((ar**2).sum() * (br**2).sum())
    return float((ar * br).sum() / denom) if denom > 0 else 0.0


def main() -> None:
    print("=== Monocular depth accuracy — Depth-Anything-V2 ===")
    print("model:", DEFAULT_MODEL)
    if not available():
        print("transformers/torch unavailable — cannot run the model. Skipping.")
        return

    rgb, gt_z, valid = render_floor_scene()
    from PIL import Image

    buf = io.BytesIO()
    Image.fromarray(rgb, "RGB").save(buf, format="JPEG", quality=92)
    jpeg = buf.getvalue()

    bp = DepthBackprojector()
    depth_norm, frame = bp._infer(jpeg)  # depth_norm in [0,1], 1 = nearest (model convention)
    if depth_norm is None:
        print("model returned no depth.")
        return

    pred = depth_norm[valid].astype(np.float64)  # ~ disparity-like (higher = nearer)
    gt = gt_z[valid].astype(np.float64)
    inv_gt = 1.0 / gt  # disparity

    # 1) Structure: rank correlation of predicted "nearness" vs true disparity (scale-free).
    rho = spearman(pred, inv_gt)

    # 2) Metric after one global affine align in disparity space: a*pred + b ≈ inv_gt.
    A = np.stack([pred, np.ones_like(pred)], axis=1)
    a, b = np.linalg.lstsq(A, inv_gt, rcond=None)[0]
    pred_disp = a * pred + b
    pred_z = 1.0 / np.clip(pred_disp, 1e-3, None)
    abs_rel = float(np.mean(np.abs(pred_z - gt) / gt))
    rmse = float(np.sqrt(np.mean((pred_z - gt) ** 2)))
    ratio = np.maximum(pred_z / gt, gt / pred_z)
    d125 = float(np.mean(ratio < 1.25))
    d110 = float(np.mean(ratio < 1.10))

    print(f"\nvalid pixels         = {int(valid.sum())} / {valid.size}")
    print(f"GT depth range (m)   = {gt.min():.2f} .. {gt.max():.2f}")
    print(f"Spearman rank corr   = {rho:.4f}   (structure: does near read as near; 1.0 = perfect order)")
    print(f"AbsRel               = {abs_rel:.4f}   (mean |z-ẑ|/z after 1 global scale+shift)")
    print(f"RMSE (m)             = {rmse:.4f}")
    print(f"δ<1.25               = {d125:.4f}   (fraction within 25%)")
    print(f"δ<1.10               = {d110:.4f}   (fraction within 10%)")

    verdict = "STRONG" if rho > 0.9 and d125 > 0.9 else "OK" if rho > 0.8 else "WEAK"
    print(f"\nDepth structure verdict: {verdict} (rank corr {rho:.3f}).")
    print("Note: affine-invariant model → absolute scale comes from the global align, not the model;")
    print("the point cloud's *shape* fidelity tracks the rank correlation + δ, which is what matters.")


if __name__ == "__main__":
    main()
