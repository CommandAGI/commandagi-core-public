"""The /query path: cosine-rank provided events against a text query in the CLIP space.

The worker passes the events it already has (from a prior /index) plus a query string; we embed the
query as CLIP text and rank events by cosine similarity of their stored embedding, returning the
top-K as lightweight hits. Events lacking an embedding (e.g. produced while CLIP was unavailable)
score 0 and sink to the bottom — they're never invented a score.

Requires the CLIP text encoder (to embed the query); raises ModelUnavailableError otherwise.
"""

from __future__ import annotations

from typing import List

from . import embed
from .detect import ModelUnavailableError
from .schemas import QueryHit, TemporalEvent


def query_events(events: List[TemporalEvent], text: str, top_k: int = 10) -> List[QueryHit]:
    reason = embed.unavailable_reason()
    if reason is not None:
        raise ModelUnavailableError(reason)

    qvec = embed.embed_text(text)
    scored: List[tuple[float, TemporalEvent]] = []
    for ev in events:
        score = embed.cosine(qvec, ev.embedding) if ev.embedding else 0.0
        scored.append((score, ev))
    scored.sort(key=lambda pair: pair[0], reverse=True)

    hits: List[QueryHit] = []
    for score, ev in scored[: max(0, top_k)]:
        hits.append(
            QueryHit(
                ts=ev.ts,
                sourceId=ev.sourceId,
                kind=ev.kind,
                text=ev.text,
                trackIds=ev.trackIds,
                conf=round(float(score), 6),
            )
        )
    return hits
