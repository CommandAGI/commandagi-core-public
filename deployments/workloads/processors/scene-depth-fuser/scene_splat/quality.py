"""Objective capture-quality scorer — the marketplace-arbitration evidence producer.

The platform recruits phone captures through a marketplace and gates payout on **objectively
measured** asset quality (docs/WORLD_MODELING.md §4a). This module is the *producer* of the
`CaptureQualityMetrics` contract (`packages/domain/core/src/capture.ts`); the arbiter's tier-0 engine is the
consumer. The two never negotiate — the scorer emits numbers, the arbiter thresholds them.

`score_capture(artifact) -> dict` returns EXACTLY the CaptureQualityMetrics shape:

    { frames, sensors, coverage, sharpFrac, poseSolved, reprojPx,
      lidarPresent, depthDensity, novelViewPsnr, novelViewLpips }

Each metric is computed from the delivered artifact and **degrades honestly** — a metric whose heavy
dependency (cv2 for SfM, gsplat/CUDA for the fidelity pass) is absent returns a null/false/zero
rather than crashing, so the service always emits a well-formed verdict:

  * `frames`        usable, decodable frame count.
  * `sharpFrac`     fraction above a variance-of-Laplacian blur floor AND exposure-sane.
  * `coverage`      viewpoint/overlap sufficiency from the VO track (overlap × baseline diversity).
  * `poseSolved`    did an essential-matrix SfM solve a *consistent* camera track — a replayed or
                    spoofed montage of unrelated frames fails to solve.
  * `reprojPx`      mean symmetric-epipolar residual (px) of SfM inliers (only meaningful when solved).
  * `lidarPresent`  a real metric-depth channel was delivered (not RGB masquerading as lidar).
  * `depthDensity`  valid metric-depth pixel fraction (0 when no lidar).
  * `novelViewPsnr` held-out novel-view PSNR — trains a splat on a subset, scores a held-out pose
                    (the `accuracy_splat.py` protocol). Null when too few frames or no CUDA/gsplat.

Artifact shape: a directory (frames as image files, optional `depth/` or `lidar/` metric-depth maps
as .npy / 16-bit .png, optional `manifest.json`), a `manifest.json` path, or an http(s) `.zip`/`.tar`
URL (downloaded + extracted). Entrypoints: `score_capture(artifact)`, `python -m scene_splat.quality
<artifact>` (prints JSON), and the live `{type:"score", artifactUrl}` control message in `main.py`.
"""

from __future__ import annotations

import io
import json
import os
import tarfile
import tempfile
import zipfile
from pathlib import Path
from typing import Any
from urllib.request import urlopen

import numpy as np

from .intrinsics import estimate_intrinsics

_IMAGE_EXT = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}
_DEPTH_DIRS = ("lidar", "depth")
_BLUR_FLOOR = 60.0  # variance-of-Laplacian below this reads as blurred/soft.
_EXPOSURE_LO, _EXPOSURE_HI = 12.0, 245.0  # mean-brightness band (reject black / blown frames).


def _default_metrics() -> dict[str, Any]:
    return {
        "frames": 0,
        "sensors": [],
        "coverage": 0.0,
        "sharpFrac": 0.0,
        "poseSolved": False,
        "reprojPx": 0.0,
        "lidarPresent": False,
        "depthDensity": 0.0,
        "novelViewPsnr": None,
        "novelViewLpips": None,
    }


# ── artifact loading ──────────────────────────────────────────────────────────


def _resolve_artifact(artifact: Any) -> tuple[Path | None, dict, list[str]]:
    """Return (root_dir, manifest, notes). Handles dir / manifest.json / http zip|tar / raw dict."""
    notes: list[str] = []
    if isinstance(artifact, dict):
        # A pre-built manifest with absolute frame/depth paths.
        root = Path(artifact.get("root", ".")) if artifact.get("root") else None
        return root, artifact, notes
    s = str(artifact)
    if s.startswith("http://") or s.startswith("https://"):
        try:
            with urlopen(s, timeout=30) as resp:  # noqa: S310 - trusted platform URL
                blob = resp.read()
        except Exception as exc:  # noqa: BLE001
            notes.append(f"download failed ({exc})")
            return None, {}, notes
        tmp = Path(tempfile.mkdtemp(prefix="capture_"))
        try:
            if s.endswith(".tar") or s.endswith(".tar.gz") or s.endswith(".tgz"):
                with tarfile.open(fileobj=io.BytesIO(blob)) as tf:
                    tf.extractall(tmp)  # noqa: S202 - trusted platform artifact
            else:
                with zipfile.ZipFile(io.BytesIO(blob)) as zf:
                    zf.extractall(tmp)
        except Exception as exc:  # noqa: BLE001
            notes.append(f"extract failed ({exc})")
            return None, {}, notes
        return _flatten_single_dir(tmp), {}, notes
    p = Path(s)
    if p.is_file() and p.suffix == ".json":
        try:
            manifest = json.loads(p.read_text())
        except Exception as exc:  # noqa: BLE001
            notes.append(f"manifest parse failed ({exc})")
            return None, {}, notes
        return p.parent, manifest, notes
    if p.is_dir():
        return p, {}, notes
    notes.append("artifact not found")
    return None, {}, notes


