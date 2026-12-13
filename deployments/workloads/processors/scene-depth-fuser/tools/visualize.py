"""Render pictures of the service running: the monocular depth flow, the Gaussian-splat
reconstruction vs ground truth, and a 3D overlay of the optimised splat sitting on the original
mesh — from several angles. Writes PNGs to tools/_renders/.

Run:  python tools/visualize.py
"""

from __future__ import annotations

import io
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

from scene_splat import splat as splat_mod
from scene_splat.depth import DepthBackprojector
from scene_splat.intrinsics import estimate_intrinsics
from scene_splat.pose import camera_to_world

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "_renders")
os.makedirs(OUT, exist_ok=True)


# ─────────────────────────────────────────────────────────────────────────────
# Shared GT scene (the "mesh"): a textured room corner — floor + back wall + side wall.
# ─────────────────────────────────────────────────────────────────────────────
def gt_scene(n_per_face=6000):
    rng = np.random.default_rng(0)
    pts, cols = [], []

    def face(o, u, v, cfn):
        s = rng.random((n_per_face, 1)); t = rng.random((n_per_face, 1))
        pts.append(o[None] + s * u[None] + t * v[None])
        cols.append(cfn(s[:, 0], t[:, 0]))

    face(np.array([-2., 1., 2.]), np.array([4., 0, 0]), np.array([0, 0, 4.]),
         lambda s, t: np.stack([0.35 + 0.5 * np.sin(s * 8), 0.5 + 0.3 * np.cos(t * 6), 0.3 + 0.4 * s], 1))
    face(np.array([-2., -1., 6.]), np.array([4., 0, 0]), np.array([0, 2., 0]),
         lambda s, t: np.stack([0.7 + 0.25 * np.sin(t * 5), 0.3 + 0.4 * s, 0.5 + 0.4 * np.cos(s * 7)], 1))
    face(np.array([-2., -1., 2.]), np.array([0, 2., 0]), np.array([0, 0, 4.]),
         lambda s, t: np.stack([0.3 + 0.4 * t, 0.6 + 0.3 * np.sin(s * 6), 0.4 + 0.4 * np.cos(t * 5)], 1))
    return np.concatenate(pts).astype(np.float32), np.clip(np.concatenate(cols), 0, 1).astype(np.float32)


def pose(tx, ty, yaw_deg):
    c, s = np.cos(np.deg2rad(yaw_deg)), np.sin(np.deg2rad(yaw_deg))
    R = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
    return {"translation": [tx, ty, 0.0], "R": R.tolist()}


# ─────────────────────────────────────────────────────────────────────────────
# Figure 1 — the monocular depth flow on a synthetic floor frame.
# ─────────────────────────────────────────────────────────────────────────────
def figure_depth():
    from tools.accuracy_depth import render_floor_scene  # reuse the exact scene
    from PIL import Image

    rgb, gt_z, valid = render_floor_scene(W=384, H=288)
    buf = io.BytesIO(); Image.fromarray(rgb, "RGB").save(buf, format="JPEG", quality=92)
    bp = DepthBackprojector(near=0.5, far=25.0, stride=3)
    depth_norm, frame = bp._infer(buf.getvalue())
    if depth_norm is None:
        print("depth model unavailable — skipping depth figure"); return
    # colorized depth (model output)
    from scene_splat.depth import _colorize
    depth_col = _colorize(depth_norm)
    # back-projected cloud (identity pose)
    metric = bp.far - depth_norm * (bp.far - bp.near)
    intr = estimate_intrinsics(384, 288, fov_deg=70.0)
    xyz, col = bp._backproject(metric, frame, {"translation": [0, 0, 0], "R": np.eye(3).tolist()}, intr)

    fig = plt.figure(figsize=(15, 4.2), facecolor="white")
    ax = fig.add_subplot(1, 4, 1); ax.imshow(rgb); ax.set_title("input camera frame"); ax.axis("off")
    ax = fig.add_subplot(1, 4, 2); ax.imshow(depth_col); ax.set_title("Depth-Anything-V2 depth"); ax.axis("off")
    sub = np.random.default_rng(1).choice(xyz.shape[0], min(9000, xyz.shape[0]), replace=False)
    for k, (az, el) in enumerate([(-60, 18), (-25, 35)]):
        ax = fig.add_subplot(1, 4, 3 + k, projection="3d")
        ax.scatter(xyz[sub, 0], xyz[sub, 2], -xyz[sub, 1], c=col[sub] / 255.0, s=2, depthshade=False)
        ax.set_title(f"back-projected point cloud\n(view {k+1})"); ax.set_box_aspect((1, 1, 0.6))
        ax.view_init(elev=el, azim=az); ax.set_xticklabels([]); ax.set_yticklabels([]); ax.set_zticklabels([])
        ax.set_xlabel("x"); ax.set_ylabel("z (depth)"); ax.set_zlabel("up")
    fig.suptitle("Monocular depth flow:  camera frame → learned depth → 3D point cloud", fontsize=13)
    fig.tight_layout()
    p = os.path.join(OUT, "01_depth_flow.png"); fig.savefig(p, dpi=110); plt.close(fig)
    print("wrote", p)


