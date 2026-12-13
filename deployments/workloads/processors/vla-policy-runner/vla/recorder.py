"""Episode recording — the learning loop (docs/ACTION.md A4).

While a policy runs, every emitted control tick is appended to a rolling in-memory buffer as
(observation ref, action vector, named targets, timestamp). When the run ends — stop, pause,
re-instruction, or checkpoint change — the buffer is flushed as JSONL to the platform:

    POST {API}/threads/<threadId>/episodes   (bearer: the DO-minted policy token)

which stores the bytes in R2 (episodes/<threadId>/<episodeId>.jsonl) and a `policy_episodes` row
in D1. The JSONL's first line is an `episode-v2` header (instruction, checkpoint, timing); each
following line is one step. Observations are *referenced*, not embedded: camera timestamp/hash remain
for media lookup, while `basedOn` preserves the authoritative structured pose/joints/proprio
ControlFrameReference that the emitted robot action cited.

Deliberately dependency-free: stdlib only (deque ring buffer, json lines, urllib POST). Memory is
bounded — beyond `max_steps` the oldest steps drop (the row is then marked `partial`).
"""

from __future__ import annotations

import json
import time
import urllib.request
from collections import deque


class EpisodeRecorder:
    def __init__(
        self,
        *,
        control_base: str,
        session_id: str,
        token: str,
        checkpoint: str = "",
        hz: float = 10.0,
        max_steps: int = 5000,
    ) -> None:
        self.control_base = control_base.rstrip("/")
        self.session_id = session_id
        self.token = token
        self.checkpoint = checkpoint
        self.hz = hz
        self.max_steps = max(10, int(max_steps))
        self.steps: deque = deque(maxlen=self.max_steps)
        self.instruction = ""
        self.started_at = 0
        self.dropped = 0
        self.flushed = 0  # episodes successfully posted
        self.last_note = ""

    @property
    def active(self) -> bool:
        return self.started_at > 0

    def start(self, instruction: str) -> None:
        """Begin a new episode (discards any unflushed steps — callers flush first)."""
        self.steps.clear()
        self.dropped = 0
        self.instruction = instruction
        self.started_at = int(time.time() * 1000)

    def record(
        self,
        *,
        frame_at: int,
        frame_sha1: str,
        based_on: dict | None,
        action,
        targets: dict,
        command: dict,
        frame_origin: dict | None = None,
    ) -> None:
        """One emitted control tick. Bounded: beyond max_steps the oldest step drops."""
        if not self.active:
            return
        if len(self.steps) == self.steps.maxlen:
            self.dropped += 1
        self.steps.append(
            {
                "t": int(time.time() * 1000),
                "obs": {
                    "camera": {
                        "frameAt": int(frame_at),
                        "sha1": frame_sha1,
                        **(
                            {"origin": {**frame_origin, "source": dict(frame_origin["source"])}}
                            if frame_origin is not None
                            else {}
                        ),
                    },
                    "basedOn": dict(based_on) if based_on is not None else None,
                },
                "action": [round(float(x), 5) for x in action],
                "targets": {str(k): round(float(v), 5) for k, v in targets.items()},
                "command": command,
            }
        )

    def build_and_reset(self, reason: str) -> dict | None:
        """Serialize the current episode into the POST payload and reset for the next run.
        Called on the event loop (fast, pure CPU); `post()` does the blocking network bit.
        Returns None when there is nothing worth flushing (no steps)."""
        steps = list(self.steps)
        instruction, started_at, dropped = self.instruction, self.started_at, self.dropped
        self.steps.clear()
        self.instruction = ""
        self.started_at = 0
        self.dropped = 0
        if not started_at or not steps:
            return None
        ended_at = int(time.time() * 1000)
        header = {
            "episode": {
                "version": "episode-v2",
                "threadId": self.session_id,
                "checkpoint": self.checkpoint,
                "instruction": instruction,
                "startedAt": started_at,
                "endedAt": ended_at,
                "hz": self.hz,
                "steps": len(steps),
                "droppedSteps": dropped,
                "reason": reason,
            }
        }
        lines = [json.dumps(header, separators=(",", ":"))]
        lines.extend(json.dumps(s, separators=(",", ":")) for s in steps)
        return {
            "checkpoint": self.checkpoint,
            "instruction": instruction,
            "startedAt": started_at,
            "endedAt": ended_at,
            "steps": len(steps),
            "reason": reason,
            "status": "partial" if dropped else "complete",
            "jsonl": "\n".join(lines) + "\n",
        }

    def post(self, payload: dict) -> str:
        """Blocking POST (run via asyncio.to_thread). Returns a human-readable status note."""
        if not (self.control_base and self.session_id and self.token):
            self.last_note = "episode flush skipped: recorder unconfigured (no policy token/session)"
            return self.last_note
        req = urllib.request.Request(
            f"{self.control_base}/threads/{self.session_id}/episodes",
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "content-type": "application/json",
                "authorization": f"Bearer {self.token}",
                "user-agent": "commandagi-runtime/1.0",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                body = json.loads(resp.read().decode("utf-8"))
            self.flushed += 1
            self.last_note = f"episode {body.get('episodeId', '?')} flushed ({payload['steps']} step(s), {payload['reason']})"
        except Exception as e:  # noqa: BLE001 — a failed flush must never take the policy host down
            self.last_note = f"episode flush failed: {type(e).__name__}: {e}"
        return self.last_note