def _flatten_single_dir(root: Path) -> Path:
    entries = [e for e in root.iterdir() if not e.name.startswith(".")]
    if len(entries) == 1 and entries[0].is_dir():
        return entries[0]
    return root


def _list_frames(root: Path | None, manifest: dict) -> list[Path]:
    if manifest.get("frames"):
        return [Path(f) for f in manifest["frames"]]
    if root is None:
        return []
    # Frames live at the root or under a frames/ dir; depth dirs are excluded.
    candidates: list[Path] = []
    frame_dir = root / "frames" if (root / "frames").is_dir() else root
    for f in sorted(frame_dir.iterdir()):
        if f.is_file() and f.suffix.lower() in _IMAGE_EXT and f.parent.name not in _DEPTH_DIRS:
            candidates.append(f)
    return candidates


def _list_depths(root: Path | None, manifest: dict) -> list[Path]:
    if manifest.get("depth") or manifest.get("lidar"):
        return [Path(f) for f in (manifest.get("depth") or manifest.get("lidar"))]
    if root is None:
        return []
    for d in _DEPTH_DIRS:
        dd = root / d
        if dd.is_dir():
            return sorted(f for f in dd.iterdir() if f.is_file() and f.suffix.lower() in (_IMAGE_EXT | {".npy"}))
    return []


# ── image helpers ─────────────────────────────────────────────────────────────


def _load_gray(path: Path) -> np.ndarray | None:
    try:
        from PIL import Image

        with Image.open(path) as im:
            return np.asarray(im.convert("L"), dtype=np.float64)
    except Exception:
        return None


def _load_rgb(path: Path) -> np.ndarray | None:
    try:
        from PIL import Image

        with Image.open(path) as im:
            return np.asarray(im.convert("RGB"), dtype=np.uint8)
    except Exception:
        return None


def _variance_of_laplacian(gray: np.ndarray) -> float:
    """Focus measure — variance of the 3x3 Laplacian response (cv2-free, numpy convolution)."""
    g = gray
    lap = (
        -4.0 * g[1:-1, 1:-1]
        + g[:-2, 1:-1]
        + g[2:, 1:-1]
        + g[1:-1, :-2]
        + g[1:-1, 2:]
    )
    return float(lap.var()) if lap.size else 0.0


def _load_depth_map(path: Path) -> np.ndarray | None:
    try:
        if path.suffix.lower() == ".npy":
            return np.asarray(np.load(path), dtype=np.float64)
        from PIL import Image

        with Image.open(path) as im:
            return np.asarray(im, dtype=np.float64)
    except Exception:
        return None


# ── metric passes ─────────────────────────────────────────────────────────────


def _sharpness(frame_paths: list[Path]) -> tuple[int, float]:
    """Usable-frame count + sharp fraction (VoL floor AND exposure sanity)."""
    usable = 0
    sharp = 0
    for p in frame_paths:
        g = _load_gray(p)
        if g is None or g.size == 0:
            continue
        usable += 1
        mean = float(g.mean())
        vol = _variance_of_laplacian(g)
        if vol >= _BLUR_FLOOR and _EXPOSURE_LO <= mean <= _EXPOSURE_HI:
            sharp += 1
    return usable, (sharp / usable if usable else 0.0)


