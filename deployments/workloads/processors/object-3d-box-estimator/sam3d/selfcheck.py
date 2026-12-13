"""Build-time self-check — exercises the segmentation + lift pipeline on a synthetic image.

Passes in degraded mode too (models absent → empty results), but verifies the plumbing: decode →
segment → overlay → lift → cagipcd1 encode. Run: `python -m sam3d.selfcheck`.
"""

from __future__ import annotations

import io


def main() -> None:
    import numpy as np
    from PIL import Image, ImageDraw

    im = Image.new("RGB", (320, 240), (24, 24, 24))
    d = ImageDraw.Draw(im)
    d.ellipse([80, 60, 180, 160], fill=(200, 60, 60))
    d.rectangle([200, 120, 290, 220], fill=(60, 60, 200))
    buf = io.BytesIO()
    im.save(buf, format="JPEG")
    jpeg = buf.getvalue()

    from . import lift, objects3d, segment
    from .encode import json_data_url, pointcloud_data_url

    segs, (w, h) = segment.segment(jpeg)
    print(f"segmentation: {'ready' if segment.available() else 'off (' + segment.unavailable_reason() + ')'} — {len(segs)} segment(s) @ {w}x{h}")
    if segs:
        over = segment.overlay(jpeg, segs)
        assert over[:2] == b"\xff\xd8", "overlay is not a JPEG"
    xyz, rgb = (objects3d.reconstruct(jpeg, segs) if objects3d.available() else lift.lift(jpeg, segs))
    print(f"3D: {'sam-3d-objects' if objects3d.available() else ('depth-lift' if lift.available() else 'off (' + lift.unavailable_reason() + ')')} — {xyz.shape[0]} point(s)")
    url = pointcloud_data_url(xyz.astype(np.float32), rgb.astype(np.uint8))
    assert url.startswith("data:application/octet-stream;base64,")
    assert json_data_url({"objects": []}).startswith("data:application/json;base64,")

    # cuboid fitter (the primary 3D path) on a synthetic depth scene — no models needed
    from . import cuboid

    K, (cw, ch) = (260.0, 260.0, 160.0, 120.0), (320, 240)
    cam_h = 1.2
    vv, uu = np.mgrid[0:ch, 0:cw].astype(np.float64)
    ray_y = (vv - K[3]) / K[1]
    zfloor = np.where(ray_y > 0.05, cam_h / np.maximum(ray_y, 0.05), 0.0)
    zmap = np.minimum(zfloor, 8.0)
    box_mask = np.zeros((ch, cw), dtype=bool)
    box_mask[100:170, 130:200] = True
    zmap[box_mask] = 2.0  # fronto-parallel face at 2 m

    class _S:
        id, label, score, bbox, mask = 7, "box", 0.9, (130, 100, 70, 70), box_mask

    fits = cuboid.fit_frame(zmap, [_S()], K, metric=False, intrinsics_assumed=True)
    assert fits and fits[0].box is not None, f"cuboid fit failed: {fits[0].reason if fits else 'no result'}"
    doc = cuboid.box3d_json(fits[0].box)
    assert doc["metricScale"] == "assumed" and np.isfinite(doc["center"]).all()
    assert cuboid.overlay_boxes(fits, K), "no projectable box corners"
    print(f"cuboid: box3d ok — center {doc['center']}, dims {doc['dims']}, conf {doc['conf']}")
    print("selfcheck ok")


if __name__ == "__main__":
    main()
