import json
import unittest
from unittest.mock import patch

from semantic_video import runtime


class FakeSocket:
    def __init__(self):
        self.sent = []

    async def send(self, payload):
        self.sent.append(json.loads(payload))


def observation():
    return runtime.SourceObservation(
        blob=b"frame",
        origin={
            "source": {"embodimentId": "camera", "channelId": "rgb"},
            "ref": ".commandagi/cameras/camera/rgb.stream#7",
            "seq": 7,
            "at": 100,
        },
        artifact_url="data:image/jpeg;base64,ZXhhY3Q=",
        artifact_kind="visual",
        artifact_format="image/jpeg",
    )


class SemanticVideoSourceTriggerTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.identity = patch.object(runtime, "EMBODIMENT_ID", "perception-service")
        self.identity.start()

    def tearDown(self):
        self.identity.stop()

    async def test_real_objecttrack_shape_uses_shared_generic_matcher(self):
        processor = runtime.Runtime()
        processor._apply_config(
            {
                "type": "config",
                "triggers": [
                    {
                        "id": "forklift",
                        "enabled": True,
                        "plane": "control",
                        "condition": {
                            "kind": "on_match",
                            "source": {
                                "embodimentId": "perception-service",
                                "channelId": "objects",
                            },
                            "select": "/*",
                            "where": {
                                "op": "eq",
                                "path": "/label",
                                "value": "forklift",
                            },
                            "transition": "enter",
                        },
                        "effect": {"kind": "wake_agent"},
                    }
                ],
            }
        )
        payload = runtime._derived_data_message(
            channel_id="objects",
            kind="objects",
            format="objecttrack1",
            value=[{"id": "track-1", "label": "forklift"}],
            source=observation(),
            at=101,
        )
        socket = FakeSocket()
        self.assertTrue(await processor._send_data(socket, payload))
        self.assertEqual(socket.sent[-1]["firedTriggerIds"], ["forklift"])
        self.assertEqual(socket.sent[-1]["evaluatedTriggerIds"], ["forklift"])
        self.assertEqual(
            socket.sent[-1]["origins"][0]["ref"], observation().origin["ref"]
        )

    def test_foreign_and_malformed_config_cannot_leave_authority_installed(self):
        processor = runtime.Runtime()
        trigger = lambda embodiment: {
            "id": "clock",
            "enabled": True,
            "plane": "control",
            "condition": {"kind": "periodic", "everyMs": 100},
            "effect": {
                "kind": "sample",
                "source": {"embodimentId": embodiment, "channelId": "events"},
                "into": {"kind": "agent"},
            },
        }
        processor._apply_config({"type": "config", "triggers": [trigger("other")]})
        self.assertFalse(processor._source_gate.has_gate("events"))
        processor._apply_config(
            {"type": "config", "triggers": [trigger("perception-service")]}
        )
        self.assertTrue(processor._source_gate.has_gate("events"))
        processor._apply_config({"type": "config", "triggers": None})
        self.assertFalse(processor._source_gate.has_gate("events"))

    def test_oversized_structured_outputs_fail_closed_before_transport(self):
        self.assertIsNone(
            runtime._derived_data_message(
                channel_id="events",
                kind="events",
                format="temporalevent1",
                value={"payload": "x" * (runtime._MAX_STRUCTURED_OUTPUT_BYTES + 1)},
                source=observation(),
            )
        )


if __name__ == "__main__":
    unittest.main()
