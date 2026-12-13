"""Windows-native computer control — drop-in replacement for `computer.py` on Windows hosts.

Mirrors the EXACT public contract `main.py` depends on (DISPLAY/screenshot/screenshot_with_preview/
move/click/double_click/type_text/key/scroll/fs_*/run_shell/run_shell_session/list_windows/
find_window/capture_window/execute), so the rest of the runtime works unchanged. The X11 surface
(scrot + xdotool) is replaced with native Windows:

  - capture : mss (fast GDI BitBlt grab), Pillow for encode/crop  — same as Linux module
  - input   : pyautogui (wraps Win32 SendInput) for mouse/keyboard/scroll
  - windows : pygetwindow for top-level window enumeration + geometry
  - shell   : cmd.exe (run_shell) / a cwd-tracking cmd.exe session (run_shell_session)

The model (Anthropic/OpenAI computer-use) emits xdotool-style key names ("Return", "ctrl+l", "Tab"),
because the tool was designed around xdotool. `key()` translates those to pyautogui names so the
SAME action stream that drives the Linux runtime drives Windows too.

These actions require an INTERACTIVE desktop session (autologon) — capture/SendInput are no-ops in
the non-interactive Session 0 a service runs in. The provisioner's PowerShell user-data configures
autologon and launches us in the logged-in session (deployments/platform/control/vm-provisioner: windowsUserData).

Deps (Windows only): deployments/workloads/machines/desktop-vm-runtime/requirements-win.txt — mss, pyautogui, pygetwindow, Pillow.
"""
from __future__ import annotations

import base64
import io
import os
import subprocess
import time
from typing import Any

import mss
import pyautogui
import pygetwindow as gw
from PIL import Image

from . import redact

pyautogui.FAILSAFE = False  # corner-of-screen abort would kill the agent; we drive it deliberately
pyautogui.PAUSE = 0.0       # we manage our own pacing in the loop

# The Linux module exposes DISPLAY (the X display string); main.py reads computer.DISPLAY when it
# spawns the screen-overlay helper. Windows has no X display — expose an empty string so that
# attribute access never raises; the overlay helper is X11-only and degrades to a no-op here.
DISPLAY = ""

SCREEN_W, SCREEN_H = pyautogui.size()


def _grab(region: dict | None = None) -> Image.Image:
    """Grab the primary monitor (or a region {top,left,width,height}) as a redacted RGB PIL image."""
    with mss.mss() as sct:
        mon = region or sct.monitors[1]  # monitors[1] == primary; [0] is the virtual union
        shot = sct.grab(mon)
        img = Image.frombytes("RGB", shot.size, shot.bgra, "raw", "BGRX")
    # Redaction is applied before the frame is ever encoded/transmitted or recorded (Data §3) —
    # identical policy to the Linux module so a redacted channel behaves the same on either OS.
    if redact.is_active():
        img = redact.apply(img)
    return img


def screenshot(scale: float = 1.0) -> tuple[str, tuple[int, int]]:
    """Capture the screen as a base64 PNG. Returns (b64, (w, h)). Same contract as the Linux module."""
    img = _grab()
    if scale != 1.0:
        img = img.resize((int(img.width * scale), int(img.height * scale)))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode(), (img.width, img.height)


def screenshot_with_preview(
    scale: float = 0.75, low_width: int = 360, low_quality: int = 45
) -> tuple[str, tuple[int, int], str]:
    """Capture once, return the full base64 PNG plus a cheap base64-JPEG `low` preview of the same
    frame (docs/STREAMS.md §6) — byte-for-byte the same contract as the Linux module's encoder so the
    stream loop in main.py is OS-agnostic. Returns (full_b64_png, (w, h), low_b64_jpeg)."""
    img = _grab()
    if scale != 1.0:
        img = img.resize((int(img.width * scale), int(img.height * scale)))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    full_b64 = base64.b64encode(buf.getvalue()).decode()
    low = img
    if img.width > low_width:
        low = img.resize((low_width, max(1, round(img.height * low_width / img.width))))
    lbuf = io.BytesIO()
    low.save(lbuf, format="JPEG", quality=low_quality)
    return full_b64, (img.width, img.height), base64.b64encode(lbuf.getvalue()).decode()


