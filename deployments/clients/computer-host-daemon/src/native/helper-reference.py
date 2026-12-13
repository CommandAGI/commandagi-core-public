#!/usr/bin/env python3
"""Reference native-sensor-helper skeleton for the CommandAGI Node host.

This is REFERENCE-ONLY documentation-as-code: it shows the exact JSON-over-stdio
protocol the host (`src/native/bridge.ts`) speaks. It ships a working *stub* helper
(returns no data) so the contract is testable; replace the marked sections with real
vendor SDK calls (librealsense / pyrealsense2, Azure Kinect k4a, a serial/HID force
device) to produce real samples.

Wire it up with:  COMMANDAGI_NATIVE_SENSOR_HELPER="python3 /path/to/helper-reference.py"

────────────────────────────────────────────────────────────────────────────────────
Protocol (newline-delimited JSON, one object per line, on stdin/stdout)
────────────────────────────────────────────────────────────────────────────────────
  Host → helper:  {"id": <int>, "op": "probe"|"pull", "sensor": "audio"|"lidar"|"force"}
  Helper → host:  {"id": <int>, "ok": true,  "sample": <Sample|null>}    # success
                  {"id": <int>, "ok": false, "error": "<msg>"}           # failure

  - Always echo the request `id`.
  - `op=probe` → reply ok:true iff the sensor is currently capturable (camera plugged
    in, SDK loaded, device node present). ok:false / missing ⇒ host treats as absent.
  - `op=pull`  → reply ok:true with `sample` (or null when nothing is ready this tick).
  - stderr is for human logs only; the host ignores it.
  - Flush stdout after every reply (line-buffered) so the host isn't left waiting.

Sample shapes (must match @commandagi/host-core):
  audio: {"base64": <str>, "mime": <str>, "format"?: <str>}
  lidar: {"base64"?: <str>, "url"?: <str>, "format": <str>, "mime"?: <str>}
         Use the `cagipcd1` binary format (below), base64-encoded, for inline depth.
  force: {"readings": [{"id": <str>, "pos"?: [x,y,z], "f"?: [x,y,z], "n"?: <num>,
                        "unit"?: <str>}], "t"?: <num>, "frame"?: <str>}

cagipcd1 layout (for the depth/lidar path):
  b"CAGIPCD1" (8 bytes) · uint32 little-endian count · count*3 float32 xyz · count*3 uint8 rgb

────────────────────────────────────────────────────────────────────────────────────
librealsense helper contract (Intel RealSense depth → cagipcd1)
────────────────────────────────────────────────────────────────────────────────────
  probe(lidar): return ok:true iff `rs.context().query_devices()` is non-empty.
  pull(lidar) : grab a depth frame, deproject to a point cloud, optionally fuse the
                aligned color frame, and pack as cagipcd1. Sketch (pyrealsense2):

      pipe = rs.pipeline(); pipe.start()
      frames = pipe.wait_for_frames()
      pc = rs.pointcloud(); pc.map_to(frames.get_color_frame())
      points = pc.calculate(frames.get_depth_frame())
      xyz = np.asanyarray(points.get_vertices()).view(np.float32).reshape(-1, 3)
      blob = b"CAGIPCD1" + struct.pack("<I", len(xyz)) + xyz.tobytes() + rgb.tobytes()
      reply = {"base64": base64.b64encode(blob).decode(), "format": "cagipcd1"}

  (Azure Kinect/k4a is analogous via pyk4a: capture.depth → k4a transformation →
   point cloud → cagipcd1.)
"""
import base64
import json
import struct
import sys


def empty_cagipcd1() -> bytes:
    """A valid, empty cagipcd1 blob (magic + zero count). Real helpers emit real points."""
    return b"CAGIPCD1" + struct.pack("<I", 0)


def probe(sensor: str) -> bool:
    # REPLACE with real capability checks. The stub reports nothing is available so a
    # machine running this unmodified announces no native sensors (correct default).
    if sensor == "lidar":
        # e.g. return len(rs.context().query_devices()) > 0
        return False
    if sensor == "force":
        # e.g. return os.path.exists("/dev/ttyUSB0")
        return False
    if sensor == "audio":
        return False
    return False


def pull(sensor: str):
    # REPLACE with real capture. Return a sample dict or None.
    if sensor == "lidar":
        # blob = build_cagipcd1_from_realsense()
        blob = empty_cagipcd1()
        return {"base64": base64.b64encode(blob).decode("ascii"), "format": "cagipcd1"}
    if sensor == "force":
        # readings = read_force_device()
        return {"readings": []}
    if sensor == "audio":
        return None
    return None


def main() -> None:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            rid = req["id"]
            op = req["op"]
            sensor = req["sensor"]
        except (ValueError, KeyError):
            continue  # ignore malformed lines
        try:
            if op == "probe":
                reply = {"id": rid, "ok": bool(probe(sensor))}
            elif op == "pull":
                sample = pull(sensor)
                reply = {"id": rid, "ok": True, "sample": sample}
            else:
                reply = {"id": rid, "ok": False, "error": f"unknown op {op!r}"}
        except Exception as exc:  # never let a capture error kill the helper
            reply = {"id": rid, "ok": False, "error": str(exc)}
        sys.stdout.write(json.dumps(reply) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
