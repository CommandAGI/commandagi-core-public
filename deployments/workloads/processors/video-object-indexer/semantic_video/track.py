"""Multi-object tracking: associate per-frame detections into persistent tracks.

A lightweight, dependency-free IoU + greedy-assignment tracker in the spirit of ByteTrack/Norfair:
each frame's detections are matched to live tracks of the same label by IoU; unmatched detections
spawn new tracks; tracks unseen for ``max_age`` sampled frames are retired. This needs no torch and
no extra model weights, so it never blocks on the honest-degrade path — it operates purely on the
boxes the (model-dependent) detector already produced.

It accumulates ``TrackSample``s (ts, normalized bbox, conf) and the RGB crops per track so the
caller can compute a mean CLIP embedding once tracking is done.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import List, Optional, Tuple

import numpy as np

from .detect import Detection


def _iou(a: List[float], b: List[float]) -> float:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    ax2, ay2 = ax + aw, ay + ah
    bx2, by2 = bx + bw, by + bh
    ix1, iy1 = max(ax, bx), max(ay, by)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    inter = iw * ih
    union = aw * ah + bw * bh - inter
    return inter / union if union > 1e-9 else 0.0


@dataclass
class Sample:
    ts: int
    bbox: List[float]
    conf: float


@dataclass
class Track:
    id: str
    label: str
    samples: List[Sample] = field(default_factory=list)
    crops: List[np.ndarray] = field(default_factory=list)
    last_ts: int = 0
    last_seen_step: int = 0

    @property
    def first_ts(self) -> int:
        return self.samples[0].ts if self.samples else 0

    @property
    def last_bbox(self) -> List[float]:
        return self.samples[-1].bbox if self.samples else [0.0, 0.0, 0.0, 0.0]


def _crop(rgb: np.ndarray, bbox: List[float]) -> Optional[np.ndarray]:
    h, w = rgb.shape[:2]
    x, y, bw, bh = bbox
    x1 = int(round(x * w))
    y1 = int(round(y * h))
    x2 = int(round((x + bw) * w))
    y2 = int(round((y + bh) * h))
    x1, y1 = max(0, x1), max(0, y1)
    x2, y2 = min(w, x2), min(h, y2)
    if x2 - x1 < 2 or y2 - y1 < 2:
        return None
    return rgb[y1:y2, x1:x2, :]


class Tracker:
    """Greedy IoU tracker. Feed frames in order via :meth:`update`, then read :attr:`tracks`."""

    def __init__(
        self,
        *,
        iou_threshold: float = 0.3,
        max_age: int = 5,
        max_crops_per_track: int = 8,
    ) -> None:
        self.iou_threshold = iou_threshold
        self.max_age = max_age
        self.max_crops_per_track = max_crops_per_track
        self._active: List[Track] = []
        self._finished: List[Track] = []
        self._step = 0
        self._next_id = 0

    def _new_track(self, label: str) -> Track:
        self._next_id += 1
        return Track(id=f"trk_{self._next_id}", label=label)

    def update(self, ts: int, rgb: np.ndarray, detections: List[Detection]) -> None:
        self._step += 1
        used_tracks: set[int] = set()
        used_dets: set[int] = set()

        # Score all (track, det) pairs of matching label, then greedily assign by descending IoU.
        pairs: List[Tuple[float, int, int]] = []
        for ti, track in enumerate(self._active):
            for di, det in enumerate(detections):
                if det.label != track.label:
                    continue
                iou = _iou(track.last_bbox, det.bbox)
                if iou >= self.iou_threshold:
                    pairs.append((iou, ti, di))
        pairs.sort(reverse=True)
        for iou, ti, di in pairs:
            if ti in used_tracks or di in used_dets:
                continue
            used_tracks.add(ti)
            used_dets.add(di)
            self._append(self._active[ti], ts, rgb, detections[di])

        # Unmatched detections start new tracks.
        for di, det in enumerate(detections):
            if di in used_dets:
                continue
            track = self._new_track(det.label)
            self._append(track, ts, rgb, det)
            self._active.append(track)

        # Retire tracks unseen for too long.
        still: List[Track] = []
        for track in self._active:
            if self._step - track.last_seen_step > self.max_age:
                self._finished.append(track)
            else:
                still.append(track)
        self._active = still

    def _append(self, track: Track, ts: int, rgb: np.ndarray, det: Detection) -> None:
        track.samples.append(Sample(ts=ts, bbox=det.bbox, conf=det.conf))
        track.last_ts = ts
        track.last_seen_step = self._step
        if len(track.crops) < self.max_crops_per_track:
            crop = _crop(rgb, det.bbox)
            if crop is not None:
                track.crops.append(crop)

    @property
    def tracks(self) -> List[Track]:
        """All tracks (finished + still-active), in creation order."""
        return self._finished + self._active
