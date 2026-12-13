"""Computer control: screen capture + mouse/keyboard input on the virtual X display.

Uses scrot/xdotool under the hood (installed in the image). Screenshots are captured as PNG and
base64-encoded for the model; input actions are executed against the live X session the desktop
apps run in. This is the real surface the agent drives — no emulation.
"""
from __future__ import annotations

import base64
import io
import os
import shlex
import subprocess
import time
import uuid
from typing import Any

from PIL import Image

from . import redact

# The X display to drive. Cloud VMs use the headless :99; a personal desktop connects to its real
# display (e.g. :0) via COMMANDAGI_DISPLAY.
DISPLAY = os.environ.get("COMMANDAGI_DISPLAY", ":99")
SCREEN_W = 1280
SCREEN_H = 800


def _run(args: list[str]) -> str:
    return subprocess.run(
        args, capture_output=True, text=True, env={"DISPLAY": DISPLAY}
    ).stdout


def _capture_image(scale: float = 1.0) -> Image.Image:
    """Grab the screen as a redacted, optionally-scaled PIL image (shared by all encoders below)."""
    # Unique path per call so concurrent captures (frame streamer + think loop) never collide.
    path = f"/tmp/frame-{uuid.uuid4().hex}.png"
    try:
        raw = subprocess.run(["scrot", "-o", path], env={"DISPLAY": DISPLAY}, capture_output=True)
        if raw.returncode != 0:
            raise RuntimeError(f"scrot failed: {raw.stderr.decode()}")
        img = Image.open(path).convert("RGB")
        if scale != 1.0:
            img = img.resize((int(img.width * scale), int(img.height * scale)))
        # Redaction is applied before the frame is ever encoded/transmitted or recorded (Data §3).
        if redact.is_active():
            img = redact.apply(img)
        return img
    finally:
        try:
            os.remove(path)
        except OSError:
            pass


def screenshot(scale: float = 1.0) -> tuple[str, tuple[int, int]]:
    """Capture the screen as a base64 PNG. Returns (b64, (w, h))."""
    img = _capture_image(scale)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode(), (img.width, img.height)


def screenshot_with_preview(
    scale: float = 0.75, low_width: int = 360, low_quality: int = 45
) -> tuple[str, tuple[int, int], str]:
    """Capture once, return the full base64 PNG plus a cheap base64-JPEG `low` preview of the same
    frame. The DO routes the low preview to decorative feed walls and the full frame to the interactive
    session view (docs/STREAMS.md §6) — downscaled here at the source so nothing transcodes downstream.
    Returns (full_b64_png, (w, h), low_b64_jpeg)."""
    img = _capture_image(scale)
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
    _run(["xdotool", "mousemove", str(x), str(y)])


def click(x: int, y: int, button: int = 1) -> None:
    _run(["xdotool", "mousemove", str(x), str(y), "click", str(button)])


def double_click(x: int, y: int) -> None:
    _run(["xdotool", "mousemove", str(x), str(y), "click", "--repeat", "2", "1"])


def type_text(text: str) -> None:
    _run(["xdotool", "type", "--delay", "20", text])


def key(combo: str) -> None:
    # combo like "ctrl+l", "Return", "Tab"
    _run(["xdotool", "key", combo])


def scroll(x: int, y: int, dy: int) -> None:
    button = 4 if dy < 0 else 5
    for _ in range(abs(dy)):
        _run(["xdotool", "mousemove", str(x), str(y), "click", str(button)])


def mouse_down(x: int, y: int, button: int = 1) -> None:
    """Move to (x,y) and HOLD the button. The open half of a live drag — the viewer sends this once,
    then streams `mouse_move` while the human's pointer is down, then `mouse_up`."""
    _run(["xdotool", "mousemove", str(x), str(y), "mousedown", str(button)])


def mouse_up(x: int, y: int, button: int = 1) -> None:
    """Move to (x,y) and RELEASE the held button — the close half of a live drag."""
    _run(["xdotool", "mousemove", str(x), str(y), "mouseup", str(button)])


