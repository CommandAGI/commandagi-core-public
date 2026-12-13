"""Instance segmentation — masks + classes + boxes from one RGB frame.

Backed by Mask2Former (COCO instance) via transformers; loads lazily on first use and reports a
reason when unavailable so the service can run degraded. Returns plain numpy/python structures so
the rest of the pipeline has no model dependency.
"""

from __future__ import annotations

import io
import threading
from dataclasses import dataclass

_MODEL_ID = "facebook/mask2former-swin-tiny-coco-instance"
_SCORE_MIN = 0.6
_MAX_OBJECTS = 24

_lock = threading.Lock()
_state: dict = {"tried": False, "model": None, "processor": None, "reason": "not loaded"}


@dataclass
class Segment:
    id: int
    label: str
    score: float
    bbox: tuple[int, int, int, int]  # x, y, w, h
    mask: "object"  # np.ndarray[bool] (h, w)


def _load() -> None:
    if _state["tried"]:
        return
    with _lock:
        if _state["tried"]:
            return
        _state["tried"] = True
        try:
            import torch
            from transformers import AutoImageProcessor, Mask2FormerForUniversalSegmentation

            processor = AutoImageProcessor.from_pretrained(_MODEL_ID)
            model = Mask2FormerForUniversalSegmentation.from_pretrained(_MODEL_ID)
            model.eval()
            if torch.cuda.is_available():
                model = model.to("cuda")
            _state.update(model=model, processor=processor, reason="")
        except Exception as e:  # noqa: BLE001
            _state["reason"] = f"{type(e).__name__}: {e}"


def available() -> bool:
    _load()
    return _state["model"] is not None


def unavailable_reason() -> str:
    return _state["reason"] or "unknown"


def segment(jpeg: bytes) -> tuple[list[Segment], tuple[int, int]]:
    """Segment one JPEG frame → (segments, (w, h)). Empty list when the model is unavailable."""
    import numpy as np
    from PIL import Image

    with Image.open(io.BytesIO(jpeg)) as im:
        image = im.convert("RGB")
        w, h = image.size

    _load()
    model, processor = _state["model"], _state["processor"]
    if model is None:
        return [], (w, h)

    import torch

    inputs = processor(images=image, return_tensors="pt")
    if next(model.parameters()).is_cuda:
        inputs = {k: v.to("cuda") for k, v in inputs.items()}
    with torch.no_grad():
        outputs = model(**inputs)
    result = processor.post_process_instance_segmentation(outputs, target_sizes=[(h, w)])[0]

    seg_map = result["segmentation"]
    if seg_map is None:
        return [], (w, h)
    seg_map = seg_map.cpu().numpy()
    segments: list[Segment] = []
    for info in result["segments_info"]:
        if info["score"] < _SCORE_MIN or len(segments) >= _MAX_OBJECTS:
            continue
        mask = seg_map == info["id"]
        ys, xs = np.nonzero(mask)
        if xs.size == 0:
            continue
        x0, x1, y0, y1 = int(xs.min()), int(xs.max()), int(ys.min()), int(ys.max())
        label = model.config.id2label.get(info["label_id"], str(info["label_id"]))
        segments.append(
            Segment(
                id=int(info["id"]),
                label=label,
                score=round(float(info["score"]), 3),
                bbox=(x0, y0, x1 - x0 + 1, y1 - y0 + 1),
                mask=mask,
            )
        )
    return segments, (w, h)


# Distinct, stable overlay colors per instance id (golden-angle hue walk, monochrome-app exempt:
# this is sensor imagery, not UI chrome).
def _color(i: int) -> tuple[int, int, int]:
    import colorsys

    r, g, b = colorsys.hsv_to_rgb((i * 0.61803) % 1.0, 0.65, 1.0)
    return int(r * 255), int(g * 255), int(b * 255)


def overlay(jpeg: bytes, segments: list[Segment], boxes3d=None) -> bytes:
    """Render mask + label overlay onto the frame (the human-facing `seg-in{N}` tile).

    `boxes3d`: optional [(segment_id, (8,2) projected corners)] — fitted 7-DoF cuboids drawn
    as wireframes (see cuboid.overlay_boxes) so humans see the 3D boxes on the tile."""
    import numpy as np
    from PIL import Image, ImageDraw

    with Image.open(io.BytesIO(jpeg)) as im:
        base = im.convert("RGB")
    arr = np.array(base, dtype=np.uint8)
    for s in segments:
        c = np.array(_color(s.id), dtype=np.uint8)
        m = s.mask
        arr[m] = (arr[m] // 2 + c // 2).astype(np.uint8)
    out = Image.fromarray(arr)
    draw = ImageDraw.Draw(out)
    for s in segments:
        x, y, w, h = s.bbox
        draw.rectangle([x, y, x + w, y + h], outline=_color(s.id), width=2)
        draw.text((x + 3, max(0, y - 12)), f"{s.label} {s.score:.2f}", fill=(255, 255, 255))
    if boxes3d:
        from .cuboid import _BOX_EDGES

        for seg_id, corners in boxes3d:
            c = _color(int(seg_id))
            for a, b in _BOX_EDGES:
                draw.line(
                    [float(corners[a][0]), float(corners[a][1]), float(corners[b][0]), float(corners[b][1])],
                    fill=c,
                    width=2,
                )
    buf = io.BytesIO()
    out.save(buf, format="JPEG", quality=80)
    return buf.getvalue()