# ─────────────────────────────────────────────────────────────────────────────
# Reconstruct the splat once; reuse for the render + overlay figures.
# ─────────────────────────────────────────────────────────────────────────────
def reconstruct_splat(W=160, H=160, steps=700):
    import torch

    device = torch.device("cuda")
    xyz, rgb = gt_scene()
    gt_engine = splat_mod.LiveSplatEngine(); gt_engine.seed_from_points(xyz, rgb, scale=0.06)
    K = gt_engine._intrinsics(W, H)

    def render(engine, p):
        c2w = camera_to_world(p)
        vm = torch.from_numpy(np.linalg.inv(c2w).astype(np.float32)).to(device)
        kf = splat_mod.Keyframe(image=None, viewmat=vm, K=K, width=W, height=H)
        with torch.no_grad():
            img, _ = engine._render(engine._params, kf)
        return img.clamp(0, 1).cpu().numpy()

    def to_jpeg(p):
        from PIL import Image
        arr = (render(gt_engine, p) * 255).astype(np.uint8)
        b = io.BytesIO(); Image.fromarray(arr, "RGB").save(b, format="JPEG", quality=95); return b.getvalue()

    train = [pose(-0.6, 0, -8), pose(0.0, 0, 0), pose(0.6, 0, 8), pose(0.0, -0.4, 0)]
    engine = splat_mod.LiveSplatEngine()
    for i, p in enumerate(train):
        engine.ingest(f"in{i}", to_jpeg(p), p)
    for _ in range(steps):
        engine._optimize_step()
    means = engine._params["means"].detach().cpu().numpy()
    gcol = 1.0 / (1.0 + np.exp(-engine._params["colors_raw"].detach().cpu().numpy()))
    opac = 1.0 / (1.0 + np.exp(-engine._params["opacities_raw"].detach().cpu().numpy()))
    return dict(gt_engine=gt_engine, engine=engine, render=render, xyz=xyz, rgb=rgb,
                means=means, gcol=np.clip(gcol, 0, 1), opac=opac, W=W, H=H)


# ─────────────────────────────────────────────────────────────────────────────
# Figure 2 — splat render vs ground truth, from several angles.
# ─────────────────────────────────────────────────────────────────────────────
def figure_splat_renders(rc):
    views = [("−16° left", pose(-0.5, 0.0, -16)),
             ("frontal", pose(0.0, 0.0, 0)),
             ("+16° right", pose(0.5, 0.0, 16)),
             ("tilt up", pose(0.0, -0.5, 6))]
    n = len(views)
    fig, axes = plt.subplots(3, n, figsize=(3.1 * n, 9), facecolor="white")
    for j, (name, p) in enumerate(views):
        gt = rc["render"](rc["gt_engine"], p)
        sp = rc["render"](rc["engine"], p)
        ov = np.clip(0.5 * gt + 0.5 * sp, 0, 1)
        for i, (img, lab) in enumerate([(gt, "ground-truth mesh render"), (sp, "reconstructed splat render"), (ov, "overlay (50/50)")]):
            ax = axes[i, j]; ax.imshow(img); ax.axis("off")
            if i == 0: ax.set_title(name, fontsize=12)
            if j == 0: ax.set_ylabel(lab, fontsize=11); ax.axis("on"); ax.set_xticks([]); ax.set_yticks([])
    fig.suptitle("Gaussian splat vs ground-truth mesh — rendered from several angles", fontsize=14)
    fig.tight_layout()
    p = os.path.join(OUT, "02_splat_vs_gt.png"); fig.savefig(p, dpi=105); plt.close(fig)
    print("wrote", p)


# ─────────────────────────────────────────────────────────────────────────────
# Figure 3 — 3D overlay: optimised splat gaussians sitting on the original mesh, several azimuths.
# ─────────────────────────────────────────────────────────────────────────────
def figure_overlay_3d(rc):
    xyz, means, gcol, opac = rc["xyz"], rc["means"], rc["gcol"], rc["opac"]
    # Scene bounds (the room corner) — drop drifted/low-opacity floaters so the overlap reads clean.
    lo = np.array([-2.4, -1.4, 1.8]); hi = np.array([2.4, 1.4, 6.4])
    inb = np.all((means >= lo) & (means <= hi), axis=1)
    keep = inb & (opac > 0.08)
    m, c = means[keep], gcol[keep]
    rng = np.random.default_rng(2)
    msub = rng.choice(xyz.shape[0], min(7000, xyz.shape[0]), replace=False)
    azims = [-78, -45, -12, 25]
    fig = plt.figure(figsize=(5.0 * len(azims), 5.4), facecolor="white")
    for k, az in enumerate(azims):
        ax = fig.add_subplot(1, len(azims), k + 1, projection="3d")
        # original mesh = grey surface points (background)
        ax.scatter(xyz[msub, 0], xyz[msub, 2], -xyz[msub, 1], c="0.6", s=3, alpha=0.30, depthshade=False)
        # optimised splat gaussians = colored, on top
        ax.scatter(m[:, 0], m[:, 2], -m[:, 1], c=c, s=22, depthshade=True, edgecolors="k", linewidths=0.15)
        ax.set_title(f"azimuth {az}°", fontsize=11)
        ax.set_box_aspect((1, 1, 0.7)); ax.view_init(elev=15, azim=az)
        ax.set_xlim(-2.2, 2.2); ax.set_ylim(1.9, 6.2); ax.set_zlim(-1.2, 1.2)
        ax.set_xticklabels([]); ax.set_yticklabels([]); ax.set_zticklabels([])
        ax.set_xlabel("x"); ax.set_ylabel("z (depth)"); ax.set_zlabel("up")
    fig.suptitle(
        f"Optimised Gaussian splat ({m.shape[0]} colored gaussians) overlapping the original mesh "
        "(grey) — several angles", fontsize=14)
    fig.tight_layout()
    p = os.path.join(OUT, "03_splat_overlay_mesh.png"); fig.savefig(p, dpi=110); plt.close(fig)
    print("wrote", p)


def main():
    figure_depth()
    if splat_mod.available():
        rc = reconstruct_splat()
        figure_splat_renders(rc)
        figure_overlay_3d(rc)
    else:
        print("gsplat/CUDA unavailable — skipping splat figures:", splat_mod.unavailable_reason())
    print("done →", OUT)


if __name__ == "__main__":
    main()
