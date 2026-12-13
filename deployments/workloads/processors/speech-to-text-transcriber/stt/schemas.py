"""The ``transcript-v1`` wire format — a rolling speech-to-text transcript.

This is the payload the ``stt`` service publishes on its ``transcript`` data channel
(``{type:"data", channelId:"transcript", kind:"transcript", format:"transcript-v1", url:<data: json>}``,
see docs/STREAMS.md §2 and :mod:`stt.runtime`). It is deliberately small, plain JSON so it can ride
the ServerMessage ``data`` message inline as a ``data:application/json;base64,…`` url (no R2
round-trip) — the same convention the sibling ``semantic-video`` service uses for its small
structured payloads (``deployments/workloads/processors/video-object-indexer/semantic_video/runtime.py``).

Shape (``transcript-v1``):

    {
      "format": "transcript-v1",
      "text": "the full concatenated transcript so far",
      "segments": [
        {
          "t":       <int>,       # wall-clock epoch ms when this utterance was transcribed
          "text":    "<str>",     # the utterance text (one transcribed audio clip)
          "source":  "<str>",     # "<embodimentId>/<channelId>" the audio came from
          "speaker": <str|null>,  # reserved for diarization (null today — faster-whisper has none)
          "lang":    <str|null>,  # detected/forced language code, when known
          "conf":    <float|null> # 0..1 confidence proxy (exp of mean avg_logprob), when known
        },
        ...
      ],
      "updatedAt": <int>          # wall-clock epoch ms this document was assembled
    }

Timestamps are integer epoch milliseconds. ``speaker`` is always present (null when unknown) so a
future diarization backend can fill it without a format bump. ``segments`` is a bounded rolling
window (oldest dropped past the cap) — the transcript is "the last N utterances", not an unbounded
log; the durable, seekable history lives in the platform recording (docs/STREAMS.md "Recording &
replay"), which captures every ``data`` message we emit.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import List, Optional

FORMAT = "transcript-v1"


@dataclass
class TranscriptSegment:
    """One transcribed audio clip (an utterance) in the rolling transcript."""

    t: int  # wall-clock epoch ms when transcribed
    text: str
    source: str  # "<embodimentId>/<channelId>"
    speaker: Optional[str] = None  # reserved for diarization
    lang: Optional[str] = None
    conf: Optional[float] = None  # 0..1 confidence proxy

    def to_dict(self) -> dict:
        return {
            "t": int(self.t),
            "text": self.text,
            "source": self.source,
            "speaker": self.speaker,
            "lang": self.lang,
            "conf": self.conf,
        }


@dataclass
class Transcript:
    """The rolling transcript document (``transcript-v1``)."""

    segments: List[TranscriptSegment] = field(default_factory=list)

    @property
    def text(self) -> str:
        return " ".join(s.text for s in self.segments if s.text).strip()

    def to_dict(self, *, updated_at: int) -> dict:
        return {
            "format": FORMAT,
            "text": self.text,
            "segments": [s.to_dict() for s in self.segments],
            "updatedAt": int(updated_at),
        }
