"""Open-vocabulary object detection.

Primary backend: **YOLOE-26** via ``ultralytics`` — a realtime open-vocabulary detector/segmenter
that takes an arbitrary list of text class names and returns labeled boxes. The backend is selected
by checkpoint rather than baked into the trigger contract: operators may choose another YOLOE size
or retain a YOLO-World checkpoint through ``SEMANTIC_VIDEO_DETECTOR_MODEL`` without changing any
stream, trigger, or observation schema. The model is lazy-loaded and cached; the image build probes
the default checkpoint so production does not discover a missing model on its first live frame.

Honest degrade: if ``torch`` or ``ultralytics`` is missing (or the weights can't load), this stage
is unavailable and callers must surface HTTP 503 — never fabricate detections.

A ``Detection`` is a single labeled box for one frame, in NORMALIZED [x, y, w, h] (top-left origin).
"""

from __future__ import annotations

import os
import threading
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

# Default open-vocab class prompts used by /index when the caller doesn't constrain the vocabulary.
# The detector scores every prompt against every region; a broad-but-bounded list keeps recall up
# without exploding latency.
DEFAULT_VOCABULARY: list[str] = [
    "person",
    "face",
    "hand",
    "dog",
    "cat",
    "bird",
    "car",
    "truck",
    "bus",
    "bicycle",
    "motorcycle",
    "chair",
    "table",
    "laptop",
    "keyboard",
    "mouse",
    "monitor",
    "phone",
    "cup",
    "bottle",
    "book",
    "box",
    "bag",
    "door",
    "window",
    "plant",
    "tv",
    "remote",
    "ball",
    "tool",
    "package",
    "robot",
    "drone",
    "camera",
]

# YOLOE-26n is the smallest current text-prompt checkpoint and is the latency-oriented default for
# edge/realtime deployments. This is intentionally configurable: a service deployment may prefer a
# larger YOLOE checkpoint for recall or a legacy YOLO-World checkpoint during a rolling migration.
DEFAULT_MODEL = "yoloe-26n-seg.pt"
DETECTOR_MODEL = (
    os.environ.get("SEMANTIC_VIDEO_DETECTOR_MODEL", DEFAULT_MODEL).strip()
    or DEFAULT_MODEL
)

_LOCK = threading.Lock()
_MODEL: Any | None = None
_MODEL_VOCAB: tuple[str, ...] | None = None
_MODEL_VOCAB_OWNER: Any | None = None


@dataclass
class Detection:
    label: str
    bbox: list[float]  # normalized [x, y, w, h]
    conf: float


def available() -> bool:
    return unavailable_reason() is None


def unavailable_reason() -> str | None:
    try:
        import torch  # noqa: F401
    except Exception as exc:  # noqa: BLE001  # pragma: no cover - import/linker dependent
        return f"torch not installed ({exc})"
    try:
        import ultralytics  # noqa: F401
    except Exception as exc:  # noqa: BLE001  # pragma: no cover - import/linker dependent
        return f"ultralytics not installed ({exc})"
    try:
        # Required lazily by YOLO-World `set_classes()`. Check it here so /health and the streaming
        # runtime degrade before accepting frames rather than failing after claiming readiness.
        import clip  # noqa: F401
    except Exception as exc:  # noqa: BLE001  # pragma: no cover - import/linker dependent
        return f"ultralytics CLIP backend not installed ({exc})"
    return None


def _load_model() -> Any:
    global _MODEL
    with _LOCK:
        if _MODEL is not None:
            return _MODEL
        model = _new_model(DETECTOR_MODEL)
        try:
            import torch

            if torch.cuda.is_available():
                model.to("cuda")
        except Exception:  # noqa: BLE001,S110 - CUDA probing must fall back to CPU
            pass
        _MODEL = model
        return _MODEL


def _new_model(checkpoint: str) -> Any:
    """Construct the backend named by ``checkpoint`` without leaking it into observation semantics."""
    # Match Ultralytics' own factory dispatch against the checkpoint basename, so an absolute model
    # path behaves exactly like the bare asset name. The generic YOLO factory remains the migration
    # path for YOLO-World and other supported checkpoints.
    if "yoloe" in Path(checkpoint).stem.lower() and Path(checkpoint).suffix.lower() in {
        ".pt",
        ".yaml",
        ".yml",
    }:
        from ultralytics import YOLOE

        return YOLOE(checkpoint)
    # Receive-only migration path for existing YOLO-World deployments and custom Ultralytics weights.
    from ultralytics import YOLO

    return YOLO(checkpoint)


