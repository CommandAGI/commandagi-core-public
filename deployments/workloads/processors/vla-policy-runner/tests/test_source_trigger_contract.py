from __future__ import annotations

import json
import os
import sys
import types
import unittest
from unittest.mock import patch

os.environ.setdefault(
    "COMMANDAGI_CONTROL_URL", "https://api.example/v1/rt/run/thread-1"
)
os.environ.setdefault("COMMANDAGI_TOKEN", "test-token")
os.environ.setdefault("COMMANDAGI_EMBODIMENT_ID", "vla-1")

if "websockets" not in sys.modules:
    websockets_stub = types.ModuleType("websockets")
    websockets_stub.ConnectionClosed = RuntimeError
    sys.modules["websockets"] = websockets_stub

from vla import main as runtime
from vla.subscribe import _message_targets_source


class FakeSocket:
    def __init__(self) -> None:
        self.sent: list[dict] = []

    async def send(self, payload: str) -> None:
        self.sent.append(json.loads(payload))


class VLASourceTriggerContractTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.identity = patch.object(runtime, "EMBODIMENT_ID", "vla-1")
        self.identity.start()
        self.previous_gate = runtime.source_trigger_gate
        runtime.source_trigger_gate = runtime.SourceTriggerGate()
        self.previous_frame_origin = runtime.state.get("frame_origin")
        self.previous_frame_artifact = runtime.state.get("frame_artifact")

    def tearDown(self) -> None:
        runtime.state["frame_origin"] = self.previous_frame_origin
        runtime.state["frame_artifact"] = self.previous_frame_artifact
        runtime.source_trigger_gate = self.previous_gate
        self.identity.stop()

    async def test_policy_v1_uses_shared_matcher_and_preserves_exact_camera_origin(
        self,
    ) -> None:
        origin = {
            "source": {"embodimentId": "phone", "channelId": "rear"},
            "ref": ".commandagi/cameras/phone/rear.stream#7",
            "seq": 7,
            "at": 100,
        }
        runtime.state["frame_origin"] = origin
        runtime.state["frame_artifact"] = {
            "url": "data:image/jpeg;base64,ZXhhY3Q=",
            "kind": "visual",
            "format": "image/jpeg",
        }
        runtime._apply_source_config(
            {
                "type": "config",
                "triggers": [
                    {
                        "id": "policy-state",
                        "enabled": True,
                        "plane": "control",
                        "condition": {
                            "kind": "on_match",
                            "source": {"embodimentId": "vla-1", "channelId": "policy"},
                            "where": {"op": "exists", "path": "/control/schema"},
                        },
                        "effect": {"kind": "wake_agent"},
                    }
                ],
            }
        )
        socket = FakeSocket()
        await runtime._publish_now(socket, strict=True)
        published = socket.sent[-1]
        self.assertEqual(published["firedTriggerIds"], ["policy-state"])
        self.assertEqual(published["evaluatedTriggerIds"], ["policy-state"])
        self.assertEqual(published["origins"], [origin])
        self.assertEqual(
            published["originArtifacts"][0]["url"],
            runtime.state["frame_artifact"]["url"],
        )

    def test_source_config_is_exact_and_malformed_replacement_clears_stale_rules(
        self,
    ) -> None:
        def trigger(embodiment_id: str) -> dict:
            return {
                "id": "clock",
                "enabled": True,
                "plane": "control",
                "condition": {"kind": "periodic", "everyMs": 100},
                "effect": {
                    "kind": "sample",
                    "source": {"embodimentId": embodiment_id, "channelId": "policy"},
                    "into": {"kind": "agent"},
                },
            }

        runtime._apply_source_config({"type": "config", "triggers": [trigger("other")]})
        self.assertFalse(runtime.source_trigger_gate.has_gate("policy"))
        runtime._apply_source_config({"type": "config", "triggers": [trigger("vla-1")]})
        self.assertTrue(runtime.source_trigger_gate.has_gate("policy"))
        runtime._apply_source_config({"type": "config", "triggers": None})
        self.assertFalse(runtime.source_trigger_gate.has_gate("policy"))

    def test_viewer_frame_requires_and_preserves_exact_ref_seq_and_time(self) -> None:
        message = {
            "t": "frame",
            "embodimentId": "phone",
            "channelId": "rear",
            "ref": ".commandagi/cameras/phone/rear.stream#7",
            "seq": 7,
            "at": 100,
            "url": "data:image/jpeg;base64,ZXhhY3Q=",
        }
        identity = runtime._source_frame_identity(message, "phone", "rear")
        self.assertIsNotNone(identity)
        self.assertEqual(identity[0]["ref"], message["ref"])
        for missing in ("ref", "seq", "at"):
            with self.subTest(missing=missing):
                self.assertIsNone(
                    runtime._source_frame_identity(
                        {
                            key: value
                            for key, value in message.items()
                            if key != missing
                        },
                        "phone",
                        "rear",
                    )
                )

    def test_viewer_subscription_matches_the_embodiment_and_channel(self) -> None:
        self.assertTrue(
            _message_targets_source(
                {"embodimentId": "camera", "channelId": "rgb"}, "camera", "rgb"
            )
        )
        self.assertFalse(
            _message_targets_source(
                {"embodimentId": "other", "channelId": "rgb"}, "camera", "rgb"
            )
        )
        self.assertFalse(
            _message_targets_source(
                {"deviceId": "camera", "channelId": "rgb"}, "camera", "rgb"
            )
        )

    def test_unbounded_policy_payload_is_refused_before_send(self) -> None:
        with patch.dict(
            runtime.state, {"instruction": "x" * runtime.MAX_POLICY_OBSERVATION_BYTES}
        ):
            with self.assertRaises(ValueError):
                runtime._policy_data_message()


if __name__ == "__main__":
    unittest.main()
