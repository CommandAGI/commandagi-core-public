"""Optional live Gaussian-splat world model.

A single persistent gaussian set is maintained on the GPU in one shared world frame, seeded from the
depth back-projection cloud (a metric init) and continuously refined against incoming keyframes
(gsplat rasterisation + photometric loss + light densify/prune) on a background thread. Multiple
input streams jointly refine one model — that is the fusion.

This is the *optional* upgrade over the raw point cloud (``COMMANDAGI_SPLAT=1``): it needs a CUDA
host with ``torch`` + ``gsplat``. When unavailable the engine reports ``available() == False`` and
the service simply ships the point cloud — the splat path is never on the critical path. Ported
from the drone-control ``LiveSplatEngine``; honest limits carry over (no loop closure / drift
correction — reconstruction quality follows the upstream VO poses and frame overlap).
"""

from __future__ import annotations

import io
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from .pose import camera_to_world, pose_center

try:  # torch + gsplat are optional; the engine is gated on their presence.
    import torch
    import gsplat

    _IMPORT_ERROR: str | None = None
except Exception as exc:  # pragma: no cover - environment dependent
    torch = None  # type: ignore[assignment]
    gsplat = None  # type: ignore[assignment]
    _IMPORT_ERROR = str(exc)


def available() -> bool:
    return (
        torch is not None
        and gsplat is not None
        and bool(getattr(torch, "cuda", None))
        and torch.cuda.is_available()
    )


def unavailable_reason() -> str | None:
    if torch is None or gsplat is None:
        return _IMPORT_ERROR or "torch/gsplat not installed"
    if not torch.cuda.is_available():
        return "CUDA device not available"
    return None


@dataclass(slots=True)
class SplatConfig:
    image_max_size: int = 160
    init_stride: int = 8
    max_gaussians: int = 200_000
    keyframe_translation_m: float = 0.15
    learning_rate: float = 0.01
    densify_interval: int = 200
    prune_opacity: float = 0.01
    max_keyframes: int = 240


@dataclass(slots=True)
class Keyframe:
    image: Any
    viewmat: Any
    K: Any
    width: int
    height: int


