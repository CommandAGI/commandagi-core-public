"""Control output — drive the target robot over the session's client protocol.

The service connects to the ROBOT's thread as an editor (COMMANDAGI_POLICY_TOKEN — a DO-minted
token whose scope is `policy:<threadId>`, granted only while the agent has a policy active) and
sends the same `{t:"control"}` messages a human driver or the LLM agent sends. Everything
downstream — runtime routing, recording, reversibility — is unchanged.

Also maps policy action vectors onto the robot's actuator table (captured from `describe()` at
`set_policy` time): `normalized` action spaces scale [-1, 1] → [lo, hi]; `absolute` passes through
clamped to the ctrl range.
"""

from __future__ import annotations

import asyncio
import json
import time
from math import isfinite

from .contract import ROBOT_ACTION_SCHEMA, frame_reference, robot_action


class Guardrails:
    """A3 — the dumb, inspectable safety layer between the policy and the robot (docs/ACTION.md).

    Three independent checks, all configurable live via the declared `policy / set_policy`
    action's `limits` object:

    - **bounds**: every target is clamped to the actuator table's ctrl range (map_action already
      does this; we re-clamp so the guarantee doesn't depend on call order), optionally *tightened*
      by `limits.workspace` — per-actuator `{name, lo, hi}` position limits. Workspace can only
      narrow a range, never widen it.
    - **rate**: `limits.maxRate` caps how fast any actuator target may move, expressed as a
      fraction of that actuator's range per second (0.5 = at most half the full range per second).
      Applied per tick against the last *emitted* target. 0 / unset = unlimited.
    - **watchdog**: `limits.watchdogSec` (default 5 s) is read by the policy loop — when no fresh
      observation arrived within it, the loop emits a hold and pauses the policy with a reason.
    """

    def __init__(self, actuators: list[dict], hz: float, limits: dict | None = None) -> None:
        self.hz = max(1.0, float(hz))
        self.base: dict[str, tuple[float, float]] = {
            str(a["name"]): (float(a.get("lo", -1.0)), float(a.get("hi", 1.0))) for a in actuators if a.get("name")
        }
        self.bounds: dict[str, tuple[float, float]] = dict(self.base)
        self.max_rate = 0.0
        self.watchdog_sec = 5.0
        self.last: dict[str, float] = {}
        self.configure(limits or {})

    def configure(self, limits: dict) -> None:
        """Apply (or re-apply) a limits object; unknown keys are ignored, bad values fall back."""
        if not isinstance(limits, dict):
            return
        if "maxRate" in limits:
            try:
                self.max_rate = max(0.0, float(limits.get("maxRate") or 0.0))
            except (TypeError, ValueError):
                self.max_rate = 0.0
        if "watchdogSec" in limits:
            try:
                self.watchdog_sec = max(0.5, float(limits["watchdogSec"]))
            except (TypeError, ValueError):
                pass
        ws = limits.get("workspace")
        if isinstance(ws, list):
            bounds = dict(self.base)  # workspace replaces wholesale — re-tighten from the table
            for w in ws:
                if not isinstance(w, dict):
                    continue
                name = str(w.get("name", ""))
                if name not in bounds:
                    continue
                blo, bhi = bounds[name]
                try:
                    lo = max(blo, float(w.get("lo", blo)))
                    hi = min(bhi, float(w.get("hi", bhi)))
                except (TypeError, ValueError):
                    continue
                if lo <= hi:
                    bounds[name] = (lo, hi)
            self.bounds = bounds

    def tightened(self) -> int:
        """How many actuators have a workspace bound tighter than their ctrl range (status surface)."""
        return sum(1 for n, b in self.bounds.items() if b != self.base.get(n))

    def apply(self, targets: dict[str, float]) -> dict[str, float]:
        """Clamp + rate-limit one tick's targets; remembers what was emitted for the next tick."""
        out: dict[str, float] = {}
        for name, raw in targets.items():
            lo, hi = self.bounds.get(name, self.base.get(name, (-1.0, 1.0)))
            v = max(lo, min(hi, float(raw)))
            prev = self.last.get(name)
            if self.max_rate > 0.0 and prev is not None and hi > lo:
                step = self.max_rate * (hi - lo) / self.hz
                v = max(prev - step, min(prev + step, v))
            out[name] = v
            self.last[name] = v
        return out