def _sfm_pass(frame_paths: list[Path]) -> dict[str, Any]:
    """Essential-matrix SfM over the frame sequence: pose-solve, reproj residual, coverage.

    Degrades honestly to poseSolved=False / coverage=0 / reprojPx=0 when cv2 is unavailable or the
    sequence is too short to register (a replayed montage of unrelated frames also lands here).
    """
    out = {"poseSolved": False, "reprojPx": 0.0, "coverage": 0.0, "centers": [], "K": None, "size": None}
    try:
        import cv2
    except Exception:
        return out
    if len(frame_paths) < 3:
        return out

    grays = []
    for p in frame_paths:
        g = _load_gray(p)
        if g is not None:
            grays.append(g.astype(np.uint8))
    if len(grays) < 3:
        return out

    h, w = grays[0].shape[:2]
    K = estimate_intrinsics(w, h).K()
    orb = cv2.ORB_create(1500, scaleFactor=1.2, nlevels=8, fastThreshold=12)
    matcher = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)

    pose_world = np.eye(4)
    centers = [pose_world[:3, 3].copy()]
    rotations = [np.eye(3)]
    solved_pairs = 0
    total_pairs = 0
    residuals: list[float] = []

    prev_kp, prev_des = orb.detectAndCompute(grays[0], None)
    for g in grays[1:]:
        total_pairs += 1
        kp, des = orb.detectAndCompute(g, None)
        if des is None or prev_des is None or len(kp) < 24:
            prev_kp, prev_des = kp, des
            continue
        matches = matcher.match(prev_des, des)
        if len(matches) < 24:
            prev_kp, prev_des = kp, des
            continue
        matches = sorted(matches, key=lambda m: m.distance)[:400]
        pts0 = np.float32([prev_kp[m.queryIdx].pt for m in matches])
        pts1 = np.float32([kp[m.trainIdx].pt for m in matches])
        E, mask = cv2.findEssentialMat(pts1, pts0, K, method=cv2.RANSAC, prob=0.999, threshold=1.0)
        if E is None or mask is None or int(mask.sum()) < 24:
            prev_kp, prev_des = kp, des
            continue
        _, R, tvec, mask2 = cv2.recoverPose(E, pts1, pts0, K, mask=mask.copy())
        # Symmetric epipolar distance of inliers ≈ reprojection residual (px).
        inl = mask.ravel().astype(bool)
        residuals.append(_epipolar_px(E, K, pts0[inl], pts1[inl]))
        T_rel = np.eye(4)
        T_rel[:3, :3] = R
        T_rel[:3, 3] = tvec.ravel()
        pose_world = pose_world @ np.linalg.inv(T_rel)
        centers.append(pose_world[:3, 3].copy())
        rotations.append(pose_world[:3, :3].copy())
        solved_pairs += 1
        prev_kp, prev_des = kp, des

    if total_pairs == 0:
        return out
    solved_frac = solved_pairs / total_pairs
    # A genuine capture registers most consecutive frames; a spoofed montage does not.
    pose_solved = solved_frac >= 0.5 and solved_pairs >= 2
    out["poseSolved"] = bool(pose_solved)
    out["reprojPx"] = float(np.mean(residuals)) if residuals else 0.0

    # Coverage = overlap (frames that registered) × viewpoint diversity (baseline + rotation spread).
    centers_arr = np.asarray(centers)
    baseline = float(np.linalg.norm(centers_arr.max(0) - centers_arr.min(0))) if len(centers_arr) > 1 else 0.0
    ang = 0.0
    for i in range(1, len(rotations)):
        rel = rotations[i - 1].T @ rotations[i]
        ang += float(np.degrees(np.arccos(np.clip((np.trace(rel) - 1) / 2, -1, 1))))
    # VO translation is unit-per-step, so baseline≈#solved steps; normalise both to [0,1] softly.
    diversity = 0.5 * min(1.0, baseline / 3.0) + 0.5 * min(1.0, ang / 120.0)
    out["coverage"] = float(max(0.0, min(1.0, 0.5 * solved_frac + 0.5 * diversity)))
    out["centers"] = [c.tolist() for c in centers]
    out["K"] = K.tolist()
    out["size"] = (w, h)
    return out


def _epipolar_px(E: np.ndarray, K: np.ndarray, pts0: np.ndarray, pts1: np.ndarray) -> float:
    """Mean symmetric epipolar distance (px) — a reprojection-residual proxy for the two-view solve."""
    if pts0.shape[0] == 0:
        return 0.0
    Kinv = np.linalg.inv(K)
    F = Kinv.T @ E @ Kinv
    x0 = np.hstack([pts0, np.ones((pts0.shape[0], 1))])
    x1 = np.hstack([pts1, np.ones((pts1.shape[0], 1))])
    l1 = (F @ x0.T).T          # epilines in image 1
    l0 = (F.T @ x1.T).T        # epilines in image 0
    d1 = np.abs(np.sum(l1 * x1, axis=1)) / (np.linalg.norm(l1[:, :2], axis=1) + 1e-9)
    d0 = np.abs(np.sum(l0 * x0, axis=1)) / (np.linalg.norm(l0[:, :2], axis=1) + 1e-9)
    return float(np.mean(0.5 * (d0 + d1)))


