"""The /index pipeline: media URL → tracks + temporal events.

Steps (all REAL — nothing is faked):
  1. sample frames from ``mediaUrl`` at ``fps`` (video.py),
  2. run the open-vocabulary detector on each sampled frame (detect.py),
  3. associate detections across frames into ObjectTracks (track.py),
  4. compute the mean CLIP image embedding of each track's crops (embed.py),
  5. derive appear/disappear/interaction/caption TemporalEvents (events.py).

The detector is required; if it's unavailable the caller surfaces HTTP 503. CLIP is best-effort
(tracks/events keep empty embeddings on degrade rather than invent vectors).
"""

from __future__ import annotations

from typing import List, Optional, Tuple

from . import detect, embed, video
from .detect import ModelUnavailableError
from .events import derive_events
from .schemas import ObjectTrack, TemporalEvent, TrackSample
from .track import Tracker


def run_index(
    source_id: str,
    media_url: str,
    fps: float = 2.0,
) -> Tuple[List[ObjectTrack], List[TemporalEvent], int]:
    """Returns (tracks, events, durationMs). Raises ModelUnavailableError if a required stage is down."""
    # Decoder must be present to read any frames at all.
    vreason = video.unavailable_reason()
    if vreason is not None:
        raise ModelUnavailableError(vreason)
    # The detector is the required model-dependent stage.
    dreason = detect.unavailable_reason()
    if dreason is not None:
        raise ModelUnavailableError(dreason)

    duration_ms = 0
    try:
        duration_ms = video.probe_duration_ms(media_url)
    except Exception:
        duration_ms = 0

    tracker = Tracker()
    last_ts = 0
    for ts, rgb in video.sample_frames(media_url, fps):
        last_ts = ts
        detections = detect.detect(rgb)  # may raise ModelUnavailableError → propagate
        tracker.update(ts, rgb, detections)

    if duration_ms <= 0:
        duration_ms = last_ts

    raw_tracks = tracker.tracks

    # Mean CLIP image embedding per track (best-effort).
    embeddings_by_track = _embed_tracks(raw_tracks)

    object_tracks: List[ObjectTrack] = []
    for track in raw_tracks:
        if not track.samples:
            continue
        samples = [TrackSample(ts=s.ts, bbox=s.bbox, conf=s.conf) for s in track.samples]
        object_tracks.append(
            ObjectTrack(
                id=track.id,
                sourceId=source_id,
                label=track.label,
                firstTs=track.samples[0].ts,
                lastTs=track.samples[-1].ts,
                count=len(track.samples),
                samples=samples,
                embedding=embeddings_by_track.get(track.id, []),
            )
        )

    events = derive_events(
        source_id,
        raw_tracks,
        duration_ms=duration_ms,
        embed_texts=_batch_text_embedder(),
    )

    return object_tracks, events, int(duration_ms)


def _embed_tracks(tracks) -> dict:
    """Map track id → mean CLIP image embedding. Empty dict on CLIP-unavailable (honest degrade)."""
    if embed.unavailable_reason() is not None:
        return {}
    out: dict = {}
    for track in tracks:
        try:
            crop_embeds = embed.embed_images(track.crops)
            out[track.id] = embed.mean_embedding(crop_embeds)
        except Exception:
            out[track.id] = []
    return out


def _batch_text_embedder():
    """Return a callable List[str]->List[List[float]] using CLIP text, or None if unavailable."""
    if embed.unavailable_reason() is not None:
        return None

    def batch(texts: List[str]) -> List[List[float]]:
        return [embed.embed_text(t) for t in texts]

    return batch
