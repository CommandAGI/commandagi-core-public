"""Build-time self-check — live-control contract, actuator mapping, guardrails, episode recording,
and encodings (no models, no network).

Run: `python -m vla.selfcheck`.
"""

from __future__ import annotations

import json
import asyncio
from math import nan


def _check_mapping() -> None:
    from .control import map_action

    acts = [{"name": "wheel_l", "lo": -2.0, "hi": 2.0}, {"name": "wheel_r", "lo": -2.0, "hi": 2.0}, {"name": "grip", "lo": 0.0, "hi": 1.0}]
    t = map_action([1.0, -1.0, 0.0], acts, "normalized")
    assert t == {"wheel_l": 2.0, "wheel_r": -2.0, "grip": 0.5}, t
    t = map_action([5.0, -5.0, 0.7], acts, "absolute")
    assert t == {"wheel_l": 2.0, "wheel_r": -2.0, "grip": 0.7}, t
    t = map_action([0.5], acts, "normalized")
    assert list(t) == ["wheel_l"], t
    assert map_action([nan], acts, "normalized") == {}
    print("actuator mapping ok")


def _check_guardrails() -> None:
    from .control import Guardrails

    acts = [{"name": "arm", "lo": -2.0, "hi": 2.0}, {"name": "grip", "lo": 0.0, "hi": 1.0}]

    # Bounds clamp (and unknown names fall back safely).
    g = Guardrails(acts, hz=10.0)
    assert g.apply({"arm": 99.0, "grip": -1.0}) == {"arm": 2.0, "grip": 0.0}
    assert g.watchdog_sec == 5.0  # default

    # Workspace tightens (never widens) the ctrl range.
    g = Guardrails(acts, hz=10.0, limits={"workspace": [{"name": "arm", "lo": -0.5, "hi": 0.5}, {"name": "arm2", "lo": 0, "hi": 1}, {"name": "grip", "lo": -9.0, "hi": 9.0}]})
    assert g.bounds["arm"] == (-0.5, 0.5)
    assert g.bounds["grip"] == (0.0, 1.0)  # workspace wider than ctrl range → ctrl range wins
    assert g.tightened() == 1
    assert g.apply({"arm": 2.0}) == {"arm": 0.5}

    # Rate limit: maxRate=0.5 of range/sec at 10 Hz on arm (range 4.0) → max step 0.2/tick.
    g = Guardrails(acts, hz=10.0, limits={"maxRate": 0.5})
    first = g.apply({"arm": 2.0})  # no previous target → moves freely
    assert first == {"arm": 2.0}, first
    second = g.apply({"arm": -2.0})  # wants -4.0 jump, allowed 0.2
    assert abs(second["arm"] - 1.8) < 1e-9, second
    # Live reconfigure: turn the rate limit off → next tick moves freely again.
    g.configure({"maxRate": 0})
    assert g.apply({"arm": -2.0}) == {"arm": -2.0}
    # watchdogSec configures and floors at 0.5.
    g.configure({"watchdogSec": 0.1})
    assert g.watchdog_sec == 0.5
    print("guardrails ok (bounds + workspace + rate limit + watchdog config)")


