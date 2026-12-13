#!/usr/bin/env python3
"""End-to-end PoC of the IDE terminal's WIRE PROTOCOL, against the REAL runtime control loop.

The companion `pty_poc.py` proves the PTY primitive. This proves the full path the browser actually
speaks: it drives the genuine `agent/main.py` handlers (`handle_incoming`) and streamer (`pty_pump`)
through a fake WebSocket — the same `control` / `data` / `action_result` envelopes the Durable Object
forwards — with NO real VM, X11, or network. If this passes, the IDE's xterm.js terminal will work
against a live runtime, because it talks to these exact handlers.

Flow (mirrors PtyTerminal.tsx + LinuxBridge.tsx):
  → control pty_open  {cols,rows}      ⇐ action_result {channelId}          (answering)
  → control pty_input {channelId,data} ⇐ data pty-v1 {channelId, <bytes>}   (echo + output)
  → control pty_resize{channelId,…}    … `stty size` reflects the new geometry
  → control pty_close {channelId}      ⇐ channels list no longer advertises the pty

Run:  python3 deployments/workloads/machines/desktop-vm-runtime/tests/pty_e2e_poc.py   (exit 0 = all assertions passed)
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import sys

os.environ.setdefault("COMMANDAGI_CONTROL_URL", "wss://local-poc")
os.environ.setdefault("COMMANDAGI_TOKEN", "poc-token")
os.environ.setdefault("COMMANDAGI_CONTAINER_ID", "poc-world")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from agent import main  # noqa: E402

PASS, FAIL = "\033[32mPASS\033[0m", "\033[31mFAIL\033[0m"
failures = 0


def check(name: str, ok: bool, detail: str = "") -> None:
    global failures
    print(f"  [{PASS if ok else FAIL}] {name}" + (f"  — {detail}" if detail and not ok else ""))
    if not ok:
        failures += 1


class FakeWS:
    """A stand-in for the runtime↔DO socket: `send` records outbound frames; async-iteration yields
    the control frames we feed in (terminated by a sentinel so `handle_incoming` returns cleanly)."""

    def __init__(self) -> None:
        self.sent: list[dict] = []
        self._inbox: asyncio.Queue = asyncio.Queue()

    async def send(self, raw: str) -> None:
        self.sent.append(json.loads(raw))

    async def feed(self, msg: dict) -> None:
        await self._inbox.put(json.dumps(msg))

    async def end(self) -> None:
        await self._inbox.put(None)  # sentinel → StopAsyncIteration

    def __aiter__(self):
        return self

    async def __anext__(self) -> str:
        item = await self._inbox.get()
        if item is None:
            raise StopAsyncIteration
        return item

    # ── helpers over the recorded outbound frames ────────────────────────────────────────────────
    def pop_action_result(self, action: str) -> dict | None:
        for m in self.sent:
            if m.get("type") == "action_result" and m.get("action") == action:
                return m
        return None

    def pty_text(self, channel_id: str) -> str:
        """Concatenate + decode every pty-v1 data frame seen for a channel."""
        out = bytearray()
        for m in self.sent:
            if m.get("type") == "data" and m.get("format") == "pty-v1" and m.get("channelId") == channel_id:
                url = m.get("url", "")
                out += base64.b64decode(url.split(",", 1)[1]) if "," in url else b""
        return out.decode(errors="replace")

    def latest_channels(self) -> list[dict]:
        chans: list[dict] = []
        for m in self.sent:
            if m.get("type") == "channels":
                chans = m.get("channels", [])
        return chans


def b64(s: str) -> str:
    return base64.b64encode(s.encode()).decode()


async def run() -> int:
    print("\n=== PTY E2E PoC: the real runtime control loop over a fake socket ===\n")
    ws = FakeWS()

    # Drive the genuine handlers concurrently, exactly as main.run() gathers them.
    incoming = asyncio.create_task(main.handle_incoming(ws))
    pump = asyncio.create_task(main.pty_pump(ws))

    async def settle(seconds: float = 0.7) -> None:
        await asyncio.sleep(seconds)

    # 1. pty_open → action_result carrying a fresh channelId.
    await ws.feed({"type": "control", "action": "pty_open", "payload": {"cols": 80, "rows": 24}, "requestId": "r1"})
    await settle()
    res = ws.pop_action_result("pty_open")
    channel = (res or {}).get("result", {}).get("channelId")
    check("1. pty_open echoes a channelId (action_result)", bool(channel), f"got: {res!r}")
    check("1b. channel is announced as kind 'pty'",
          any(c.get("channelId") == channel and c.get("kind") == "pty" for c in ws.latest_channels()),
          f"channels: {ws.latest_channels()!r}")
    if not channel:
        await shutdown(ws, incoming, pump)
        return 1

    # 2. pty_input → the shell echoes the command and runs it; output streams back as pty-v1.
    await ws.feed({"type": "control", "action": "pty_input", "payload": {"channelId": channel, "data": b64("echo e2e-hello-123\n")}})
    await settle()
    text = ws.pty_text(channel)
    check("2. pty_input runs a command, output streams as pty-v1", "e2e-hello-123" in text,
          f"got: {text[-200:]!r}")

    # 3. persistent cwd across inputs (it's one long-lived shell, not a fresh exec each time).
    await ws.feed({"type": "control", "action": "pty_input", "payload": {"channelId": channel, "data": b64("cd /tmp && echo HERE=$(pwd)\n")}})
    await settle()
    check("3. cwd persists across inputs", "HERE=/tmp" in ws.pty_text(channel), "no HERE=/tmp")

    # 4. pty_resize → SIGWINCH; the shell sees the new geometry.
    await ws.feed({"type": "control", "action": "pty_resize", "payload": {"channelId": channel, "cols": 120, "rows": 40}})
    await settle(0.3)
    await ws.feed({"type": "control", "action": "pty_input", "payload": {"channelId": channel, "data": b64("stty size </dev/tty\n")}})
    await settle()
    check("4. pty_resize reaches the shell (stty size = '40 120')", "40 120" in ws.pty_text(channel),
          f"tail: {ws.pty_text(channel)[-160:]!r}")

    # 5. pty_close → surface torn down, no longer advertised.
    await ws.feed({"type": "control", "action": "pty_close", "payload": {"channelId": channel}})
    await settle(0.3)
    still_listed = any(c.get("channelId") == channel for c in ws.latest_channels())
    check("5. pty_close tears the surface down", (not still_listed) and (channel not in main.pty_sessions),
          f"listed={still_listed} in_sessions={channel in main.pty_sessions}")

    await shutdown(ws, incoming, pump)

    print(f"\n{'='*56}")
    if failures == 0:
        print("\033[32mALL PASSED\033[0m — the IDE terminal's wire protocol works against the real runtime.\n")
        return 0
    print(f"\033[31m{failures} CHECK(S) FAILED\033[0m\n")
    return 1


async def shutdown(ws: FakeWS, incoming: asyncio.Task, pump: asyncio.Task) -> None:
    # Reap any PTYs the run left open, then stop the handlers.
    for cid in list(main.pty_sessions):
        main._close_pty(cid)
    await ws.end()
    try:
        await asyncio.wait_for(incoming, timeout=2)
    except (asyncio.TimeoutError, asyncio.CancelledError):
        incoming.cancel()
    pump.cancel()
    try:
        await pump
    except asyncio.CancelledError:
        pass


if __name__ == "__main__":
    raise SystemExit(asyncio.run(run()))
