"""faster-whisper transcription backend — lazy, CPU-first, honest-degrading.

This wraps `faster-whisper <https://github.com/SYSTRAN/faster-whisper>`_ (CTranslate2 Whisper) so the
runtime can turn a short encoded audio clip (WebM/Opus/OGG/WAV bytes — whatever a mic host publishes)
into text. Everything heavy (``faster_whisper``, ``ctranslate2``, ``av``) is imported LAZILY inside
:func:`_model`, so ``import stt.transcribe`` works on an interpreter with none of it installed — the
runtime probes :func:`available` / :func:`unavailable_reason` and degrades honestly (publishes a
``degraded`` status, emits no text) rather than crashing or fabricating words.

Audio decode: faster-whisper's own ``decode_audio`` uses PyAV (bundled ffmpeg) and accepts a
file-like object, so we hand it a ``BytesIO`` of the clip bytes directly — it resamples to 16 kHz
mono internally. A container that PyAV can't parse (rare) simply yields no text (logged), never a
guess. VAD filtering is on by default so silence/room-tone produces NO segments — we never invent
speech from a silent clip.

Config (env, read once at import; see the README):

  | Env                        | Default | Meaning                                             |
  | -------------------------- | ------- | --------------------------------------------------- |
  | ``COMMANDAGI_STT_MODEL``   | base    | faster-whisper size: tiny/base/small/medium/large-v3 (or an HF repo / local path) |
  | ``COMMANDAGI_STT_DEVICE``  | cpu     | ctranslate2 device (cpu / cuda)                     |
  | ``COMMANDAGI_STT_COMPUTE`` | int8    | compute type (int8 / int8_float16 / float16 / float32) |
  | ``COMMANDAGI_STT_LANGUAGE``| (auto)  | force a language code (e.g. ``en``); empty = detect |
  | ``COMMANDAGI_STT_VAD``     | 1       | VAD filter (drop silence) — ``0`` disables          |
  | ``COMMANDAGI_STT_BEAM``    | 1       | beam size (1 = greedy, fastest on CPU)              |
"""

from __future__ import annotations

import io
import math
import os
import threading
from dataclasses import dataclass
from typing import List, Optional

MODEL_SIZE = os.environ.get("COMMANDAGI_STT_MODEL", "base").strip() or "base"
DEVICE = os.environ.get("COMMANDAGI_STT_DEVICE", "cpu").strip() or "cpu"
COMPUTE_TYPE = os.environ.get("COMMANDAGI_STT_COMPUTE", "int8").strip() or "int8"
LANGUAGE = os.environ.get("COMMANDAGI_STT_LANGUAGE", "").strip() or None
VAD_FILTER = os.environ.get("COMMANDAGI_STT_VAD", "1").strip() not in (
    "0",
    "false",
    "no",
    "",
)
BEAM_SIZE = max(1, int(os.environ.get("COMMANDAGI_STT_BEAM", "1") or "1"))

# ---------------------------------------------------------------------------

_model_obj = (
    None  # the loaded faster_whisper.WhisperModel (or a sentinel string on failure)
)
_model_lock = threading.Lock()
_unavailable: Optional[str] = (
    None  # human-readable reason the backend is down, once known
)


class ModelUnavailableError(RuntimeError):
    """Raised when the faster-whisper backend can't be loaded (import/weights/CUDA)."""


class ClipProcessingError(RuntimeError):
    """Raised when one advertised audio artifact cannot be decoded or transcribed."""


@dataclass
class ClipResult:
    """The transcription of ONE audio clip."""

    text: str
    lang: Optional[str] = None
    conf: Optional[float] = None  # 0..1 proxy from mean avg_logprob