class LiveSplatEngine:
    def __init__(self, config: SplatConfig | None = None, *, device: str | None = None) -> None:
        if not available():
            raise RuntimeError(f"live splat engine unavailable: {unavailable_reason()}")
        self.config = config or SplatConfig()
        self.device = torch.device(device or "cuda")
        self._lock = threading.Lock()
        self._keyframes: list[Keyframe] = []
        self._last_kf_center: dict[str, np.ndarray] = {}
        self._params: dict[str, Any] | None = None
        self._optimizer: Any = None
        self._step = 0
        self._last_loss: float | None = None
        self._running = False
        self._thread: threading.Thread | None = None
        self._grad_accum: Any = None

    # -- lifecycle ---------------------------------------------------------
    def start(self) -> None:
        with self._lock:
            if self._running:
                return
            self._running = True
            self._thread = threading.Thread(target=self._optimize_loop, name="live-splat", daemon=True)
            self._thread.start()

    def stop(self) -> None:
        with self._lock:
            self._running = False
            thread = self._thread
        if thread is not None:
            thread.join(timeout=2.0)

    # -- seeding & ingestion ----------------------------------------------
    def seed_from_points(self, xyz: np.ndarray, rgb: np.ndarray | None = None, scale: float = 0.08) -> int:
        xyz = np.asarray(xyz, dtype=np.float32)
        if xyz.ndim != 2 or xyz.shape[1] != 3 or xyz.shape[0] == 0:
            return 0
        if rgb is None:
            rgb = np.full_like(xyz, 0.5)
        rgb = np.asarray(rgb, dtype=np.float32).reshape(-1, 3)
        if float(rgb.max()) > 1.5:
            rgb = rgb / 255.0
        count = xyz.shape[0]
        with self._lock:
            means = torch.from_numpy(xyz).to(self.device)
            colors = torch.from_numpy(np.clip(rgb, 1e-3, 1 - 1e-3)).to(self.device)
            self._params = self._make_params(
                means,
                torch.logit(colors),
                scales_log=float(np.log(max(1e-3, scale))),
                opacity=-1.0,
            )
            self._optimizer = torch.optim.Adam(list(self._params.values()), lr=self.config.learning_rate)
            self._grad_accum = None
        return count

    def ingest(self, input_id: str, jpeg: bytes, pose: dict | None) -> bool:
        if not jpeg:
            return False
        center = pose_center(pose)
        prev = self._last_kf_center.get(input_id)
        if prev is not None and float(np.linalg.norm(center - prev)) < self.config.keyframe_translation_m:
            return False
        image = self._decode_image(jpeg)
        if image is None:
            return False
        h, w = image.shape[0], image.shape[1]
        K = self._intrinsics(w, h)
        viewmat = torch.from_numpy(np.linalg.inv(camera_to_world(pose)).astype(np.float32)).to(self.device)
        kf = Keyframe(image=image, viewmat=viewmat, K=K, width=w, height=h)
        with self._lock:
            if self._params is None:
                self._seed_from_keyframe(kf)
            self._keyframes.append(kf)
            if len(self._keyframes) > self.config.max_keyframes:
                self._keyframes.pop(0)
            self._last_kf_center[input_id] = center
        return True

    # -- optimisation ------------------------------------------------------
    def _optimize_loop(self) -> None:
        while True:
            with self._lock:
                if not self._running:
                    return
                ready = self._params is not None and bool(self._keyframes)
            if not ready:
                time.sleep(0.02)
                continue
            try:
                self._optimize_step()
            except Exception:
                time.sleep(0.05)

    def _optimize_step(self) -> None:
        with self._lock:
            kf = self._keyframes[self._step % len(self._keyframes)]
            params = self._params
            optimizer = self._optimizer
        assert params is not None
        render, _alpha = self._render(params, kf)
        loss = torch.abs(render - kf.image).mean()
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        with torch.no_grad():
            grad = params["means"].grad
            if grad is not None:
                norm = grad.norm(dim=1)
                if self._grad_accum is not None and self._grad_accum.shape[0] != norm.shape[0]:
                    self._grad_accum = None
                self._grad_accum = norm if self._grad_accum is None else self._grad_accum + norm
        optimizer.step()
        self._last_loss = float(loss.detach().cpu())
        self._step += 1
        if self._step % self.config.densify_interval == 0:
            with self._lock:
                self._densify_and_prune()

    def _render(self, params: dict[str, Any], kf: Keyframe):
        colors, alphas, _meta = gsplat.rasterization(
            means=params["means"],
            quats=torch.nn.functional.normalize(params["quats"], dim=1),
            scales=torch.exp(params["scales_log"]),
            opacities=torch.sigmoid(params["opacities_raw"]),
            colors=torch.sigmoid(params["colors_raw"]),
            viewmats=kf.viewmat[None],
            Ks=kf.K[None],
            width=kf.width,
            height=kf.height,
        )
        return colors[0], alphas[0]

    # -- gaussian set ------------------------------------------------------
    def _make_params(self, means, colors_raw, *, scales_log: float, opacity: float) -> dict[str, Any]:
        count = means.shape[0]
        quats = torch.zeros((count, 4), device=self.device)
        quats[:, 0] = 1.0
        return {
            "means": torch.nn.Parameter(means),
            "quats": torch.nn.Parameter(quats),
            "scales_log": torch.nn.Parameter(torch.full((count, 3), scales_log, device=self.device)),
            "opacities_raw": torch.nn.Parameter(torch.full((count,), opacity, device=self.device)),
            "colors_raw": torch.nn.Parameter(colors_raw),
        }

    def _seed_from_keyframe(self, kf: Keyframe) -> None:
        stride = max(1, self.config.init_stride)
        ys, xs = torch.meshgrid(
            torch.arange(0, kf.height, stride, device=self.device),
            torch.arange(0, kf.width, stride, device=self.device),
            indexing="ij",
        )
        xs = xs.reshape(-1).float()
        ys = ys.reshape(-1).float()
        fx, fy = kf.K[0, 0], kf.K[1, 1]
        cx, cy = kf.K[0, 2], kf.K[1, 2]
        depth = 3.0 + torch.rand(xs.shape[0], device=self.device) * 0.5
        cam = torch.stack([(xs - cx) / fx * depth, (ys - cy) / fy * depth, depth], dim=1)
        cam_to_world = torch.linalg.inv(kf.viewmat)
        homog = torch.cat([cam, torch.ones((cam.shape[0], 1), device=self.device)], dim=1)
        world = (cam_to_world @ homog.T).T[:, :3].contiguous()
        colors = kf.image[ys.long(), xs.long(), :].contiguous()
        self._params = self._make_params(
            world, torch.logit(colors.clamp(1e-3, 1 - 1e-3)), scales_log=float(np.log(0.05)), opacity=-2.0
        )
        self._optimizer = torch.optim.Adam(list(self._params.values()), lr=self.config.learning_rate)
        self._grad_accum = None

    def _densify_and_prune(self) -> None:
        params = self._params
        if params is None:
            return
        with torch.no_grad():
            opacity = torch.sigmoid(params["opacities_raw"])
            keep = opacity > self.config.prune_opacity
            if keep.sum() < opacity.numel():
                self._apply_mask(keep)
                if self._grad_accum is not None:
                    self._grad_accum = self._grad_accum[keep]
            count = params["means"].shape[0]
            if self._grad_accum is None or count >= self.config.max_gaussians:
                self._grad_accum = None
                return
            budget = min(count, self.config.max_gaussians - count)
            if budget <= 0:
                self._grad_accum = None
                return
            k = max(1, min(budget, count // 10 or 1))
            _v, idx = torch.topk(self._grad_accum, k)
            self._clone(idx)
            self._grad_accum = None

    def _apply_mask(self, mask: Any) -> None:
        params = self._params
        assert params is not None
        new = {name: torch.nn.Parameter(t.detach()[mask].contiguous()) for name, t in params.items()}
        self._params = new
        self._optimizer = torch.optim.Adam(list(new.values()), lr=self.config.learning_rate)

    def _clone(self, idx: Any) -> None:
        params = self._params
        assert params is not None
        jitter = torch.randn((idx.shape[0], 3), device=self.device) * 0.02
        out: dict[str, Any] = {}
        for name, t in params.items():
            base = t.detach()[idx]
            if name == "means":
                base = base + jitter
            elif name == "scales_log":
                base = base - float(np.log(1.6))
            out[name] = torch.nn.Parameter(torch.cat([t.detach(), base], dim=0).contiguous())
        self._params = out
        self._optimizer = torch.optim.Adam(list(out.values()), lr=self.config.learning_rate)

    # -- output ------------------------------------------------------------
    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            gaussians = 0 if self._params is None else int(self._params["means"].shape[0])
            return {
                "available": True,
                "running": self._running,
                "gaussians": gaussians,
                "keyframes": len(self._keyframes),
                "steps": self._step,
                "lastLoss": self._last_loss,
            }

    def export_ply(self, path: Path) -> Path:
        with self._lock:
            if self._params is None:
                raise RuntimeError("no gaussians yet")
            params = {name: t.detach().cpu().numpy() for name, t in self._params.items()}
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        _write_gaussian_ply(path, params)
        return path

    def export_ply_bytes(self) -> bytes | None:
        with self._lock:
            if self._params is None:
                return None
            params = {name: t.detach().cpu().numpy() for name, t in self._params.items()}
        buf = io.BytesIO()
        _write_gaussian_ply(buf, params)
        return buf.getvalue()

    def _decode_image(self, jpeg: bytes):
        try:
            from PIL import Image

            with Image.open(io.BytesIO(jpeg)) as image:
                image = image.convert("RGB")
                w, h = image.size
                scale = self.config.image_max_size / max(w, h)
                if scale < 1.0:
                    image = image.resize((max(1, int(w * scale)), max(1, int(h * scale))))
                arr = np.asarray(image, dtype=np.float32) / 255.0
        except Exception:
            return None
        return torch.from_numpy(arr).to(self.device)

    def _intrinsics(self, width: int, height: int):
        focal = 0.82 * max(width, height)
        return torch.tensor(
            [[focal, 0.0, width / 2.0], [0.0, focal, height / 2.0], [0.0, 0.0, 1.0]],
            dtype=torch.float32,
            device=self.device,
        )


def _write_gaussian_ply(out, params: dict[str, np.ndarray]) -> None:
    """Standard INRIA/3DGS .ply consumed by gsplat.js viewers. `out` is a path or a binary file."""
    means = params["means"].astype(np.float32)
    count = means.shape[0]
    sh_c0 = 0.28209479177387814
    colors = 1.0 / (1.0 + np.exp(-params["colors_raw"].astype(np.float32)))
    f_dc = (colors - 0.5) / sh_c0
    opacity = params["opacities_raw"].astype(np.float32).reshape(-1, 1)
    scales = params["scales_log"].astype(np.float32)
    quats = params["quats"].astype(np.float32)
    quats = quats / (np.linalg.norm(quats, axis=1, keepdims=True) + 1e-9)
    header = (
        "ply\nformat binary_little_endian 1.0\n"
        f"element vertex {count}\n"
        "property float x\nproperty float y\nproperty float z\n"
        "property float nx\nproperty float ny\nproperty float nz\n"
        "property float f_dc_0\nproperty float f_dc_1\nproperty float f_dc_2\n"
        "property float opacity\n"
        "property float scale_0\nproperty float scale_1\nproperty float scale_2\n"
        "property float rot_0\nproperty float rot_1\nproperty float rot_2\nproperty float rot_3\n"
        "end_header\n"
    )
    normals = np.zeros((count, 3), dtype=np.float32)
    body = np.concatenate([means, normals, f_dc, opacity, scales, quats], axis=1).astype(np.float32)
    if hasattr(out, "write"):
        out.write(header.encode("ascii"))
        out.write(body.tobytes())
    else:
        with Path(out).open("wb") as fh:
            fh.write(header.encode("ascii"))
            fh.write(body.tobytes())
