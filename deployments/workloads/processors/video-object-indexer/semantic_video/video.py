"""Frame sampling from a media URL.

Opens http(s) URLs and local paths with OpenCV's ``VideoCapture`` (which handles most container /
codec combos via its FFmpeg backend) and yields RGB frames sampled at a target fps, alongside the
millisecond timestamp of each frame and the total duration.

OpenCV is a lazy import: this module imports without it. ``available()`` mirrors the rest of the
service so callers can degrade honestly.
"""

from __future__ import annotations

from typing import Iterator, Optional, Tuple

import numpy as np


def available() -> bool:
    return unavailable_reason() is None


def unavailable_reason() -> Optional[str]:
    try:
        import cv2  # noqa: F401
    except Exception as exc:  # pragma: no cover - environment dependent
        return f"opencv not installed ({exc})"
    return None


def _open(media_url: str):
    import cv2

    cap = cv2.VideoCapture(media_url)
    if not cap or not cap.isOpened():
        raise RuntimeError(f"could not open media: {media_url}")
    return cap


def probe_duration_ms(media_url: str) -> int:
    """Best-effort total duration in milliseconds (0 if unknown, e.g. a live stream)."""
    import cv2

    cap = _open(media_url)
    try:
        fps = cap.get(cv2.CAP_PROP_FPS) or 0.0
        frame_count = cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0.0
        if fps > 0 and frame_count > 0:
            return int(round(frame_count / fps * 1000.0))
        return 0
    finally:
        cap.release()


def sample_frames(media_url: str, fps: float) -> Iterator[Tuple[int, np.ndarray]]:
    """Yield ``(ts_ms, rgb_frame)`` sampled at ~``fps`` frames/second.

    We decode every frame (VideoCapture can't reliably seek by time on streamed sources) but only
    emit one per ``1/fps`` window. RGB, uint8, HxWx3.
    """
    import cv2

    fps = max(0.1, float(fps))
    interval_ms = 1000.0 / fps
    cap = _open(media_url)
    try:
        src_fps = cap.get(cv2.CAP_PROP_FPS) or 0.0
        next_emit_ms = 0.0
        idx = 0
        while True:
            ok, frame_bgr = cap.read()
            if not ok or frame_bgr is None:
                break
            # Prefer the container timestamp; fall back to frame-index × source fps.
            pos_ms = cap.get(cv2.CAP_PROP_POS_MSEC)
            if not pos_ms or pos_ms <= 0:
                pos_ms = (idx / src_fps * 1000.0) if src_fps > 0 else (idx * interval_ms)
            idx += 1
            if pos_ms + 1e-6 < next_emit_ms:
                continue
            next_emit_ms = pos_ms + interval_ms
            rgb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB)
            yield int(round(pos_ms)), rgb
    finally:
        cap.release()


def latest_frame(media_url: str) -> Tuple[Optional[int], Optional[np.ndarray]]:
    """Grab the most-recent decodable frame.

    For a live stream this is the current frame; for a finite file it's the last frame. Returns
    ``(ts_ms, rgb)`` or ``(None, None)`` if nothing decodes.
    """
    import cv2

    cap = _open(media_url)
    try:
        last_ts: Optional[int] = None
        last_rgb: Optional[np.ndarray] = None
        # Bound the scan so a long file doesn't block forever; the tail is what "latest" means.
        frame_count = cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0.0
        if frame_count and frame_count > 2:
            cap.set(cv2.CAP_PROP_POS_FRAMES, max(0.0, frame_count - 2))
        scanned = 0
        while scanned < 4:
            ok, frame_bgr = cap.read()
            if not ok or frame_bgr is None:
                break
            pos_ms = cap.get(cv2.CAP_PROP_POS_MSEC)
            last_ts = int(round(pos_ms)) if pos_ms and pos_ms > 0 else (last_ts or 0)
            last_rgb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB)
            scanned += 1
        return last_ts, last_rgb
    finally:
        cap.release()