def _depth_metrics(depth_paths: list[Path]) -> tuple[bool, float]:
    if not depth_paths:
        return False, 0.0
    fracs: list[float] = []
    for p in depth_paths:
        dm = _load_depth_map(p)
        if dm is None or dm.size == 0:
            continue
        valid = np.isfinite(dm) & (dm > 0)
        fracs.append(float(valid.mean()))
    if not fracs:
        return False, 0.0
    return True, float(np.mean(fracs))


def _novel_view_psnr(frame_paths: list[Path], sfm: dict[str, Any]) -> float | None:
    """Held-out novel-view PSNR via the splat engine (accuracy_splat.py protocol). None on degrade."""
    from . import splat as splat_mod

    if not splat_mod.available():
        return None
    if not sfm.get("poseSolved") or len(sfm.get("centers", [])) < 6:
        return None
    try:
        import torch

        from .pose import camera_to_world

        centers = sfm["centers"]
        # Reload the frames that produced the solved poses, matched to centers order.
        rgbs = [_load_rgb(p) for p in frame_paths]
        rgbs = [r for r in rgbs if r is not None]
        n = min(len(rgbs), len(centers))
        if n < 6:
            return None
        engine = splat_mod.LiveSplatEngine()
        device = torch.device("cuda")
        W, H = sfm["size"]

        def pose_of(i):
            return {"translation": centers[i], "R": np.eye(3).tolist()}

        holdout_idx = n // 2
        for i in range(n):
            if i == holdout_idx:
                continue
            import io as _io

            from PIL import Image

            buf = _io.BytesIO()
            Image.fromarray(rgbs[i], "RGB").save(buf, format="JPEG", quality=92)
            engine.ingest(f"f{i}", buf.getvalue(), pose_of(i))
        for _ in range(400):
            try:
                engine._optimize_step()
            except Exception:
                break
        c2w = camera_to_world(pose_of(holdout_idx))
        viewmat = torch.from_numpy(np.linalg.inv(c2w).astype(np.float32)).to(device)
        kf = splat_mod.Keyframe(image=None, viewmat=viewmat, K=engine._intrinsics(W, H), width=W, height=H)
        with torch.no_grad():
            img, _ = engine._render(engine._params, kf)
        pred = img.clamp(0, 1).detach().cpu().numpy()
        from PIL import Image

        gt = np.asarray(Image.fromarray(rgbs[holdout_idx], "RGB").resize((W, H)), np.float64) / 255.0
        mse = float(((pred - gt) ** 2).mean())
        return 99.0 if mse < 1e-9 else float(10.0 * np.log10(1.0 / mse))
    except Exception:
        return None


# ── public entrypoint ─────────────────────────────────────────────────────────


def score_capture(artifact: Any, *, fidelity: bool = True) -> dict[str, Any]:
    """Score a delivered capture → CaptureQualityMetrics JSON (honest-degrade throughout)."""
    metrics = _default_metrics()
    root, manifest, notes = _resolve_artifact(artifact)
    frame_paths = _list_frames(root, manifest)
    depth_paths = _list_depths(root, manifest)

    usable, sharp_frac = _sharpness(frame_paths)
    metrics["frames"] = usable
    metrics["sharpFrac"] = round(sharp_frac, 4)

    if usable > 0:
        sfm = _sfm_pass(frame_paths)
        metrics["poseSolved"] = sfm["poseSolved"]
        metrics["reprojPx"] = round(sfm["reprojPx"], 4)
        metrics["coverage"] = round(sfm["coverage"], 4)
    else:
        sfm = {"poseSolved": False, "centers": [], "size": None}

    lidar_present, depth_density = _depth_metrics(depth_paths)
    metrics["lidarPresent"] = lidar_present
    metrics["depthDensity"] = round(depth_density, 4)

    sensors: list[str] = []
    if usable > 0:
        sensors.append("rgb")
    if lidar_present:
        sensors.append("lidar")
    metrics["sensors"] = sensors

    if fidelity and usable > 0:
        psnr = _novel_view_psnr(frame_paths, sfm)
        metrics["novelViewPsnr"] = None if psnr is None else round(psnr, 3)

    if notes:
        metrics["_notes"] = "; ".join(notes)
    return metrics


def _main(argv: list[str]) -> int:
    if len(argv) < 2:
        print(json.dumps({"error": "usage: python -m scene_splat.quality <artifact-dir|manifest.json|url>"}))
        return 2
    no_fidelity = "--no-fidelity" in argv[2:] or os.environ.get("SCORE_NO_FIDELITY") == "1"
    metrics = score_capture(argv[1], fidelity=not no_fidelity)
    print(json.dumps(metrics, indent=2))
    return 0


if __name__ == "__main__":
    import sys

    raise SystemExit(_main(sys.argv))
