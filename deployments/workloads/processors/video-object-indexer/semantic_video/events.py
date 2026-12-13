"""Derive temporal events from completed tracks.

Event kinds:
  * **appear**       — a track's first observation (object enters the scene).
  * **disappear**    — a track's last observation (object leaves / occludes).
  * **interaction**  — two tracks whose boxes overlap (contact) at the same sampled timestamp.
  * **caption**      — periodic scene summaries: a short text listing the salient labels present in
                       a time window, with a CLIP **text** embedding so it's query-rankable.

(``move`` is part of the schema's vocabulary but we don't emit it from this heuristic pass; the
worker / a richer model can synthesize motion events later. We never fabricate events.)

Each event carries an ``embedding`` so ``/query`` and the worker can cosine-rank against a text
query in the shared CLIP space. ``appear``/``disappear``/``interaction`` text is the label phrase
(e.g. "person appears"), embedded as text; captions embed their summary sentence. If CLIP is
unavailable the events are still produced with empty embeddings (ranking simply falls back to
keyword/recency on the worker side) — this is a graceful, non-fabricated degrade for a stage that
has real geometric output independent of the embedder.
"""

from __future__ import annotations

from collections import Counter
from typing import Dict, List

from .schemas import TemporalEvent, TrackSample
from .track import Track


def _bbox_overlap(a: List[float], b: List[float]) -> float:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    ix1, iy1 = max(ax, bx), max(ay, by)
    ix2, iy2 = min(ax + aw, bx + bw), min(ay + ah, by + bh)
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    return iw * ih


def _samples_by_ts(track: Track) -> Dict[int, TrackSample]:
    return {s.ts: TrackSample(ts=s.ts, bbox=s.bbox, conf=s.conf) for s in track.samples}


def derive_events(
    source_id: str,
    tracks: List[Track],
    *,
    caption_interval_ms: int = 5000,
    duration_ms: int = 0,
    embed_texts=None,
    min_track_samples: int = 1,
) -> List[TemporalEvent]:
    """Build appear/disappear/interaction/caption events from tracks.

    ``embed_texts`` (optional) is a callable ``List[str] -> List[List[float]]`` (typically
    :func:`semantic_video.embed.embed_text` lifted to a batch). When omitted or it raises, events
    are emitted with empty embeddings rather than invented vectors.
    """
    events: List[TemporalEvent] = []
    pending_text: List[tuple[int, str]] = []  # (index into events, text) needing an embedding
    counter = 0

    def add(ts: int, kind: str, text: str, track_ids: List[str], conf: float) -> None:
        nonlocal counter
        counter += 1
        events.append(
            TemporalEvent(
                id=f"evt_{counter}",
                sourceId=source_id,
                ts=int(ts),
                kind=kind,  # type: ignore[arg-type]
                text=text,
                trackIds=track_ids,
                conf=float(conf),
                embedding=[],
            )
        )
        pending_text.append((len(events) - 1, text))

    live = [t for t in tracks if len(t.samples) >= min_track_samples]

    # appear / disappear
    for track in live:
        first = track.samples[0]
        last = track.samples[-1]
        add(first.ts, "appear", f"{track.label} appears", [track.id], first.conf)
        add(last.ts, "disappear", f"{track.label} disappears", [track.id], last.conf)

    # interaction — two tracks whose boxes touch at a shared sampled timestamp.
    indexed = [(t, _samples_by_ts(t)) for t in live]
    seen_pairs: set[tuple[str, str, int]] = set()
    for i in range(len(indexed)):
        ti, si = indexed[i]
        for j in range(i + 1, len(indexed)):
            tj, sj = indexed[j]
            common = set(si.keys()) & set(sj.keys())
            for ts in sorted(common):
                if _bbox_overlap(si[ts].bbox, sj[ts].bbox) <= 0.0:
                    continue
                key = (ti.id, tj.id, ts)
                if key in seen_pairs:
                    continue
                seen_pairs.add(key)
                conf = min(si[ts].conf, sj[ts].conf)
                add(ts, "interaction", f"{ti.label} interacts with {tj.label}", [ti.id, tj.id], conf)
                break  # one interaction event per pair (first contact) keeps the index lean

    # caption — periodic summary of which labels are present in each window.
    if duration_ms <= 0 and live:
        duration_ms = max((max(s.ts for s in t.samples) for t in live), default=0)
    if duration_ms > 0:
        window_start = 0
        while window_start <= duration_ms:
            window_end = window_start + caption_interval_ms
            present: Counter = Counter()
            for track in live:
                if any(window_start <= s.ts < window_end for s in track.samples):
                    present[track.label] += 1
            if present:
                labels = ", ".join(f"{n} {lbl}" if n > 1 else lbl for lbl, n in present.most_common(6))
                ts = window_start + caption_interval_ms // 2
                add(min(ts, duration_ms), "caption", f"scene with {labels}", [], 1.0)
            window_start = window_end

    # Embed all event texts in one batch (best-effort).
    if embed_texts is not None and pending_text:
        try:
            texts = [t for _, t in pending_text]
            vectors = embed_texts(texts)
            if vectors and len(vectors) == len(pending_text):
                for (idx, _), vec in zip(pending_text, vectors):
                    events[idx].embedding = vec
        except Exception:
            pass  # honest degrade: leave embeddings empty rather than fabricate

    events.sort(key=lambda e: (e.ts, e.id))
    return events
