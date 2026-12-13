"""Self-test for the two shipped features: cloud→collider mesh and the capture quality scorer.

Exercises both end-to-end on synthetic data and asserts (a) the output JSON/return shapes match the
platform contracts and (b) every heavy dependency **degrades honestly** — the test adapts to what's
installed, asserting the *ready* branch when open3d/coacd/cuda are present and the *degrade* branch
(status.reason / null metric, no crash) when they are absent.

Run:  python tools/selftest_features.py     (needs only numpy + pillow; cv2 unlocks the SfM metrics)
"""

from __future__ import annotations

import os
import struct
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np
from PIL import Image

from scene_splat import collider as collider_mod
from scene_splat import quality as quality_mod
from scene_splat.cloud import PointCloud

FAILED: list[str] = []


def check(cond: bool, label: str) -> None:
    status = "ok  " if cond else "FAIL"
    print(f"  [{status}] {label}")
    if not cond:
        FAILED.append(label)


# ── synthetic data ────────────────────────────────────────────────────────────


def synthetic_room_cloud(n: int = 6000) -> PointCloud:
    """A 'room corner' — floor + two walls — as a coloured point cloud (a concave shape)."""
    rng = np.random.default_rng(0)
    pts, cols = [], []

    def face(o, u, v):
        s = rng.random((n, 1))
        t = rng.random((n, 1))
        pts.append(o + s * u + t * v)
        cols.append((rng.random((n, 3)) * 255).astype(np.float64))

    face(np.array([-2.0, 1.0, 2.0]), np.array([4.0, 0, 0]), np.array([0, 0, 4.0]))   # floor
    face(np.array([-2.0, -1.0, 6.0]), np.array([4.0, 0, 0]), np.array([0, 2.0, 0]))  # back wall
    face(np.array([-2.0, -1.0, 2.0]), np.array([0, 2.0, 0]), np.array([0, 0, 4.0]))  # side wall
    xyz = np.concatenate(pts, 0)
    rgb = np.concatenate(cols, 0).astype(np.uint8)
    pc = PointCloud()
    pc.add(xyz, rgb)
    return pc


def render_synthetic_frames(out_dir: Path, n: int = 10, *, motion: bool = True) -> None:
    """Project a random 3D point set through a translating pinhole camera → frames with real parallax.

    Parallax (near points shift more than far as the camera slides) is what makes the essential-matrix
    SfM solve; `motion=False` emits pure noise (a 'replayed montage') that must fail to solve.
    """
    out_dir.mkdir(parents=True, exist_ok=True)
    W, H = 320, 240
    fx = fy = 250.0
    cx, cy = W / 2, H / 2
    rng = np.random.default_rng(1)
    P = 800
    X = rng.uniform(-2.5, 2.5, P)
    Y = rng.uniform(-1.8, 1.8, P)
    Z = rng.uniform(3.0, 9.0, P)
    C = (rng.random((P, 3)) * 255).astype(np.uint8)
    for i in range(n):
        img = np.full((H, W, 3), 30, np.uint8)
        if motion:
            tx = (i - n / 2) * 0.18
            u = (fx * (X - tx) / Z + cx).astype(int)
            v = (fy * Y / Z + cy).astype(int)
            for k in range(P):
                if 1 <= u[k] < W - 1 and 1 <= v[k] < H - 1:
                    img[v[k] - 1 : v[k] + 2, u[k] - 1 : u[k] + 2] = C[k]
        else:
            img = (rng.random((H, W, 3)) * 255).astype(np.uint8)  # unrelated noise per frame
        Image.fromarray(img, "RGB").save(out_dir / f"frame_{i:03d}.jpg", quality=92)


def write_depths(out_dir: Path, n: int = 4, valid_frac: float = 0.9) -> None:
    d = out_dir / "lidar"
    d.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(2)
    for i in range(n):
        dm = rng.uniform(0.5, 6.0, (60, 80))
        dm[rng.random((60, 80)) > valid_frac] = 0.0  # holes = invalid depth
        np.save(d / f"depth_{i:03d}.npy", dm)


