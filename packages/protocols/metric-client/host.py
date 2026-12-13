"""
Data-plane function-host (docs/EVALS.md §3, P2) — runs `process` metric functions co-located with the
streams (on a robot/sim runtime, at control rate) and POSTs samples to the platform API. This is the
off-DO high-frequency path from the plane doctrine: the reward loop never round-trips the session DO.

It is deliberately a thin API client. A runtime adapter supplies a rolling window of the metric's input
streams (the host already has the decoded joint arrays / poses locally); the host evaluates the authored
function and POSTs the scalar to
    POST {api_origin}/sessions/{session_id}/metrics/{metric_id}/samples   {"inputs": ..., "now": ...}
with a service Bearer token. On any error it drops the tick (never fabricates a sample).

Usage (on the runtime):
    host = FunctionMetricHost(api_origin, token, session_id, metric_id, handler, every_ms=1000)
    host.run(read_window)   # read_window() -> {"deviceId|channelId": [{"at":.., "numeric":..}, ...]}
"""

from __future__ import annotations

import json
import time
import urllib.request
from typing import Any, Callable, Dict, List, Optional

WindowReader = Callable[[], Dict[str, List[Dict[str, Any]]]]
Handler = Callable[[Dict[str, Any]], Dict[str, float]]


class FunctionMetricHost:
    def __init__(
        self,
        api_origin: str,
        token: str,
        session_id: str,
        metric_id: str,
        handler: Handler,
        every_ms: int = 1000,
    ):
        self.api_origin = api_origin.rstrip("/")
        self.token = token
        self.session_id = session_id
        self.metric_id = metric_id
        self.handler = handler
        self.every_ms = max(16, every_ms)

    def evaluate(self, window: Dict[str, List[Dict[str, Any]]], now: float) -> Optional[float]:
        """Run the authored function over the window; None on any error (never fabricate)."""
        try:
            out = self.handler({"now": now, "inputs": window})
            value = out.get("value") if isinstance(out, dict) else out
            return float(value) if value is not None else None
        except Exception:
            return None

    def post_sample(self, value: float, now: float) -> bool:
        # A data-plane host computed the value LOCALLY → record it directly on the samples sink (the
        # /tick endpoint is for isolate metrics the server evaluates; a process metric owns its compute).
        url = f"{self.api_origin}/sessions/{self.session_id}/metrics/{self.metric_id}/samples"
        body = json.dumps({"value": value, "note": "data-plane"}).encode()
        req = urllib.request.Request(
            url,
            data=body,
            method="POST",
            headers={"content-type": "application/json", "authorization": f"Bearer {self.token}"},
        )
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                return 200 <= r.status < 300
        except Exception:
            return False

    def tick(self, read_window: WindowReader) -> Optional[float]:
        """One evaluation cycle: read the window, evaluate locally, POST the scalar."""
        now = time.time() * 1000.0
        window = read_window() or {}
        value = self.evaluate(window, now)
        if value is None:
            return None
        # The value is computed HERE (data plane) and reported; the server records it as a sample.
        self.post_sample(value, now)
        return value

    def run(self, read_window: WindowReader, max_ticks: Optional[int] = None) -> None:
        """Loop at the metric's cadence, evaluating + reporting until stopped (or max_ticks reached)."""
        n = 0
        period = self.every_ms / 1000.0
        while max_ticks is None or n < max_ticks:
            start = time.time()
            self.tick(read_window)
            n += 1
            elapsed = time.time() - start
            if period > elapsed:
                time.sleep(period - elapsed)
