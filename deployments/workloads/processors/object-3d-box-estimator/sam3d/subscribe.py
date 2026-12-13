"""Input subscription — consume a source session's camera stream as an authenticated viewer.

The genuinely-new service capability: a service must *subscribe* to another device's channel as
its INPUT. Rather than invent DO-to-DO plumbing, the runtime reuses the exact viewer broadcast the
web app uses — it opens a viewer WebSocket to the source session's Durable Object with a scoped
subscribe token the API minted for it, and receives that session's `frame` messages. For each
matching `(embodimentId, channelId)` frame it decodes the JPEG and hands the bytes to a callback.

One `SourceSubscription` per input. Auto-reconnects with backoff. Filters to the subscribed channel
so multi-display source sessions only feed the channel the service was pointed at.
"""

from __future__ import annotations

import asyncio
import base64
import json
from typing import Awaitable, Callable

import websockets


def _decode_frame_url(url: str) -> bytes | None:
    if url.startswith("data:"):
        head, _, payload = url.partition(",")
        if ";base64" in head:
            try:
                return base64.b64decode(payload)
            except Exception:
                return None
        return payload.encode("utf-8")
    return None  # external URLs are fetched by the caller if needed; live frames are data: URLs


class SourceSubscription:
    def __init__(
        self,
        *,
        control_base: str,
        source_thread_id: str,
        embodiment_id: str,
        channel_id: str,
        token: str,
        on_frame: Callable[[bytes], Awaitable[None]],
    ) -> None:
        self.control_base = control_base.rstrip("/")
        self.source_thread_id = source_thread_id
        self.embodiment_id = embodiment_id
        self.channel_id = channel_id
        self.token = token
        self.on_frame = on_frame
        self.frames_seen = 0

    def ws_url(self) -> str:
        base = self.control_base.replace("https://", "wss://").replace("http://", "ws://")
        # Viewer connect to the source session DO (same endpoint the web app uses), role=viewer.
        return f"{base}/rt/run/{self.source_thread_id}?role=viewer&token={self.token}"

    async def run(self) -> None:
        async for ws in websockets.connect(self.ws_url(), user_agent_header="commandagi-runtime/1.0", ping_interval=20, max_size=16 * 1024 * 1024):
            try:
                async for raw in ws:
                    try:
                        msg = json.loads(raw)
                    except json.JSONDecodeError:
                        continue
                    if msg.get("t") != "frame":
                        continue
                    if msg.get("embodimentId") != self.embodiment_id or msg.get("channelId") != self.channel_id:
                        continue
                    data = _decode_frame_url(str(msg.get("url", "")))
                    if data:
                        self.frames_seen += 1
                        await self.on_frame(data)
            except websockets.ConnectionClosed:
                await asyncio.sleep(2)
