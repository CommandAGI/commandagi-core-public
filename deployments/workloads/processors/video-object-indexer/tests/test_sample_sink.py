import asyncio
import base64
import json
import unittest
from unittest.mock import AsyncMock, patch

import semantic_video.runtime as runtime
from commandagi_sample_sink import success_result, validate_sample_request


class FakeSocket:
    def __init__(self):
        self.sent = []

    async def send(self, payload):
        self.sent.append(json.loads(payload))


def request(*, artifact_format=None):
    return {
        "type": "sample",
        "requestId": "sample-1",
        "embodimentId": "perception-service",
        "sinkId": "perceive",
        "artifact": {
            "source": {"embodimentId": "camera", "channelId": "rgb"},
            "ref": ".commandagi/cameras/camera/rgb.stream#7",
            "url": "data:image/jpeg;base64," + base64.b64encode(b"jpeg").decode(),
            "artifactKind": "frame" if artifact_format is None else "visual",
            "artifactFormat": artifact_format,
            "capturedAt": 100,
            "seq": 7,
        },
    }


class SemanticVideoSampleSinkTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.identity = patch.object(runtime, "EMBODIMENT_ID", "perception-service")
        self.identity.start()

    def tearDown(self):
        self.identity.stop()

    def test_declaration_names_only_concrete_decodable_representations(self):
        processor = runtime.Runtime()
        processor._detector_ok = True
        specs = processor._sample_sinks()
        self.assertEqual(specs[0]["sinkId"], "perceive")
        self.assertEqual(specs[0]["maxInFlight"], 4)
        self.assertIn(
            {"artifactKind": "frame", "artifactFormat": None},
            specs[0]["accepts"],
        )
        self.assertNotIn(
            {"artifactKind": "audio", "artifactFormat": None},
            specs[0]["accepts"],
        )

    async def test_queue_full_returns_correlated_backpressure(self):
        processor = runtime.Runtime()
        processor._detector_ok = True
        socket = FakeSocket()
        sample, refusal = validate_sample_request(
            request(), "perception-service", processor._sample_sinks()
        )
        self.assertIsNone(refusal)
        assert sample is not None
        for _ in range(runtime._SAMPLE_MAX_IN_FLIGHT):
            processor._sample_queue.put_nowait((socket, sample))
        await processor._enqueue_sample(socket, request())
        self.assertEqual(socket.sent[-1]["type"], "sample_result")
        self.assertEqual(socket.sent[-1]["requestId"], "sample-1")
        self.assertEqual(socket.sent[-1]["embodimentId"], "perception-service")
        self.assertEqual(socket.sent[-1]["sinkId"], "perceive")
        self.assertEqual(socket.sent[-1]["result"]["code"], "backpressure")

    async def test_one_shot_preserves_origin_and_validates_detected_mime(self):
        processor = runtime.Runtime()
        processor._detector_ok = True
        sample, refusal = validate_sample_request(
            request(artifact_format="image/jpeg"),
            "perception-service",
            processor._sample_sinks(),
        )
        self.assertIsNone(refusal)
        assert sample is not None
        processor._on_frame = AsyncMock(return_value=True)
        jpeg = b"\xff\xd8\xffminimal"
        with patch.object(
            runtime, "_load_frame_url", return_value=(jpeg, "image/jpeg")
        ):
            result = await processor._consume_sample(FakeSocket(), sample)
        self.assertEqual(result["result"], {"ok": True})
        observation = processor._on_frame.await_args.args[1]
        self.assertEqual(observation.origin["ref"], sample.artifact["ref"])
        self.assertEqual(observation.origin["seq"], 7)
        self.assertEqual(observation.origin["at"], 100)
        self.assertTrue(processor._on_frame.await_args.kwargs["force"])

        processor._on_frame.reset_mock()
        with patch.object(runtime, "_load_frame_url", return_value=(jpeg, "image/png")):
            mismatch = await processor._consume_sample(FakeSocket(), sample)
        self.assertEqual(mismatch["result"]["code"], "refused")
        processor._on_frame.assert_not_awaited()

    async def test_worker_emits_only_the_processor_result_with_exact_correlation(self):
        processor = runtime.Runtime()
        processor._detector_ok = True
        socket = FakeSocket()
        sample, _ = validate_sample_request(
            request(), "perception-service", processor._sample_sinks()
        )
        assert sample is not None
        processor._consume_sample = AsyncMock(return_value=success_result(sample))
        processor._sample_queue.put_nowait((socket, sample))
        worker = asyncio.create_task(processor._sample_worker(socket))
        await processor._sample_queue.join()
        worker.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await worker
        self.assertEqual(
            socket.sent,
            [
                {
                    "type": "sample_result",
                    "requestId": "sample-1",
                    "embodimentId": "perception-service",
                    "sinkId": "perceive",
                    "result": {"ok": True},
                }
            ],
        )

    async def test_detector_failure_withdraws_the_live_sink(self):
        processor = runtime.Runtime()
        processor._detector_ok = True
        source_id = 'sample:["camera","rgb"]'
        processor.states[source_id] = runtime.SourceState(source_id, processor.policy)
        socket = FakeSocket()
        observation = runtime.SourceObservation(
            blob=b"encoded",
            origin={
                "source": {"embodimentId": "camera", "channelId": "rgb"},
                "ref": ".commandagi/cameras/camera/rgb.stream#7",
                "at": 100,
                "seq": 7,
            },
            artifact_url="data:image/jpeg;base64,/9j/",
            artifact_kind="frame",
            artifact_format="image/jpeg",
        )
        with (
            patch.object(runtime, "_decode_rgb", return_value=object()),
            patch.object(
                processor.states[source_id],
                "ingest_frame",
                side_effect=RuntimeError("offline"),
            ),
        ):
            processed = await processor._on_frame(
                source_id, observation, socket, force=True
            )
        self.assertFalse(processed)
        self.assertEqual(processor._sample_sinks(), [])
        self.assertIn({"type": "sample_sinks", "sinks": []}, socket.sent)


if __name__ == "__main__":
    unittest.main()
