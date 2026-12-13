import asyncio
import base64
import json
import sys
import types
import unittest
from unittest.mock import AsyncMock, patch

import stt.runtime as runtime
from commandagi_sample_sink import validate_sample_request


class FakeSocket:
    def __init__(self):
        self.sent = []

    async def send(self, payload):
        self.sent.append(json.loads(payload))


class FailDataSocket(FakeSocket):
    async def send(self, payload):
        decoded = json.loads(payload)
        if decoded.get("type") == "data":
            raise OSError("disconnected")
        self.sent.append(decoded)


class OneViewerConnection:
    def __init__(self, message):
        self.message = message
        self.connected = False

    def __aiter__(self):
        return self

    async def __anext__(self):
        if self.connected:
            raise StopAsyncIteration
        self.connected = True

        async def messages():
            yield json.dumps(self.message)

        return messages()


def request(*, artifact_format="opus", mime="audio/webm"):
    encoded = b"\x1aE\xdf\xa3webm-header-A_OPUS-audio"
    return {
        "type": "sample",
        "requestId": "sample-1",
        "embodimentId": "stt-service",
        "sinkId": "transcribe",
        "artifact": {
            "source": {"embodimentId": "microphone", "channelId": "audio"},
            "ref": ".commandagi/cameras/microphone/audio.stream#9",
            "url": f"data:{mime};base64," + base64.b64encode(encoded).decode(),
            "artifactKind": "audio",
            "artifactFormat": artifact_format,
            "capturedAt": 200,
            "seq": 9,
        },
    }


class SttSampleSinkTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.identity = patch.object(runtime, "EMBODIMENT_ID", "stt-service")
        self.identity.start()

    def tearDown(self):
        self.identity.stop()

    def test_declaration_matches_first_party_capture_formats_only(self):
        processor = runtime.Runtime()
        processor._backend_ready = True
        accepts = processor._sample_sinks()[0]["accepts"]
        self.assertEqual(processor._sample_sinks()[0]["maxInFlight"], 4)
        self.assertEqual(
            {(pair["artifactKind"], pair["artifactFormat"]) for pair in accepts},
            {("audio", "opus"), ("audio", "wav"), ("audio", "aac")},
        )

    async def test_queue_full_returns_exact_correlated_backpressure(self):
        processor = runtime.Runtime()
        processor._backend_ready = True
        socket = FakeSocket()
        sample, refusal = validate_sample_request(
            request(), "stt-service", processor._sample_sinks()
        )
        self.assertIsNone(refusal)
        assert sample is not None
        for _ in range(runtime.SAMPLE_MAX_IN_FLIGHT):
            processor._sample_queue.put_nowait((socket, sample))
        await processor._enqueue_sample(socket, request())
        self.assertEqual(socket.sent[-1]["type"], "sample_result")
        self.assertEqual(socket.sent[-1]["requestId"], "sample-1")
        self.assertEqual(socket.sent[-1]["embodimentId"], "stt-service")
        self.assertEqual(socket.sent[-1]["sinkId"], "transcribe")
        self.assertEqual(socket.sent[-1]["result"]["code"], "backpressure")

    async def test_representation_mime_is_checked_before_transcription(self):
        self.assertEqual(
            await runtime.resolve_audio_bytes(
                request()["artifact"]["url"], artifact_format="opus"
            ),
            b"\x1aE\xdf\xa3webm-header-A_OPUS-audio",
        )
        self.assertIsNone(
            await runtime.resolve_audio_bytes(
                request(mime="audio/wav")["artifact"]["url"],
                artifact_format="opus",
            )
        )
        self.assertIsNone(
            await runtime.resolve_audio_bytes(
                request(artifact_format="flac")["artifact"]["url"],
                artifact_format="flac",
            )
        )
        falsely_labeled = (
            "data:audio/webm;base64," + base64.b64encode(b"not-webm").decode()
        )
        self.assertIsNone(
            await runtime.resolve_audio_bytes(falsely_labeled, artifact_format="opus")
        )

    async def test_worker_emits_correlated_success_after_actual_processing(self):
        processor = runtime.Runtime()
        processor._backend_ready = True
        socket = FakeSocket()
        sample, _ = validate_sample_request(
            request(), "stt-service", processor._sample_sinks()
        )
        assert sample is not None
        processor._process_clip = AsyncMock(return_value=(True, ""))
        processor._dirty = True
        processor._sample_queue.put_nowait((socket, sample))
        worker = asyncio.create_task(processor._sample_worker(socket))
        await processor._sample_queue.join()
        worker.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await worker
        self.assertEqual(socket.sent[0]["type"], "data")
        self.assertEqual(socket.sent[0]["origins"][0]["ref"], sample.artifact["ref"])
        self.assertEqual(socket.sent[0]["origins"][0]["seq"], 9)
        self.assertEqual(
            socket.sent[0]["originArtifacts"][0]["url"], sample.artifact["url"]
        )
        self.assertEqual(
            socket.sent[-1],
            {
                "type": "sample_result",
                "requestId": "sample-1",
                "embodimentId": "stt-service",
                "sinkId": "transcribe",
                "result": {"ok": True},
            },
        )
        processor._process_clip.assert_awaited_once_with(
            socket,
            "microphone/audio",
            sample.artifact["url"],
            "opus",
        )

    def test_live_audio_identity_is_exact_and_missing_ref_fails_closed(self):
        message = {
            "t": "data",
            "embodimentId": "microphone",
            "channelId": "audio",
            "kind": "audio",
            "format": "opus",
            "ref": ".commandagi/cameras/microphone/audio.stream#9",
            "seq": 9,
            "at": 200,
            "url": request()["artifact"]["url"],
        }
        observation = runtime._source_audio_observation_from_message(
            message, embodiment_id="microphone", channel_id="audio"
        )
        self.assertIsNotNone(observation)
        self.assertEqual(observation.origin["ref"], message["ref"])
        self.assertEqual(observation.origin["seq"], 9)
        self.assertIsNone(
            runtime._source_audio_observation_from_message(
                {key: value for key, value in message.items() if key != "ref"},
                embodiment_id="microphone",
                channel_id="audio",
            )
        )
        self.assertIsNone(
            runtime._source_audio_observation_from_message(
                {**message, "embodimentId": "other"},
                embodiment_id="microphone",
                channel_id="audio",
            )
        )
        for override in ({"ref": " "}, {"at": -1}, {"seq": 2**53}):
            self.assertIsNone(
                runtime._source_audio_observation_from_message(
                    {**message, **override},
                    embodiment_id="microphone",
                    channel_id="audio",
                )
            )

    async def test_subscription_delivers_the_viewer_envelope_with_its_ref(
        self,
    ):
        message = {
            "t": "data",
            "embodimentId": "microphone",
            "channelId": "audio",
            "kind": "audio",
            "format": "opus",
            "ref": ".commandagi/cameras/microphone/audio.stream#9",
            "seq": 9,
            "at": 200,
            "url": request()["artifact"]["url"],
        }
        callback = AsyncMock()
        connection = OneViewerConnection(message)
        fake_websockets = types.SimpleNamespace(
            connect=lambda *_args, **_kwargs: connection,
            ConnectionClosed=RuntimeError,
        )
        subscription = runtime.AudioSubscription(
            control_base="https://api.example",
            source_thread_id="source-thread",
            embodiment_id="microphone",
            channel_id="audio",
            token="viewer-token",
            on_clip=callback,
        )
        with patch.dict(sys.modules, {"websockets": fake_websockets}):
            await subscription.run()
        callback.assert_awaited_once()
        self.assertEqual(callback.await_args.args[0].origin["ref"], message["ref"])

    async def test_real_transcript_shape_drives_text_keyword_trigger(self):
        processor = runtime.Runtime()
        processor.transcript.segments.append(
            runtime.TranscriptSegment(
                t=1,
                text="please make an EMERGENCY STOP",
                source="microphone/audio",
            )
        )
        processor._dirty = True
        processor._apply_config(
            {
                "type": "config",
                "triggers": [
                    {
                        "id": "spoken-stop",
                        "enabled": True,
                        "plane": "control",
                        "condition": {
                            "kind": "on_match",
                            "source": {
                                "embodimentId": "stt-service",
                                "channelId": "transcript",
                            },
                            "where": {
                                "op": "text_contains",
                                "path": "/text",
                                "value": "emergency stop",
                            },
                            "transition": "enter",
                        },
                        "effect": {"kind": "wake_agent"},
                    }
                ],
            }
        )
        socket = FakeSocket()
        self.assertTrue(await processor._publish_transcript(socket))
        self.assertEqual(socket.sent[-1]["firedTriggerIds"], ["spoken-stop"])
        self.assertEqual(socket.sent[-1]["evaluatedTriggerIds"], ["spoken-stop"])
        processor._apply_config({"type": "config", "triggers": None})
        processor._dirty = True
        self.assertTrue(await processor._publish_transcript(socket))
        self.assertNotIn("firedTriggerIds", socket.sent[-1])

    async def test_sample_success_is_not_reported_when_derived_publish_did_not_cross(
        self,
    ):
        processor = runtime.Runtime()
        processor._backend_ready = True
        socket = FailDataSocket()
        sample, _ = validate_sample_request(
            request(), "stt-service", processor._sample_sinks()
        )
        assert sample is not None
        processor._process_clip = AsyncMock(return_value=(True, ""))
        processor._dirty = True
        processor._sample_queue.put_nowait((socket, sample))
        worker = asyncio.create_task(processor._sample_worker(socket))
        await processor._sample_queue.join()
        worker.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await worker
        self.assertEqual(socket.sent[-1]["type"], "sample_result")
        self.assertFalse(socket.sent[-1]["result"]["ok"])
        self.assertIn("publication failed", socket.sent[-1]["result"]["detail"])

    def test_rolling_transcript_stays_inside_structured_trigger_budget(self):
        processor = runtime.Runtime()
        processor.transcript.segments = [
            runtime.TranscriptSegment(t=index, text="x" * 8_000, source="mic/audio")
            for index in range(20)
        ]
        processor._trim_transcript()
        encoded = json.dumps(
            processor.transcript.to_dict(updated_at=1), separators=(",", ":")
        ).encode()
        self.assertLessEqual(len(encoded), runtime.MAX_TRANSCRIPT_JSON_BYTES)

    async def test_backend_failure_refuses_and_withdraws_the_sink(self):
        processor = runtime.Runtime()
        processor._backend_ready = True
        socket = FakeSocket()
        sample, _ = validate_sample_request(
            request(), "stt-service", processor._sample_sinks()
        )
        assert sample is not None
        with (
            patch.object(
                runtime, "resolve_audio_bytes", AsyncMock(return_value=b"audio")
            ),
            patch.object(
                runtime.transcribe,
                "transcribe_clip",
                side_effect=runtime.transcribe.ModelUnavailableError("offline"),
            ),
        ):
            processed, reason = await processor._process_clip(
                socket, "microphone/audio", sample.artifact["url"], "opus"
            )
        self.assertFalse(processed)
        self.assertIn("unavailable", reason)
        self.assertEqual(processor._sample_sinks(), [])
        self.assertIn({"type": "sample_sinks", "sinks": []}, socket.sent)

    async def test_decode_failure_is_a_refusal_not_successful_silence(self):
        processor = runtime.Runtime()
        processor._backend_ready = True
        socket = FakeSocket()
        with (
            patch.object(
                runtime, "resolve_audio_bytes", AsyncMock(return_value=b"corrupt")
            ),
            patch.object(
                runtime.transcribe,
                "transcribe_clip",
                side_effect=runtime.transcribe.ClipProcessingError("bad container"),
            ),
        ):
            processed, reason = await processor._process_clip(
                socket, "microphone/audio", request()["artifact"]["url"], "opus"
            )
        self.assertFalse(processed)
        self.assertIn("could not be decoded", reason)
        self.assertFalse(processor._degraded)


if __name__ == "__main__":
    unittest.main()