def drag(x1: int, y1: int, x2: int, y2: int, button: int = 1, steps: int = 12) -> None:
    """Press at (x1,y1), travel to (x2,y2), release — a click-drag (text selection, slider, canvas).

    The path is INTERPOLATED and paced, not a teleport. This used to be a single xdotool invocation:
    `mousemove x1 y1 mousedown 1 mousemove x2 y2 mouseup 1` — one instantaneous jump, dispatched
    faster than a window manager can act on it. Dragging a WINDOW is the case that exposes it: xfwm4
    (like every WM) begins a move-grab on the button press and then follows MotionNotify events, so a
    press and a jump delivered in the same breath either lose the race with the grab or give the WM a
    single motion it interprets as a click that happened to land elsewhere. Nothing moves.

    A held button, several motions along the way, and a beat at each end is what a drag physically IS,
    and it is what applications are written to observe."""
    steps = max(2, steps)
    args = ["xdotool", "mousemove", str(x1), str(y1), "mousedown", str(button), "sleep", "0.06"]
    for i in range(1, steps + 1):
        args += [
            "mousemove",
            str(round(x1 + (x2 - x1) * i / steps)),
            str(round(y1 + (y2 - y1) * i / steps)),
            "sleep",
            "0.012",
        ]
    args += ["sleep", "0.06", "mouseup", str(button)]
    _run(args)


def pinch(x: int, y: int, scale: float) -> None:
    """Best-effort desktop zoom: a desktop has no native pinch, so emulate the near-universal
    ctrl+scroll zoom (browsers, maps, editors, image viewers). scale>1 zooms in, <1 zooms out."""
    button = 4 if scale >= 1 else 5  # 4 = wheel up (zoom in), 5 = wheel down (zoom out)
    _run(["xdotool", "keydown", "ctrl"])
    try:
        for _ in range(3):
            _run(["xdotool", "mousemove", str(x), str(y), "click", str(button)])
    finally:
        _run(["xdotool", "keyup", "ctrl"])


# ─── Direct filesystem + shell affordances (Claude-Code-like, in the VM's home dir) ──────────

HOME = os.path.expanduser("~")


def _safe_path(path: str) -> str:
    """Resolve a path; relative paths are rooted at the home dir."""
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
    """Run a shell command in the home dir and return combined stdout/stderr (capped)."""
    proc = subprocess.run(
        command, shell=True, cwd=HOME, capture_output=True, text=True, timeout=timeout,
        env={**os.environ, "DISPLAY": DISPLAY},
    )
    out = (proc.stdout or "") + (proc.stderr or "")
    out = out[:8000] + ("\n…(truncated)" if len(out) > 8000 else "")
    return f"[exit {proc.returncode}]\n{out}".strip()


def run_process(
    argv: list[str], stdin: str | None = None, cwd: str | None = None, timeout: int = 120
) -> dict[str, Any]:
    """Spawn ONE program from an argv vector, with NO shell in the path (`shell=False`).

    The shell-free dual of :func:`run_shell` / :func:`run_shell_session`. Nothing here is parsed as
    shell grammar: argv elements and the `stdin` blob go to the child verbatim, so running code is
    `["python3", "-u", "-"]` + the source on stdin rather than a heredoc that needs a POSIX shell to
    exist. Returns `{output, exitCode}` with stdout+stderr merged (ordering preserved) and capped.
    """
    if not argv:
        raise ValueError("run_process needs a non-empty argv")
    try:
        proc = subprocess.run(
            argv, shell=False, cwd=cwd or HOME, input=stdin if stdin is not None else "",
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=timeout,
            env={**os.environ, "DISPLAY": DISPLAY},
        )
        raw, code = proc.stdout or "", proc.returncode
    except subprocess.TimeoutExpired as e:
        partial = e.output if isinstance(e.output, str) else (e.output.decode() if e.output else "")
        raw, code = f"{partial}\n[command timed out after {timeout}s]", 124
    except FileNotFoundError:
        # The program isn't installed — a real, distinct failure from "your code raised".
        return {"output": f"[spawn error] {argv[0]}: not found on this machine", "exitCode": 127}
    raw = raw[:64000] + ("\n…(truncated)" if len(raw) > 64000 else "")
    return {"output": raw.strip(), "exitCode": code}


# Marker the session shell appends so we can recover the working directory after each command. Picked
# to be vanishingly unlikely to appear in real output.
_CWD_MARKER = "__CAGI_CWD__"


