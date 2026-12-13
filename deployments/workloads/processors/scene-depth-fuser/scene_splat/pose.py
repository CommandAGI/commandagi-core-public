"""Monocular visual odometry — recover per-frame camera pose from an input stream.

A service's inputs are external camera streams with no pose telemetry, so we recover camera motion
from the imagery itself: pairwise ORB features → essential matrix → recoverPose, chained into a
world-from-camera trajectory. Translation is unit-norm per step (scale is unobservable from a single
camera), so the trajectory has correct *shape* but arbitrary *scale* — exactly the drone-control
result. That is sufficient to back-project a coherent point cloud; metric scale is a calibration
upgrade. The estimator is inert (returns identity poses) when cv2 is unavailable, so the cloud still
forms from a static viewpoint.

A pose dict is `{ "translation": [x,y,z], "R": <3x3 row-major>, "confidence": float }` — the shape
depth.py / splat.py consume.
"""

from __future__ import annotations

import threading

import numpy as np

try:  # cv2 is heavy; VO degrades to identity poses without it.
    import cv2
except Exception:  # pragma: no cover - environment dependent
    cv2 = None  # type: ignore[assignment]

from .intrinsics import CameraIntrinsics


def vo_available() -> bool:
    return cv2 is not None


class MonocularVO:
    """Per-input visual odometry. One instance per input stream (each in its own VO frame)."""

    def __init__(self, *, max_features: int = 1200, min_matches: int = 24) -> None:
        self.max_features = max_features
        self.min_matches = min_matches
        self._lock = threading.RLock()
        self._pose_world = np.eye(4, dtype=np.float64)
        self._prev_kp = None
        self._prev_des = None
        self._confidence = 0.0
        self._orb = None
        self._matcher = None
        if cv2 is not None:
            self._orb = cv2.ORB_create(self.max_features, scaleFactor=1.2, nlevels=8, fastThreshold=12)
            self._matcher = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)

    def pose(self) -> dict:
        with self._lock:
            T = self._pose_world
            return {
                "translation": [float(T[0, 3]), float(T[1, 3]), float(T[2, 3])],
                "R": T[:3, :3].tolist(),
                "confidence": float(self._confidence),
            }

    def update(self, gray: "np.ndarray", K: np.ndarray) -> dict:
        """Advance the trajectory with one grayscale frame; returns the current world pose."""
        if cv2 is None or self._orb is None:
            return self.pose()
        try:
            self._advance(gray, K)
        except Exception:
            with self._lock:
                self._confidence = 0.0
        return self.pose()

    def _advance(self, gray: np.ndarray, K: np.ndarray) -> None:
        kp, des = self._orb.detectAndCompute(gray, None)
        if des is None or len(kp) < self.min_matches:
            self._prev_kp, self._prev_des = kp, des
            return
        if self._prev_des is None:
            self._prev_kp, self._prev_des = kp, des
            return

        matches = self._matcher.match(self._prev_des, des)
        if len(matches) < self.min_matches:
            self._prev_kp, self._prev_des = kp, des
            return
        matches = sorted(matches, key=lambda m: m.distance)[: max(self.min_matches * 4, 200)]
        pts_prev = np.float32([self._prev_kp[m.queryIdx].pt for m in matches])
        pts_curr = np.float32([kp[m.trainIdx].pt for m in matches])

        E, mask = cv2.findEssentialMat(pts_curr, pts_prev, K, method=cv2.RANSAC, prob=0.999, threshold=1.0)
        if E is None or mask is None:
            self._prev_kp, self._prev_des = kp, des
            return
        inliers = int(mask.sum())
        if inliers < self.min_matches:
            self._prev_kp, self._prev_des = kp, des
            return
        _, R, tvec, _ = cv2.recoverPose(E, pts_curr, pts_prev, K, mask=mask)
        T_rel = np.eye(4, dtype=np.float64)
        T_rel[:3, :3] = R
        T_rel[:3, 3] = tvec.flatten()
        with self._lock:
            # recoverPose gives previous-in-current; invert to step world-from-camera.
            self._pose_world = self._pose_world @ np.linalg.inv(T_rel)
            self._confidence = inliers / max(1, len(matches))
        self._prev_kp, self._prev_des = kp, des


def pose_center(pose: dict | None) -> np.ndarray | None:
    if not pose:
        return None
    t = pose.get("translation")
    if isinstance(t, (list, tuple)) and len(t) >= 3:
        return np.asarray(t[:3], dtype=np.float64)
    return np.asarray([float(pose.get("x", 0.0)), float(pose.get("y", 0.0)), float(pose.get("z", 0.0))], dtype=np.float64)


def pose_rotation(pose: dict | None) -> np.ndarray | None:
    if not pose:
        return None
    if pose.get("R") is not None:
        R = np.asarray(pose["R"], dtype=float)
        if R.shape == (3, 3):
            return R
    return np.eye(3)


def camera_to_world(pose: dict | None) -> np.ndarray:
    c2w = np.eye(4, dtype=np.float64)
    R = pose_rotation(pose)
    c = pose_center(pose)
    if R is not None:
        c2w[:3, :3] = R
    if c is not None:
        c2w[:3, 3] = c
    return c2w
