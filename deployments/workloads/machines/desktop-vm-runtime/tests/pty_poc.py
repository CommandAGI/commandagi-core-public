#!/usr/bin/env python3
"""PoC + smoke test for the IDE's true PTY (deployments/workloads/machines/desktop-vm-runtime/agent/pty_term.py).

Proves the things the one-shot `exec` shell CANNOT do — the exact capabilities that make the IDE
"ready for remote development":

  1. raw byte passthrough     — ANSI escape sequences survive (colour, cursor) → real terminal UIs
  2. persistent shell state   — `cd` / shell vars persist across inputs (one long-lived process)
  3. interactive REPL         — drive `python3` line-by-line, read its answers
  4. signal delivery (Ctrl-C) — \x03 interrupts a running command via SIGINT (impossible over a pipe)
  5. window size + SIGWINCH    — resize is observable inside the shell (`stty size`)
  6. clean lifecycle           — `exit` ends the shell; `alive` flips; `close()` is idempotent

Run standalone, no deps, no X11, no network:  python3 deployments/workloads/machines/desktop-vm-runtime/tests/pty_poc.py
Exit code 0 = all assertions passed.
"""

from __future__ import annotations

import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from agent.pty_term import PtyProcess  # noqa: E402


def drain(p: PtyProcess, seconds: float = 0.6) -> str:
    """Collect the PTY's output for a short window (terminals answer asynchronously)."""
    deadline = time.time() + seconds
    out = bytearray()
    while time.time() < deadline:
        chunk = p.read_nonblocking()
        if chunk:
            out += chunk
            deadline = time.time() + 0.15  # keep reading while bytes flow
        else:
            time.sleep(0.01)
    return out.decode(errors="replace")


def send(p: PtyProcess, s: str) -> None:
    p.write(s.encode())


PASS, FAIL = "\033[32mPASS\033[0m", "\033[31mFAIL\033[0m"
failures = 0


def check(name: str, ok: bool, detail: str = "") -> None:
    global failures
    print(f"  [{PASS if ok else FAIL}] {name}" + (f"  — {detail}" if detail and not ok else ""))
    if not ok:
        failures += 1


def main() -> int:
    print("\n=== PTY PoC: a real interactive terminal for the IDE ===\n")

    p = PtyProcess(cols=80, rows=24)
    banner = drain(p, 0.8)  # login shell prints its prompt
    check("1. shell starts on a PTY", p.alive and len(banner) > 0, f"alive={p.alive} bytes={len(banner)}")

    # ── raw ANSI escape passthrough (a pipe-based exec would never emit ESC) ──────────────────────
    send(p, "printf '\\033[31mRED\\033[0m done\\n'\n")
    out = drain(p)
    check("2. raw ANSI escapes pass through", "\x1b[31m" in out or "\x1b[31mRED" in out,
          f"no ESC seq in: {out!r}")

    # ── persistent working directory + shell state across inputs ─────────────────────────────────
    send(p, "cd /tmp && echo CWD=$(pwd)\n")
    out = drain(p)
    check("3. cwd persists (cd sticks)", "CWD=/tmp" in out, f"got: {out!r}")
    send(p, "MSG=hello-pty; echo VAR=$MSG\n")
    out = drain(p)
    check("3b. shell vars persist (same process)", "VAR=hello-pty" in out, f"got: {out!r}")

    # ── interactive REPL: drive python line-by-line ──────────────────────────────────────────────
    send(p, "python3\n")
    drain(p, 0.6)
    send(p, "print(6 * 7)\n")
    out = drain(p)
    check("4. interactive REPL (python prints 42)", "42" in out, f"got: {out!r}")
    send(p, "exit()\n")
    drain(p, 0.4)

    # ── signal delivery: Ctrl-C interrupts a running command ─────────────────────────────────────
    # `$?` == 130 (128 + SIGINT) is the definitive proof the signal reached the foreground process.
    # (We can't assert on a marker's absence — a PTY *echoes* the typed command line, so the marker
    #  text appears as input echo regardless. A pipe-based exec could never deliver the signal at all.)
    send(p, "sleep 30\n")
    time.sleep(0.3)
    send(p, "\x03")  # Ctrl-C → SIGINT
    drain(p, 0.6)
    send(p, "echo RC=$?\n")
    out = drain(p)
    check("5. Ctrl-C delivers SIGINT (exit code 130)", "RC=130" in out, f"got: {out!r}")

    # ── window size + SIGWINCH: resize is visible inside the shell ───────────────────────────────
    p.resize(cols=120, rows=40)
    time.sleep(0.2)
    send(p, "stty size </dev/tty\n")
    out = drain(p)
    check("6. resize reflected (stty size = '40 120')", "40 120" in out, f"got: {out!r}")

    # ── lifecycle: exit ends the shell, close() is idempotent ────────────────────────────────────
    send(p, "exit\n")
    time.sleep(0.4)
    # drain any trailing output so the child fully reaps
    drain(p, 0.4)
    ended = not p.alive
    check("7. `exit` ends the shell (alive flips false)", ended, f"alive={p.alive}")
    p.close()
    p.close()  # idempotent — must not raise
    check("7b. close() is idempotent", True)

    print(f"\n{'='*52}")
    if failures == 0:
        print(f"\033[32mALL PASSED\033[0m — the IDE terminal is a genuine PTY, not an exec pipe.\n")
        return 0
    print(f"\033[31m{failures} CHECK(S) FAILED\033[0m\n")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
