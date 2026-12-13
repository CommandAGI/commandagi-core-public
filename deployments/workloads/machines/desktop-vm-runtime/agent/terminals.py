"""Attach to EXISTING terminals (tmux / GNU screen) — docs/SURFACES.md §2g.

The VM analogue of the host daemon's SystemTerminals: enumerate terminals a human (or an earlier
agent step) already has open, capture one's scrollback as text, and route type/key input back via
the matching send mechanism. Pure helpers (no module state); the live `terminal` surfaces that
consume them live in main.py. macOS AppleScript kinds don't apply here.
"""
from __future__ import annotations

import time

_TMUX_LIST_FORMAT = "#{pane_id}\t#{session_name}:#{window_index}.#{pane_index}\t#{window_name}\t#{pane_current_command}"

# xdotool-style combo → tmux send-keys key name.
_TMUX_KEYS = {"Return": "Enter", "BackSpace": "BSpace", "space": "Space", "Up": "Up", "Down": "Down",
              "Left": "Left", "Right": "Right", "Page_Up": "PageUp", "Page_Down": "PageDown",
              "Home": "Home", "End": "End", "Delete": "DC", "Escape": "Escape", "Tab": "Tab"}
# xdotool-style combo → raw bytes for `screen -X stuff`.
_RAW_KEYS = {"Return": "\r", "BackSpace": "\x7f", "space": " ", "Escape": "\x1b", "Tab": "\t",
             "Up": "\x1b[A", "Down": "\x1b[B", "Right": "\x1b[C", "Left": "\x1b[D",
             "Home": "\x1b[H", "End": "\x1b[F", "Delete": "\x1b[3~", "Page_Up": "\x1b[5~", "Page_Down": "\x1b[6~"}


def tmux_key(combo: str) -> str:
    parts = combo.split("+")
    name = parts.pop() if parts else ""
    prefix = ""
    for m in parts:
        p = m.lower()
        if p in ("ctrl", "control"):
            prefix += "C-"
        elif p in ("alt", "meta"):
            prefix += "M-"
        elif p == "shift":
            prefix += "S-"
    return prefix + _TMUX_KEYS.get(name, name)


def raw_key(combo: str) -> str:
    parts = combo.split("+")
    name = parts.pop() if parts else ""
    mods = [m.lower() for m in parts]
    if ("ctrl" in mods or "control" in mods) and len(name) == 1 and name.isalpha():
        return chr(ord(name.lower()) - 96)  # ctrl+c → \x03
    if "alt" in mods or "meta" in mods:
        return "\x1b" + _RAW_KEYS.get(name, name)
    return _RAW_KEYS.get(name, name)


def list_terminals() -> str:
    """Enumerate attachable terminals (tmux panes + screen sessions) with honest capability notes."""
    import subprocess

    rows: list[str] = []
    caps: list[str] = []
    try:
        r = subprocess.run(["tmux", "list-panes", "-a", "-F", _TMUX_LIST_FORMAT],
                           capture_output=True, text=True, timeout=5)
        caps.append("tmux: available (attach + full input)")
        if r.returncode == 0:
            for line in r.stdout.splitlines():
                parts = line.split("\t")
                if parts and parts[0]:
                    rows.append(f"tmux:{parts[0]}  [tmux]  {' '.join(p for p in parts[1:] if p)}")
    except FileNotFoundError:
        caps.append("tmux: not installed")
    except Exception as e:  # noqa: BLE001
        caps.append(f"tmux: error ({e})")
    try:
        r = subprocess.run(["screen", "-ls"], capture_output=True, text=True, timeout=5)
        caps.append("screen: available (attach + input via stuff)")
        import re as _re

        for line in r.stdout.splitlines():
            m = _re.match(r"^\s+(\S+)\s+\(([^)]*)\)\s*(\([^)]*\))?", line)
            if m:
                rows.append(f"screen:{m.group(1)}  [screen]  {m.group(3) or m.group(2) or ''}".rstrip())
    except FileNotFoundError:
        caps.append("screen: not installed")
    except Exception as e:  # noqa: BLE001
        caps.append(f"screen: error ({e})")
    return ("terminals (attach with stream_terminal_attach + target):\n"
            + ("\n".join(rows) or "(none found)")
            + "\ncapabilities:\n" + "\n".join(caps))


def terminal_capture(target: str) -> str:
    """Scrollback tail (~200 lines) of an attached terminal; raises when it's gone."""
    import os as _os
    import subprocess
    import tempfile

    kind, _, tid = target.partition(":")
    if kind == "tmux":
        r = subprocess.run(["tmux", "capture-pane", "-p", "-t", tid, "-S", "-200"],
                           capture_output=True, text=True, timeout=5)
        if r.returncode != 0:
            raise RuntimeError(r.stderr.strip() or f"tmux pane '{tid}' gone")
        return (r.stdout.rstrip() + "\n")[-16384:]
    if kind == "screen":
        fd, path = tempfile.mkstemp(prefix="cagi-screen-", suffix=".txt")
        _os.close(fd)
        try:
            r = subprocess.run(["screen", "-S", tid, "-X", "hardcopy", "-h", path],
                               capture_output=True, text=True, timeout=5)
            if r.returncode != 0:
                raise RuntimeError(r.stderr.strip() or f"screen session '{tid}' gone")
            text = ""
            for _ in range(10):  # hardcopy lands asynchronously inside screen
                try:
                    with open(path, "r", errors="replace") as fh:
                        text = fh.read()
                    if text:
                        break
                except FileNotFoundError:
                    pass
                time.sleep(0.05)
            lines = text.rstrip().split("\n")
            return ("\n".join(lines[-200:]) + "\n")[-16384:]
        finally:
            try:
                _os.unlink(path)
            except FileNotFoundError:
                pass
    raise RuntimeError(f"unknown terminal target '{target}' — use an id from list_terminals (tmux:%1 / screen:1234.name)")


def terminal_input(target: str, action: str, payload: dict) -> None:
    """Route a type/key control action into an attached terminal via its send mechanism."""
    import subprocess

    kind, _, tid = target.partition(":")
    if action == "type":
        text = str(payload.get("text", ""))
        if not text:
            return
        if kind == "tmux":
            subprocess.run(["tmux", "send-keys", "-t", tid, "-l", "--", text], check=True, timeout=5)
        elif kind == "screen":
            # `stuff` expands $VAR and ^X (screen string escapes) — escape for literal text.
            import re as _re

            subprocess.run(["screen", "-S", tid, "-X", "stuff", _re.sub(r"[$^\\]", r"\\\g<0>", text)], check=True, timeout=5)
        else:
            raise RuntimeError(f"cannot type into '{target}'")
    elif action == "key":
        combo = str(payload.get("key", ""))
        if kind == "tmux":
            subprocess.run(["tmux", "send-keys", "-t", tid, tmux_key(combo)], check=True, timeout=5)
        elif kind == "screen":
            subprocess.run(["screen", "-S", tid, "-X", "stuff", raw_key(combo)], check=True, timeout=5)
        else:
            raise RuntimeError(f"cannot send keys to '{target}'")
    # pointer actions have no terminal analogue — dropped, never mis-aimed at the desktop
