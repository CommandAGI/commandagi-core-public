"""Smoke test for the Windows-native control backend (agent.computer_win).

Run from the deployments/workloads/machines/desktop-vm-runtime directory so `agent` is importable as a package:

    cd deployments/workloads/machines/desktop-vm-runtime && python -m agent.win_smoke   (or: python agent/win_smoke.py)

Asserts the public contract main.py depends on is present + callable, then exercises only the
SAFE affordances on a live interactive desktop session — capture, window enumeration, the
xdotool->pyautogui key translation, and a shell echo. It deliberately does NOT move the mouse,
click, type, scroll, or send key input, which would disrupt the runner's live session.

Exits non-zero on the first failed assertion so the GitHub Actions step fails loudly.
"""
from __future__ import annotations

import sys

# Import as a package member (computer_win does `from . import redact`).
from agent import computer_win as cw  # noqa: E402

# ── 1. Public contract: every name exists and is callable ─────────────────────────────────────
CONTRACT = [
    "screenshot",
    "screenshot_with_preview",
    "move",
    "click",
    "double_click",
    "type_text",
    "key",
    "scroll",
    "fs_read",
    "fs_write",
    "fs_list",
    "run_shell",
    "run_shell_session",
    "list_windows",
    "find_window",
    "capture_window",
    "execute",
]

# DISPLAY is an attribute (a string), not a callable — check it separately.
assert hasattr(cw, "DISPLAY"), "computer_win must expose DISPLAY"
assert isinstance(cw.DISPLAY, str), f"DISPLAY must be a str, got {type(cw.DISPLAY)!r}"

for name in CONTRACT:
    assert hasattr(cw, name), f"computer_win is missing required member: {name}"
    assert callable(getattr(cw, name)), f"computer_win.{name} must be callable"
print(f"[ok] public contract present: DISPLAY + {len(CONTRACT)} callables")

# ── 2. screenshot() returns a non-empty base64 string + sensible (w, h) ────────────────────────
b64, (w, h) = cw.screenshot()
assert isinstance(b64, str) and len(b64) > 100, f"screenshot b64 looks empty (len={len(b64)})"
assert isinstance(w, int) and isinstance(h, int), f"screenshot size not ints: {(w, h)!r}"
assert w > 0 and h > 0, f"screenshot size not positive: {(w, h)!r}"
print(f"[ok] screenshot() -> {len(b64)} b64 chars, {w}x{h}")

# ── 3. screenshot_with_preview() returns full b64 + (w, h) + a low preview b64 ─────────────────
full_b64, (pw, ph), low_b64 = cw.screenshot_with_preview()
assert isinstance(full_b64, str) and len(full_b64) > 100, "preview full b64 looks empty"
assert isinstance(low_b64, str) and len(low_b64) > 50, "preview low b64 looks empty"
assert isinstance(pw, int) and isinstance(ph, int) and pw > 0 and ph > 0, (
    f"preview size not sensible: {(pw, ph)!r}"
)
print(f"[ok] screenshot_with_preview() -> full {len(full_b64)} / low {len(low_b64)} b64 chars, {pw}x{ph}")

# ── 4. list_windows() returns a list (of {id, title}) ──────────────────────────────────────────
wins = cw.list_windows()
assert isinstance(wins, list), f"list_windows must return a list, got {type(wins)!r}"
for win in wins:
    assert isinstance(win, dict) and "id" in win and "title" in win, f"bad window entry: {win!r}"
print(f"[ok] list_windows() -> list of {len(wins)} window(s)")

# ── 5a. _KEYMAP / _xkey translation (pure mapping — sends NO input) ────────────────────────────
assert hasattr(cw, "_xkey") and callable(cw._xkey), "computer_win._xkey must exist"
assert hasattr(cw, "_KEYMAP") and isinstance(cw._KEYMAP, dict), "computer_win._KEYMAP must be a dict"
KEY_CASES = {
    "Return": "enter",   # xdotool keysym -> pyautogui
    "Escape": "esc",
    "ctrl": "ctrl",      # passthrough (case-insensitive)
    "Control_L": "ctrl",
    "Tab": "tab",        # not in map -> lowercased passthrough
    "Prior": "pageup",
    "super": "win",
}
for src, want in KEY_CASES.items():
    got = cw._xkey(src)
    assert got == want, f"_xkey({src!r}) == {got!r}, expected {want!r}"
print(f"[ok] _xkey translation verified for {len(KEY_CASES)} keysyms")

# ── 5b. run_shell('echo hi') produces output containing 'hi' ───────────────────────────────────
out = cw.run_shell("echo hi")
assert isinstance(out, str), f"run_shell must return a str, got {type(out)!r}"
assert "hi" in out, f"run_shell('echo hi') output missing 'hi': {out!r}"
print(f"[ok] run_shell('echo hi') -> {out!r}")

print("\nALL WINDOWS RUNTIME SMOKE CHECKS PASSED")
sys.exit(0)
