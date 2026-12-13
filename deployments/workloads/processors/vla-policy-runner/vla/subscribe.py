"""Input subscription — consume a source session's camera stream as an authenticated viewer.

The genuinely-new service capability: a service must *subscribe* to another device's channel as
its INPUT. Rather than invent DO-to-DO plumbing, the runtime reuses the exact viewer broadcast the
web app uses — it opens a viewer WebSocket to the source session's Durable Object with a scoped
subscribe token the API minted for it, and receives that session's media `frame` and structured
`data` messages. Camera bytes and pose/joints/proprio JSON stay distinct and retain their source
metadata.

One `SourceSubscription` per input. Auto-reconnects with backoff. Filters to the subscribed channel
so multi-display source sessions only feed the channel the service was pointed at.
"""

from __future__ import annotations

import asyncio
import json
from typing import Awaitable, Callable

import websockets

from .contract import decode_json_url
from .sample_sink import decode_inline_frame


def _message_targets_source(
    message: object, embodiment_id: str, channel_id: str
) -> bool:
    """Match the viewer address (embodiment and channel)."""
    return (
        isinstance(message, dict)
        and message.get("embodimentId") == embodiment_id
        and message.get("channelId") == channel_id
    )


def _decode_frame_url(url: str) -> bytes | None:
    return decode_inline_frame(url)


def _decode_json_url(url: str) -> dict | None:
    return decode_json_url(url)


class SourceSubscription:
    def __init__(
        self,
        *,
        control_base: str,
        source_thread_id: str,
        embodiment_id: str,
        channel_id: str,
        token: str,
        on_frame: Callable[[bytes, dict], Awaitable[None]] | None = None,
        on_data: Callable[[dict, dict], Awaitable[None]] | None = None,
    ) -> None:
        self.control_base = control_base.rstrip("/")
        self.source_thread_id = source_thread_id
        self.embodiment_id = embodiment_id
        self.channel_id = channel_id
        self.token = token
        self.on_frame = on_frame
        self.on_data = on_data
        self.frames_seen = 0

    def ws_url(self) -> str:
        base = self.control_base.replace("https://", "wss://").replace(
            "http://", "ws://"
        )
        # Viewer connect to the source session DO (same endpoint the web app uses), role=viewer.
        return f"{base}/rt/run/{self.source_thread_id}?role=viewer&token={self.token}"

    async def run(self) -> None:
        async for ws in websockets.connect(
            self.ws_url(),
            user_agent_header="commandagi-runtime/1.0",
            ping_interval=20,
            max_size=16 * 1024 * 1024,
        ):
            try:
                async for raw in ws:
                    try:
                        msg = json.loads(raw)
                    except json.JSONDecodeError:
                        continue
                    if not _message_targets_source(
                        msg, self.embodiment_id, self.channel_id
                    ):
                        continue
                    if msg.get("t") == "frame" and self.on_frame is not None:
                        data = _decode_frame_url(str(msg.get("url", "")))
                        if not data:
                            continue
                        self.frames_seen += 1
                        await self.on_frame(data, msg)
                    elif msg.get("t") == "data" and self.on_data is not None:
                        document = _decode_json_url(str(msg.get("url", "")))
                        if document is not None:
                            self.frames_seen += 1
                            await self.on_data(document, msg)
            except websockets.ConnectionClosed:
                await asyncio.sleep(2)
