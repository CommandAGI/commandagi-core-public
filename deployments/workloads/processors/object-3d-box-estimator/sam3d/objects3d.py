"""SAM 3D Objects backend — single-image 3D object reconstruction (DORMANT research adapter).

LICENSE WARNING — RESTRICTED, QUARANTINED. SAM 3D Objects ships under Meta's custom SAM license
with use restrictions, and it is NOT the product's 3D path: 7-DoF object boxes come from the
depth-backed cuboid fitter (cuboid.py, commercial-clean). This adapter refuses to load unless
COMMANDAGI_ALLOW_NONCOMMERCIAL=1 — the operator's explicit research-only attestation. Production
never sets that flag. See gated.py for the full notice.

Wraps facebookresearch/sam-3d-objects when its (gated) package + checkpoint are installed on the
host. Strictly optional, mesh-reconstruction visuals only: `available()` is False unless the
attestation is set, `sam_3d_objects` imports, and a checkpoint path is configured; the service
falls back to lift.py's depth-lifted patches.

Contract: `reconstruct(jpeg, segments)` → (xyz float32 [N,3], rgb uint8 [N,3]) of the fused
per-object reconstructions, in the same camera frame lift.py uses, so main.py can treat both
backends identically.
"""

from __future__ import annotations

import os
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
        # Hard license gate — never load restricted research code without the explicit
        # research-only attestation, even if someone baked the package into an image.
        if os.environ.get("COMMANDAGI_ALLOW_NONCOMMERCIAL") != "1":
            _state["reason"] = "sam-3d-objects disabled: restricted license — research deployments set COMMANDAGI_ALLOW_NONCOMMERCIAL=1"
            return
        ckpt = os.environ.get("SAM3D_CHECKPOINT", "")
        try:
            import sam_3d_objects  # type: ignore  # gated research release

            if not ckpt:
                _state["reason"] = "SAM3D_CHECKPOINT not set"
                return
            # The research API surface may move between releases; pin the integration to the
            # version baked into the image and adapt here.
            _state.update(engine=sam_3d_objects.load(ckpt), reason="")  # type: ignore[attr-defined]
        except ImportError:
            # The install-time bootstrap (gated.py) may still be downloading the package +
            # weights — keep retrying until it settles instead of latching "unavailable".
            from . import gated

            if os.environ.get("HF_TOKEN") and gated.status() in ("pending", "installing…"):
                _state["tried"] = False
                _state["reason"] = f"gated backend {gated.status()}"
            else:
                _state["reason"] = "sam_3d_objects not installed (gated release)"
        except Exception as e:  # noqa: BLE001
            _state["reason"] = f"{type(e).__name__}: {e}"


def available() -> bool:
    _load()
    return _state["engine"] is not None


def unavailable_reason() -> str:
    return _state["reason"] or "unknown"


def reconstruct(jpeg: bytes, segments):
    """Fused 3D reconstruction of the segmented objects. Empty arrays when unavailable."""
    import io

    import numpy as np
    from PIL import Image

    _load()
    engine = _state["engine"]
    empty = (np.zeros((0, 3), dtype=np.float32), np.zeros((0, 3), dtype=np.uint8))
    if engine is None or not segments:
        return empty
    with Image.open(io.BytesIO(jpeg)) as im:
        image = im.convert("RGB")
    xyz_all, rgb_all = [], []
    for s in segments:
        try:
            out = engine.reconstruct(image, mask=s.mask)  # type: ignore[attr-defined]
            pts = np.asarray(out.points, dtype=np.float32)
            cols = np.asarray(getattr(out, "colors", None) if getattr(out, "colors", None) is not None else np.full((pts.shape[0], 3), 200), dtype=np.uint8)
            if pts.shape[0]:
                xyz_all.append(pts)
                rgb_all.append(cols[: pts.shape[0]])
        except Exception:  # noqa: BLE001 — one bad object must not kill the stream
            continue
    if not xyz_all:
        return empty
    return np.concatenate(xyz_all), np.concatenate(rgb_all)