def _set_vocabulary(model: Any, vocabulary: Sequence[str]) -> None:
    global _MODEL_VOCAB, _MODEL_VOCAB_OWNER
    vocab = tuple(vocabulary)
    if model is _MODEL_VOCAB_OWNER and vocab == _MODEL_VOCAB:
        return
    # YOLOE and YOLO-World accept the same arbitrary text-class list at inference time.
    model.set_classes(list(vocab))
    _MODEL_VOCAB = vocab
    _MODEL_VOCAB_OWNER = model


def _as_ultralytics_bgr(rgb: np.ndarray) -> np.ndarray:
    """Validate our RGB frame contract and cross Ultralytics' NumPy BGR boundary explicitly."""
    if (
        not isinstance(rgb, np.ndarray)
        or rgb.dtype != np.uint8
        or rgb.ndim != 3
        or rgb.shape[2] != 3
        or rgb.shape[0] == 0
        or rgb.shape[1] == 0
    ):
        raise ValueError("detector input must be a non-empty HxWx3 uint8 RGB array")
    # Ultralytics documents NumPy/Python inputs as BGR uint8 and converts them to model RGB during
    # preprocessing. Our decoder contract is RGB, so passing it through unchanged swaps red/blue.
    return np.ascontiguousarray(rgb[..., ::-1])


def detect(
    rgb: np.ndarray,
    vocabulary: Sequence[str] | None = None,
    conf: float = 0.25,
) -> list[Detection]:
    """Run open-vocab detection on a single RGB frame. Raises if the backend is unavailable."""
    bgr = _as_ultralytics_bgr(rgb)
    reason = unavailable_reason()
    if reason is not None:
        raise ModelUnavailableError(reason)

    vocab = list(vocabulary) if vocabulary else DEFAULT_VOCABULARY
    model = _load_model()
    with _LOCK:
        _set_vocabulary(model, vocab)
        results = model.predict(bgr, conf=conf, verbose=False)

    h, w = rgb.shape[:2]
    out: list[Detection] = []
    for res in results:
        boxes = getattr(res, "boxes", None)
        if boxes is None:
            continue
        names = getattr(res, "names", None) or {}
        xyxy = (
            boxes.xyxy.detach().cpu().numpy()
            if hasattr(boxes.xyxy, "detach")
            else np.asarray(boxes.xyxy)
        )
        confs = (
            boxes.conf.detach().cpu().numpy()
            if hasattr(boxes.conf, "detach")
            else np.asarray(boxes.conf)
        )
        clses = (
            boxes.cls.detach().cpu().numpy()
            if hasattr(boxes.cls, "detach")
            else np.asarray(boxes.cls)
        )
        for (x1, y1, x2, y2), c, k in zip(xyxy, confs, clses):
            label = (
                names.get(int(k), str(int(k)))
                if isinstance(names, dict)
                else str(int(k))
            )
            nx = float(x1) / max(1, w)
            ny = float(y1) / max(1, h)
            nw = float(x2 - x1) / max(1, w)
            nh = float(y2 - y1) / max(1, h)
            out.append(
                Detection(
                    label=str(label),
                    bbox=[
                        max(0.0, min(1.0, nx)),
                        max(0.0, min(1.0, ny)),
                        max(0.0, min(1.0, nw)),
                        max(0.0, min(1.0, nh)),
                    ],
                    conf=float(c),
                )
            )
    return out


def best_detection(
    rgb: np.ndarray,
    obj: str,
    conf: float = 0.05,
) -> Detection | None:
    """Detect a single requested object and return the highest-confidence box (or None)."""
    dets = detect(rgb, vocabulary=[obj], conf=conf)
    if not dets:
        return None
    return max(dets, key=lambda d: d.conf)


class ModelUnavailableError(RuntimeError):
    """Raised when a model-dependent stage cannot run; mapped to HTTP 503 at the API edge."""
