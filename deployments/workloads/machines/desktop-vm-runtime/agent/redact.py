"""Frame redaction — applied to sensor frames BEFORE they are recorded or transmitted.

Honors the Data & Streams Policy ("sensitive sources … should use the redaction controls before
frames are recorded") and the Acceptable Use Policy. Redaction is configured per session/device by
the control plane (passed to the runtime as JSON) and is OFF by default, so there is no behavior
change until a channel is explicitly configured to redact.

Config shape (all optional)::

    {
      "mode": "off" | "full" | "regions",   # default "off"
      "regions": [[x, y, w, h], ...],         # pixel boxes to mask (mode="regions")
      "style": "box" | "blur",               # how to mask (default "box")
    }
"""
from __future__ import annotations

from typing import Any

from PIL import Image, ImageFilter

# Module-level config set once by the runtime entrypoint from device/session config.
_CONFIG: dict[str, Any] = {"mode": "off"}


def _normalized(config: object, *, missing_is_off: bool) -> dict[str, Any]:
    if config is None:
        return {"mode": "off" if missing_is_off else "full", "style": "box"}
    if not isinstance(config, dict):
        return {"mode": "full", "style": "box"}
    mode = config.get("mode", "off")
    if mode not in {"off", "full", "regions"}:
        return {"mode": "full", "style": "box"}
    style = config.get("style", "box")
    if style not in {"box", "blur"}:
        style = "box"
    regions = config.get("regions", [])
    if mode == "regions" and not isinstance(regions, list):
        return {"mode": "full", "style": "box"}
    return {"mode": mode, "style": style, "regions": regions}


def set_redaction(config: dict[str, Any] | None) -> None:
    """Install the redaction config for this runtime (called once at startup / on config change)."""
    global _CONFIG
    _CONFIG = _normalized(config, missing_is_off=True)


def is_active() -> bool:
    return _CONFIG.get("mode") != "off"


def _mask_region(img: Image.Image, box: tuple[int, int, int, int], style: str) -> None:
    x, y, w, h = box
    x2, y2 = x + w, y + h
    region = (max(0, x), max(0, y), min(img.width, x2), min(img.height, y2))
    if region[2] <= region[0] or region[3] <= region[1]:
        return
    if style == "blur":
        crop = img.crop(region).filter(ImageFilter.GaussianBlur(16))
        img.paste(crop, region)
    else:
        img.paste((0, 0, 0), region)


def apply(img: Image.Image, config: dict[str, Any] | None = None) -> Image.Image:
    """Return a redacted copy of `img` per config (or the installed config). Never raises."""
    try:
        cfg = _normalized(config, missing_is_off=False) if config is not None else _CONFIG
        mode = cfg.get("mode")
        if mode == "off":
            return img
        out = img.copy()
        style = cfg.get("style", "box")
        if mode == "full":
            if style == "blur":
                return out.filter(ImageFilter.GaussianBlur(32))
            out.paste((0, 0, 0), (0, 0, out.width, out.height))
            return out
        if mode == "regions":
            for box in cfg.get("regions", []) or []:
                if isinstance(box, (list, tuple)) and len(box) == 4:
                    _mask_region(out, tuple(int(v) for v in box), style)
            return out
        # A configured but unknown state is privacy-sensitive: blank rather than leak the source.
        return Image.new("RGB", img.size, (0, 0, 0))
    except Exception:
        # Fail safe: if redaction is configured but errors, blank the frame rather than leak it.
        blank = Image.new("RGB", img.size, (0, 0, 0))
        return blank
