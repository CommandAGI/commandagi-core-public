"""CommandAGI `stt` service — live speech-to-text over any audio stream.

This is a first-party **service world** (an agentless stream PRODUCER, docs/SERVICES.md §1b): it
SUBSCRIBES to one or more source audio channels of a session and PUBLISHES a rolling
speech-to-text transcript back onto the data plane of its OWN service session, in realtime — the
missing half of the presence system (docs/PRESENCE.md §2e, "Hearing — finish the loop").

Two submodules:

  * :mod:`stt.transcribe` — a lazy faster-whisper wrapper (CPU). Heavy imports are deferred so a bare
    ``import stt`` (and ``import stt.runtime``) works on an interpreter with no ML deps. When the
    backend is genuinely unavailable the runtime degrades honestly — it publishes a ``degraded``
    status and emits NO transcript text; it never fabricates words.
  * :mod:`stt.runtime` — the streaming producer: subscribe → transcribe → publish ``transcript-v1``.

The wire format we emit (``transcript-v1``) is documented in :mod:`stt.schemas` and the README.
"""

__all__ = ["__version__"]

__version__ = "0.1.0"