def run_shell_session(command: str, cwd: str | None = None, timeout: int = 120) -> dict[str, Any]:
    """Run one command for an INTERACTIVE terminal session and report structured output + the working
    directory after it ran.

    Plain `run_shell` is stateless (always `cwd=HOME`). A terminal needs a persistent working directory
    across commands, so we `cd` into the caller-supplied `cwd` first, run the command with stdout+stderr
    merged (preserving interleave + ordering), then print a trailing marker carrying `$(pwd)` — letting a
    `cd foo` in the command itself stick for the next call. Returns `{output, exitCode, cwd}`. Env vars
    don't persist between calls (each is its own process), but the working directory does, which is what
    a file-oriented shell needs. Runs under bash so `cd`, globbing, and pipelines behave as expected.
    """
    target = cwd or HOME
    # cd into the target (fall back to HOME if it's gone), run the command, then emit the new pwd.
    wrapped = (
        f"cd {shlex.quote(target)} 2>/dev/null || cd {shlex.quote(HOME)}; "
        f"{command}\n"
        f'__cagi_rc=$?; printf "\\n%s%s" "{_CWD_MARKER}" "$(pwd)"; exit $__cagi_rc'
    )
    try:
        proc = subprocess.run(
            wrapped, shell=True, executable="/bin/bash", cwd=HOME,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=timeout,
            env={**os.environ, "DISPLAY": DISPLAY},
        )
        raw, code = proc.stdout or "", proc.returncode
    except subprocess.TimeoutExpired as e:
        partial = e.output if isinstance(e.output, str) else (e.output.decode() if e.output else "")
        raw, code = f"{partial}\n[command timed out after {timeout}s]", 124

    new_cwd = target
    idx = raw.rfind(_CWD_MARKER)
    if idx != -1:
        tail = raw[idx + len(_CWD_MARKER):].strip()
        if tail:
            new_cwd = tail.splitlines()[0]
        raw = raw[:idx].rstrip("\n")
    raw = raw[:64000] + ("\n…(truncated)" if len(raw) > 64000 else "")
    return {"output": raw, "exitCode": code, "cwd": new_cwd}


# ─── Window-scoped capture ───────────────────────────────────────────────────────────────────

def list_windows() -> list[dict[str, str]]:
    """List mapped, visible top-level windows as {id, title}."""
    raw = _run(["xdotool", "search", "--onlyvisible", "--name", ""])
    wins = []
    for wid in raw.split():
        title = _run(["xdotool", "getwindowname", wid]).strip()
        if title:
            wins.append({"id": wid, "title": title})
    return wins


def find_window(match: str) -> dict[str, str] | None:
    match_l = match.lower()
    for w in list_windows():
        if match_l in w["title"].lower():
            return w
    return None


def _window_abs_geometry(win_id: str) -> dict[str, int] | None:
    """Root-absolute geometry of a window as {X, Y, WIDTH, HEIGHT}, or None if gone.

    We use `xwininfo -id`'s "Absolute upper-left" coordinates rather than `xdotool
    getwindowgeometry --shell`: under a reparenting WM (xfwm4 adds a titlebar frame), xdotool's
    X/Y are reported relative to the window's frame parent, not the root — so cropping the
    full-screen grab to those coords lands offset (the window's top rows get cut off). xwininfo
    always reports coordinates relative to the root, which is exactly what scrot's image uses.
    """
    out = _run(["xwininfo", "-id", win_id])
    keys = {
        "Absolute upper-left X": "X",
        "Absolute upper-left Y": "Y",
        "Width": "WIDTH",
        "Height": "HEIGHT",
    }
    vals: dict[str, int] = {}
    for line in out.splitlines():
        label, _, value = line.strip().partition(":")
        k = keys.get(label.strip())
        if k is not None:
            try:
                vals[k] = int(value.strip())
            except ValueError:
                pass
    if all(k in vals for k in ("X", "Y", "WIDTH", "HEIGHT")):
        return vals
    # Fallback: xdotool geometry (best-effort; may be frame-relative on some WMs).
    geo = _run(["xdotool", "getwindowgeometry", "--shell", win_id])
    fb: dict[str, int] = {}
    for line in geo.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            try:
                fb[k] = int(v)
            except ValueError:
                pass
    return fb if all(k in fb for k in ("X", "Y", "WIDTH", "HEIGHT")) else None