def _check_recorder() -> None:
    from .recorder import EpisodeRecorder

    r = EpisodeRecorder(control_base="https://api.example", session_id="sess-1", token="tok", checkpoint="test-sine", hz=10.0, max_steps=10)
    assert not r.active
    assert r.build_and_reset("noop") is None  # nothing recorded → nothing flushed
    r.start("drive forward")
    based_on = {
        "sourceDomain": "simulation",
        "streamPath": ".commandagi/robots/test/pose.jsonl",
        "epoch": "run-1",
        "monotonicTime": 1.25,
        "frameSequence": 150,
    }
    for i in range(25):  # bounded: 25 recorded into a 10-step ring → 15 dropped (oldest)
        command = {
            "action": "robot_action",
            "payload": {
                "schema": "commandagi/robot-action@1",
                "actionSequence": i + 1,
                "basedOn": based_on,
            },
        }
        r.record(
            frame_at=1000 + i,
            frame_sha1="abc123",
            based_on=based_on,
            action=[0.1 * i, -0.1],
            targets={"arm": 0.1 * i},
            command=command,
        )
    assert len(r.steps) == 10 and r.dropped == 15
    payload = r.build_and_reset("stop")
    assert payload is not None
    assert payload["steps"] == 10 and payload["status"] == "partial" and payload["reason"] == "stop"
    assert payload["checkpoint"] == "test-sine" and payload["instruction"] == "drive forward"
    lines = payload["jsonl"].strip().split("\n")
    assert len(lines) == 11  # header + 10 steps
    header = json.loads(lines[0])["episode"]
    assert header["version"] == "episode-v2" and header["steps"] == 10 and header["droppedSteps"] == 15
    assert header["threadId"] == "sess-1" and "sessionId" not in header
    step = json.loads(lines[1])
    assert step["obs"]["camera"]["sha1"] == "abc123" and step["obs"]["basedOn"] == based_on
    assert step["command"]["action"] == "robot_action"
    # Oldest dropped: the first surviving step is i=15.
    assert abs(step["targets"]["arm"] - 1.5) < 1e-9, step
    # Reset: recorder is idle again and a second flush is a no-op.
    assert not r.active and r.build_and_reset("again") is None
    # Unconfigured post is a skip, not a crash (no network in selfcheck).
    r2 = EpisodeRecorder(control_base="", session_id="", token="", hz=10.0)
    assert "unconfigured" in r2.post({"steps": 0, "reason": "x"})
    print("episode recorder ok (bounded drop-oldest + jsonl + reset)")


def _check_policy_control() -> None:
    from .policy_control import control_declaration, dispatch_control

    declaration = control_declaration("vla-selfcheck")
    control = declaration["controls"][0]
    assert declaration["embodimentId"] == "vla-selfcheck"
    assert control["channelId"] == "policy" and control["actions"] == ["set_policy"]
    assert set(control["payloadSchema"]) == {"set_policy"}

    events = []

    async def apply(update: dict) -> dict:
        events.append(("apply", update))
        return {"paused": update["paused"]}

    async def publish() -> None:
        events.append(("publish", None))

    async def send(message: dict) -> None:
        events.append(("send", message))

    async def check() -> None:
        await dispatch_control(
            {
                "type": "control",
                "embodimentId": "vla-selfcheck",
                "channelId": "policy",
                "action": "set_policy",
                "payload": {"channelId": "policy", "instruction": "move", "paused": False},
                "requestId": "selfcheck-1",
            },
            embodiment_id="vla-selfcheck",
            apply=apply,
            publish_current=publish,
            send=send,
        )

    asyncio.run(check())
    assert [event[0] for event in events] == ["apply", "publish", "send"]
    assert events[-1][1]["result"] == {"ok": True, "paused": False}
    print("live policy control ok (exact address + bounded schema + ack after publication)")


