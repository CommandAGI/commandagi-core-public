"""Camera intrinsics for back-projection.

A service consumes arbitrary camera streams with no calibration rig, so by default we *estimate*
intrinsics from the frame size and an assumed horizontal FOV (action-camera-ish 75°). Callers may
override per input via the subscription's `intrinsics` field. This mirrors what drone-control proved:
estimated intrinsics give a correctly-shaped (if unscaled) reconstruction, which is what realtime
visibility needs — exact metric scale is a calibration upgrade, not a blocker.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np


@dataclass(slots=True, frozen=True)
class CameraIntrinsics:
    fx: float
    fy: float
    cx: float
    cy: float
    width: int
    height: int
    source: str

    def K(self) -> np.ndarray:
        return np.array(
            [[self.fx, 0.0, self.cx], [0.0, self.fy, self.cy], [0.0, 0.0, 1.0]],
            dtype=np.float64,
        )


def estimate_intrinsics(width: int, height: int, fov_deg: float = 75.0) -> CameraIntrinsics:
    fx = (width / 2.0) / math.tan(math.radians(fov_deg / 2.0))
    return CameraIntrinsics(
        fx=fx,
        fy=fx,
        cx=width / 2.0,
        cy=height / 2.0,
        width=width,
        height=height,
        source="estimated",
    )


def intrinsics_from_config(width: int, height: int, cfg: dict | None) -> CameraIntrinsics:
    """Build intrinsics from an optional per-input override, else estimate from size."""
    if not cfg:
        return estimate_intrinsics(width, height)
    fov = float(cfg.get("fovDeg", 75.0)) if cfg.get("fovDeg") is not None else 75.0
    base = estimate_intrinsics(width, height, fov)
    return CameraIntrinsics(
        fx=float(cfg.get("fx", base.fx)),
        fy=float(cfg.get("fy", base.fy)),
        cx=float(cfg.get("cx", base.cx)),
        cy=float(cfg.get("cy", base.cy)),
        width=width,
        height=height,
        source="config",
    )
