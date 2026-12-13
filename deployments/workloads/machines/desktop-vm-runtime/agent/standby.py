"""CommandAGI rental standby loop.

Runs on a seller's own hardware (robot/computer) that's listed for rent. The device stays online by
**polling** the edge for connect commands — keyless pull, exactly like the GCP provisioner, so we
never reach inbound into the seller's machine. When a buyer rents the device, the edge enqueues a
"connect to buyer thread" command; this loop claims it and launches the normal runtime
(`agent.main`) bound to that thread, where the agent (or the buyer, via remote control) drives the
real hardware over the same WebSocket control plane a cloud VM uses.

Environment:
  COMMANDAGI_POLL_URL    https URL of this rental device's poll endpoint (/rental-devices/<id>/poll)
  COMMANDAGI_TOKEN       long-lived runtime token scoped to this rental device
  COMMANDAGI_POLL_INTERVAL  seconds between polls (default 5; also the online heartbeat cadence)

The poll doubles as the online heartbeat, so we poll on a fixed interval even while a thread runs.
"""
from __future__ import annotations

import os
import subprocess
import sys
import time

import requests

POLL_URL = os.environ["COMMANDAGI_POLL_URL"]
TOKEN = os.environ["COMMANDAGI_TOKEN"]
POLL_INTERVAL = float(os.environ.get("COMMANDAGI_POLL_INTERVAL", "5"))


def poll() -> list[dict]:
    """Heartbeat + claim any pending connect commands."""
    r = requests.get(POLL_URL, headers={"authorization": f"Bearer {TOKEN}"}, timeout=20)
    r.raise_for_status()
    return r.json().get("commands", [])


def launch_thread(cmd: dict) -> subprocess.Popen:
    """Spawn the normal runtime for one rented thread, bound to the buyer's thread + embodiment."""
    env = dict(os.environ)
    env["COMMANDAGI_CONTROL_URL"] = cmd["controlUrl"]
    env["COMMANDAGI_TOKEN"] = cmd["token"]
    env["COMMANDAGI_CONTAINER_ID"] = cmd["containerId"]
    # `embodimentId`, which is what `enqueueConnect` actually writes into the command
    # (deployments/platform/cloudflare/api-worker/src/routes/rentals.ts). This read `deviceId` — a name from before the rename — so it
    # silently resolved to "" on every rental, and the runtime it spawned could not say which machine
    # it was. Nothing crashed, which is why it survived: an empty string is a valid env var.
    env["COMMANDAGI_EMBODIMENT_ID"] = cmd.get("embodimentId", "")
    env["COMMANDAGI_MODEL"] = cmd.get("model", "")
    print(
        f"[standby] renting → thread {cmd.get('threadId')} embodiment {cmd.get('embodimentId')}",
        flush=True,
    )
    return subprocess.Popen([sys.executable, "-m", "agent.main"], env=env)


def main() -> None:
    children: list[subprocess.Popen] = []
    print(f"[standby] online — polling {POLL_URL} every {POLL_INTERVAL}s", flush=True)
    while True:
        # Reap finished threads (the WS closed when the buyer's thread ended).
        for ch in [c for c in children if c.poll() is not None]:
            print(f"[standby] thread ended (exit {ch.returncode}) — back to standby", flush=True)
            children.remove(ch)
        try:
            for cmd in poll():
                if cmd.get("controlUrl"):
                    children.append(launch_thread(cmd))
        except Exception as e:  # noqa: BLE001 — transient network/edge error; keep polling
            print(f"[standby] poll error: {e}", flush=True)
        time.sleep(POLL_INTERVAL)


if __name__ == "__main__":
    main()
