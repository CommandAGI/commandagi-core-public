# The shared package is on the path as it is in the image (/app):
#   PYTHONPATH=packages/protocols/source-trigger-python python3 -m unittest \
#     deployments/workloads/machines/desktop-vm-runtime/tests/test_source_trigger_gate.py

import unittest

from commandagi_source_trigger import SourceTriggerGate, frame_change_score


def periodic(
    trigger_id: str, channel: str, every_ms: int, last_fired_at: int = 0
) -> dict:
    return {
        "id": trigger_id,
        "enabled": True,
        "plane": "control",
        "condition": {"kind": "periodic", "everyMs": every_ms},
        "effect": {
            "kind": "sample",
            "source": {"embodimentId": "computer-1", "channelId": channel},
            "into": {"kind": "agent"},
        },
        "lastFiredAt": last_fired_at,
    }


class SourceTriggerGateTests(unittest.TestCase):
    def test_periodic_ids_follow_due_samples(self) -> None:
        gate = SourceTriggerGate()
        gate.set_triggers([periodic("screen-clock", "screen", 100)], "computer-1")
        self.assertEqual(
            gate.gate_frame("screen", "same", 1000), (True, 1.0, ["screen-clock"])
        )
        self.assertEqual(gate.gate_frame("screen", "same", 1099), (True, 0.0, []))
        self.assertEqual(
            gate.gate_frame("screen", "same", 1100), (True, 0.0, ["screen-clock"])
        )

    def test_reconnect_uses_durable_last_fire(self) -> None:
        gate = SourceTriggerGate()
        gate.set_triggers([periodic("pose", "pose", 50, 5000)], "computer-1")
        self.assertEqual(gate.gate("pose", 5049), (True, [], []))
        self.assertEqual(gate.gate("pose", 5050), (True, ["pose"], []))

    def test_periodic_clock_never_drains_one_shot_data(self) -> None:
        gate = SourceTriggerGate()
        gate.set_triggers([periodic("event-clock", "events", 1000)], "computer-1")
        self.assertEqual(gate.gate("events", 10000), (True, ["event-clock"], []))
        self.assertEqual(gate.gate("events", 10001), (True, [], []))

    def test_arbitrary_unscored_stream_fails_open_for_hub_change_scoring(self) -> None:
        gate = SourceTriggerGate()
        gate.set_triggers(
            [
                {
                    "id": "force-change",
                    "enabled": True,
                    "plane": "control",
                    "condition": {
                        "kind": "on_change",
                        "source": {"embodimentId": "computer-1", "channelId": "force"},
                        "sensitivity": 0.8,
                    },
                }
            ]
        )
        self.assertEqual(gate.gate("force", 1000), (True, [], []))
        self.assertEqual(gate.gate("force", 1001), (True, [], []))

    def test_structured_match_fires_on_enter_and_reports_nonmatches(self) -> None:
        gate = SourceTriggerGate()
        gate.set_triggers(
            [
                {
                    "id": "hazard",
                    "enabled": True,
                    "plane": "control",
                    "condition": {
                        "kind": "on_match",
                        "source": {
                            "embodimentId": "computer-1",
                            "channelId": "objects",
                        },
                        "select": "/detections/*",
                        "where": {
                            "op": "in",
                            "path": "/label",
                            "values": ["person", "forklift"],
                        },
                        "transition": "enter",
                    },
                    "effect": {"kind": "wake_agent"},
                }
            ]
        )
        self.assertEqual(
            gate.gate("objects", 1, value={"detections": []}, has_value=True),
            (True, [], ["hazard"]),
        )
        self.assertEqual(
            gate.gate(
                "objects",
                2,
                value={"detections": [{"label": "forklift"}]},
                has_value=True,
            ),
            (True, ["hazard"], ["hazard"]),
        )
        self.assertEqual(
            gate.gate(
                "objects",
                3,
                value={"detections": [{"label": "forklift"}]},
                has_value=True,
            ),
            (True, [], ["hazard"]),
        )

    def test_adapter_materialized_audio_keywords_fire_once_on_enter(self) -> None:
        gate = SourceTriggerGate()
        gate.set_triggers(
            [
                {
                    "id": "spoken-help",
                    "enabled": True,
                    "plane": "control",
                    "condition": {
                        "kind": "on_match",
                        "source": {
                            "embodimentId": "computer-1",
                            "channelId": "transcript",
                        },
                        "select": "/keywords/*",
                        "where": {
                            "op": "in",
                            "path": "",
                            "values": ["help", "emergency stop"],
                        },
                        "transition": "enter",
                    },
                }
            ],
            "computer-1",
        )
        self.assertEqual(
            gate.gate("transcript", 1, value={"keywords": []}, has_value=True),
            (True, [], ["spoken-help"]),
        )
        self.assertEqual(
            gate.gate(
                "transcript",
                2,
                value={"keywords": ["emergency stop"]},
                has_value=True,
            ),
            (True, ["spoken-help"], ["spoken-help"]),
        )
        self.assertEqual(
            gate.gate("transcript", 3, value={"keywords": ["help"]}, has_value=True),
            (True, [], ["spoken-help"]),
        )

    def test_first_party_transcript_v1_keyword_attention_uses_text(self) -> None:
        gate = SourceTriggerGate()
        gate.set_triggers(
            [
                {
                    "id": "spoken-stop",
                    "enabled": True,
                    "plane": "control",
                    "condition": {
                        "kind": "on_match",
                        "source": {
                            "embodimentId": "computer-1",
                            "channelId": "transcript",
                        },
                        "where": {
                            "op": "text_contains",
                            "path": "/text",
                            "value": "emergency stop",
                        },
                        "transition": "enter",
                    },
                }
            ],
            "computer-1",
        )
        transcript = {
            "format": "transcript-v1",
            "text": "please make an EMERGENCY STOP",
            "segments": [],
            "updatedAt": 10,
        }
        self.assertEqual(
            gate.gate("transcript", 10, value=transcript, has_value=True),
            (True, ["spoken-stop"], ["spoken-stop"]),
        )

    def test_predicate_typos_and_unbounded_strings_fail_closed(self) -> None:
        invalid_where = (
            {"op": "exists", "path": "", "pth": ""},
            {"op": "text_contains", "path": "", "value": "x", "caseSensitve": True},
            {"op": "eq", "path": "", "value": "x" * 16_001},
        )
        for where in invalid_where:
            with self.subTest(where=where):
                gate = SourceTriggerGate()
                gate.set_triggers(
                    [
                        {
                            "id": "invalid",
                            "enabled": True,
                            "plane": "control",
                            "condition": {
                                "kind": "on_match",
                                "source": {
                                    "embodimentId": "computer-1",
                                    "channelId": "events",
                                },
                                "where": where,
                            },
                        }
                    ],
                    "computer-1",
                )
                self.assertFalse(gate.has_gate("events"))

    def test_root_scalars_and_arbitrary_event_json_share_the_matcher(self) -> None:
        gate = SourceTriggerGate()
        gate.set_triggers(
            [
                {
                    "id": "scalar-threshold",
                    "enabled": True,
                    "plane": "control",
                    "condition": {
                        "kind": "on_match",
                        "source": {
                            "embodimentId": "computer-1",
                            "channelId": "force",
                        },
                        "where": {"op": "gt", "path": "", "value": 80},
                    },
                },
                {
                    "id": "vendor-event",
                    "enabled": True,
                    "plane": "control",
                    "condition": {
                        "kind": "on_match",
                        "source": {
                            "embodimentId": "computer-1",
                            "channelId": "vendor-events",
                        },
                        "where": {
                            "op": "eq",
                            "path": "/payload/state",
                            "value": "ready",
                        },
                    },
                },
            ],
            "computer-1",
        )
        self.assertEqual(
            gate.gate("force", 1, value=81.25, has_value=True),
            (True, ["scalar-threshold"], ["scalar-threshold"]),
        )
        self.assertEqual(
            gate.gate(
                "vendor-events",
                2,
                value={
                    "type": "vendor.signal.v9",
                    "payload": {"state": "ready", "opaque": [1, True, None]},
                },
                has_value=True,
            ),
            (True, ["vendor-event"], ["vendor-event"]),
        )

    def test_json_equality_is_type_strict(self) -> None:
        gate = SourceTriggerGate()
        gate.set_triggers(
            [
                {
                    "id": "strict",
                    "enabled": True,
                    "plane": "control",
                    "condition": {
                        "kind": "on_match",
                        "source": {"embodimentId": "computer-1", "channelId": "events"},
                        "where": {"op": "eq", "path": "/value", "value": 1},
                    },
                    "effect": {"kind": "wake_agent"},
                }
            ],
            "computer-1",
        )
        self.assertEqual(
            gate.gate("events", 1, value={"value": True}, has_value=True),
            (True, [], ["strict"]),
        )

    def test_untrusted_predicates_and_numeric_options_fail_closed(self) -> None:
        where: object = {"op": "exists", "path": ""}
        for _index in range(20_000):
            where = {"op": "not", "predicate": where}
        gate = SourceTriggerGate()
        gate.set_triggers(
            [
                {
                    "id": "hostile",
                    "enabled": True,
                    "plane": "control",
                    "condition": {
                        "kind": "on_match",
                        "source": {
                            "embodimentId": "computer-1",
                            "channelId": "events",
                        },
                        "where": where,
                    },
                },
                {
                    "id": "bad-cadence",
                    "enabled": True,
                    "plane": "control",
                    "condition": {
                        "kind": "on_change",
                        "source": {
                            "embodimentId": "computer-1",
                            "channelId": "force",
                        },
                        "sensitivity": "not-a-number",
                        "minIntervalMs": float("nan"),
                    },
                },
            ],
            "computer-1",
        )
        self.assertFalse(gate.has_gate("events"))
        self.assertEqual(gate.gate("force", 1), (True, [], []))

    def test_untrusted_selector_and_transition_fail_closed(self) -> None:
        for invalid in (
            {"select": "not-a-pointer"},
            {"transition": "sometimes"},
        ):
            gate = SourceTriggerGate()
            gate.set_triggers(
                [
                    {
                        "id": "invalid",
                        "enabled": True,
                        "plane": "control",
                        "condition": {
                            "kind": "on_match",
                            "source": {
                                "embodimentId": "computer-1",
                                "channelId": "events",
                            },
                            "where": {"op": "exists", "path": ""},
                            **invalid,
                        },
                    }
                ],
                "computer-1",
            )
            self.assertFalse(gate.has_gate("events"))

    def test_invalid_match_cooldowns_fail_closed(self) -> None:
        for cooldown in (1.5, -1, float("nan"), "100", True):
            with self.subTest(cooldown=cooldown):
                gate = SourceTriggerGate()
                gate.set_triggers(
                    [
                        {
                            "id": "invalid-cooldown",
                            "enabled": True,
                            "plane": "control",
                            "condition": {
                                "kind": "on_match",
                                "source": {
                                    "embodimentId": "computer-1",
                                    "channelId": "events",
                                },
                                "where": {"op": "exists", "path": ""},
                                "cooldownMs": cooldown,
                            },
                        }
                    ],
                    "computer-1",
                )
                self.assertFalse(gate.has_gate("events"))

    def test_untrusted_addresses_ids_cadences_and_oversized_lists_fail_closed(
        self,
    ) -> None:
        invalid = [
            periodic(" valid ", "events", 100),
            periodic("valid", "*", 100),
            periodic("valid", "x" * 201, 100),
            periodic("valid", "events", 15),
            {
                "id": "change",
                "enabled": True,
                "plane": "control",
                "condition": {
                    "kind": "on_change",
                    "source": {
                        "embodimentId": "computer-1",
                        "channelId": "events",
                    },
                    "sensitivity": 2,
                },
            },
            None,
        ]
        for trigger in invalid:
            with self.subTest(trigger=trigger):
                gate = SourceTriggerGate()
                gate.set_triggers([trigger], "computer-1")
                self.assertFalse(gate.has_gate("events"))

        gate = SourceTriggerGate()
        gate.set_triggers([periodic("old", "events", 100)], "computer-1")
        self.assertTrue(gate.has_gate("events"))
        gate.set_triggers(
            [periodic(f"t-{index}", "events", 100) for index in range(1_025)],
            "computer-1",
        )
        self.assertFalse(gate.has_gate("events"))

    def test_change_score_is_bounded(self) -> None:
        self.assertEqual(frame_change_score("abc", "abc"), 0.0)
        self.assertGreater(frame_change_score("aaaa", "bbbb"), 0.9)


if __name__ == "__main__":
    unittest.main()
