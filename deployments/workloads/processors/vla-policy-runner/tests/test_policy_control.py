from __future__ import annotations

import json
import unittest

from vla.policy_control import (
    MAX_INSTRUCTION_CHARS,
    POLICY_CHANNEL_ID,
    SET_POLICY_ACTION,
    control_declaration,
    dispatch_control,
    normalize_policy_payload,
    parse_control_envelope,
)


def envelope(payload: object, **changes: object) -> dict:
    value = {
        "type": "control",
        "embodimentId": "vla-1",
        "channelId": POLICY_CHANNEL_ID,
        "action": SET_POLICY_ACTION,
        "payload": payload,
        "requestId": "request-1",
    }
    value.update(changes)
    return value


class PolicyControlContractTests(unittest.TestCase):
    def test_declares_one_exact_action_with_bounded_action_keyed_schema(self) -> None:
        declaration = control_declaration("vla-1")
        self.assertEqual(declaration["embodimentId"], "vla-1")
        self.assertEqual(len(declaration["controls"]), 1)
        control = declaration["controls"][0]
        self.assertEqual(control["channelId"], POLICY_CHANNEL_ID)
        self.assertEqual(control["actions"], [SET_POLICY_ACTION])
        self.assertEqual(set(control["payloadSchema"]), {SET_POLICY_ACTION})
        schema = control["payloadSchema"][SET_POLICY_ACTION]
        self.assertEqual(schema["required"], ["instruction", "paused"])
        self.assertFalse(schema["additionalProperties"])
        self.assertLess(len(json.dumps(schema)), 4_096)

    def test_validates_and_snapshots_the_semantic_payload(self) -> None:
        original = {
            "channelId": POLICY_CHANNEL_ID,
            "instruction": "pick up the block",
            "paused": False,
            "checkpoint": {
                "id": "ckpt-1",
                "name": "arm policy",
                "backend": "smolvla",
                "source": "hf:example/model",
            },
            "limits": {
                "maxRate": 0.5,
                "watchdogSec": 2,
                "workspace": [{"name": "arm", "lo": -0.5, "hi": 0.75}],
            },
        }
        normalized, error = normalize_policy_payload(original)
        self.assertIsNone(error)
        self.assertNotIn("channelId", normalized)
        self.assertEqual(normalized["limits"]["workspace"][0]["hi"], 0.75)
        original["limits"]["workspace"][0]["hi"] = 99
        self.assertEqual(normalized["limits"]["workspace"][0]["hi"], 0.75)

    def test_fails_closed_on_unbounded_or_undeclared_payloads(self) -> None:
        invalid = [
            {"instruction": "x" * (MAX_INSTRUCTION_CHARS + 1), "paused": False},
            {"instruction": "x", "paused": 0},
            {"instruction": "x", "paused": False, "mystery": True},
            {"instruction": "x", "paused": False, "limits": {"maxRate": float("nan")}},
            {"instruction": "x", "paused": False, "limits": {"maxRate": 10**400}},
            {
                "instruction": "x",
                "paused": False,
                "limits": {
                    "workspace": [
                        {"name": "joint", "lo": 1, "hi": 0},
                    ]
                },
            },
            {
                "instruction": "x",
                "paused": False,
                "checkpoint": {"backend": "invented"},
            },
        ]
        for payload in invalid:
            with self.subTest(payload=payload):
                normalized, error = normalize_policy_payload(payload)
                self.assertIsNone(normalized)
                self.assertIsInstance(error, str)

    def test_requires_exact_embodiment_channel_action_and_request(self) -> None:
        payload = {"instruction": "go", "paused": False}
        cases = [
            envelope(payload, embodimentId="other"),
            envelope(payload, channelId="other"),
            envelope(payload, action="undeclared"),
            envelope(payload, requestId=""),
            envelope({**payload, "channelId": "other"}),
        ]
        for message in cases:
            with self.subTest(message=message):
                _, update, error = parse_control_envelope(message, "vla-1")
                self.assertIsNone(update)
                self.assertIsInstance(error, str)

    def test_only_set_policy_is_declared(self) -> None:
        self.assertEqual(control_declaration("vla-1")["controls"][0]["actions"], ["set_policy"])

class PolicyControlDispatchTests(unittest.IsolatedAsyncioTestCase):
    async def test_success_is_correlated_only_after_apply_and_publication(self) -> None:
        events: list[object] = []

        async def apply(update: dict) -> dict:
            events.append(("apply", update))
            return {"paused": update["paused"]}

        async def publish() -> None:
            events.append("publish")

        async def send(message: dict) -> None:
            events.append(("send", message))

        handled = await dispatch_control(
            envelope({"instruction": "go", "paused": False}),
            embodiment_id="vla-1",
            apply=apply,
            publish_current=publish,
            send=send,
        )
        self.assertTrue(handled)
        self.assertEqual([event[0] if isinstance(event, tuple) else event for event in events], ["apply", "publish", "send"])
        result = events[-1][1]
        self.assertEqual(result["requestId"], "request-1")
        self.assertEqual(result["action"], SET_POLICY_ACTION)
        self.assertEqual(result["result"], {"ok": True, "paused": False})

    async def test_validation_and_application_failures_return_negative_results(self) -> None:
        sent: list[dict] = []
        published = 0

        async def apply(_update: dict) -> dict:
            raise RuntimeError("backend unavailable")

        async def publish() -> None:
            nonlocal published
            published += 1

        async def send(message: dict) -> None:
            sent.append(message)

        await dispatch_control(
            envelope({"instruction": "go", "paused": False}),
            embodiment_id="vla-1",
            apply=apply,
            publish_current=publish,
            send=send,
        )
        self.assertFalse(sent[-1]["result"]["ok"])
        self.assertIn("backend unavailable", sent[-1]["result"]["error"])
        self.assertEqual(published, 0)

        await dispatch_control(
            envelope({"instruction": "go", "paused": "no"}, requestId="request-2"),
            embodiment_id="vla-1",
            apply=apply,
            publish_current=publish,
            send=send,
        )
        self.assertEqual(sent[-1]["requestId"], "request-2")
        self.assertFalse(sent[-1]["result"]["ok"])
        self.assertEqual(published, 0)

    async def test_publication_failure_cannot_produce_a_positive_ack(self) -> None:
        sent: list[dict] = []

        async def apply(_update: dict) -> dict:
            return {"paused": False}

        async def publish() -> None:
            raise OSError("socket closed")

        async def send(message: dict) -> None:
            sent.append(message)

        await dispatch_control(
            envelope({"instruction": "go", "paused": False}),
            embodiment_id="vla-1",
            apply=apply,
            publish_current=publish,
            send=send,
        )
        self.assertFalse(sent[-1]["result"]["ok"])
        self.assertIn("socket closed", sent[-1]["result"]["error"])

    async def test_non_control_messages_invoke_no_control_callback(self) -> None:
        async def never(*_args, **_kwargs):
            self.fail("non-control input must not invoke a control callback")

        self.assertFalse(
            await dispatch_control(
                {"type": "policy", "instruction": "go"},
                embodiment_id="vla-1",
                apply=never,
                publish_current=never,
                send=never,
            )
        )


if __name__ == "__main__":
    unittest.main()
