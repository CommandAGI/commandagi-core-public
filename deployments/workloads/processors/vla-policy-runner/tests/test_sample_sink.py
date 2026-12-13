from __future__ import annotations

import asyncio
import base64
import io
import json
import os
import sys
import types
import unittest
from unittest.mock import AsyncMock, patch

from PIL import Image

os.environ.setdefault(
    "COMMANDAGI_CONTROL_URL", "https://api.example/v1/rt/run/thread-1"
)
os.environ.setdefault("COMMANDAGI_TOKEN", "test-token")
os.environ.setdefault("COMMANDAGI_EMBODIMENT_ID", "vla-1")

if "websockets" not in sys.modules:
    websockets_stub = types.ModuleType("websockets")
    websockets_stub.ConnectionClosed = RuntimeError
    sys.modules["websockets"] = websockets_stub

from vla import main as runtime  # noqa: E402
from vla.sample_sink import decode_inline_frame, validate_sample_request  # noqa: E402


class FakeSocket:
    def __init__(self) -> None:
        self.sent: list[dict] = []

    async def send(self, payload: str) -> None:
        self.sent.append(json.loads(payload))


def png_bytes() -> bytes:
    output = io.BytesIO()
    Image.new("RGB", (2, 2), (10, 20, 30)).save(output, format="PNG")
    return output.getvalue()


def request(*, declared_format: str = "image/png", mime: str = "image/png") -> dict:
    return {
        "type": "sample",
        "requestId": "sample-1",
        "embodimentId": "vla-1",
        "sinkId": "frames",
        "artifact": {
            "source": {"embodimentId": "phone-1", "channelId": "rear"},
            "ref": ".commandagi/computers/phone-1/rear.stream#19",
            "url": f"data:{mime};base64,"
            + base64.b64encode(png_bytes()).decode("ascii"),
            "artifactKind": "frame",
            "artifactFormat": declared_format,
            "capturedAt": 1234,
            "seq": 19,
        },
    }


class VLASampleSinkTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.identity = patch.object(runtime, "EMBODIMENT_ID", "vla-1")
        self.available = patch.object(
            runtime.policy_mod, "available", return_value=True
        )
        self.identity.start()
        self.available.start()

    def tearDown(self) -> None:
        self.available.stop()
        self.identity.stop()

    def test_declaration_is_exact_and_only_exists_for_an_executable_backend(
        self,
    ) -> None:
        sinks = runtime._sample_sinks()
        self.assertEqual(len(sinks), 1)
        self.assertEqual(sinks[0]["sinkId"], "frames")
        self.assertEqual(sinks[0]["maxInFlight"], 4)
        self.assertIn(
            {"artifactKind": "frame", "artifactFormat": "image/png"},
            sinks[0]["accepts"],
        )
        with patch.object(runtime.policy_mod, "available", return_value=False):
            self.assertEqual(runtime._sample_sinks(), [])

    async def test_success_follows_decode_and_preserves_exact_causal_origin(
        self,
    ) -> None:
        previous = {
            key: runtime.state[key]
            for key in (
                "latest_jpeg",
                "frame_at",
                "frame_received_at",
                "frame_sha1",
                "frame_origin",
                "frame_artifact",
            )
        }
        try:
            sample, refusal = validate_sample_request(
                request(), "vla-1", runtime._sample_sinks()
            )
            self.assertIsNone(refusal)
            assert sample is not None
            result = await runtime._consume_sample(sample)
            self.assertEqual(result["result"], {"ok": True})
            self.assertEqual(runtime.state["latest_jpeg"], png_bytes())
            self.assertEqual(runtime.state["frame_at"], 1234)
            self.assertEqual(
                runtime.state["frame_origin"],
                {
                    "source": {"embodimentId": "phone-1", "channelId": "rear"},
                    "ref": ".commandagi/computers/phone-1/rear.stream#19",
                    "at": 1234,
                    "seq": 19,
                },
            )
        finally:
            runtime.state.update(previous)

    async def test_declared_or_reported_format_mismatch_is_a_correlated_refusal(
        self,
    ) -> None:
        for candidate in (
            request(declared_format="image/jpeg"),
            request(mime="image/jpeg"),
        ):
            with self.subTest(candidate=candidate):
                sample, refusal = validate_sample_request(
                    candidate, "vla-1", runtime._sample_sinks()
                )
                self.assertIsNone(refusal)
                assert sample is not None
                result = await runtime._consume_sample(sample)
                self.assertFalse(result["result"]["ok"])
                self.assertEqual(result["result"]["code"], "refused")

    async def test_full_queue_returns_exact_correlated_backpressure(self) -> None:
        previous_queue = runtime.sample_queue
        runtime.sample_queue = asyncio.Queue(maxsize=runtime.SAMPLE_MAX_IN_FLIGHT)
        socket = FakeSocket()
        try:
            sample, refusal = validate_sample_request(
                request(), "vla-1", runtime._sample_sinks()
            )
            self.assertIsNone(refusal)
            assert sample is not None
            for _ in range(runtime.SAMPLE_MAX_IN_FLIGHT):
                runtime.sample_queue.put_nowait((socket, sample))
            await runtime._enqueue_sample(socket, request())
            self.assertEqual(socket.sent[-1]["requestId"], "sample-1")
            self.assertEqual(socket.sent[-1]["embodimentId"], "vla-1")
            self.assertEqual(socket.sent[-1]["sinkId"], "frames")
            self.assertEqual(socket.sent[-1]["result"]["code"], "backpressure")
        finally:
            runtime.sample_queue = previous_queue

    async def test_worker_emits_only_an_explicit_correlated_processor_receipt(
        self,
    ) -> None:
        previous_queue = runtime.sample_queue
        runtime.sample_queue = asyncio.Queue(maxsize=runtime.SAMPLE_MAX_IN_FLIGHT)
        socket = FakeSocket()
        try:
            sample, refusal = validate_sample_request(
                request(), "vla-1", runtime._sample_sinks()
            )
            self.assertIsNone(refusal)
            assert sample is not None
            with patch.object(
                runtime,
                "_consume_sample",
                AsyncMock(
                    return_value={
                        "type": "sample_result",
                        "requestId": "sample-1",
                        "embodimentId": "vla-1",
                        "sinkId": "frames",
                        "result": {"ok": True},
                    }
                ),
            ):
                runtime.sample_queue.put_nowait((socket, sample))
                worker = asyncio.create_task(runtime._sample_worker())
                await runtime.sample_queue.join()
                worker.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await worker
            self.assertEqual(
                socket.sent,
                [
                    {
                        "type": "sample_result",
                        "requestId": "sample-1",
                        "embodimentId": "vla-1",
                        "sinkId": "frames",
                        "result": {"ok": True},
                    }
                ],
            )
        finally:
            runtime.sample_queue = previous_queue

    def test_viewer_ingress_uses_the_same_mime_and_decode_validation(self) -> None:
        url = request()["artifact"]["url"]
        self.assertEqual(decode_inline_frame(url), png_bytes())
        self.assertIsNone(
            decode_inline_frame(url.replace("image/png", "image/jpeg", 1))
        )
        self.assertIsNone(decode_inline_frame("data:image/png;base64,bm90LWEtcG5n"))


if __name__ == "__main__":
    unittest.main()
