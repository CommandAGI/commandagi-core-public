"""MAMMA 3D body backend — multi-person SMPL body regression (optional upgrade).

LICENSE WARNING — NOT FOR COMMERCIAL USE. MAMMA is MPI-IS RESEARCH-licensed and builds on the
SMPL body model (non-commercial; commercial SMPL requires a paid Meshcapade license). This
adapter refuses to load unless COMMANDAGI_ALLOW_NONCOMMERCIAL=1 — the operator's explicit
research-only attestation. Production never sets that flag; the commercial path is ViTPose 2D.
See gated.py for the full notice.

Wraps the MPI-IS MAMMA release (https://mamma.is.tue.mpg.de) when its package + weights are
installed on the host. `augment(jpeg, people)` fills `joints3d` + `smpl` on each Person in place;
a missing backend is a clean no-op, leaving the ViTPose 2D output untouched.
"""

from __future__ import annotations

import threading

_lock = threading.Lock()
_state: dict = {"tried": False, "engine": None, "reason": "not loaded"}


def _load() -> None:
    if _state["tried"]:
        return
    with _lock:
        if _state["tried"]:
            return
        _state["tried"] = True
        import os as _os

        # Hard license gate — never load non-commercial research code without the explicit
        # research-only attestation, even if someone baked the package into an image.
        if _os.environ.get("COMMANDAGI_ALLOW_NONCOMMERCIAL") != "1":
            _state["reason"] = "MAMMA disabled: non-commercial license (MPI-IS/SMPL) — research deployments set COMMANDAGI_ALLOW_NONCOMMERCIAL=1"
            return
        try:
            import mamma  # type: ignore  # MPI-IS research release

            _state.update(engine=mamma.load(), reason="")  # type: ignore[attr-defined]
        except ImportError:
            # The install-time bootstrap (gated.py) may still be downloading the package +
            # weights — keep retrying until it settles instead of latching "unavailable".
            import os

            from . import gated

            if os.environ.get("MAMMA_WHEEL_URL") and gated.status() in ("pending", "installing…"):
                _state["tried"] = False
                _state["reason"] = f"gated backend {gated.status()}"
            else:
                _state["reason"] = "mamma not installed (research license)"
        except Exception as e:  # noqa: BLE001
            _state["reason"] = f"{type(e).__name__}: {e}"


def available() -> bool:
    _load()
    return _state["engine"] is not None


def unavailable_reason() -> str:
    return _state["reason"] or "unknown"


def augment(jpeg: bytes, people) -> None:
    """Fill joints3d + smpl per person, matching by bbox IoU. No-op when unavailable."""
    _load()
    engine = _state["engine"]
    if engine is None or not people:
        return
    import io

    from PIL import Image

    with Image.open(io.BytesIO(jpeg)) as im:
        image = im.convert("RGB")
    try:
        bodies = engine.estimate(image)  # type: ignore[attr-defined]
    except Exception:  # noqa: BLE001
        return
    for p in people:
        best = _best_match(p.bbox, bodies)
        if best is None:
            continue
        p.joints3d = [[round(float(v), 4) for v in j] for j in best.joints3d]
        p.smpl = {
            "betas": [round(float(v), 4) for v in best.betas],
            "body_pose": [round(float(v), 4) for v in best.body_pose],
            "global_orient": [round(float(v), 4) for v in best.global_orient],
        }


def _best_match(bbox, bodies):
    def iou(a, b) -> float:
        ax, ay, aw, ah = a
        bx, by, bw, bh = b
        ix = max(0, min(ax + aw, bx + bw) - max(ax, bx))
        iy = max(0, min(ay + ah, by + bh) - max(ay, by))
        inter = ix * iy
        union = aw * ah + bw * bh - inter
        return inter / union if union > 0 else 0.0

    best, best_iou = None, 0.3
    for b in bodies:
        v = iou(bbox, tuple(b.bbox))
        if v > best_iou:
            best, best_iou = b, v
    return best
