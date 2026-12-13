"""CLIP embeddings (open_clip) for cross-modal text⇄image alignment.

Tracks carry the mean CLIP **image** embedding of their crops; caption events carry a CLIP **text**
embedding; the worker (and ``/query``) rank events against a CLIP **text** embedding of the query.
Because image and text share the CLIP space, a cosine score between a text query and either an image
or text embedding is meaningful.

Lazy-loaded; ``available()`` mirrors the rest of the service. All embeddings are L2-normalized, so
cosine similarity is just a dot product.
"""

from __future__ import annotations

import threading
from typing import Any, List, Optional, Tuple

import numpy as np

DEFAULT_MODEL = "ViT-B-32"
DEFAULT_PRETRAINED = "laion2b_s34b_b79k"

_LOCK = threading.Lock()
_MODEL: Any | None = None
_PREPROCESS: Any | None = None
_TOKENIZER: Any | None = None
_DEVICE: str = "cpu"


def available() -> bool:
    return unavailable_reason() is None


def unavailable_reason() -> Optional[str]:
    try:
        import torch  # noqa: F401
    except Exception as exc:  # pragma: no cover - environment dependent
        return f"torch not installed ({exc})"
    try:
        import open_clip  # noqa: F401
    except Exception as exc:  # pragma: no cover
        return f"open_clip not installed ({exc})"
    return None


def _load() -> Tuple[Any, Any, Any, str]:
    global _MODEL, _PREPROCESS, _TOKENIZER, _DEVICE
    with _LOCK:
        if _MODEL is not None:
            return _MODEL, _PREPROCESS, _TOKENIZER, _DEVICE
        import open_clip
        import torch

        device = "cuda" if torch.cuda.is_available() else "cpu"
        model, _, preprocess = open_clip.create_model_and_transforms(
            DEFAULT_MODEL, pretrained=DEFAULT_PRETRAINED
        )
        model = model.to(device).eval()
        tokenizer = open_clip.get_tokenizer(DEFAULT_MODEL)
        _MODEL, _PREPROCESS, _TOKENIZER, _DEVICE = model, preprocess, tokenizer, device
        return _MODEL, _PREPROCESS, _TOKENIZER, _DEVICE


def _l2(vec: np.ndarray) -> np.ndarray:
    norm = float(np.linalg.norm(vec))
    return vec / norm if norm > 1e-12 else vec


def embed_text(text: str) -> List[float]:
    """CLIP text embedding (L2-normalized). Raises if the backend is unavailable."""
    reason = unavailable_reason()
    if reason is not None:
        from .detect import ModelUnavailableError

        raise ModelUnavailableError(reason)
    import torch

    model, _, tokenizer, device = _load()
    with torch.no_grad():
        tokens = tokenizer([text]).to(device)
        feats = model.encode_text(tokens)
        vec = feats[0].detach().cpu().numpy().astype(np.float64)
    return _l2(vec).tolist()


def embed_images(crops: List[np.ndarray]) -> List[List[float]]:
    """CLIP image embeddings for a batch of RGB crops (L2-normalized each)."""
    reason = unavailable_reason()
    if reason is not None:
        from .detect import ModelUnavailableError

        raise ModelUnavailableError(reason)
    if not crops:
        return []
    import torch
    from PIL import Image

    model, preprocess, _, device = _load()
    batch = []
    for crop in crops:
        if crop is None or crop.size == 0:
            continue
        pil = Image.fromarray(crop.astype(np.uint8), mode="RGB")
        batch.append(preprocess(pil))
    if not batch:
        return []
    with torch.no_grad():
        tensor = torch.stack(batch).to(device)
        feats = model.encode_image(tensor).detach().cpu().numpy().astype(np.float64)
    return [_l2(feats[i]).tolist() for i in range(feats.shape[0])]


def mean_embedding(embeddings: List[List[float]]) -> List[float]:
    """Mean of a set of (already-normalized) embeddings, re-normalized. [] if empty."""
    if not embeddings:
        return []
    arr = np.asarray(embeddings, dtype=np.float64)
    return _l2(arr.mean(axis=0)).tolist()


def cosine(a: List[float], b: List[float]) -> float:
    """Cosine similarity between two embeddings (0 if either is empty / mismatched)."""
    if not a or not b or len(a) != len(b):
        return 0.0
    va = np.asarray(a, dtype=np.float64)
    vb = np.asarray(b, dtype=np.float64)
    na = float(np.linalg.norm(va))
    nb = float(np.linalg.norm(vb))
    if na < 1e-12 or nb < 1e-12:
        return 0.0
    return float(np.dot(va, vb) / (na * nb))
