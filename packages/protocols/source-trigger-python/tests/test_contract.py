import base64
import json
import unittest

from commandagi_source_trigger import (
    MAX_RUNTIME_SOURCE_TRIGGERS,
    SourceTriggerGate,
    apply_source_trigger_config,
    decode_observation,
    gate_data_message,
    match_observation,
)


def data_url(value: object) -> str:
    raw = json.dumps(value, separators=(",", ":")).encode()
    return "data:application/json;base64," + base64.b64encode(raw).decode()


def on_match(trigger_id: str, embodiment_id: str = "producer-1") -> dict:
    return {
        "id": trigger_id,
        "enabled": True,
        "plane": "control",
        "condition": {
            "kind": "on_match",
            "source": {"embodimentId": embodiment_id, "channelId": "events"},
            "where": {"op": "eq", "path": "/payload/state", "value": "ready"},
        },
        "effect": {"kind": "wake_agent"},
    }


class SharedSourceTriggerContractTests(unittest.TestCase):
    def test_source_identity_and_malformed_replacement_fail_closed(self) -> None:
        gate = SourceTriggerGate()
        apply_source_trigger_config(gate, [on_match("foreign", "other")], "producer-1")
        self.assertFalse(gate.has_gate("events"))
        apply_source_trigger_config(gate, [on_match("live")], "producer-1")
        self.assertTrue(gate.has_gate("events"))
        apply_source_trigger_config(gate, {"not": "a list"}, "producer-1")
        self.assertFalse(gate.has_gate("events"))
        apply_source_trigger_config(gate, [on_match("live")], "")
        self.assertFalse(gate.has_gate("events"))

    def test_oversized_replacement_does_not_admit_a_prefix_or_keep_stale_rules(
        self,
    ) -> None:
        gate = SourceTriggerGate()
        apply_source_trigger_config(gate, [on_match("live")], "producer-1")
        apply_source_trigger_config(
            gate,
            [
                on_match(f"trigger-{index}")
                for index in range(MAX_RUNTIME_SOURCE_TRIGGERS + 1)
            ],
            "producer-1",
        )
        self.assertFalse(gate.has_gate("events"))

    def test_malformed_member_rejects_the_whole_replacement(self) -> None:
        gate = SourceTriggerGate()
        apply_source_trigger_config(gate, [on_match("stale")], "producer-1")
        malformed = on_match("bad")
        malformed["plane"] = "typo"
        apply_source_trigger_config(
            gate, [on_match("would-have-been-live"), malformed], "producer-1"
        )
        self.assertFalse(gate.has_gate("events"))

        disabled = on_match("disabled")
        disabled["enabled"] = False
        apply_source_trigger_config(
            gate, [disabled, on_match("live")], "producer-1"
        )
        self.assertTrue(gate.has_gate("events"))

    def test_a_rule_without_its_durable_id_rejects_the_whole_replacement(
        self,
    ) -> None:
        unnamed = on_match("would-replace")
        del unnamed["id"]
        gate = SourceTriggerGate()
        apply_source_trigger_config(gate, [on_match("live")], "producer-1")
        apply_source_trigger_config(
            gate, [on_match("next-live"), unnamed], "producer-1"
        )
        self.assertFalse(gate.has_gate("events"))

    def test_generic_data_receipts_are_correlated_only_after_local_evaluation(
        self,
    ) -> None:
        gate = SourceTriggerGate()
        apply_source_trigger_config(gate, [on_match("ready")], "producer-1")
        miss = gate_data_message(
            gate,
            {
                "type": "data",
                "channelId": "events",
                "url": data_url({"payload": {"state": "idle"}}),
            },
            1,
        )
        self.assertEqual(miss["evaluatedTriggerIds"], ["ready"])
        self.assertNotIn("firedTriggerIds", miss)
        hit = gate_data_message(
            gate,
            {
                "type": "data",
                "channelId": "events",
                "url": data_url({"payload": {"state": "ready"}}),
            },
            2,
        )
        self.assertEqual(hit["firedTriggerIds"], ["ready"])
        self.assertEqual(hit["evaluatedTriggerIds"], ["ready"])

    def test_producer_supplied_receipts_are_replaced_by_bounded_local_results(
        self,
    ) -> None:
        gate = SourceTriggerGate()
        apply_source_trigger_config(gate, [on_match("ready")], "producer-1")
        routed = gate_data_message(
            gate,
            {
                "type": "data",
                "channelId": "events",
                "url": data_url({"payload": {"state": "idle"}}),
                "firedTriggerIds": ["spoofed"] * 20_000,
                "evaluatedTriggerIds": ["spoofed"],
            },
            1,
        )
        self.assertNotIn("firedTriggerIds", routed)
        self.assertEqual(routed["evaluatedTriggerIds"], ["ready"])

    def test_json_pointer_array_indices_follow_canonical_decimal_syntax(self) -> None:
        values = list(range(11))
        for index in (0, 1, 9, 10):
            with self.subTest(index=index):
                self.assertTrue(
                    match_observation(
                        {"where": {"op": "eq", "path": f"/{index}", "value": index}},
                        values,
                    )
                )
        self.assertFalse(
            match_observation(
                {"where": {"op": "eq", "path": "/01", "value": 1}}, values
            )
        )

    def test_strict_bounded_observation_envelope_rejects_typos_and_large_text(
        self,
    ) -> None:
        self.assertIsNone(
            decode_observation({"$observation": {"summmary": "typo"}, "value": 1})
        )
        self.assertIsNone(
            decode_observation({"$observation": {"summary": "missing value"}})
        )
        self.assertIsNone(
            decode_observation({"$observation": "not metadata", "value": 1})
        )
        self.assertIsNone(decode_observation({"payload": "x" * 16_001}))
        valid = decode_observation(
            {
                "$observation": {
                    "summary": "ready",
                    "origins": [
                        {
                            "source": {"embodimentId": "sensor", "channelId": "events"},
                            "ref": "stream#7",
                            "seq": 7,
                            "at": 42,
                        }
                    ],
                },
                "value": 81.25,
            }
        )
        self.assertEqual(valid[0], 81.25)
        self.assertEqual(valid[2][0]["ref"], "stream#7")
        for invalid_origin in (
            {"source": {"embodimentId": "sensor", "channelId": "events"}, "ref": " "},
            {
                "source": {"embodimentId": "sensor", "channelId": "events"},
                "ref": "stream#7",
                "at": -1,
            },
        ):
            self.assertIsNone(
                decode_observation(
                    {"$observation": {"origins": [invalid_origin]}, "value": 1}
                )
            )


if __name__ == "__main__":
    unittest.main()
