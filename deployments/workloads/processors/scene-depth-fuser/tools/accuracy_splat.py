"""Accuracy of the live Gaussian-splat stitching/estimation (real gsplat on CUDA).

End-to-end test of the optional splat world model: build a known textured 3D scene, render multiple
camera views with gsplat (the "observations"), feed those views+poses into a fresh LiveSplatEngine
exactly as the runtime would, optimise, then render a HELD-OUT pose the engine never trained on and
compare to ground truth (PSNR). A rising held-out PSNR + falling loss means the engine is genuinely
fusing multi-view observations into a coherent world model, not memorising one frame.

Also validates the exported INRIA/3DGS .ply (header + vertex count).

Run:  python tools/accuracy_splat.py        (no-ops cleanly if CUDA/gsplat are unavailable)
"""

from __future__ import annotations

import io
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np

from scene_splat import splat as splat_mod
from scene_splat.pose import camera_to_world


def _gt_scene(n_per_face=4000):
    """A 'room corner': floor + back wall + side wall, each procedurally coloured. Returns (xyz, rgb01)."""
    rng = np.random.default_rng(0)
    pts, cols = [], []

    def face(o, u, v, color_fn):
        s = rng.random((n_per_face, 1))
        t = rng.random((n_per_face, 1))
        p = o[None, :] + s * u[None, :] + t * v[None, :]
        pts.append(p)
        cols.append(color_fn(s[:, 0], t[:, 0]))

    # floor (y down = +; scene sits ~2-5 m in front of the camera at origin looking +z)
    face(np.array([-2.0, 1.0, 2.0]), np.array([4.0, 0, 0]), np.array([0, 0, 4.0]),
         lambda s, t: np.stack([0.4 + 0.4 * np.sin(s * 8), 0.5 + 0.3 * np.cos(t * 6), 0.3 + 0.3 * s], 1))
    # back wall
    face(np.array([-2.0, -1.0, 6.0]), np.array([4.0, 0, 0]), np.array([0, 2.0, 0]),
         lambda s, t: np.stack([0.6 + 0.3 * np.sin(t * 5), 0.3 + 0.3 * s, 0.5 + 0.4 * np.cos(s * 7)], 1))
    # side wall
    face(np.array([-2.0, -1.0, 2.0]), np.array([0, 2.0, 0]), np.array([0, 0, 4.0]),
         lambda s, t: np.stack([0.3 + 0.3 * t, 0.6 + 0.3 * np.sin(s * 6), 0.4 + 0.3 * np.cos(t * 5)], 1))
    xyz = np.concatenate(pts, 0).astype(np.float32)
    rgb = np.clip(np.concatenate(cols, 0), 0, 1).astype(np.float32)
    return xyz, rgb


def main() -> None:
    print("=== Gaussian-splat stitching accuracy — gsplat ===")
    if not splat_mod.available():
        print(f"gsplat/CUDA unavailable ({splat_mod.unavailable_reason()}) — skipping (runtime would ship the point cloud only).")
        return
    import torch

    device = torch.device("cuda")
    W, H = 128, 128
    xyz, rgb = _gt_scene()
    print(f"GT scene: {xyz.shape[0]} points across 3 faces")

    # A reference engine holding the GT cloud as opaque gaussians — our ground-truth renderer.
    gt_engine = splat_mod.LiveSplatEngine()
    gt_engine.seed_from_points(xyz, rgb, scale=0.06)

    def K():
        return gt_engine._intrinsics(W, H)

    def pose(tx, ty, yaw_deg):
        cy, sy = np.cos(np.deg2rad(yaw_deg)), np.sin(np.deg2rad(yaw_deg))
        R = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])  # yaw about up
        return {"translation": [tx, ty, 0.0], "R": R.tolist()}

    def render(engine, p):
        c2w = camera_to_world(p)
        viewmat = torch.from_numpy(np.linalg.inv(c2w).astype(np.float32)).to(device)
        kf = splat_mod.Keyframe(image=None, viewmat=viewmat, K=K(), width=W, height=H)
        with torch.no_grad():
            img, _ = engine._render(engine._params, kf)
        return img.clamp(0, 1)

    def to_jpeg(img_tensor):
        from PIL import Image

        arr = (img_tensor.detach().cpu().numpy() * 255).clip(0, 255).astype(np.uint8)
        buf = io.BytesIO()
        Image.fromarray(arr, "RGB").save(buf, format="JPEG", quality=95)
        return buf.getvalue()

    # Training views (slightly different viewpoints) + one held-out view the engine never sees.
    train_poses = [pose(-0.6, 0, -8), pose(0.0, 0, 0), pose(0.6, 0, 8), pose(0.0, -0.4, 0)]
    holdout = pose(0.3, -0.2, 4)
    gt_holdout = render(gt_engine, holdout)

    def psnr(a, b):
        mse = float(((a - b) ** 2).mean())
        return 99.0 if mse < 1e-9 else float(10.0 * np.log10(1.0 / mse))

    # Fresh engine — fuse the training observations exactly as the runtime would (ingest jpeg+pose).
    engine = splat_mod.LiveSplatEngine()
    for i, p in enumerate(train_poses):
        engine.ingest(f"in{i}", to_jpeg(render(gt_engine, p)), p)

    steps = 600
    checkpoints = {0: None, 100: None, 300: None, steps: None}
    loss0 = None
    for step in range(steps + 1):
        if step in checkpoints:
            with torch.no_grad():
                checkpoints[step] = psnr(render(engine, holdout), gt_holdout)
        if step < steps:
            engine._optimize_step()
            if loss0 is None:
                loss0 = engine._last_loss

    print(f"\nkeyframes fused      = {len(engine._keyframes)}")
    print(f"gaussians            = {engine.snapshot()['gaussians']}")
    print(f"photometric loss     = {loss0:.4f} → {engine._last_loss:.4f}  (train, should fall)")
    print("held-out PSNR (dB), a view never trained on:")
    for s in sorted(checkpoints):
        print(f"    step {s:4d}        = {checkpoints[s]:.2f} dB")

    final = checkpoints[steps]
    gain = final - checkpoints[0]
    print(f"\nPSNR gain over optimisation = {gain:+.2f} dB (held-out view)")

    # Validate the exported 3DGS ply.
    ply = engine.export_ply_bytes()
    ok_ply = ply is not None and ply[:3] == b"ply"
    n_vert = 0
    if ply:
        header = ply[:400].decode("ascii", "replace")
        for line in header.splitlines():
            if line.startswith("element vertex"):
                n_vert = int(line.split()[-1])
    print(f"export .ply          = {'OK' if ok_ply else 'FAIL'} ({len(ply or b'')} bytes, {n_vert} gaussians)")

    verdict = "STRONG" if gain > 2.0 and final > 18 else "OK" if gain > 0.5 else "WEAK"
    print(f"\nSplat stitching verdict: {verdict} — held-out PSNR {final:.1f} dB after fusing {len(train_poses)} views.")


if __name__ == "__main__":
    main()