def capture_window(win_id: str, scale: float = 1.0):
    """Capture a single window by cropping the full screen to its root-absolute geometry. None if gone."""
    vals = _window_abs_geometry(win_id)
    if vals is None:
        return None
    path = f"/tmp/win-{uuid.uuid4().hex}.png"
    try:
        raw = subprocess.run(["scrot", "-o", path], env={"DISPLAY": DISPLAY}, capture_output=True)
        if raw.returncode != 0:
            return None
        img = Image.open(path).convert("RGB")
        x, y, w, h = vals["X"], vals["Y"], vals["WIDTH"], vals["HEIGHT"]
        box = (max(0, x), max(0, y), min(img.width, x + w), min(img.height, y + h))
        if box[2] <= box[0] or box[3] <= box[1]:
            return None
        crop = img.crop(box)
        if scale != 1.0:
            crop = crop.resize((max(1, int(crop.width * scale)), max(1, int(crop.height * scale))))
        buf = io.BytesIO()
        crop.save(buf, format="PNG")
        return base64.b64encode(buf.getvalue()).decode(), (crop.width, crop.height)
    finally:
        try:
            os.remove(path)
        except OSError:
            pass


# Short-lived window-geometry cache so a burst of pointer actions (rapid clicks / a drag's two
# endpoints / a scroll run) doesn't spawn an `xwininfo` each. 300ms is well below human window-drag
# cadence, so the remap stays correct if the window moves between gestures.
_GEO_CACHE: dict[str, tuple[float, dict[str, int] | None]] = {}
_GEO_TTL = 0.3


def _window_geometry_cached(win_id: str) -> dict[str, int] | None:
    hit = _GEO_CACHE.get(win_id)
    now = time.monotonic()
    if hit and now - hit[0] < _GEO_TTL:
        return hit[1]
    geo = _window_abs_geometry(win_id)
    _GEO_CACHE[win_id] = (now, geo)
    return geo


def _remap_for_channel(channel_id: str | None, x: int, y: int) -> tuple[int, int]:
    """Map a coordinate from the client's virtual SCREEN_W×SCREEN_H space onto the real desktop.
    For a window stream ("win:<id>") the client's frame is just that window, so (x,y) is a fraction
    OF THE WINDOW — translate it into the window's absolute on-screen rect. For the full screen
    (channelId "screen"/None) the desktop already runs at SCREEN_W×SCREEN_H, so it's 1:1."""
    if channel_id and channel_id.startswith("win:"):
        g = _window_geometry_cached(channel_id[4:])
        if g and g.get("WIDTH") and g.get("HEIGHT"):
            rx = g["X"] + (x / SCREEN_W) * g["WIDTH"]
            ry = g["Y"] + (y / SCREEN_H) * g["HEIGHT"]
            return int(rx), int(ry)
    return x, y


def execute(action: dict[str, Any]) -> None:
    """Execute a single computer-use action dict (from the model OR a user interacting with a
    streamed surface). `channelId` (when present) targets a specific window stream; pointer coords
    are remapped onto that window's real position via {@link _remap_for_channel}."""
    cid = action.get("channelId")
    pt = lambda xk="x", yk="y": _remap_for_channel(cid, int(action[xk]), int(action[yk]))
    match action.get("type"):
        case "click" | "left_click":
            x, y = pt()
            click(x, y)
        case "double_click":
            x, y = pt()
            double_click(x, y)
        case "right_click":
            x, y = pt()
            click(x, y, button=3)
        case "move" | "mouse_move":
            x, y = pt()
            move(x, y)
        case "mouse_down":
            x, y = pt()
            mouse_down(x, y, int(action.get("button", 1)))
        case "mouse_up":
            x, y = pt()
            mouse_up(x, y, int(action.get("button", 1)))
        case "drag":
            x1, y1 = pt()
            x2, y2 = _remap_for_channel(cid, int(action.get("toX", action["x"])), int(action.get("toY", action["y"])))
            drag(x1, y1, x2, y2)
        case "type":
            type_text(str(action["text"]))
        case "key" | "keypress":
            key(str(action.get("key") or action.get("keys")))
        case "scroll":
            x, y = _remap_for_channel(cid, int(action.get("x", SCREEN_W // 2)), int(action.get("y", SCREEN_H // 2)))
            scroll(x, y, int(action.get("dy", 3)))
        case "pinch":
            x, y = _remap_for_channel(cid, int(action.get("x", SCREEN_W // 2)), int(action.get("y", SCREEN_H // 2)))
            pinch(x, y, float(action.get("scale", 1)))
        case "wait":
            pass
        case other:
            raise ValueError(f"unknown action: {other}")
