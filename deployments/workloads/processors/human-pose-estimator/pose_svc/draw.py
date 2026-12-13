"""Skeleton overlay rendering — the human-facing `pose-in{N}` tile."""

from __future__ import annotations

import io

# COCO-17 skeleton (keypoint index pairs).
_BONES = [
    (0, 1), (0, 2), (1, 3), (2, 4),          # head
    (5, 6), (5, 7), (7, 9), (6, 8), (8, 10),  # arms
    (5, 11), (6, 12), (11, 12),               # torso
    (11, 13), (13, 15), (12, 14), (14, 16),   # legs
]
_CONF_MIN = 0.3


def _color(i: int) -> tuple[int, int, int]:
    import colorsys

    r, g, b = colorsys.hsv_to_rgb((i * 0.61803) % 1.0, 0.7, 1.0)
    return int(r * 255), int(g * 255), int(b * 255)


def overlay(jpeg: bytes, people) -> bytes:
    from PIL import Image, ImageDraw

    with Image.open(io.BytesIO(jpeg)) as im:
        out = im.convert("RGB")
    draw = ImageDraw.Draw(out)
    for p in people:
        c = _color(p.id)
        x, y, w, h = p.bbox
        draw.rectangle([x, y, x + w, y + h], outline=c, width=2)
        draw.text((x + 3, max(0, y - 12)), f"person {p.score:.2f}", fill=(255, 255, 255))
        k = p.joints2d
        for a, b in _BONES:
            if a < len(k) and b < len(k) and k[a][2] >= _CONF_MIN and k[b][2] >= _CONF_MIN:
                draw.line([k[a][0], k[a][1], k[b][0], k[b][1]], fill=c, width=3)
        for j in k:
            if j[2] >= _CONF_MIN:
                draw.ellipse([j[0] - 3, j[1] - 3, j[0] + 3, j[1] + 3], fill=c)
    buf = io.BytesIO()
    out.save(buf, format="JPEG", quality=80)
    return buf.getvalue()
