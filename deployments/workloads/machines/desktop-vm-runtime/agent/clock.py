"""The runtime's clock — ONE per VM, shared by every channel it publishes.

This is the Python producer end of ``docs/architecture/platform/TIME.md``. Its whole job is to hand every outgoing
``frame`` and ``data`` message a stamp minted from a SINGLE monotonic source, because that single source
is what makes intra-device alignment exact: this VM's screen capture and its microphone carry the same
clock id, so a consumer compares them directly with no measured correspondence and no error bar. Give
each capture path its own clock and the tightest alignment in the system starts routing through its
loosest mechanism.

Cross-device alignment is the other half, and it is explicitly uncertain: the AgentThread Durable Object
pings this runtime periodically, the runtime answers with two readings from here, and the DO holds the
resulting correspondence with the uncertainty attached. The runtime never needs to know its own offset.

``time.monotonic()`` and not ``time.time()``: a wall clock steps under NTP (and a freshly-booted cloud VM
is *routinely* seconds out until chrony settles, which is exactly when a thread's first frames are
captured). A monotonic clock only advances; its origin is arbitrary, and ``EPOCH`` is what names that
origin so the hub can tell a restarted runtime's timeline from its predecessor's.
"""

from __future__ import annotations

import json
import os
import random
import time
from typing import Any

#: Ticks are microseconds — the same unit the whole platform's clock plane speaks. See
#: ``CLOCK_SYNC_TIMEBASE`` in ``packages/domain/core/src/clock.ts``: a per-exchange unit would be one more thing
#: that can disagree between four numbers whose only purpose is to be subtracted from each other.
MICROS = {"num": 1, "den": 1_000_000}

#: One epoch per PROCESS. A reconnect that resumes this same process keeps it — the monotonic clock never
#: restarted, so old stamps are still comparable to new ones. A restarted process gets a new token, which
#: is what tells the hub to discard every measurement it holds for the old one.
EPOCH = f"{int(time.time()):x}-{random.randrange(0xFFFFFFFF):x}"

_seq: dict[str, int] = {}


def now_micros() -> int:
    """The current monotonic reading, in microseconds. Origin arbitrary; :data:`EPOCH` names it."""
    return int(time.monotonic() * 1_000_000)


def clock_ref() -> dict[str, str]:
    """This runtime's clock identity. ``monotonic`` because that is what ``time.monotonic()`` is."""
    # The launch sets `COMMANDAGI_EMBODIMENT_ID` (the docker command and the standby loop).
    embodiment = (
        os.environ.get("COMMANDAGI_EMBODIMENT_ID")
        or os.environ.get("COMMANDAGI_WORLD_ID")
        or "runtime"
    )
    # The `device:` prefix stays. It is a WIRE value, nothing matches on it, and `deployments/workloads/processors/scene-depth-fuser`
    # emits the same one — renaming it in one of two producers would create drift to fix a word.
    return {"id": f"device:{embodiment}", "domain": "monotonic", "epoch": EPOCH}


def stamp(channel_id: str, duration: int = 0, timebase: dict[str, int] | None = None, start: int | None = None) -> dict[str, Any]:
    """Mint the stamp for one published value on ``channel_id``.

    ``duration`` defaults to ``0`` — a POINT SAMPLE — and that is the honest answer for a screen grab
    rather than a placeholder: the capture path knows exactly *when* it captured and does not know how
    long that pixel state stood. Whether a frame is taken to hold until the next one is a consumer's
    declared policy, never a producer's silent claim. A path that genuinely knows its extent (an audio
    buffer with a real sample count and a real rate) passes ``duration`` and its own ``timebase``.
    """
    seq = _seq.get(channel_id, 0)
    _seq[channel_id] = seq + 1
    return {
        "clock": clock_ref(),
        "timebase": timebase or MICROS,
        "start": now_micros() if start is None else start,
        "duration": duration,
        "seq": seq,
    }


async def send_stamped(ws, msg: dict[str, Any]) -> None:
    """Send a host→DO message, stamping ``frame``/``data`` on the way out.

    Stamping HERE, in one place, is what guarantees the whole runtime shares one clock and that no call
    site can forget. A caller that already built a stamp (a real audio extent) keeps it.
    """
    if msg.get("type") in ("frame", "data") and "stamp" not in msg:
        msg = {**msg, "stamp": stamp(str(msg.get("channelId") or ""))}
    await ws.send(json.dumps(msg))


async def answer_clock_ping(ws, msg: dict[str, Any]) -> None:
    """Reply to the hub's ``clock_ping`` with the two readings taken on THIS side.

    Answer immediately, with nothing between the two readings but the reply itself: the round trip is the
    measurement, so every millisecond spent here is a millisecond of uncertainty charged against every
    stamp this runtime will ever send.
    """
    t2 = now_micros()
    t3 = now_micros()
    await ws.send(
        json.dumps({"type": "clock_pong", "id": msg.get("id"), "t1": msg.get("t1"), "t2": t2, "t3": t3, "clock": clock_ref()})
    )
