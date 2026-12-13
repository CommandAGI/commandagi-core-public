"""Artifact encoding for the `data` stream.

The fused point cloud is published on the wire as a compact little-endian binary blob wrapped in a
`data:` URL (the same transport frames use). The web point-cloud viewer decodes it directly into two
typed arrays — no parsing. Layout:

    magic   : 8 bytes  "CAGIPCD1"
    count   : uint32    number of points
    xyz     : count * 3 * float32   (world coordinates)
    rgb     : count * 3 * uint8     (0..255 colors)

This keeps a ~150k-point live cloud around ~2.5 MB before base64 — fine for the realtime channel.
For export, `write_ply` emits a standard coloured ASCII PLY.
"""

from __future__ import annotations

import base64
import struct
from pathlib import Path

import numpy as np

MAGIC = b"CAGIPCD1"


def encode_pointcloud(xyz: np.ndarray, rgb: np.ndarray) -> bytes:
    xyz = np.ascontiguousarray(xyz, dtype="<f4")
    rgb = np.ascontiguousarray(np.clip(rgb, 0, 255), dtype="<u1")
    count = xyz.shape[0]
    out = bytearray()
    out += MAGIC
    out += struct.pack("<I", count)
    out += xyz.tobytes()
    out += rgb.tobytes()
    return bytes(out)


def pointcloud_data_url(xyz: np.ndarray, rgb: np.ndarray) -> str:
    blob = encode_pointcloud(xyz, rgb)
    return "data:application/octet-stream;base64," + base64.b64encode(blob).decode("ascii")


def bytes_data_url(blob: bytes, mime: str = "application/octet-stream") -> str:
    return f"data:{mime};base64," + base64.b64encode(blob).decode("ascii")


def write_ply(path: Path, xyz: np.ndarray, rgb: np.ndarray) -> Path:
    """Coloured binary-little-endian PLY point cloud (for export / download)."""
    xyz = np.ascontiguousarray(xyz, dtype="<f4")
    rgb = np.ascontiguousarray(np.clip(rgb, 0, 255), dtype="<u1")
    n = xyz.shape[0]
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    header = (
        "ply\n"
        "format binary_little_endian 1.0\n"
        f"element vertex {n}\n"
        "property float x\nproperty float y\nproperty float z\n"
        "property uchar red\nproperty uchar green\nproperty uchar blue\n"
        "end_header\n"
    )
    with path.open("wb") as fh:
        fh.write(header.encode("ascii"))
        interleaved = np.empty(n, dtype=[("xyz", "<f4", 3), ("rgb", "<u1", 3)])
        interleaved["xyz"] = xyz
        interleaved["rgb"] = rgb
        fh.write(interleaved.tobytes())
    return path
