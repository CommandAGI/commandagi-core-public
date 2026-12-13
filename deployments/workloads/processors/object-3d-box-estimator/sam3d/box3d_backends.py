"""Pluggable 7-DoF box3d estimators — the agent core picks per purpose.

Different consumers want different estimators: the geometric cuboid fitter is fast, deterministic,
and dependency-light (the default); a learned residual refiner sharpens it when a checkpoint is
provided; and a learned detector (mmdetection3d-class, Apache-2.0 code) can produce amodal
category boxes if a commercially-audited checkpoint is ever trained. All COMMERCIAL-FRIENDLY by
construction — non-commercial options (Cube R-CNN/Omni3D CC-BY-NC, CenterPose NVIDIA-NC,
SAM-3D-Objects restricted) are deliberately not backends here.

Selection: `COMMANDAGI_OPTIONS.box3dBackend` (per-instance, set at service launch) or env
`SAM3D_BOX3D_BACKEND`; unknown/unavailable backends fall back to `cuboid` with an honest reason in
the status line. Every emitted box3d carries `backend` so downstream consumers know which
estimator produced it.
"""

from __future__ import annotations

import os

from . import cuboid as cuboid_mod
from . import refine as refine_mod


def _requested() -> str:
    import json

    opt = ""
    try:
        opt = (json.loads(os.environ.get("COMMANDAGI_OPTIONS", "{}")) or {}).get("box3dBackend", "")
    except Exception:  # noqa: BLE001
        pass
    return str(opt or os.environ.get("SAM3D_BOX3D_BACKEND", "") or "cuboid").strip().lower()


class CuboidBackend:
    """Default: the deterministic depth-backed geometric fitter (cuboid.py), with the v1
    residual refiner applied automatically when SAM3D_REFINER_CHECKPOINT is set."""

    name = "cuboid"

    def available(self) -> bool:
        return True

    def reason(self) -> str:
        return ""

    def fit(self, zmap, segments, K, *, metric, intrinsics_assumed, tracker, now, frame_wh):
        fits = cuboid_mod.fit_frame(
            zmap, segments, K, metric=metric, intrinsics_assumed=intrinsics_assumed, tracker=tracker, now=now
        )
        refined = refine_mod.maybe_refine(fits, segments, zmap, K, frame_wh)
        self.name = "cuboid+refiner" if refined else "cuboid"
        return fits


class MMDet3DBackend:
    """Adapter slot for a learned monocular/pseudo-lidar 3D detector via mmdetection3d
    (Apache-2.0 code; any checkpoint must be commercially audited separately). Loads only when
    the package + MMDET3D_CONFIG/MMDET3D_CHECKPOINT are present; otherwise honest degrade."""

    name = "mmdet3d"

    def __init__(self) -> None:
        self._reason = ""
        self._model = None
        try:
            import mmdet3d  # type: ignore # noqa: F401
        except ImportError:
            self._reason = "mmdet3d not installed (optional Apache-2.0 backend)"
            return
        cfg = os.environ.get("MMDET3D_CONFIG", "")
        ckpt = os.environ.get("MMDET3D_CHECKPOINT", "")
        if not cfg or not ckpt:
            self._reason = "MMDET3D_CONFIG/MMDET3D_CHECKPOINT not set"
            return
        try:
            from mmdet3d.apis import init_model  # type: ignore

            self._model = init_model(cfg, ckpt)
        except Exception as e:  # noqa: BLE001
            self._reason = f"{type(e).__name__}: {str(e)[:160]}"

    def available(self) -> bool:
        return self._model is not None

    def reason(self) -> str:
        return self._reason

    def fit(self, zmap, segments, K, *, metric, intrinsics_assumed, tracker, now, frame_wh):
        # Inference contract intentionally mirrors the cuboid fitter's FitResult list so main.py
        # treats every backend identically; mapping mmdet3d detections onto our segments happens
        # here when a checkpoint exists. Until then available() is False and this never runs.
        raise NotImplementedError("wire when a commercially-audited checkpoint exists")


_BACKENDS = {"cuboid": CuboidBackend, "mmdet3d": MMDet3DBackend}
_active = None
_note = ""


def active():
    """Resolve the configured backend once (falling back to cuboid with a reason)."""
    global _active, _note
    if _active is not None:
        return _active
    req = _requested()
    backend = _BACKENDS.get(req, CuboidBackend)()
    if not backend.available():
        _note = f"box3d backend '{req}' unavailable ({backend.reason()}) — using cuboid"
        backend = CuboidBackend()
    elif req != "cuboid":
        _note = f"box3d backend: {req}"
    _active = backend
    return backend


def status_note() -> str:
    active()
    return _note