def _model():
    """Load (once) and return the faster-whisper model, or raise ModelUnavailableError. Thread-safe:
    the runtime calls this from a worker thread, so guard the one-time load with a lock."""
    global _model_obj, _unavailable
    if _model_obj is not None:
        if isinstance(_model_obj, str):  # sentinel: a prior load failed
            raise ModelUnavailableError(_model_obj)
        return _model_obj
    with _model_lock:
        if _model_obj is not None:
            if isinstance(_model_obj, str):
                raise ModelUnavailableError(_model_obj)
            return _model_obj
        try:
            from faster_whisper import WhisperModel  # heavy: ctranslate2 + tokenizers

            model = WhisperModel(MODEL_SIZE, device=DEVICE, compute_type=COMPUTE_TYPE)
            _model_obj = model
            _unavailable = None
            return model
        except (
            Exception
        ) as e:  # ImportError, missing weights, no CUDA, bad compute type…
            reason = f"{type(e).__name__}: {e}"
            _model_obj = (
                reason  # cache the failure so we don't retry-storm the load every clip
            )
            _unavailable = reason
            raise ModelUnavailableError(reason) from e


def probe() -> None:
    """Best-effort eager load so the runtime can report readiness at startup. Swallows failure
    (recorded in :func:`unavailable_reason`); never raises."""
    try:
        _model()
    except ModelUnavailableError:
        pass


def available() -> bool:
    """True when the backend loaded successfully at least once."""
    return _model_obj is not None and not isinstance(_model_obj, str)


def unavailable_reason() -> Optional[str]:
    """A human-readable reason the backend is down, or None if it's fine / not yet probed."""
    return _unavailable


def _confidence(seg_logprobs: List[float]) -> Optional[float]:
    """Map mean avg_logprob → a rough 0..1 confidence (exp of the mean). Whisper's avg_logprob is a
    negative per-token log-prob; exp() lands it in (0, 1]. None when there are no segments."""
    if not seg_logprobs:
        return None
    m = sum(seg_logprobs) / len(seg_logprobs)
    try:
        return round(min(1.0, max(0.0, math.exp(m))), 4)
    except OverflowError:
        return None


def transcribe_clip(audio_bytes: bytes) -> ClipResult:
    """Transcribe one encoded audio clip (WebM/Opus/OGG/WAV bytes) to text.

    Blocking (the model runs on CPU) — the runtime calls this via ``asyncio.to_thread``. Raises
    :class:`ModelUnavailableError` if the backend can't load (the caller flips to honest-degrade).
    Returns an empty ``ClipResult.text`` when a successfully decoded clip is silence / no speech
    (VAD). Raises :class:`ClipProcessingError` when the artifact itself cannot be processed so an
    exact sample request can receive an honest refusal rather than a false success receipt.
    """
    if not audio_bytes:
        return ClipResult(text="")
    model = _model()  # may raise ModelUnavailableError

    # faster-whisper decodes with PyAV, which accepts a file-like object. Hand it the raw clip bytes.
    buf = io.BytesIO(audio_bytes)
    try:
        segments, info = model.transcribe(
            buf,
            language=LANGUAGE,
            vad_filter=VAD_FILTER,
            beam_size=BEAM_SIZE,
            # Condition-on-previous-text off: each clip is an independent ~1s utterance, so carrying
            # a phantom prior context across clips only invites hallucinated repeats.
            condition_on_previous_text=False,
        )
        parts: List[str] = []
        logprobs: List[float] = []
        for seg in segments:  # generator — realizes decoding
            txt = (seg.text or "").strip()
            if txt:
                parts.append(txt)
            lp = getattr(seg, "avg_logprob", None)
            if lp is not None:
                logprobs.append(float(lp))
        text = " ".join(parts).strip()
        lang = getattr(info, "language", None) or LANGUAGE
        return ClipResult(text=text, lang=lang, conf=_confidence(logprobs))
    except ModelUnavailableError:
        raise
    except Exception as e:
        # The subscription worker catches this at its per-clip boundary. Exact sampled artifacts use
        # the distinction to return refusal; corrupt bytes must never be reported as processed silence.
        print(
            f"[stt] clip decode/transcribe failed ({type(e).__name__}: {e}) — skipped",
            flush=True,
        )
        raise ClipProcessingError(f"{type(e).__name__}: {e}") from e