def move(x: int, y: int) -> None:
    pyautogui.moveTo(x, y)


def click(x: int, y: int, button: int = 1) -> None:
    btn = {1: "left", 2: "middle", 3: "right"}.get(button, "left")
    pyautogui.click(x, y, button=btn)


def double_click(x: int, y: int) -> None:
    pyautogui.doubleClick(x, y)


def type_text(text: str) -> None:
    pyautogui.typewrite(text, interval=0.02)


# xdotool keysym  ->  pyautogui key name. Covers what computer-use models actually emit.
_KEYMAP = {
    "return": "enter", "kp_enter": "enter", "escape": "esc", "prior": "pageup",
    "next": "pagedown", "super": "win", "super_l": "win", "super_r": "win",
    "control": "ctrl", "control_l": "ctrl", "control_r": "ctrl",
    "alt_l": "alt", "alt_r": "alt", "shift_l": "shift", "shift_r": "shift",
    "bracketleft": "[", "bracketright": "]", "minus": "-", "equal": "=",
}


def _xkey(part: str) -> str:
    p = part.strip().lower()
    return _KEYMAP.get(p, p)


def key(combo: str) -> None:
    """Press a key combo. Accepts xdotool form ("ctrl+l", "Return", "Tab")."""
    parts = [_xkey(p) for p in combo.split("+") if p.strip()]
    if not parts:
        return
    if len(parts) == 1:
        pyautogui.press(parts[0])
    else:
        pyautogui.hotkey(*parts)


def scroll(x: int, y: int, dy: int) -> None:
    # xdotool used 1 "click" per unit; pyautogui scroll is in notches — scale up for parity.
    pyautogui.moveTo(x, y)
    pyautogui.scroll(-dy * 100)  # dy>0 means scroll down in the Linux module's convention


# ─── Direct filesystem + shell affordances (identical to the Linux module; pure Python) ───────

HOME = os.path.expanduser("~")


def _safe_path(path: str) -> str:
    return path if os.path.isabs(path) else os.path.join(HOME, path)


def fs_read(path: str, max_bytes: int = 100_000) -> str:
    p = _safe_path(path)
    with open(p, "r", errors="replace") as f:
        data = f.read(max_bytes + 1)
    return data[:max_bytes] + ("\n…(truncated)" if len(data) > max_bytes else "")


def fs_write(path: str, text: str) -> str:
    p = _safe_path(path)
    os.makedirs(os.path.dirname(p) or ".", exist_ok=True)
    with open(p, "w") as f:
        f.write(text)
    return f"wrote {len(text)} bytes to {p}"


def fs_list(path: str = ".") -> str:
    p = _safe_path(path)
    entries = []
    for name in sorted(os.listdir(p)):
        full = os.path.join(p, name)
        entries.append(f"{'d' if os.path.isdir(full) else '-'} {name}")
    return "\n".join(entries) or "(empty)"


def run_shell(command: str, timeout: int = 60) -> str:
    """Run via the platform shell (cmd.exe on Windows) in the home dir; combined stdout/stderr (capped)."""
    proc = subprocess.run(
        command, shell=True, cwd=HOME, capture_output=True, text=True, timeout=timeout,
    )
    out = (proc.stdout or "") + (proc.stderr or "")
    out = out[:8000] + ("\n…(truncated)" if len(out) > 8000 else "")
    return f"[exit {proc.returncode}]\n{out}".strip()


# Marker the session shell appends so we can recover the working directory after each command. Picked
# to be vanishingly unlikely to appear in real output. Mirrors the Linux module's _CWD_MARKER.
_CWD_MARKER = "__CAGI_CWD__"


