"""Monocular depth estimation + back-projection to a fused point cloud.

Default model is **Depth Anything V2** via the ``transformers`` depth-estimation pipeline
(affine-invariant relative depth, CPU or GPU). Lazy-loaded so the runtime boots without it;
``available()`` mirrors the splat stage so the service degrades cleanly.

Per input frame this produces:
  * a colorized depth JPEG (the per-input ``depth`` display channel), and
  * back-projected world points (intrinsics + VO pose) accumulated into the shared fused cloud.

ENVIRONMENT-AGNOSTIC by design (the drone-control invariant): input is a JPEG frame + a camera pose,
nothing else. The same model runs for every stream — there is no privileged ground-truth path. Two
learnings are baked in: temporal-EMA depth (monocular depth jitters frame-to-frame, which scatters
the cloud) and far-plane rejection (monocular depth has no true far signal, so a pixel at the far
plane is sky / "no return", not a surface — dropping it avoids spraying a false dome of points).
"""

from __future__ import annotations

import io
import threading
from typing import Any

import numpy as np

from .cloud import PointCloud
from .intrinsics import CameraIntrinsics
from .pose import pose_center, pose_rotation

DEFAULT_MODEL = "depth-anything/Depth-Anything-V2-Small-hf"

_LOCK = threading.Lock()
_PIPELINE: Any | None = None


def available() -> bool:
    return unavailable_reason() is None


def unavailable_reason() -> str | None:
    try:
        import transformers  # noqa: F401
    except Exception as exc:  # pragma: no cover - environment dependent
        return f"transformers not installed ({exc})"
    return None


def _load_pipeline(model_name: str) -> Any:
    global _PIPELINE
    with _LOCK:
        if _PIPELINE is not None:
            return _PIPELINE
        from transformers import pipeline

        device = -1
        try:
            import torch

            if torch.cuda.is_available():
                device = 0
        except Exception:
            device = -1
        _PIPELINE = pipeline(task="depth-estimation", model=model_name, device=device)
        return _PIPELINE


# Turbo-ish 5-stop colormap (blue -> cyan -> green -> yellow -> red).
_CMAP = np.array(
    [[48, 18, 130], [33, 144, 200], [60, 200, 120], [240, 220, 60], [230, 60, 40]],
    dtype=np.float64,
)


def _colorize(depth_norm: np.ndarray) -> np.ndarray:
    x = np.clip(depth_norm, 0.0, 1.0) * (len(_CMAP) - 1)
    lo = np.floor(x).astype(int)
    hi = np.clip(lo + 1, 0, len(_CMAP) - 1)
    frac = (x - lo)[..., None]
    rgb = _CMAP[lo] * (1 - frac) + _CMAP[hi] * frac
    return rgb.astype(np.uint8)


