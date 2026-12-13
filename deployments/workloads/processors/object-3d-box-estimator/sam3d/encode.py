"""Wire encodings — data URLs for frames, JSON artifacts, and the cagipcd1 point-cloud binary.

cagipcd1 (the platform's compact point-cloud format, see docs/STREAMS.md):
  "CAGIPCD1" (8B magic) · uint32 point count · count·3 float32 xyz · count·3 uint8 rgb
"""

from __future__ import annotations

import base64
import json
import struct


def jpeg_data_url(jpeg: bytes) -> str:
    return "data:image/jpeg;base64," + base64.b64encode(jpeg).decode("ascii")


def json_data_url(obj: dict) -> str:
    raw = json.dumps(obj, separators=(",", ":")).encode("utf-8")
    return "data:application/json;base64," + base64.b64encode(raw).decode("ascii")


def pointcloud_data_url(xyz, rgb) -> str:
    import numpy as np

    xyz = np.ascontiguousarray(xyz, dtype=np.float32)
    rgb = np.ascontiguousarray(rgb, dtype=np.uint8)
    blob = b"CAGIPCD1" + struct.pack("<I", xyz.shape[0]) + xyz.tobytes() + rgb.tobytes()
    return "data:application/octet-stream;base64," + base64.b64encode(blob).decode("ascii")
