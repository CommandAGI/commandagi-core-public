from __future__ import annotations

import json
import os
import sys
import unittest
from unittest.mock import patch

os.environ.setdefault("COMMANDAGI_CONTROL_URL", "wss://runtime-test")
os.environ.setdefault("COMMANDAGI_TOKEN", "runtime-test-token")
os.environ.setdefault("COMMANDAGI_CONTAINER_ID", "runtime-test-container")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from agent import main  # noqa: E402


class FakeWebSocket:
    def __init__(self, message: dict) -> None:
        self._messages = [json.dumps(message)]
        self.sent: list[dict] = []

    def __aiter__(self):
        return self

    async def __anext__(self) -> str:
        if not self._messages:
            raise StopAsyncIteration
        return self._messages.pop(0)

    async def send(self, raw: str) -> None:
        self.sent.append(json.loads(raw))


class AnsweringControlAcknowledgementTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self._prior_specs = main.live_control_specs
        main.live_control_specs = [
            {
                "channelId": "runtime",
                "actions": ["list_ports", "proxy_request"],
                "payloadSchema": {
                    "list_ports": {"type": "object", "additionalProperties": False},
                    "proxy_request": {
                        "type": "object",
                        "properties": {
                            "port": {
                                "type": "integer",
                                "minimum": 1,
                                "maximum": 65535,
                            }
                        },
                        "required": ["port"],
                        "additionalProperties": False,
                    },
                },
            }
        ]

    def tearDown(self) -> None:
        main.live_control_specs = self._prior_specs

    async def dispatch(self, action: str, payload: dict) -> dict:
        ws = FakeWebSocket(
            {
                "type": "control",
                "channelId": "runtime",
                "action": action,
                "payload": {"channelId": "runtime", **payload},
                "requestId": f"{action}-request",
            }
        )
        await main.handle_incoming(ws)
        replies = [
            message
            for message in ws.sent
            if message.get("type") == "action_result"
            and message.get("requestId") == f"{action}-request"
        ]
        self.assertEqual(len(replies), 1)
        return replies[0]["result"]

    async def test_list_ports_success_is_explicit_positive_execution_evidence(self) -> None:
        with patch.object(main, "_list_listening_ports", return_value=[3000, 8787]):
            result = await self.dispatch("list_ports", {})

        self.assertEqual(result, {"ok": True, "ports": [3000, 8787]})

    async def test_proxy_success_is_explicit_positive_execution_evidence(self) -> None:
        response = {
            # The transport envelope, not the helper result, owns execution acknowledgement.
            "ok": False,
            "statusCode": 204,
            "headers": {"x-test": "yes"},
            "body": "",
            "bodyEncoding": "base64",
            "truncated": False,
        }
        with patch.object(main, "_proxy_http", return_value=response):
            result = await self.dispatch("proxy_request", {"port": 3000})

        self.assertEqual(result, {**response, "ok": True})

    async def test_answering_failures_are_explicit_negative_execution_evidence(self) -> None:
        with patch.object(main, "_list_listening_ports", side_effect=RuntimeError("no proc")):
            ports = await self.dispatch("list_ports", {})
        with patch.object(main, "_proxy_http", side_effect=RuntimeError("connection refused")):
            proxy = await self.dispatch("proxy_request", {"port": 3000})

        self.assertEqual(ports["ok"], False)
        self.assertIn("no proc", ports["error"])
        self.assertEqual(proxy["ok"], False)
        self.assertEqual(proxy["statusCode"], 502)

    async def test_private_typing_reaches_input_without_echoing_success_or_error(self) -> None:
        main.live_control_specs = [{"channelId": "keyboard", "actions": ["type"], "payloadSchema": main.KEYBOARD_PAYLOAD_SCHEMAS}]
        secret = "runtime-password-sentinel"
        for failure in [False, True]:
            ws = FakeWebSocket({"type": "control", "channelId": "keyboard", "action": "type", "payload": {"text": secret, "textRef": "${env:PASSWORD}"}, "requestId": "private"})
            with patch.object(main.computer, "execute", side_effect=RuntimeError(secret) if failure else None) as execute:
                await main.handle_incoming(ws)
            execute.assert_called_once()
            self.assertEqual(execute.call_args.args[0]["text"], secret)
            self.assertNotIn(secret, json.dumps(ws.sent))
            reply = next(m for m in ws.sent if m["type"] == "action_result")
            self.assertEqual(reply["result"]["ok"], not failure)
            if not failure:
                event = next(m for m in ws.sent if m["type"] == "actuator")
                self.assertEqual(event["payload"]["text"], "${env:PASSWORD}")

    async def test_a_members_call_is_said_back_as_it_starts_and_answered_by_its_result(self) -> None:
        call = {"id": "call-1", "turn": "turn-1", "agentId": "ag_1"}
        ws = FakeWebSocket({"type": "control", "channelId": "runtime", "action": "list_ports", "payload": {"channelId": "runtime"}, "requestId": "r1", "call": call})
        with patch.object(main, "_list_listening_ports", return_value=[3000]):
            await main.handle_incoming(ws)
        self.assertEqual(
            [(m["type"], m.get("call"), m.get("running")) for m in ws.sent],
            [("actuator", call, True), ("action_result", None, None)],
        )
        # A control with no call (a person's) says no start.
        ws = FakeWebSocket({"type": "control", "channelId": "runtime", "action": "list_ports", "payload": {"channelId": "runtime"}, "requestId": "r2"})
        with patch.object(main, "_list_listening_ports", return_value=[3000]):
            await main.handle_incoming(ws)
        self.assertEqual([m["type"] for m in ws.sent], ["action_result"])

    def test_whiteboard_schema_separates_semantic_board_from_control_address(self) -> None:
        schema = main.PRESENCE_PAYLOAD_SCHEMAS["whiteboard"]
        self.assertTrue(
            main._schema_accepts(
                schema,
                {"boardChannelId": "planning-board", "op": {"op": "clear"}},
            )
        )
        self.assertFalse(main._schema_accepts(schema, {"op": {"op": "clear"}}))
        self.assertTrue(
            main._schema_accepts(main.PRESENCE_PAYLOAD_SCHEMAS["overlay"], {})
        )


if __name__ == "__main__":
    unittest.main()