class DepthBackprojector:
    """Shared across all inputs: one fused cloud, per-input depth EMA + colorized depth JPEG."""

    def __init__(
        self,
        *,
        model_name: str = DEFAULT_MODEL,
        near: float = 0.5,
        far: float = 12.0,
        stride: int = 4,
        cloud: PointCloud | None = None,
    ) -> None:
        self.model_name = model_name
        self.near = near
        self.far = far
        self.stride = stride
        self._lock = threading.RLock()
        self._depth_jpeg: dict[str, bytes] = {}
        self._depth_map: dict[str, np.ndarray] = {}
        self.cloud = cloud if cloud is not None else PointCloud()

    def available(self) -> bool:
        return available()

    def process(
        self,
        input_id: str,
        jpeg: bytes,
        pose: dict[str, Any] | None,
        intrinsics: CameraIntrinsics,
    ) -> bytes | None:
        """Run depth for one frame: returns the colorized depth JPEG and grows the fused cloud."""
        depth_norm, frame_rgb = self._infer(jpeg)
        if depth_norm is None or frame_rgb is None:
            return None
        metric = self.far - depth_norm * (self.far - self.near)  # near where depth_norm high
        with self._lock:
            prev = self._depth_map.get(input_id)
            if prev is not None and prev.shape == metric.shape:
                metric = (0.6 * prev + 0.4 * metric).astype(np.float64)
            colorized_src = (self.far - metric) / (self.far - self.near)
            depth_jpeg = _encode_jpeg(_colorize(colorized_src))
            self._depth_jpeg[input_id] = depth_jpeg
            self._depth_map[input_id] = metric
        if pose is not None:
            xyz, rgb = self._backproject(metric, frame_rgb, pose, intrinsics)
            if xyz.shape[0]:
                self.cloud.add(xyz, rgb)
        return depth_jpeg

    def _infer(self, jpeg: bytes) -> tuple[np.ndarray | None, np.ndarray | None]:
        if not jpeg or not available():
            return None, None
        try:
            from PIL import Image

            image = Image.open(io.BytesIO(jpeg)).convert("RGB")
        except Exception:
            return None, None
        try:
            pipe = _load_pipeline(self.model_name)
            result = pipe(image)
            predicted = result.get("predicted_depth")
            if predicted is None:
                depth = np.asarray(result["depth"], dtype=np.float64)
            else:
                depth = predicted.squeeze().detach().cpu().numpy().astype(np.float64)
        except Exception:
            return None, None
        frame = np.asarray(image, dtype=np.uint8)
        depth = _resize(depth, frame.shape[1], frame.shape[0])
        dmin, dmax = float(depth.min()), float(depth.max())
        if dmax - dmin < 1e-6:
            return None, None
        depth_norm = (depth - dmin) / (dmax - dmin)  # 1 = nearest (DA: high = near)
        return depth_norm, frame

    def _backproject(
        self,
        metric: np.ndarray,
        frame_rgb: np.ndarray,
        pose: dict[str, Any],
        intrinsics: CameraIntrinsics,
    ) -> tuple[np.ndarray, np.ndarray]:
        center = pose_center(pose)
        rotation = pose_rotation(pose)
        if center is None or rotation is None:
            return np.zeros((0, 3)), np.zeros((0, 3))
        h, w = metric.shape
        # Intrinsics are calibrated at the input's native size; rescale to the model's depth grid.
        sx = w / max(1, intrinsics.width)
        sy = h / max(1, intrinsics.height)
        fx = intrinsics.fx * sx
        fy = intrinsics.fy * sy
        cx = intrinsics.cx * sx
        cy = intrinsics.cy * sy
        ys = np.arange(0, h, self.stride)
        xs = np.arange(0, w, self.stride)
        gx, gy = np.meshgrid(xs, ys)
        gx = gx.reshape(-1)
        gy = gy.reshape(-1)
        d = metric[gy, gx]
        # Far-plane rejection: a pixel at (or near) the far plane is sky / no-return, not a surface.
        valid = (d < self.far * 0.96) & (d > self.near * 1.02)
        gx, gy, d = gx[valid], gy[valid], d[valid]
        if gx.size == 0:
            return np.zeros((0, 3)), np.zeros((0, 3))
        # Planar pinhole unprojection: monocular depth is z-depth (distance to the image plane), not
        # range along the ray, so a fronto-parallel surface reconstructs flat. (Normalizing the ray
        # and scaling by depth — the "range" convention — bows flat surfaces into a sphere, ~20% radial
        # error at a wide-FOV corner; see tools/accuracy_cloud.py.)
        cam = np.stack([(gx - cx) / fx * d, (gy - cy) / fy * d, d], axis=1)
        world = (rotation @ cam.T).T + center
        colors = frame_rgb[gy, gx, :]
        return world, colors

    def latest_depth_jpeg(self, input_id: str) -> bytes | None:
        with self._lock:
            return self._depth_jpeg.get(input_id)


def _resize(arr: np.ndarray, w: int, h: int) -> np.ndarray:
    if arr.shape == (h, w):
        return arr
    try:
        from PIL import Image

        img = Image.fromarray(arr.astype(np.float32), mode="F").resize((w, h))
        return np.asarray(img, dtype=np.float64)
    except Exception:
        ys = (np.linspace(0, arr.shape[0] - 1, h)).astype(int)
        xs = (np.linspace(0, arr.shape[1] - 1, w)).astype(int)
        return arr[ys][:, xs]


def _encode_jpeg(rgb: np.ndarray) -> bytes:
    from PIL import Image

    buffer = io.BytesIO()
    Image.fromarray(rgb, mode="RGB").save(buffer, format="JPEG", quality=82)
    return buffer.getvalue()