# ── tests ─────────────────────────────────────────────────────────────────────


def test_collider() -> None:
    print("\n=== 1. cloud → collider mesh ===")
    pc = synthetic_room_cloud()
    with tempfile.TemporaryDirectory() as td:
        res = collider_mod.build_collider(pc, out_dir=td, max_tris=8000)
        # Shape contract holds regardless of which branch ran.
        for key in ("ok", "stlPaths", "tris", "hulls", "status"):
            check(key in res, f"result has key '{key}'")
        check(isinstance(res["status"], dict), "status is a dict")

        if collider_mod.available():
            check(res["ok"] is True, "open3d present → ok True")
            check(res["tris"] > 0, f"produced triangles ({res['tris']})")
            check(res["hulls"] >= 1, f"produced ≥1 hull ({res['hulls']})")
            paths = res["stlPaths"]
            check(len(paths) >= 1 and all(Path(p).exists() for p in paths), "STL file(s) written")
            # Parse the first STL: 80B header + uint32 tri count.
            blob = Path(paths[0]).read_bytes()
            ntri = struct.unpack("<I", blob[80:84])[0]
            check(len(blob) == 84 + ntri * 50, f"STL binary layout valid ({ntri} tris)")
            check(collider_mod.collider_stl_bytes(res) is not None, "merged live-channel STL blob built")
            if collider_mod.coacd_available():
                check(res.get("method") == "coacd", "coacd present → convex decomposition used")
            else:
                print("  [note] coacd absent → single-hull fallback (concave detail lost, honest-degrade)")
        else:
            # Honest-degrade: no open3d → ok False + a reason, no crash.
            check(res["ok"] is False, "open3d absent → ok False (honest-degrade)")
            reason = str(res["status"].get("reason", ""))
            check("open3d" in reason.lower(), f"reason names the missing dep: {reason!r}")

        # Too-few-points degrade path (independent of open3d).
        empty = collider_mod.build_collider((np.zeros((5, 3)), None), out_dir=td)
        check(empty["ok"] is False and "few points" in str(empty["status"].get("reason", "")),
              "too-few-points → ok False with reason")


def _parse_stl(path: Path) -> int:
    """Parse a binary STL, assert the 80B-header + uint32-count + 50B/tri layout, return the tri count."""
    blob = path.read_bytes()
    ntri = struct.unpack("<I", blob[80:84])[0]
    check(len(blob) == 84 + ntri * 50, f"STL binary layout valid ({ntri} tris) — {path.name}")
    return ntri


def test_nav_collider() -> None:
    print("\n=== 1b. cloud → nav collider (instant, coarse, numpy-only) ===")
    pc = synthetic_room_cloud()
    with tempfile.TemporaryDirectory() as td:
        for method in ("heightfield", "voxel"):
            res = collider_mod.build_nav_collider(pc, out_dir=td, basename=f"nav_{method}", method=method)
            for key in ("ok", "stlPath", "stlPaths", "tris", "hulls", "method", "status"):
                check(key in res, f"[{method}] result has key '{key}'")
            # The nav tier is pure numpy — ALWAYS available (no open3d/CoACD gate), so ok must be True.
            check(res["ok"] is True, f"[{method}] numpy-only → ok True (always-available tier)")
            check(res["method"] == f"nav-{method}", f"[{method}] method label = nav-{method}")
            check(res["tris"] > 0, f"[{method}] produced triangles ({res['tris']})")
            check(res["hulls"] >= 1, f"[{method}] produced ≥1 part ({res['hulls']})")
            check(bool(res["stlPath"]) and Path(res["stlPath"]).exists(), f"[{method}] STL file written")
            _parse_stl(Path(res["stlPath"]))
            check(collider_mod.collider_stl_bytes(res) is not None, f"[{method}] merged live-channel STL blob built")

        # Too-few-points degrade path — the only failure mode (no heavy-dep failure exists here).
        empty = collider_mod.build_nav_collider((np.zeros((5, 3)), None), out_dir=td)
        check(empty["ok"] is False and "few points" in str(empty["status"].get("reason", "")),
              "too-few-points → ok False with reason")