class ControlChannel:
    def __init__(self, *, control_base: str, session_id: str, embodiment_id: str, robot_id: str, token: str, descriptor: dict | None = None, ctrl_targets: bool = False, action_sequence_start: int | None = None) -> None:
        self.control_base = control_base.rstrip("/")
        self.session_id = session_id
        self.embodiment_id = embodiment_id
        self.robot_id = robot_id
        self.token = token
        self.descriptor = descriptor if isinstance(descriptor, dict) and descriptor.get("schema") == ROBOT_ACTION_SCHEMA else None
        self.ctrl_targets = bool(ctrl_targets)
        self._queue: asyncio.Queue[dict] = asyncio.Queue(maxsize=64)
        self.sent = 0
        # Safe-in-JavaScript, restart-resistant prefix plus an in-process monotonic counter.
        self.action_sequence = int(action_sequence_start) if action_sequence_start is not None else int(time.time() * 1000) * 1000

    def ws_url(self) -> str:
        base = self.control_base.replace("https://", "wss://").replace("http://", "ws://")
        return f"{base}/rt/run/{self.session_id}?role=editor&token={self.token}"

    async def send_targets(self, targets: dict[str, float], *, based_on: dict | None = None) -> dict | None:
        """Queue one command and return the emitted action payload for episode recording.

        Schema-capable targets require an explicit source-frame reference. The target's declared `ctrl`
        action is used only when the target advertised no schema (`ctrl_targets`).
        """
        try:
            targets = {str(name): float(value) for name, value in targets.items()}
        except (AttributeError, TypeError, ValueError):
            return None
        if not targets or not all(isfinite(value) for value in targets.values()):
            return None
        if self.descriptor is not None:
            based_on = frame_reference(based_on)
            if based_on is None:
                return None
            self.action_sequence += 1
            payload = robot_action(
                robot_id=self.robot_id,
                targets=targets,
                based_on=based_on,
                action_sequence=self.action_sequence,
            )
            action = "robot_action"
        elif self.ctrl_targets:
            payload = {"robotId": self.robot_id, "targets": targets}
            action = "ctrl"
        else:
            return None
        msg = {
            "t": "control",
            "embodimentId": self.embodiment_id,
            "action": action,
            "payload": payload,
        }
        try:
            self._queue.put_nowait(msg)
        except asyncio.QueueFull:  # drop oldest — stale targets are worse than skipped ones
            try:
                self._queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
            self._queue.put_nowait(msg)
        return {"action": action, "payload": payload}

    async def run(self) -> None:
        import websockets

        async for ws in websockets.connect(self.ws_url(), user_agent_header="commandagi-runtime/1.0", ping_interval=20):
            try:
                while True:
                    msg = await self._queue.get()
                    await ws.send(json.dumps(msg))
                    self.sent += 1
            except websockets.ConnectionClosed:
                await asyncio.sleep(2)


def map_action(action, actuators: list[dict], action_space: str) -> dict[str, float]:
    """One action vector → named actuator targets, clamped to each ctrl range."""
    targets: dict[str, float] = {}
    for i, a in enumerate(actuators):
        if i >= len(action):
            break
        lo = float(a.get("lo", -1.0))
        hi = float(a.get("hi", 1.0))
        v = float(action[i])
        if not isfinite(v):
            continue
        if action_space == "normalized":
            v = lo + (max(-1.0, min(1.0, v)) + 1.0) / 2.0 * (hi - lo)
        targets[str(a["name"])] = max(lo, min(hi, v))
    return targets
