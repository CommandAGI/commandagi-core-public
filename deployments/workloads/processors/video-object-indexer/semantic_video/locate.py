"""The /locate path: grab the most-recent frame from a media URL and find one object in it.

Pulls the latest frame (current frame for a live stream, last frame for a finite file) via video.py,
runs the open-vocabulary detector constrained to the requested object, and returns the best box in
NORMALIZED [x, y, w, h]. If nothing is found, returns ``found=False`` — never a fabricated box.

Raises ModelUnavailableError if the decoder or detector is unavailable (→ HTTP 503).
"""

from __future__ import annotations

from typing import Optional, Tuple

from . import detect, video
from .detect import ModelUnavailableError


def locate(media_url: str, obj: str) -> Tuple[bool, Optional[int], Optional[list], Optional[float]]:
    """Returns (found, ts_ms, bbox[x,y,w,h], conf)."""
    vreason = video.unavailable_reason()
    if vreason is not None:
        raise ModelUnavailableError(vreason)
    dreason = detect.unavailable_reason()
    if dreason is not None:
        raise ModelUnavailableError(dreason)

    ts, rgb = video.latest_frame(media_url)
    if rgb is None:
        return False, None, None, None

    best = detect.best_detection(rgb, obj)
    if best is None:
        return False, ts, None, None
    return True, ts, best.bbox, best.conf