def _check_frame_contract() -> None:
    from .contract import (
        ROBOT_ACTION_SCHEMA,
        control_descriptor,
        control_mode,
        decode_json_url,
        descriptor_actuators,
        frame_reference,
        proprio_vector,
        reference_from_structured,
        reference_within_descriptor_window,
    )
    from .control import ControlChannel

    reference = {
        "sourceDomain": "device",
        "streamPath": ".commandagi/robots/arm/pose.jsonl",
        "epoch": "usb-4",
        "monotonicTime": 12.5,
        "frameSequence": 750,
    }
    descriptor = {
        "schema": ROBOT_ACTION_SCHEMA,
        "robotId": "arm",
        "actuators": [
            {"index": 1, "name": "gripper", "jointId": "gripper", "role": "finger", "mode": "position", "unit": "normalized", "range": [-1, 1]},
            {"index": 0, "name": "shoulder", "jointId": "shoulder", "role": "arm", "mode": "position", "unit": "normalized", "range": [-1, 1]},
        ],
        "reference": reference,
    }
    target = {"actionSpace": descriptor}
    assert control_mode(target) == "robot_action"
    assert control_descriptor(target) is descriptor
    assert descriptor_actuators(descriptor) == [
        {"name": "shoulder", "lo": -1.0, "hi": 1.0},
        {"name": "gripper", "lo": -1.0, "hi": 1.0},
    ]
    document = {"reference": reference, "joints": {"gripper": -0.4, "shoulder": 0.2}}
    assert reference_from_structured(document) == reference
    assert proprio_vector(document, ["shoulder", "gripper"]) == [0.2, -0.4]
    robot_state = {
        "reference": reference,
        "values": [999.0],  # world/link values must not masquerade as proprioception
        "robots": [
            {"id": "other", "actuatorPositions": {"shoulder": -1.0, "gripper": -1.0}},
            {
                "id": "arm",
                "actuatorPositions": {"gripper": 0.75, "shoulder": 0.5},
                "controlTargets": {"gripper": -0.5, "shoulder": -0.5},
            },
        ],
    }
    assert proprio_vector(robot_state, ["shoulder", "gripper"], "arm") == [0.5, 0.75]
    assert frame_reference({**reference, "streamPath": reference["streamPath"] + ".stream"}) is None
    assert frame_reference({**reference, "frameSequence": 9_007_199_254_740_992}) is None
    assert reference_within_descriptor_window(
        {**reference, "monotonicTime": 12.1, "frameSequence": 740},
        reference,
        {"maxObservationLagSec": 0.5, "maxObservationLagFrames": 60},
    )
    assert not reference_within_descriptor_window(
        {**reference, "monotonicTime": 11.9, "frameSequence": 739},
        reference,
        {"maxObservationLagSec": 0.5, "maxObservationLagFrames": 60},
    )
    assert not reference_within_descriptor_window(
        {**reference, "epoch": "usb-previous"},
        reference,
        {"maxObservationLagSec": 0.5, "maxObservationLagFrames": 60},
    )
    encoded = "data:application/json," + json.dumps(document).replace(" ", "%20")
    assert decode_json_url(encoded) == document

    async def check_channels() -> None:
        modern = ControlChannel(
            control_base="https://api.example",
            session_id="thread-1",
            embodiment_id="dev-1",
            robot_id="arm",
            token="tok",
            descriptor=descriptor,
            action_sequence_start=0,
        )
        assert await modern.send_targets({"shoulder": 0.5}) is None
        assert await modern.send_targets({"shoulder": nan}, based_on=reference) is None
        emitted = await modern.send_targets({"shoulder": 0.5}, based_on=reference)
        assert emitted["action"] == "robot_action"
        assert emitted["payload"]["schema"] == ROBOT_ACTION_SCHEMA
        assert emitted["payload"]["basedOn"] == reference
        assert emitted["payload"]["actionSequence"] == 1
        queued = modern._queue.get_nowait()
        assert queued["action"] == "robot_action"

        targets = ControlChannel(
            control_base="https://api.example",
            session_id="thread-1",
            embodiment_id="dev-1",
            robot_id="arm",
            token="tok",
            ctrl_targets=True,
        )
        sent = await targets.send_targets({"shoulder": 0.25})
        assert sent["action"] == "ctrl"

        unsupported = ControlChannel(
            control_base="https://api.example",
            session_id="thread-1",
            embodiment_id="dev-1",
            robot_id="arm",
            token="tok",
        )
        assert await unsupported.send_targets({"shoulder": 0.25}, based_on=reference) is None

    asyncio.run(check_channels())
    assert control_mode({"actionSpace": {"schema": "other/action@1"}}) == "unsupported"
    assert control_mode({}) == "ctrl"
    print("frame-referenced robot contract ok (structured integral + robot_action/ctrl control)")


def main() -> None:
    from . import policy

    policy.load("smolvla")
    print(f"backend: {policy.name() if policy.available() else 'off (' + policy.unavailable_reason()[:120] + ')'}")

    _check_mapping()
    _check_guardrails()
    _check_frame_contract()
    _check_recorder()
    _check_policy_control()
    print("selfcheck ok")


if __name__ == "__main__":
    main()
