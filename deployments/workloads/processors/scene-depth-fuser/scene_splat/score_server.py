"""HTTP scoring endpoint — the transport the platform marketplace calls to score a delivered capture.

The located-capture market (`deployments/platform/cloudflare/api-worker/src/routes/bounties.ts`) POSTs a submitted artifact here
and gates payout on the returned objective metrics via the arbiter (docs/WORLD_MODELING.md §4a). This
is a thin stdlib wrapper over :func:`scene_splat.quality.score_capture` — no new deps, CPU-only (the
GPU-only novel-view PSNR degrades to null when CUDA/gsplat are absent, exactly as the scorer does).

Contract (matches `deployments/platform/cloudflare/api-worker/src/lib/capture-scorer.ts`):
  POST /score   {"artifactUrl": "...", "requiredSensors": ["rgb","lidar"]}  -> CaptureQualityMetrics JSON
  GET  /healthz -> "ok"

Run:  PORT=8098 python -m scene_splat.score_server
Deploy: point the platform's SPLAT_SCORE_URL at this server's origin (no trailing /score — the client
adds it). Auth: optional bearer via SCORE_TOKEN (checked when set), so it can sit behind the same
service-token discipline as the rest of the platform.
"""
from __future__ import annotations

import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .quality import score_capture

PORT = int(os.environ.get("PORT", os.environ.get("SCORE_PORT", "8098")))
TOKEN = os.environ.get("SCORE_TOKEN", "")
NO_FIDELITY = os.environ.get("SCORE_NO_FIDELITY") == "1"  # skip the GPU novel-view PSNR pass


class _Handler(BaseHTTPRequestHandler):
    def _send(self, code: int, body: dict) -> None:
        raw = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def log_message(self, *args) -> None:  # quiet; the platform logs its own call
        pass

    def do_GET(self) -> None:
        if self.path.rstrip("/") in ("/healthz", "/health"):
            self.send_response(200)
            self.send_header("content-type", "text/plain")
            self.end_headers()
            self.wfile.write(b"ok")
        else:
            self._send(404, {"error": "not_found"})

    def do_POST(self) -> None:
        if self.path.rstrip("/") != "/score":
            self._send(404, {"error": "not_found"})
            return
        if TOKEN:
            auth = self.headers.get("authorization", "")
            if auth != f"Bearer {TOKEN}":
                self._send(401, {"error": "unauthorized"})
                return
        try:
            n = int(self.headers.get("content-length", "0"))
            payload = json.loads(self.rfile.read(n) or b"{}")
        except Exception as exc:  # noqa: BLE001
            self._send(400, {"error": f"bad_request: {exc}"})
            return
        artifact = payload.get("artifactUrl") or payload.get("artifact")
        if not artifact:
            self._send(400, {"error": "missing artifactUrl"})
            return
        try:
            # score_capture honest-degrades every heavy metric (no cv2 → poseSolved=False, no CUDA →
            # novelViewPsnr=null); it never raises on a bad capture, so a failure here is infrastructural.
            metrics = score_capture(artifact, fidelity=not NO_FIDELITY)
            self._send(200, metrics)
        except Exception as exc:  # noqa: BLE001
            self._send(500, {"error": f"score_failed: {exc}"})


def main() -> None:
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), _Handler)
    print(f"[scene-splat score-server] listening on :{PORT} (fidelity={'off' if NO_FIDELITY else 'on'}, auth={'on' if TOKEN else 'off'})")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
