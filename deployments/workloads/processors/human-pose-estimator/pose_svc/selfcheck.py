"""Build-time self-check — exercises detect → pose → overlay → encode on a synthetic image.

Passes in degraded mode too (models absent → empty results). Run: `python -m pose_svc.selfcheck`.
"""

from __future__ import annotations

import io


def main() -> None:
    from PIL import Image, ImageDraw

    im = Image.new("RGB", (320, 240), (32, 32, 32))
    d = ImageDraw.Draw(im)
    d.ellipse([140, 30, 180, 70], fill=(220, 190, 160))     # head
    d.rectangle([135, 70, 185, 170], fill=(60, 90, 200))    # torso
    d.line([135, 80, 100, 140], fill=(220, 190, 160), width=10)
    d.line([185, 80, 220, 140], fill=(220, 190, 160), width=10)
    d.line([145, 170, 140, 230], fill=(40, 40, 90), width=12)
    d.line([175, 170, 180, 230], fill=(40, 40, 90), width=12)
    buf = io.BytesIO()
    im.save(buf, format="JPEG")
    jpeg = buf.getvalue()

    from . import body3d, estimate
    from .draw import overlay

    people, (w, h) = estimate.estimate(jpeg)
    print(f"pose: {'ready' if estimate.available() else 'off (' + estimate.unavailable_reason() + ')'} — {len(people)} person(s) @ {w}x{h}")
    print(f"3D body: {'mamma' if body3d.available() else 'off (' + body3d.unavailable_reason() + ')'}")
    if people:
        over = overlay(jpeg, people)
        assert over[:2] == b"\xff\xd8", "overlay is not a JPEG"
    print("selfcheck ok")


if __name__ == "__main__":
    main()