def run_shell_session(command: str, cwd: str | None = None, timeout: int = 120) -> dict[str, Any]:
    """Run one command for an INTERACTIVE terminal session and report structured output + the working
    directory after it ran — the Windows analogue of the Linux module's bash-backed `run_shell_session`.

    Runs under cmd.exe: `cd /d <target>` (fall back to HOME), then the command, then echo a trailing
    marker carrying the errorlevel + `%cd%` so a `cd foo` inside the command sticks for the next call.
    `&` chains the parts so the marker prints regardless of the command's exit code; delayed expansion
    (`/v:on` + `!errorlevel!`/`!cd!`) reads them AFTER the command ran. Returns `{output, exitCode, cwd}`.
    """
    target = cwd or HOME
    # cmd.exe one-liner: cd into target (|| HOME), run command, then print "<marker><errorlevel>|<cwd>".
    wrapped = (
        f'cd /d "{target}" 2>nul || cd /d "{HOME}" & '
        f"{command} & "
        f"echo {_CWD_MARKER}!errorlevel!^|!cd!"
    )
    new_cwd, code, raw = target, 0, ""
    try:
        proc = subprocess.run(
            ["cmd.exe", "/v:on", "/c", wrapped], cwd=HOME,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=timeout,
        )
        raw = proc.stdout or ""
    except subprocess.TimeoutExpired as e:
        partial = e.output if isinstance(e.output, str) else (e.output.decode() if e.output else "")
        raw, code = f"{partial}\n[command timed out after {timeout}s]", 124

    idx = raw.rfind(_CWD_MARKER)
    if idx != -1:
        tail = raw[idx + len(_CWD_MARKER):].strip().splitlines()
        if tail:
            ec, _, cwd_part = tail[0].partition("|")
            try:
                code = int(ec.strip())
            except ValueError:
                pass
            if cwd_part.strip():
                new_cwd = cwd_part.strip()
        raw = raw[:idx].rstrip("\r\n")
    raw = raw[:64000] + ("\n…(truncated)" if len(raw) > 64000 else "")
    return {"output": raw, "exitCode": code, "cwd": new_cwd}


# ─── Window-scoped capture (pygetwindow gives titles + geometry) ──────────────────────────────

def list_windows() -> list[dict[str, str]]:
    """List visible top-level windows as {id, title}. The id is the HWND (stringified)."""
    wins = []
    for w in gw.getAllWindows():
        title = (w.title or "").strip()
        if title and w.visible and w.width > 0 and w.height > 0:
            wins.append({"id": str(w._hWnd), "title": title})
    return wins


def find_window(match: str) -> dict[str, str] | None:
    match_l = match.lower()
    for w in list_windows():
        if match_l in w["title"].lower():
            return w
    return None


def _window_by_id(win_id: str):
    try:
        target = int(win_id)
    except ValueError:
        return None
    for w in gw.getAllWindows():
        if w._hWnd == target:
            return w
    return None


def capture_window(win_id: str, scale: float = 1.0):
    """Capture a single window by cropping the screen to its geometry. None if gone."""
    w = _window_by_id(win_id)
    if w is None or w.width <= 0 or w.height <= 0:
        return None
    region = {"left": max(0, w.left), "top": max(0, w.top), "width": w.width, "height": w.height}
    try:
        crop = _grab(region)
    except Exception:  # noqa: BLE001 — window may have closed mid-grab
        return None
    if scale != 1.0:
        crop = crop.resize((max(1, int(crop.width * scale)), max(1, int(crop.height * scale))))
    buf = io.BytesIO()
    crop.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode(), (crop.width, crop.height)


def execute(action: dict[str, Any]) -> None:
    """Execute a single computer-use action dict from the model. Identical dispatch to the Linux module."""
    t = action.get("type")
    if t in ("click", "left_click"):
        click(int(action["x"]), int(action["y"]))
    elif t == "double_click":
        double_click(int(action["x"]), int(action["y"]))
    elif t == "right_click":
        click(int(action["x"]), int(action["y"]), button=3)
    elif t in ("move", "mouse_move"):
        move(int(action["x"]), int(action["y"]))
    elif t == "type":
        type_text(str(action["text"]))
    elif t in ("key", "keypress"):
        key(str(action.get("key") or action.get("keys")))
    elif t == "scroll":
        scroll(int(action.get("x", SCREEN_W // 2)), int(action.get("y", SCREEN_H // 2)), int(action.get("dy", 3)))
    elif t == "wait":
        time.sleep(float(action.get("seconds", 0.5)))
    else:
        raise ValueError(f"unknown action: {t}")