CONTRACT_KEYS = {
    "frames": int,
    "sensors": list,
    "coverage": (int, float),
    "sharpFrac": (int, float),
    "poseSolved": bool,
    "reprojPx": (int, float),
    "lidarPresent": bool,
    "depthDensity": (int, float),
    "novelViewPsnr": (int, float, type(None)),
    "novelViewLpips": (int, float, type(None)),
}


def _assert_contract(m: dict, tag: str) -> None:
    for key, typ in CONTRACT_KEYS.items():
        check(key in m and isinstance(m[key], typ), f"[{tag}] '{key}': {typ}")
    check(0.0 <= float(m["coverage"]) <= 1.0, f"[{tag}] coverage in [0,1]")
    check(0.0 <= float(m["sharpFrac"]) <= 1.0, f"[{tag}] sharpFrac in [0,1]")
    check(0.0 <= float(m["depthDensity"]) <= 1.0, f"[{tag}] depthDensity in [0,1]")
    check(m["novelViewPsnr"] is None, f"[{tag}] novelViewPsnr null without CUDA/gsplat (honest-degrade)")


def test_quality() -> None:
    print("\n=== 2. capture quality scorer ===")
    try:
        import cv2  # noqa: F401

        have_cv2 = True
    except Exception:
        have_cv2 = False

    with tempfile.TemporaryDirectory() as td:
        root = Path(td) / "capture"
        render_synthetic_frames(root, n=10, motion=True)
        write_depths(root, n=4)
        m = quality_mod.score_capture(root)
        print(f"  metrics: { {k: m[k] for k in CONTRACT_KEYS} }")
        _assert_contract(m, "genuine")
        check(m["frames"] == 10, f"counted all usable frames ({m['frames']})")
        check(m["lidarPresent"] is True and m["depthDensity"] > 0, "lidar detected + density > 0")
        check("rgb" in m["sensors"] and "lidar" in m["sensors"], "sensors = rgb + lidar")
        if have_cv2:
            check(m["poseSolved"] is True, "cv2 present → SfM solved the moving-camera track")
            check(m["coverage"] > 0.0, f"coverage > 0 ({m['coverage']})")
        else:
            check(m["poseSolved"] is False and m["coverage"] == 0.0, "no cv2 → pose/coverage degrade to false/0")

    # Negative: a replayed montage (unrelated noise frames) must not solve a consistent pose.
    with tempfile.TemporaryDirectory() as td:
        root = Path(td) / "montage"
        render_synthetic_frames(root, n=10, motion=False)
        m = quality_mod.score_capture(root)
        _assert_contract(m, "montage")
        if have_cv2:
            check(m["poseSolved"] is False, "montage → poseSolved False (anti-spoof)")

    # Empty artifact: everything zero/false/null, no crash.
    with tempfile.TemporaryDirectory() as td:
        m = quality_mod.score_capture(td)
        _assert_contract(m, "empty")
        check(m["frames"] == 0 and m["poseSolved"] is False and m["sensors"] == [], "empty → zeros/false/[]")

    # Missing artifact path: still a well-formed contract, no crash.
    m = quality_mod.score_capture("/no/such/artifact/xyz")
    _assert_contract(m, "missing")


def main() -> int:
    print("scene-splat feature self-test")
    print(f"  open3d={collider_mod.open3d_available()} coacd={collider_mod.coacd_available()}")
    test_nav_collider()
    test_collider()
    test_quality()
    print()
    if FAILED:
        print(f"FAILED ({len(FAILED)}): " + "; ".join(FAILED))
        return 1
    print("ALL CHECKS PASSED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
