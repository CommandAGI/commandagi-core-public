"""Geometric accuracy of the depth back-projection + point-cloud fusion (the parts we own).

Feeds KNOWN metric depth maps (ground-truth planes) through the exact back-projection used at
runtime and measures how well the reconstructed points land on the true surface — point-to-plane
RMSE — plus multi-view consistency (two camera poses observing the same wall should fuse onto one
plane) and far-plane rejection correctness. This isolates our geometry from the learned depth model
(tested separately in accuracy_depth.py).

Run:  python -m tools.accuracy_cloud
"""

from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np

from scene_splat.depth import DepthBackprojector
from scene_splat.cloud import PointCloud
from scene_splat.intrinsics import estimate_intrinsics


def _fit_plane(xyz: np.ndarray) -> tuple[np.ndarray, float]:
    """Least-squares plane (normal, offset); returns (n, d) with n·x + d = 0, |n|=1."""
    c = xyz.mean(axis=0)
    _u, _s, vt = np.linalg.svd(xyz - c, full_matrices=False)
    n = vt[-1]
    d = -float(n @ c)
    return n, d


def _rmse_to_plane(xyz: np.ndarray, n: np.ndarray, d: float) -> float:
    return float(np.sqrt(np.mean((xyz @ n + d) ** 2)))


def test_frontal_plane() -> dict:
    """A wall at exactly z=D, identity pose. Reconstructed points must lie on z=D."""
    H, W, D = 180, 240, 4.0
    bp = DepthBackprojector(near=0.5, far=12.0, stride=2, cloud=PointCloud())
    metric = np.full((H, W), D)
    rgb = (np.random.rand(H, W, 3) * 255).astype(np.uint8)
    intr = estimate_intrinsics(W, H)
    pose = {"translation": [0, 0, 0], "R": np.eye(3).tolist()}
    xyz, _ = bp._backproject(metric, rgb, pose, intr)
    z_err = float(np.sqrt(np.mean((xyz[:, 2] - D) ** 2)))
    return {"name": "frontal wall z=4m", "points": int(xyz.shape[0]), "z_rmse_m": z_err}


def test_slanted_plane() -> dict:
    """A genuine slanted plane (n·X = c in camera coords). The GT z-depth per pixel is derived from
    the plane equation, so a correct planar unprojection must reconstruct it exactly (rmse ~ 0).
    Exercises the full off-axis ray geometry, not just a fronto-parallel constant."""
    H, W = 180, 240
    bp = DepthBackprojector(near=0.5, far=30.0, stride=2, cloud=PointCloud())
    intr = estimate_intrinsics(W, H)
    fx, fy, cx, cy = intr.fx, intr.fy, intr.cx, intr.cy
    # Plane n·X = c (n need not be unit here). Tilt in x and y so depth varies across the frame.
    n = np.array([0.25, -0.35, 1.0])
    c = 6.0
    us = np.arange(W)[None, :].repeat(H, axis=0)
    vs = np.arange(H)[:, None].repeat(W, axis=1)
    mx = (us - cx) / fx
    my = (vs - cy) / fy
    # z = c / (n·m) where m = (mx, my, 1) is the ray direction for that pixel.
    metric = c / (n[0] * mx + n[1] * my + n[2])
    rgb = (np.random.rand(H, W, 3) * 255).astype(np.uint8)
    pose = {"translation": [0, 0, 0], "R": np.eye(3).tolist()}
    xyz, _ = bp._backproject(metric, rgb, pose, intr)
    pn, pd = _fit_plane(xyz)
    return {
        "name": "true slanted plane (off-axis)",
        "points": int(xyz.shape[0]),
        "depth_range_m": f"{float(metric.min()):.1f}-{float(metric.max()):.1f}",
        "plane_rmse_m": _rmse_to_plane(xyz, pn, pd),
    }


def test_multiview_consistency() -> dict:
    """Two cameras, translated along x, both looking at the SAME wall at world z=5. After fusion the
    combined cloud must still lie on one plane (z=5) — proves poses place points in a shared frame."""
    H, W = 150, 200
    cloud = PointCloud()
    bp = DepthBackprojector(near=0.5, far=12.0, stride=3, cloud=cloud)
    intr = estimate_intrinsics(W, H)
    wall_z = 5.0
    for tx in (-0.5, 0.5):
        cam_z = 0.0
        metric = np.full((H, W), wall_z - cam_z)  # depth from camera to the wall
        rgb = (np.random.rand(H, W, 3) * 255).astype(np.uint8)
        pose = {"translation": [tx, 0.0, cam_z], "R": np.eye(3).tolist()}
        bp.process_metric = None  # noqa: doc — using internal backproject directly below
        xyz, col = bp._backproject(metric, rgb, pose, intr)
        cloud.add(xyz, col)
    xyz, _ = cloud.display_arrays()
    z_err = float(np.sqrt(np.mean((xyz[:, 2] - wall_z) ** 2)))
    spread_x = float(xyz[:, 0].max() - xyz[:, 0].min())
    return {"name": "two-view fusion onto z=5m wall", "points": int(xyz.shape[0]), "z_rmse_m": z_err, "x_spread_m": spread_x}


def test_far_plane_rejection() -> dict:
    """A frame that is half real surface (4m) and half sky (at the far plane). The sky band must be
    dropped entirely — no false dome of points at the clip distance."""
    H, W, far = 160, 220, 12.0
    bp = DepthBackprojector(near=0.5, far=far, stride=2, cloud=PointCloud())
    intr = estimate_intrinsics(W, H)
    metric = np.full((H, W), 4.0)
    metric[: H // 2, :] = far  # top half = sky at the far plane
    rgb = (np.random.rand(H, W, 3) * 255).astype(np.uint8)
    pose = {"translation": [0, 0, 0], "R": np.eye(3).tolist()}
    xyz, _ = bp._backproject(metric, rgb, pose, intr)
    sky_pts = int((xyz[:, 2] > far * 0.95).sum())
    return {"name": "far-plane (sky) rejection", "kept_points": int(xyz.shape[0]), "leaked_sky_points": sky_pts}


def main() -> None:
    print("=== Point-cloud back-projection geometric accuracy ===")
    results = [
        test_frontal_plane(),
        test_slanted_plane(),
        test_multiview_consistency(),
        test_far_plane_rejection(),
    ]
    ok = True
    for r in results:
        print("\n•", r["name"])
        for k, v in r.items():
            if k == "name":
                continue
            print(f"    {k:22s} = {v:.5f}" if isinstance(v, float) else f"    {k:22s} = {v}")
    # Assertions: geometry is deterministic, so errors should be tiny.
    assert results[0]["z_rmse_m"] < 1e-3, results[0]
    assert results[1]["plane_rmse_m"] < 1e-2, results[1]
    assert results[2]["z_rmse_m"] < 1e-2 and results[2]["x_spread_m"] > 0.5, results[2]
    assert results[3]["leaked_sky_points"] == 0, results[3]
    print("\nALL GEOMETRY CHECKS PASS — back-projection + fusion are metrically exact for known depth.")


if __name__ == "__main__":
    main()
