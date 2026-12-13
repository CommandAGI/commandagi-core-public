"""Accumulating fused point cloud.

A bounded in-memory ring holds the most recent points for live display and splat seeding; optionally
every point is also streamed to disk at full fidelity (nothing discarded) for export. Ported from the
drone-control `_Cloud` — the 1M-point ring is cheap (~24 MB) and gives a stable live view while the
camera keeps adding geometry.
"""

from __future__ import annotations

import threading
from pathlib import Path

import numpy as np


class PointCloud:
    def __init__(self, *, stream_path: Path | None = None, display_cap: int = 1_000_000) -> None:
        self.display_cap = display_cap
        self.stream_path = stream_path
        self._buf = np.zeros((display_cap, 6), dtype=np.float32)  # x,y,z,r,g,b
        self._w = 0
        self._n = 0
        self._total = 0
        self._lock = threading.Lock()
        self._fh = open(stream_path, "wb") if stream_path is not None else None

    def add(self, points: np.ndarray, colors: np.ndarray) -> None:
        if points.shape[0] == 0:
            return
        with self._lock:
            self._add_locked(points, colors)

    def _add_locked(self, points: np.ndarray, colors: np.ndarray) -> None:
        rows = np.concatenate(
            [np.asarray(points, np.float32), np.asarray(colors, np.float32).reshape(-1, 3)], axis=1
        ).astype(np.float32)
        if self._fh is not None:
            self._fh.write(rows.tobytes())
            self._fh.flush()
        self._total += rows.shape[0]
        cap = self.display_cap
        if rows.shape[0] > cap:
            rows = rows[-cap:]
        k = rows.shape[0]
        end = self._w + k
        if end <= cap:
            self._buf[self._w:end] = rows
        else:
            first = cap - self._w
            self._buf[self._w:] = rows[:first]
            self._buf[: k - first] = rows[first:]
        self._w = (self._w + k) % cap
        self._n = min(cap, self._n + k)

    def _ordered(self) -> np.ndarray:
        if self._n < self.display_cap:
            return self._buf[: self._n]
        return np.concatenate([self._buf[self._w:], self._buf[: self._w]], axis=0)

    def display_arrays(self) -> tuple[np.ndarray, np.ndarray]:
        with self._lock:
            arr = self._ordered().copy()
        if arr.shape[0] == 0:
            return np.zeros((0, 3)), np.zeros((0, 3))
        return arr[:, 0:3].astype(np.float64), arr[:, 3:6].astype(np.uint8)

    def latest(self, max_points: int) -> tuple[np.ndarray, np.ndarray]:
        """The most-recently observed `max_points` points (xyz, rgb) — for the live artifact."""
        with self._lock:
            arr = self._ordered().copy()
        if arr.shape[0] == 0:
            return np.zeros((0, 3)), np.zeros((0, 3))
        arr = arr[-max_points:]
        return arr[:, 0:3].astype(np.float64), arr[:, 3:6].astype(np.uint8)

    @property
    def total(self) -> int:
        return self._total

    @property
    def live_count(self) -> int:
        return self._n

    def close(self) -> None:
        if self._fh is not None:
            self._fh.close()
            self._fh = None
