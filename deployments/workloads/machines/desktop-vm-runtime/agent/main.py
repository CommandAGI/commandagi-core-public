"""CommandAGI agent runtime.

Runs inside the environment (VM/container). Connects to the edge AgentThread control channel
over WebSocket, streams its channels (screen frames, window/file/terminal/tab surfaces, PTYs)
to viewers, and executes the control messages the DO sends on the real desktop. The DO owns the
think loop now — this runtime is a pure executor and does not decide actions itself.

Environment:
  COMMANDAGI_CONTROL_URL  wss URL of the run's AgentThread (…/rt/run/<runId>)
  COMMANDAGI_TOKEN        per-world bearer token
  COMMANDAGI_CONTAINER_ID the runtime container id (the process hosting this device group)
  COMMANDAGI_LOCAL_PORT   when set (and COMMANDAGI_CONTROL_URL is unset), runs a standalone local
                          HTTP server (GET /health, GET /screenshot, GET /elements, POST /act)
                          backed directly by `computer` with zero Cloudflare Durable Objects.
  COMMANDAGI_LOCAL_HOST   bind host for standalone local HTTP mode (default 0.0.0.0)

Fails loudly in control-channel mode: any missing config or transport error raises and the container restarts.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import shlex
import time
import urllib.error
import urllib.request

import platform as _platform

import websockets

# `async for ws in websockets.connect(...)` (in `run()`, below) is a RECONNECTING iterator: a
# handshake rejected with a 500/502/503/504 status is treated as transient and retried forever, and
# the library's own nod to operator visibility for that case is a single `INFO`-level log via
# `logging.getLogger("websockets.client")` — invisible on this container's default logging config
# (Python's last-resort handler only surfaces WARNING+), so a container stuck retrying a rejected
# handshake looked exactly as silent as the cloud simulation host's `unexpected-response` bug once did. (A rejected
# handshake with any OTHER status — the 401/403 class an auth/contract bug like that one actually
# produces — is already FATAL and crashes this process with a traceback; this only closes the
# narrower "retries forever, says nothing" gap.) See
# docs/records/findings/2026-09-09-runtime-control-url-eight-hand-spellings-one-owner.md.
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")

# OS-based control backend. `computer` (X11: scrot/xdotool) and `computer_win` (native Windows: mss/
# pyautogui/pygetwindow) expose the IDENTICAL public contract, so the rest of this module is OS-agnostic
# — we just bind the name `computer` to the right one. The provisioner sets COMMANDAGI_OS for cloud
# Windows VMs; we also fall back to the actual platform so the runtime "just works" on any host.
if (
    os.environ.get("COMMANDAGI_OS", "").lower() == "windows"
) or _platform.system() == "Windows":
    from . import computer_win as computer
else:
    from . import computer


def _host_platform() -> str | None:
    """This host's OS for the device record (reported on connect), so a surface can pick a platform-
    appropriate default like the terminal's default shell. Windows/macOS/Linux are the supported
    runtimes, each caught explicitly; an unrecognized system is logged and reported as unknown (None)
    rather than silently claimed as Linux. The provisioner sets COMMANDAGI_OS for cloud Windows VMs.
    """
    if os.environ.get("COMMANDAGI_OS", "").lower() == "windows":
        return "windows"
    system = _platform.system()
    if system == "Windows":
        return "windows"
    if system == "Darwin":
        return "macos"
    if system == "Linux":
        return "linux"
    print(f"[runtime] unsupported OS '{system}' — reporting no platform", flush=True)
    return None


HOST_PLATFORM = _host_platform()
from . import cdp
from . import (
    clock,
)  # the runtime's ONE monotonic clock + stamping (docs/architecture/platform/TIME.md)
from . import pty_term
from commandagi_source_trigger import (
    SourceTriggerGate,
    apply_source_trigger_config,
    gate_data_message,
)
from . import terminals  # tmux/screen attach helpers (docs/SURFACES.md §2g)

# ── Screen overlay ───────────────────────────────────────────────────────────
# The agent can draw on the REAL display (computer_annotate: a drawing, code not pixels). We render it with a
# long-lived helper process (agent/overlay.py: a transparent, click-through, always-on-top X11 window)
# and feed it overlay programs ({svg, ttlMs}) as one-line JSON on stdin. The overlay lands on the actual screen, so
# it's captured by the normal scrot/stream path — viewers and the agent's own screenshots both see it.
_overlay_proc = None  # type: ignore[var-annotated]


def _overlay_send(program: dict) -> None:
    """Render an overlay program on the real display, (re)spawning the helper if needed."""
    import subprocess

    global _overlay_proc
    if _overlay_proc is None or _overlay_proc.poll() is not None:
        env = {
            **os.environ,
            "DISPLAY": computer.DISPLAY,
            "WEBKIT_DISABLE_COMPOSITING_MODE": "1",
        }
        _overlay_proc = subprocess.Popen(
            ["python3", "-m", "agent.overlay"],
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            env=env,
            text=True,
        )
    try:
        assert _overlay_proc.stdin is not None
        _overlay_proc.stdin.write(json.dumps(program, separators=(",", ":")) + "\n")
        _overlay_proc.stdin.flush()
    except (BrokenPipeError, OSError):
        _overlay_proc = None  # helper died — next call respawns


# ── Presence output (present / say / play_audio / whiteboard) ──────────────────
# The OUTPUT dual of overlay: `present` OWNS the display with an opaque Scene (a face, chart, page,
# whiteboard, mirror), rendered by the long-lived agent/present.py helper (GTK3 + WebKit2 scene host);
# `say`/`play_audio` speak out of the VM speaker via a local player/TTS. Parity with the Electron /
# background-service hosts (docs/PRESENCE.md, PERIPHERALS.md §9).
import threading  # noqa: E402

_present_proc = None  # type: ignore[var-annotated]
_present_lock = (
    threading.Lock()
)  # serialize stdin writes (main-loop + mouth-drive threads)


def _present_send(cmd: dict) -> None:
    """Send one scene-host command to the present helper, (re)spawning it if needed."""
    import subprocess

    global _present_proc
    with _present_lock:
        if _present_proc is None or _present_proc.poll() is not None:
            env = {
                **os.environ,
                "DISPLAY": computer.DISPLAY,
                "WEBKIT_DISABLE_COMPOSITING_MODE": "1",
            }
            _present_proc = subprocess.Popen(
                ["python3", "-m", "agent.present"],
                stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                env=env,
                text=True,
            )
        try:
            assert _present_proc.stdin is not None
            _present_proc.stdin.write(json.dumps(cmd, separators=(",", ":")) + "\n")
            _present_proc.stdin.flush()
        except (BrokenPipeError, OSError):
            _present_proc = None  # helper died — next call respawns


def _present_stop() -> None:
    """Hand the display back — tell the helper to quit and drop the handle."""
    global _present_proc
    with _present_lock:
        proc = _present_proc
        _present_proc = None
    if proc is not None and proc.poll() is None:
        try:
            assert proc.stdin is not None
            proc.stdin.write(json.dumps({"t": "stop"}) + "\n")
            proc.stdin.flush()
        except (BrokenPipeError, OSError):
            pass
        try:
            proc.terminate()
        except Exception:  # noqa: BLE001
            pass


def _audio_play_file(path: str) -> None:
    """Play a local audio file through whichever player is installed on the VM."""
    import shutil
    import subprocess

    for player, args in (
        ("ffplay", ["-nodisp", "-autoexit", "-loglevel", "quiet"]),
        ("mpv", ["--no-video", "--really-quiet"]),
        ("paplay", []),
        ("aplay", ["-q"]),
    ):
        if shutil.which(player):
            subprocess.run([player, *args, path], check=False)
            return
    raise RuntimeError(
        "no audio player installed (need ffmpeg / pulseaudio-utils / alsa-utils)"
    )


def _audio_play(payload: dict) -> None:
    """Play a ready-made clip (url / data-URL / base64) out of the VM speaker."""
    import base64
    import tempfile
    import urllib.request

    url = payload.get("url")
    b64 = payload.get("base64")
    suffix = "." + str(payload.get("format") or "mp3")
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as f:
        path = f.name
        if isinstance(url, str) and url.startswith("data:"):
            header, _, data = url.partition(",")
            f.write(base64.b64decode(data) if "base64" in header else data.encode())
        elif isinstance(url, str) and url:
            with urllib.request.urlopen(url, timeout=15) as resp:  # noqa: S310
                f.write(resp.read())
        elif isinstance(b64, str) and b64:
            f.write(base64.b64decode(b64))
        else:
            return
    _audio_play_file(path)


def _audio_say(payload: dict) -> None:
    """Speak text with device-local TTS (espeak-ng), driving a presented face's mouth while it talks."""
    import random
    import shutil
    import subprocess
    import tempfile
    import time

    text = str(payload.get("text") or "").strip()
    if not text:
        return
    tts = shutil.which("espeak-ng") or shutil.which("espeak")
    if not tts:
        raise RuntimeError("no TTS installed (need espeak-ng)")
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
        wav = f.name
    subprocess.run([tts, "-w", wav, text], check=False)
    # Best-effort lip-sync: pulse a presented `face` mouth for the clip's duration (serialized via the
    # present lock inside _present_send). The face idle-animates on its own if no face is up.
    stop = threading.Event()

    def _mouth() -> None:
        while not stop.is_set():
            if _present_proc is not None and _present_proc.poll() is None:
                _present_send(
                    {"t": "faceLevel", "level": round(0.2 + random.random() * 0.7, 3)}
                )
            time.sleep(0.09)
        if _present_proc is not None and _present_proc.poll() is None:
            _present_send({"t": "faceLevel", "level": 0})

    th = threading.Thread(target=_mouth, daemon=True)
    th.start()
    try:
        _audio_play_file(wav)
    finally:
        stop.set()


# ── Dev-server port tunnel ─────────────────────────────────────────────────────
# The IDE's "preview" pane lets the human/agent hit a dev server running INSIDE the VM (e.g. a
# `next dev` on :3000) without exposing the box: the edge tunnels HTTP over the control channel to
# 127.0.0.1 here. list_ports enumerates what's listening; proxy_request forwards one HTTP call.
_PROXY_MAX_BODY = 8 * 1024 * 1024  # cap proxied response bodies at 8 MiB
# Hop-by-hop headers we never forward upstream (RFC 7230 §6.1) — plus framing headers urllib sets itself.
_HOP_BY_HOP = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "host",
    "content-length",
}


def _list_listening_ports() -> list[int]:
    """Listening TCP ports on this box, parsed from /proc/net/tcp{,6} (state 0A == LISTEN)."""
    ports: set[int] = set()
    for path in ("/proc/net/tcp", "/proc/net/tcp6"):
        try:
            with open(path) as f:
                lines = f.readlines()[1:]  # skip the column header
        except OSError:
            continue  # file absent (non-Linux) — nothing to add
        for line in lines:
            cols = line.split()
            if len(cols) < 4 or cols[3] != "0A":  # 0A == TCP_LISTEN
                continue
            local = cols[1]  # "<hex addr>:<hex port>"
            try:
                ports.add(int(local.rsplit(":", 1)[1], 16))
            except (ValueError, IndexError):
                continue
    return sorted(ports)


def _proxy_http(payload: dict) -> dict:
    """Blocking HTTP call to a dev server on 127.0.0.1:<port>; returns an action_result-shaped dict."""
    port = int(payload.get("port", 0))
    method = str(payload.get("method", "GET")).upper()
    path = str(payload.get("path", "/")) or "/"
    if not path.startswith("/"):
        path = "/" + path
    url = f"http://127.0.0.1:{port}{path}"
    data: bytes | None = None
    raw_body = payload.get("body")
    if raw_body is not None:
        if payload.get("bodyEncoding") == "base64":
            data = base64.b64decode(str(raw_body))
        else:
            data = str(raw_body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method=method)
    for name, value in (payload.get("headers") or {}).items():
        if str(name).lower() not in _HOP_BY_HOP:
            req.add_header(str(name), str(value))
    req.add_header("Host", f"127.0.0.1:{port}")
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            status = resp.status
            headers = {k: v for k, v in resp.getheaders()}
            body = resp.read(_PROXY_MAX_BODY + 1)
    except urllib.error.HTTPError as e:
        # An HTTP error IS a valid upstream response — forward it verbatim.
        status = e.code
        headers = {k: v for k, v in (e.headers.items() if e.headers else [])}
        body = e.read(_PROXY_MAX_BODY + 1) if hasattr(e, "read") else b""
    except (
        Exception
    ) as e:  # noqa: BLE001 — connection refused / DNS / timeout: clean 502, never throw
        msg = f"[proxy] upstream 127.0.0.1:{port} unreachable: {e}".encode("utf-8")
        return {
            "statusCode": 502,
            "headers": {"content-type": "text/plain; charset=utf-8"},
            "body": base64.b64encode(msg).decode("ascii"),
            "bodyEncoding": "base64",
            "truncated": False,
        }
    truncated = len(body) > _PROXY_MAX_BODY
    if truncated:
        body = body[:_PROXY_MAX_BODY]
    return {
        "statusCode": status,
        "headers": headers,
        "body": base64.b64encode(body).decode("ascii"),
        "bodyEncoding": "base64",
        "truncated": truncated,
    }


LOCAL_PORT = os.environ.get("COMMANDAGI_LOCAL_PORT", "").strip()
CONTROL_URL = os.environ.get("COMMANDAGI_CONTROL_URL", "").strip()
LOCAL_MODE = bool(LOCAL_PORT and not CONTROL_URL)
if LOCAL_MODE:
    TOKEN = os.environ.get("COMMANDAGI_TOKEN", "")
    CONTAINER_ID = os.environ.get("COMMANDAGI_CONTAINER_ID", "local")
else:
    CONTROL_URL = os.environ["COMMANDAGI_CONTROL_URL"]
    TOKEN = os.environ["COMMANDAGI_TOKEN"]
    CONTAINER_ID = os.environ["COMMANDAGI_CONTAINER_ID"]
EMBODIMENT_ID = os.environ.get("COMMANDAGI_EMBODIMENT_ID", "")

# Frame redaction config (JSON) applied before any frame is encoded/transmitted (Data & Streams §3).
# Off unless the control plane sets COMMANDAGI_REDACT for a redacted/consented channel.
try:
    from . import redact as _redact

    _redact.set_redaction(json.loads(os.environ.get("COMMANDAGI_REDACT", "") or "null"))
except Exception:
    pass

frame_interval = (
    1.0  # seconds between streamed frames (configurable by user/agent at runtime)
)
# Wakes the producer's cadence wait when a config message changes the interval. Without this, a runtime
# truthfully advertising `adjustable-cadence` could remain asleep on the old 10-second interval after a
# viewer began driving it.
_frame_interval_changed = asyncio.Event()
# Recent tool output (fs/exec/window/web) surfaced by stream handlers.
tool_notes: list[str] = []
# Active window-scoped streams: channelId → X window id.
window_streams: dict[str, str] = {}
# Watched-file surfaces (stream_file): channelId → {path, last fingerprint}. A change republishes
# the file as a `file-v1` data artifact — the human sees a text tile, the agent reads it as text.
file_streams: dict[str, dict] = {}
# Live terminal surfaces (stream_terminal): channelId → {proc, buf, last, command}. A long command
# runs under a PTY-ish pipe; its rolling output streams as `term-v1` (a tile for humans, text for
# the agent) so builds/servers/tails are watchable without re-running exec.
terminal_streams: dict[str, dict] = {}
_terminal_seq = [0]
# Live browser-tab surfaces (stream_tab): channelId → {tab: cdp.ChromeTab, lastDom}. Each tab is
# polled every tick for a JPEG frame (the human's tile) + a `dom-v1` text artifact (the agent's
# whole-page view); input addressed to the channel is routed into the tab over CDP.
tab_streams: dict[str, dict] = {}
# Live INTERACTIVE pseudo-terminals (pty_open): channelId → pty_term.PtyProcess. Unlike the one-shot
# `exec` answering action, these are real TTYs — the IDE's xterm.js view streams their raw bytes
# (`pty-v1`) and writes keystrokes straight back, so vim/htop/REPLs/`npm run dev`/Ctrl-C all work.
pty_sessions: dict[str, "pty_term.PtyProcess"] = {}
_pty_seq = [0]
live_control_specs: list[dict[str, Any]] = []
# One substrate-neutral source scheduler for every outbound frame/data channel. The Durable Object
# owns trigger authority; this gate applies scored visual change admission and reports which periodic
# clocks became due on the sample currently crossing it. Periodic clocks never suppress baseline data.
source_trigger_gate = SourceTriggerGate()


async def _send_source_sample(ws, message: dict) -> bool:
    """Gate + stamp one frame/data sample. Returns whether it crossed the transport."""
    channel_id = str(message.get("channelId") or "")
    now_ms = int(time.time() * 1000)
    if message.get("type") == "frame":
        emit, score, fired = source_trigger_gate.gate_frame(
            channel_id, str(message.get("url") or ""), now_ms
        )
        if not emit:
            return False
        message.setdefault("changeScore", score)
        evaluated = []
    else:
        routed = gate_data_message(source_trigger_gate, message, now_ms)
        if routed is None:
            return False
        message = routed
        fired = []
        evaluated = []
    if fired:
        message["firedTriggerIds"] = list(
            dict.fromkeys([*(message.get("firedTriggerIds") or []), *fired])
        )
    if evaluated:
        message["evaluatedTriggerIds"] = list(
            dict.fromkeys([*(message.get("evaluatedTriggerIds") or []), *evaluated])
        )
    await clock.send_stamped(ws, message)
    return True


def _open_pty(cols: int, rows: int, cwd: str | None, shell: str | None = None) -> str:
    """Fork a login shell on a fresh PTY and register it as a streaming surface. Returns its channelId.

    `shell` picks the interpreter (the user's per-platform default from settings, e.g. "zsh"); a bare
    name is resolved on PATH, an absolute path is used as-is, and None falls back to $SHELL/bash inside
    PtyProcess. An unresolvable shell would make the fork fail loudly (surfaced as pty_open error), never
    a silent wrong-shell."""
    import shutil

    _pty_seq[0] += 1
    cid = f"pty:{_pty_seq[0]}"
    resolved = shutil.which(shell) if shell and "/" not in shell else shell
    pty_sessions[cid] = pty_term.PtyProcess(
        cols=cols, rows=rows, cwd=cwd, shell=resolved or None
    )
    return cid


def _close_pty(cid: str) -> bool:
    """Tear down one PTY surface. Returns True if it existed."""
    proc = pty_sessions.pop(cid, None)
    if proc is None:
        return False
    proc.close()
    return True


def _set_frame_interval(ms: float) -> None:
    global frame_interval
    # Match the host/core contract: 16ms floor (≈60fps eligibility), 10s ceiling. Capture work itself
    # provides natural backpressure when a source cannot produce that quickly.
    next_interval = max(0.016, min(10.0, ms / 1000.0))
    if next_interval != frame_interval:
        frame_interval = next_interval
        _frame_interval_changed.set()


async def _wait_for_next_frame_tick() -> None:
    """Wait for the current cadence, waking immediately when config replaces a pending slow tick."""
    try:
        await asyncio.wait_for(_frame_interval_changed.wait(), timeout=frame_interval)
    except TimeoutError:
        pass
    finally:
        _frame_interval_changed.clear()


def _note(text: str) -> None:
    tool_notes.append(text)
    del tool_notes[:-8]  # keep only the most recent few


def ws_url() -> str:
    # The control URL is handed to us as https://… — WebSockets need ws/wss.
    base = CONTROL_URL.replace("https://", "wss://").replace("http://", "ws://")
    sep = "&" if "?" in base else "?"
    return f"{base}{sep}runtime=1&role=agent&token={TOKEN}"


DESKTOP_POINTER_ACTIONS = [
    "click",
    "left_click",
    "double_click",
    "right_click",
    "move",
    "mouse_move",
    "mouse_down",
    "mouse_up",
    "drag",
    "scroll",
    "pinch",
]
DESKTOP_KEYBOARD_ACTIONS = ["type", "key", "keypress"]
DESKTOP_CTRL_ACTIONS = ["wait"]
EXEC_PAYLOAD_SCHEMA = {
    "type": "object",
    "properties": {
        "command": {"type": "string", "minLength": 1, "maxLength": 131072},
        "code": {"type": "string", "minLength": 1, "maxLength": 131072},
        "language": {"type": "string", "maxLength": 64},
        "cwd": {"type": "string", "maxLength": 4096},
        "timeoutSec": {"type": "number", "minimum": 1, "maximum": 600},
        "env": {"type": "object", "additionalProperties": True},
    },
    "additionalProperties": False,
}
SPAWN_PAYLOAD_SCHEMA = {
    "type": "object",
    "properties": {
        "argv": {
            "type": "array",
            "minItems": 1,
            "maxItems": 256,
            "items": {"type": "string", "minLength": 1, "maxLength": 8192},
        },
        "stdin": {"type": "string", "maxLength": 1048576},
        "cwd": {"type": "string", "maxLength": 4096},
        "timeoutSec": {"type": "number", "minimum": 1, "maximum": 600},
        "env": {"type": "object", "additionalProperties": True},
    },
    "required": ["argv"],
    "additionalProperties": False,
}
TERMINAL_PAYLOAD_SCHEMA = {
    "type": "object",
    "properties": {
        "command": {"type": "string", "maxLength": 131072},
        "script": {"type": "string", "maxLength": 1048576},
        "filename": {"type": "string", "maxLength": 1024},
        "input": {"type": "string", "maxLength": 131072},
        "cwd": {"type": "string", "maxLength": 4096},
        "env": {"type": "object", "additionalProperties": True},
    },
    "additionalProperties": False,
}
_XY_SCHEMA = {
    "type": "object",
    "properties": {
        "x": {"type": "number", "minimum": -100000, "maximum": 100000},
        "y": {"type": "number", "minimum": -100000, "maximum": 100000},
    },
    "required": ["x", "y"],
    "additionalProperties": False,
}
POINTER_PAYLOAD_SCHEMAS = {
    **{
        action: _XY_SCHEMA
        for action in [
            "click",
            "left_click",
            "double_click",
            "right_click",
            "move",
            "mouse_move",
        ]
    },
    "mouse_down": {
        **_XY_SCHEMA,
        "properties": {
            **_XY_SCHEMA["properties"],
            "button": {"type": "integer", "minimum": 1, "maximum": 5},
        },
    },
    "mouse_up": {
        **_XY_SCHEMA,
        "properties": {
            **_XY_SCHEMA["properties"],
            "button": {"type": "integer", "minimum": 1, "maximum": 5},
        },
    },
    "drag": {
        "type": "object",
        "properties": {
            **_XY_SCHEMA["properties"],
            "toX": {"type": "number", "minimum": -100000, "maximum": 100000},
            "toY": {"type": "number", "minimum": -100000, "maximum": 100000},
        },
        "required": ["x", "y", "toX", "toY"],
        "additionalProperties": False,
    },
    "scroll": {
        "type": "object",
        "properties": {
            **_XY_SCHEMA["properties"],
            "dy": {"type": "number", "minimum": -100000, "maximum": 100000},
        },
        "required": ["dy"],
        "additionalProperties": False,
    },
    "pinch": {
        "type": "object",
        "properties": {
            **_XY_SCHEMA["properties"],
            "scale": {"type": "number", "minimum": 0.05, "maximum": 20},
        },
        "required": ["scale"],
        "additionalProperties": False,
    },
}
KEYBOARD_PAYLOAD_SCHEMAS = {
    "type": {
        "type": "object",
        "properties": {"text": {"type": "string", "maxLength": 131072}, "textRef": {"type": "string", "maxLength": 256}},
        "required": ["text"],
        "additionalProperties": False,
    },
    **{
        action: {
            "type": "object",
            "properties": {
                "key": {"type": "string", "minLength": 1, "maxLength": 256},
                "keys": {"type": "string", "minLength": 1, "maxLength": 256},
            },
            "additionalProperties": False,
        }
        for action in ["key", "keypress"]
    },
}
WAIT_PAYLOAD_SCHEMAS = {
    "wait": {
        "type": "object",
        "properties": {"ms": {"type": "number", "minimum": 0, "maximum": 600000}},
        "additionalProperties": False,
    }
}
PRESENCE_PAYLOAD_SCHEMAS = {
    # An overlay is a drawing (packages/domain/core/src/overlay.ts): the worker sends its op graph and the SVG it
    # rendered from it; this runtime shows the SVG (agent/overlay.py). An empty program clears.
    "overlay": {
        "type": "object",
        "properties": {
            "drawing": {"type": "object"},
            "svg": {"type": "string", "maxLength": 2000000},
            "ttlMs": {"type": "number", "minimum": 0, "maximum": 600000},
        },
        "additionalProperties": False,
    },
    "present": {
        "type": "object",
        "properties": {
            "scene": {"type": "object", "additionalProperties": True},
            "outputId": {"type": "string", "maxLength": 256},
            "ttlMs": {"type": "number", "minimum": 0, "maximum": 86400000},
        },
        "required": ["scene"],
        "additionalProperties": False,
    },
    "present_stop": {
        "type": "object",
        "properties": {"outputId": {"type": "string", "maxLength": 256}},
        "additionalProperties": False,
    },
    "whiteboard": {
        "type": "object",
        "properties": {
            # Semantic board identity; channelId is reserved for the exact control address.
            "boardChannelId": {"type": "string", "minLength": 1, "maxLength": 256},
            "op": {"type": "object", "additionalProperties": True},
            "full": {
                "type": "array",
                "maxItems": 4096,
                "items": {"type": "object", "additionalProperties": True},
            },
        },
        "required": ["boardChannelId"],
        "additionalProperties": False,
    },
    "say": {
        "type": "object",
        "properties": {
            "text": {"type": "string", "minLength": 1, "maxLength": 16384},
            "voice": {"type": "string", "maxLength": 256},
            "outputId": {"type": "string", "maxLength": 256},
            "interrupt": {"type": "boolean"},
        },
        "required": ["text"],
        "additionalProperties": False,
    },
    "play_audio": {
        "type": "object",
        "properties": {
            "url": {"type": "string", "maxLength": 2097152},
            "base64": {"type": "string", "maxLength": 16777216},
            "mime": {"type": "string", "maxLength": 256},
            "outputId": {"type": "string", "maxLength": 256},
            "loop": {"type": "boolean"},
            "interrupt": {"type": "boolean"},
        },
        "additionalProperties": False,
    },
}


def _schema_accepts(schema: object, value: object) -> bool:
    if not isinstance(schema, dict):
        return False
    if "const" in schema and value != schema["const"]:
        return False
    if isinstance(schema.get("enum"), list) and value not in schema["enum"]:
        return False
    kind = schema.get("type")
    if kind == "object":
        if not isinstance(value, dict):
            return False
        properties = schema.get("properties", {})
        if not isinstance(properties, dict):
            return False
        if any(key not in value for key in schema.get("required", [])):
            return False
        if schema.get("additionalProperties") is False and any(
            key not in properties for key in value
        ):
            return False
        return all(
            key not in value or _schema_accepts(child, value[key])
            for key, child in properties.items()
        )
    if kind == "array":
        if not isinstance(value, list):
            return False
        if len(value) < int(schema.get("minItems", 0)) or len(value) > int(
            schema.get("maxItems", 2**31)
        ):
            return False
        return "items" not in schema or all(
            _schema_accepts(schema["items"], item) for item in value
        )
    if kind == "string":
        return isinstance(value, str) and int(schema.get("minLength", 0)) <= len(
            value
        ) <= int(schema.get("maxLength", 2**31))
    if kind == "boolean":
        return isinstance(value, bool)
    if kind in ("number", "integer"):
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return False
        if kind == "integer" and not isinstance(value, int):
            return False
        return (
            float(schema.get("minimum", float("-inf")))
            <= value
            <= float(schema.get("maximum", float("inf")))
        )
    if kind == "null":
        return value is None
    return kind is None


def _control_payload_allowed(action: str, payload: object) -> bool:
    if not isinstance(payload, dict):
        return False
    channel_id = str(payload.get("channelId") or "")
    matches = [
        spec
        for spec in live_control_specs
        if spec.get("channelId") == channel_id and action in spec.get("actions", [])
    ]
    if len(matches) != 1:
        return False
    schemas = matches[0].get("payloadSchema")
    schema = schemas.get(action) if isinstance(schemas, dict) else None
    if not isinstance(schema, dict):
        return False
    semantic = {key: value for key, value in payload.items() if key != "channelId"}
    return _schema_accepts(schema, semantic)


def _has_display_output() -> bool:
    """Whether this runtime can launch its concrete scene/overlay renderer right now."""
    import importlib.util

    return (
        bool(getattr(computer, "DISPLAY", ""))
        and importlib.util.find_spec("agent.present") is not None
    )


def _has_speaker_output() -> bool:
    """`say` needs both TTS and a local player; advertise no speaker when either is absent."""
    import shutil

    return bool(shutil.which("espeak-ng") or shutil.which("espeak")) and any(
        shutil.which(player) for player in ("ffplay", "mpv", "paplay", "aplay")
    )


def _has_structure_provider() -> bool:
    """Announce DOM-eyes only when the platform adapter can actually be imported."""
    try:
        if (_platform.system() == "Windows") or (
            os.environ.get("COMMANDAGI_OS", "").lower() == "windows"
        ):
            from . import a11y_win as provider
        else:
            from . import a11y_linux as provider
        return callable(getattr(provider, "capture_structure_desktop", None))
    except (
        Exception
    ):  # noqa: BLE001 — an unavailable optional binding is an absent affordance
        return False


async def announce_channels(ws) -> None:
    global live_control_specs
    """Tell the DO which display channels this device exposes (full screen + window streams)."""
    redacted = bool(globals().get("_redact") and _redact.is_active())
    visual_capabilities = ["visual", "adjustable-cadence"]
    channels = [
        {
            "channelId": "screen",
            "label": "Screen",
            "kind": "screen",
            "modality": "visual",
            "capabilities": visual_capabilities,
            "redacted": redacted,
        }
    ]
    for cid in window_streams:
        channels.append(
            {
                "channelId": cid,
                "label": cid.replace("win:", "Window "),
                "kind": "window",
                "modality": "visual",
                "capabilities": visual_capabilities,
                "redacted": redacted,
            }
        )
    for cid, f in file_streams.items():
        base = str(f.get("path", "")).rsplit("/", 1)[-1]
        channels.append({"channelId": cid, "label": f"File · {base}", "kind": "file"})
    for cid, t in terminal_streams.items():
        label = (
            f"Term · {str(t.get('command', ''))[:40]}"
            if t.get("attach")
            else f"$ {str(t.get('command', ''))[:40]}"
        )
        channels.append({"channelId": cid, "label": label, "kind": "terminal"})
    for cid, e in tab_streams.items():
        tab = e.get("tab")
        title = (getattr(tab, "title", "") or getattr(tab, "url", "")) if tab else ""
        channels.append(
            {
                "channelId": cid,
                "label": f"Tab · {str(title)[:40]}",
                "kind": "tab",
                "modality": "visual",
                "capabilities": visual_capabilities,
            }
        )
    for cid in pty_sessions:
        channels.append({"channelId": cid, "label": "Terminal", "kind": "pty"})
    await ws.send(json.dumps({"type": "channels", "channels": channels}))
    has_display_output = _has_display_output()
    has_speaker_output = _has_speaker_output()
    has_structure_provider = _has_structure_provider()
    controls = [
        {
            "channelId": "pointer",
            "kind": "pointer",
            "label": "Desktop pointer",
            "actions": DESKTOP_POINTER_ACTIONS,
            "payloadSchema": POINTER_PAYLOAD_SCHEMAS,
        },
        {
            "channelId": "keyboard",
            "kind": "keyboard",
            "label": "Desktop keyboard",
            "actions": DESKTOP_KEYBOARD_ACTIONS,
            "payloadSchema": KEYBOARD_PAYLOAD_SCHEMAS,
        },
        {
            "channelId": "ctrl",
            "kind": "ctrl",
            "label": "Desktop control",
            "actions": DESKTOP_CTRL_ACTIONS,
            "payloadSchema": WAIT_PAYLOAD_SCHEMAS,
        },
        {
            "channelId": "shell",
            "kind": "shell",
            "label": "One-shot shell",
            "actions": ["exec"],
            "payloadSchema": {"exec": EXEC_PAYLOAD_SCHEMA},
        },
        {
            "channelId": "process",
            "kind": "process",
            "label": "Direct process",
            "actions": ["spawn"],
            "payloadSchema": {"spawn": SPAWN_PAYLOAD_SCHEMA},
        },
        {
            "channelId": "terminal",
            "kind": "terminal",
            "label": "Terminal sessions",
            "actions": ["stream_terminal", "pty_open"],
            "payloadSchema": {
                "stream_terminal": TERMINAL_PAYLOAD_SCHEMA,
                "pty_open": {
                    "type": "object",
                    "properties": {
                        "cols": {"type": "integer", "minimum": 1, "maximum": 1000},
                        "rows": {"type": "integer", "minimum": 1, "maximum": 1000},
                        "cwd": {"type": "string", "maxLength": 4096},
                        "shell": {"type": "string", "maxLength": 4096},
                    },
                    "additionalProperties": False,
                },
            },
        },
        {
            "channelId": "runtime",
            "kind": "ctrl",
            "label": "Runtime surfaces",
            "actions": ["list_ports", "proxy_request", "list_windows", "stream_window"],
            "payloadSchema": {
                "list_ports": {"type": "object", "additionalProperties": False},
                "proxy_request": {
                    "type": "object",
                    "properties": {
                        "port": {"type": "integer", "minimum": 1, "maximum": 65535},
                        "method": {"type": "string", "maxLength": 32},
                        "path": {"type": "string", "maxLength": 8192},
                        "headers": {"type": "object", "additionalProperties": True},
                        "body": {"type": "string", "maxLength": 2097152},
                        "bodyEncoding": {"type": "string", "enum": ["base64", "utf8"]},
                    },
                    "required": ["port"],
                    "additionalProperties": False,
                },
                "list_windows": {"type": "object", "additionalProperties": False},
                "stream_window": {
                    "type": "object",
                    "properties": {
                        "windowId": {"type": "string", "maxLength": 1024},
                        "match": {"type": "string", "maxLength": 1024},
                    },
                    "additionalProperties": False,
                },
            },
        },
    ]
    if has_structure_provider:
        controls.append(
            {
                "channelId": "screen",
                "kind": "display",
                "label": "Desktop structure",
                "actions": ["capture_structure"],
                "payloadSchema": {
                    "capture_structure": {
                        "type": "object",
                        "additionalProperties": False,
                    }
                },
            }
        )
    presence_actions = (
        ["overlay", "present", "present_stop", "whiteboard"]
        if has_display_output
        else []
    ) + (["say", "play_audio"] if has_speaker_output else [])
    if presence_actions:
        controls.append(
            {
                "channelId": "ctrl",
                "kind": "ctrl",
                "label": "Presence",
                "actions": presence_actions,
                "payloadSchema": {
                    action: PRESENCE_PAYLOAD_SCHEMAS[action]
                    for action in presence_actions
                },
            }
        )
    for cid in tab_streams:
        controls.append(
            {
                "channelId": cid,
                "kind": "tab",
                "label": "Browser tab",
                "actions": ["click", "type", "key", "scroll", "capture_structure"],
                "payloadSchema": {
                    "click": POINTER_PAYLOAD_SCHEMAS["click"],
                    "type": KEYBOARD_PAYLOAD_SCHEMAS["type"],
                    "key": KEYBOARD_PAYLOAD_SCHEMAS["key"],
                    "scroll": POINTER_PAYLOAD_SCHEMAS["scroll"],
                    "capture_structure": {
                        "type": "object",
                        "additionalProperties": False,
                    },
                },
            }
        )
    for cid in terminal_streams:
        controls.append(
            {
                "channelId": cid,
                "kind": "terminal",
                "label": "Terminal input",
                "actions": ["type", "key"],
                "payloadSchema": {
                    "type": KEYBOARD_PAYLOAD_SCHEMAS["type"],
                    "key": KEYBOARD_PAYLOAD_SCHEMAS["key"],
                },
            }
        )
    for cid in pty_sessions:
        controls.append(
            {
                "channelId": cid,
                "kind": "terminal",
                "label": "PTY input",
                "actions": ["pty_input", "pty_resize", "pty_close"],
                "payloadSchema": {
                    "pty_input": {
                        "type": "object",
                        "properties": {
                            "data": {"type": "string", "maxLength": 1048576}
                        },
                        "required": ["data"],
                        "additionalProperties": False,
                    },
                    "pty_resize": {
                        "type": "object",
                        "properties": {
                            "cols": {"type": "integer", "minimum": 1, "maximum": 1000},
                            "rows": {"type": "integer", "minimum": 1, "maximum": 1000},
                        },
                        "required": ["cols", "rows"],
                        "additionalProperties": False,
                    },
                    "pty_close": {"type": "object", "additionalProperties": False},
                },
            }
        )
    for cid in window_streams:
        window_actions = (
            DESKTOP_POINTER_ACTIONS
            + DESKTOP_KEYBOARD_ACTIONS
            + (["capture_structure"] if has_structure_provider else [])
            + ["stream_remove"]
        )
        controls.append(
            {
                "channelId": cid,
                "kind": "window",
                "label": "Desktop window",
                "actions": window_actions,
                "payloadSchema": {
                    **POINTER_PAYLOAD_SCHEMAS,
                    **KEYBOARD_PAYLOAD_SCHEMAS,
                    **(
                        {
                            "capture_structure": {
                                "type": "object",
                                "additionalProperties": False,
                            }
                        }
                        if has_structure_provider
                        else {}
                    ),
                    "stream_remove": {"type": "object", "additionalProperties": False},
                },
            }
        )
    live_control_specs = controls
    await ws.send(json.dumps({"type": "controls", "controls": controls}))
    outputs = []
    if has_display_output:
        outputs.append(
            {
                "outputId": "display",
                "kind": "display",
                "label": "Display",
                "primary": True,
            }
        )
    if has_speaker_output:
        outputs.append(
            {
                "outputId": "speaker",
                "kind": "speaker",
                "label": "Speaker",
                "primary": True,
            }
        )
    # These are concrete runtime executors, not defaults inferred from the embodiment kind.
    await ws.send(json.dumps({"type": "outputs", "outputs": outputs}))


def _read_file_capped(path: str) -> tuple[str, int]:
    """(tail-capped content, full size) — logs grow at the end, so keep the tail."""
    import os.path

    p = path if path.startswith("/") else os.path.join(os.path.expanduser("~"), path)
    with open(p, "r", errors="replace") as fh:
        content = fh.read()
    capped = content[-16384:] if len(content) > 16384 else content
    return capped, len(content)


def _materialize_script(content: str, filename: str) -> str:
    """SCRIPTED kernel: write a user Drive-file program to a temp file and return the shell command to
    run it. The interpreter is chosen by the filename extension (.py→python3, .js/.mjs/.cjs→node,
    .sh/.bash/.zsh→bash); otherwise a `#!` shebang runs the file directly (chmod +x), and anything
    else defaults to bash. The temp file keeps the original basename so tracebacks/`__file__` read right.
    """
    import os as _os
    import stat as _stat
    import tempfile as _tf

    base = _os.path.basename(filename) or "script"
    ext = base.rsplit(".", 1)[-1].lower() if "." in base else ""
    d = _tf.mkdtemp(prefix="cagi-script-")
    path = _os.path.join(d, base)
    with open(path, "w", encoding="utf-8") as f:
        f.write(content)
    interp = {
        "py": "python3",
        "js": "node",
        "mjs": "node",
        "cjs": "node",
        "sh": "bash",
        "bash": "bash",
        "zsh": "bash",
    }.get(ext)
    if interp:
        return f"{interp} {shlex.quote(path)}"
    if content.startswith("#!"):
        _os.chmod(
            path, _os.stat(path).st_mode | _stat.S_IXUSR | _stat.S_IXGRP | _stat.S_IXOTH
        )
        return shlex.quote(path)
    return f"bash {shlex.quote(path)}"


async def start_terminal_stream(
    ws, command: str, env: dict | None = None, stdin: bool = False
) -> str:
    """Run a long command and stream its merged output as a live `terminal` surface.

    `env` (BYO-key cascade, merged onto the process env) and `stdin` (open a write pipe so the
    supervisor can feed input) support the interactive-cli KERNEL: the DO spawns a coding CLI
    (codex/gemini/grok) here, streams its stdout as `term-v1`, and pipes the goal / chat turns in via
    the terminal-input control on this channel.
    """
    import os as _os

    _terminal_seq[0] += 1
    cid = f"term:{_terminal_seq[0]}"
    proc_env = None
    if env:
        proc_env = dict(_os.environ)
        proc_env.update({str(k): str(v) for k, v in env.items()})
    proc = await asyncio.create_subprocess_shell(
        command,
        cwd=_os.path.expanduser("~"),
        stdin=asyncio.subprocess.PIPE if stdin else None,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
        env=proc_env,
    )
    entry = {"proc": proc, "buf": "", "last": "", "command": command, "done": False}
    terminal_streams[cid] = entry

    async def pump() -> None:
        assert proc.stdout is not None
        while True:
            chunk = await proc.stdout.read(4096)
            if not chunk:
                break
            entry["buf"] = (entry["buf"] + chunk.decode(errors="replace"))[-16384:]
        rc = await proc.wait()
        entry["buf"] += f"\n[exited {rc}]"
        entry["done"] = True

    asyncio.get_event_loop().create_task(pump())
    await announce_channels(ws)
    return cid


async def _spawned_terminal_input(entry: dict, action: str, payload: dict) -> None:
    """Route a type/key control into a SPAWNED terminal's stdin (the interactive-cli kernel path).

    Literal text writes verbatim; a key combo maps via the shared xdotool→raw-bytes table (Return→\\r,
    ctrl+c→\\x03, …). Attached tmux/screen terminals use terminals.terminal_input instead — this is
    only for the subprocess we own the stdin pipe of.
    """
    proc = entry.get("proc")
    if proc is None or proc.stdin is None or proc.returncode is not None:
        return
    data = ""
    if action == "type":
        data = str(payload.get("text", ""))
    elif action == "key":
        data = terminals.raw_key(str(payload.get("key", "")))
    if not data:
        return
    try:
        proc.stdin.write(data.encode())
        await proc.stdin.drain()
    except (BrokenPipeError, ConnectionResetError, OSError):
        pass


async def publish_terminal_streams(ws) -> None:
    """Republish each terminal surface whose rolling buffer changed (term-v1 JSON)."""
    import base64 as _b64

    for cid, t in list(terminal_streams.items()):
        # Attached terminals (stream_terminal_attach) are pull-based: refresh the buffer from the
        # live tmux pane / screen session each pass; a vanished terminal closes the surface.
        if t.get("attach") and not t.get("done"):
            try:
                t["buf"] = await asyncio.to_thread(
                    terminals.terminal_capture, t["attach"]
                )
            except Exception as e:  # noqa: BLE001 — terminal closed/killed
                t["buf"] = f"{t['buf']}\n[terminal closed: {e}]"
                t["done"] = True
        if t["buf"] == t["last"]:
            continue
        t["last"] = t["buf"]
        doc = {
            "command": t["command"],
            "content": t["buf"],
            "done": t["done"],
            "t": int(time.time() * 1000),
        }
        url = (
            "data:application/json;base64,"
            + _b64.b64encode(json.dumps(doc).encode()).decode()
        )
        await _send_source_sample(
            ws,
            {
                "type": "data",
                "channelId": cid,
                "kind": "terminal",
                "format": "term-v1",
                "url": url,
            },
        )


async def publish_file_streams(ws, only_cid: str | None = None) -> None:
    """Re-read watched files and republish the ones that changed (every changed → file-v1 data)."""
    import base64 as _b64

    for cid, f in list(file_streams.items()):
        if only_cid and cid != only_cid:
            continue
        try:
            capped, size = await asyncio.to_thread(_read_file_capped, f["path"])
        except Exception:
            continue  # unreadable right now (mid-write / deleted) — keep watching
        fingerprint = f"{size}:{capped[:64]}:{capped[-64:]}"
        if f.get("last") == fingerprint:
            continue
        f["last"] = fingerprint
        doc = {
            "path": f["path"],
            "size": size,
            "truncated": size > len(capped),
            "content": capped,
            "t": int(time.time() * 1000),
        }
        url = (
            "data:application/json;base64,"
            + _b64.b64encode(json.dumps(doc).encode()).decode()
        )
        await _send_source_sample(
            ws,
            {
                "type": "data",
                "channelId": cid,
                "kind": "file",
                "format": "file-v1",
                "url": url,
            },
        )


async def publish_tab_streams(ws) -> None:
    """Each watched tab → a JPEG frame (tile) + a `dom-v1` text artifact (whole page) on change."""
    import base64 as _b64

    for cid, entry in list(tab_streams.items()):
        tab = entry["tab"]
        if tab.closed:
            tab_streams.pop(cid, None)
            await announce_channels(ws)
            continue
        shot = await tab.screenshot()
        if shot:
            await _send_source_sample(
                ws,
                {
                    "type": "frame",
                    "channelId": cid,
                    "kind": "tab",
                    "url": f"data:image/jpeg;base64,{shot}",
                    "redacted": False,
                },
            )
        dom = await tab.dom_text()
        if dom and dom != entry.get("lastDom"):
            entry["lastDom"] = dom
            url = (
                "data:application/json;base64," + _b64.b64encode(dom.encode()).decode()
            )
            await _send_source_sample(
                ws,
                {
                    "type": "data",
                    "channelId": cid,
                    "kind": "tab",
                    "format": "dom-v1",
                    "url": url,
                },
            )
        # Structured per-element evidence (bbox+aria/tag/text) for evidence-rich grounding — refreshed each
        # tick alongside the DOM text; the think loop forwards it so the model binds elements from page
        # structure instead of OCR (.old/scratch/research/perception/eval_synthetic.py: ~0.32 pixel floor → ~0.99 ceiling).
        entry["lastEvidence"] = await tab.dom_evidence()


async def stream_frames(ws) -> None:
    """Continuously capture and publish the full screen plus any window-scoped streams."""
    while True:
        try:
            # Capture+encode is CPU-heavy (and can wedge if the X display stalls) — run it OFF the event
            # loop (like the window capture below and think()), or it starves handle_incoming (control)
            # and pty_pump: at a fast frame interval the loop sits inside this call most of the time, so
            # pty_open/pty_input and PTY output never get serviced and the interactive terminal dies.
            b64, (w, h), low_b64 = await asyncio.to_thread(
                computer.screenshot_with_preview, scale=0.75
            )
            redacted = bool(globals().get("_redact") and _redact.is_active())
            await _send_source_sample(
                ws,
                {
                    "type": "frame",
                    "channelId": "screen",
                    "kind": "screen",
                    "url": f"data:image/png;base64,{b64}",
                    "low": f"data:image/jpeg;base64,{low_b64}",
                    "w": w,
                    "h": h,
                    "redacted": redacted,
                },
            )
            for cid, wid in list(window_streams.items()):
                cap = await asyncio.to_thread(computer.capture_window, wid, 0.9)
                if cap is None:
                    # The window closed — drop the stream and re-announce.
                    window_streams.pop(cid, None)
                    await announce_channels(ws)
                    continue
                wb64, (ww, wh) = cap
                await _send_source_sample(
                    ws,
                    {
                        "type": "frame",
                        "channelId": cid,
                        "kind": "window",
                        "url": f"data:image/png;base64,{wb64}",
                        "w": ww,
                        "h": wh,
                        "redacted": redacted,
                    },
                )
            await publish_file_streams(ws)
            await publish_terminal_streams(ws)
            await publish_tab_streams(ws)
        except Exception as e:  # noqa: BLE001 — surface, keep streaming
            await ws.send(
                json.dumps({"type": "agent_message", "text": f"[frame error] {e}"})
            )
        await _wait_for_next_frame_tick()


async def pty_pump(ws) -> None:
    """Stream every open PTY's raw output to the IDE as `pty-v1` data (~60Hz), and reap exited shells.

    Decoupled from the frame loop so terminal latency stays low regardless of the screen frame rate.
    `read_nonblocking` never blocks, so we can poll directly without spawning threads. When a shell
    exits we emit a final marker, drop the surface, and re-announce the channel list.
    """
    import base64 as _b64

    while True:
        try:
            for cid, proc in list(pty_sessions.items()):
                data = proc.read_nonblocking()
                if data:
                    url = (
                        "data:application/octet-stream;base64,"
                        + _b64.b64encode(data).decode()
                    )
                    await _send_source_sample(
                        ws,
                        {
                            "type": "data",
                            "channelId": cid,
                            "kind": "pty",
                            "format": "pty-v1",
                            "url": url,
                        },
                    )
                elif not proc.alive:
                    marker = _b64.b64encode(b"\r\n[process completed]\r\n").decode()
                    await _send_source_sample(
                        ws,
                        {
                            "type": "data",
                            "channelId": cid,
                            "kind": "pty",
                            "format": "pty-v1",
                            "url": "data:application/octet-stream;base64," + marker,
                        },
                    )
                    _close_pty(cid)
                    await announce_channels(ws)
        except Exception as e:  # noqa: BLE001 — surface, keep pumping
            try:
                await ws.send(
                    json.dumps({"type": "agent_message", "text": f"[pty error] {e}"})
                )
            except (
                Exception
            ):  # noqa: BLE001 — socket gone; the outer reconnect handles it
                return
        await asyncio.sleep(0.016)


def _capture_desktop_structure(channel_id: str) -> dict:
    """Native desktop accessibility structure (DOM-eyes for a non-tab channel) → the StructureSnapshot
    shape {ok, channelId, source, viewport, elements}. Linux uses AT-SPI2, Windows uses UIA. Bboxes are
    screen-absolute pixels (matching the 1280x800 screenshot); for a `win:<id>` channel they're
    translated into window-local space + window viewport so they align with the per-window stream tile.
    Best-effort — returns ok:false with an empty list if the a11y bus/bindings aren't present.
    """
    is_win = (_platform.system() == "Windows") or (
        os.environ.get("COMMANDAGI_OS", "").lower() == "windows"
    )
    source = "uia" if is_win else "atspi"
    try:
        if is_win:
            from . import a11y_win as _a11y
        else:
            from . import a11y_linux as _a11y
        elements = _a11y.capture_structure_desktop(channel_id) or []
    except Exception as e:  # noqa: BLE001
        return {
            "ok": False,
            "elements": [],
            "source": source,
            "error": f"a11y unavailable: {e}",
        }
    vw, vh = getattr(computer, "SCREEN_W", 1280), getattr(computer, "SCREEN_H", 800)
    if channel_id.startswith("win:") and hasattr(computer, "_window_abs_geometry"):
        try:
            g = computer._window_abs_geometry(channel_id[4:])  # type: ignore[attr-defined]
        except Exception:
            g = None
        if g and g.get("WIDTH") and g.get("HEIGHT"):
            ox, oy, ww, wh = int(g["X"]), int(g["Y"]), int(g["WIDTH"]), int(g["HEIGHT"])
            win_els = []
            for e in elements:
                b = e.get("bbox") or {}
                bx, by, bw, bh = (
                    b.get("x", 0),
                    b.get("y", 0),
                    b.get("width", 0),
                    b.get("height", 0),
                )
                if bx + bw < ox or bx > ox + ww or by + bh < oy or by > oy + wh:
                    continue
                e2 = dict(e)
                e2["bbox"] = {"x": bx - ox, "y": by - oy, "width": bw, "height": bh}
                win_els.append(e2)
            elements, vw, vh = win_els, ww, wh
    return {
        "ok": True,
        "channelId": channel_id or "screen",
        "source": source,
        "viewport": {"width": vw, "height": vh},
        "elements": elements,
    }


async def handle_incoming(ws) -> None:
    async for raw in ws:
        try:
            msg = json.loads(raw)
        except json.JSONDecodeError:
            continue
        t = msg.get("type")
        match t:
            case "clock_ping":
                # THE CLOCK EXCHANGE (docs/architecture/platform/TIME.md). Answered first and unconditionally: until
                # this round trip completes, every frame this runtime sends is UNPLACEABLE on the thread
                # timeline — it still streams and still records, but nothing can align it to anything.
                await clock.answer_clock_ping(ws, msg)
            case "config":
                if msg.get("frameIntervalMs"):
                    _set_frame_interval(float(msg["frameIntervalMs"]))
                if "triggers" in msg:
                    apply_source_trigger_config(
                        source_trigger_gate, msg.get("triggers"), EMBODIMENT_ID
                    )
            case "redaction.configure":
                # Only the runtime can attest this state. The control plane requests a concrete
                # redact.py config, then the refreshed channel announcement is the verified source
                # activation/session checks consume. Invalid configs are fail-closed by redact.py.
                config = msg.get("config")
                if globals().get("_redact") and isinstance(config, dict):
                    _redact.set_redaction(config)
                await announce_channels(ws)
            case "control":
                action = msg.get("action")
                payload = dict(msg.get("payload") or {})
                private_ref = payload.get("textRef") if action == "type" else None

                async def send_control(raw: str) -> None:
                    # The input edge gets the value; observable events retain only its reference.
                    if private_ref:
                        event = json.loads(raw)
                        if event.get("type") == "actuator":
                            event["payload"] = {**event.get("payload", {}), "text": private_ref}
                        elif event.get("type") == "action_result":
                            ok = event.get("result", {}).get("ok") is True
                            event["result"] = {"ok": ok, **({} if ok else {"error": "private input failed"})}
                        elif event.get("type") == "agent_message":
                            event["text"] = "[control error] private input failed"
                        raw = json.dumps(event)
                    await ws.send(raw)

                req = msg.get("requestId")
                envelope_cid = str(msg.get("channelId") or "")
                payload_cid = str(payload.get("channelId") or "")
                if envelope_cid and payload_cid and envelope_cid != payload_cid:
                    result = {"ok": False, "error": "control address mismatch"}
                    if req:
                        await send_control(
                            json.dumps(
                                {
                                    "type": "action_result",
                                    "requestId": req,
                                    "action": action,
                                    "result": result,
                                }
                            )
                        )
                    continue
                cid = envelope_cid or payload_cid
                payload["channelId"] = cid
                static_control_channels = {
                    "exec": "shell",
                    "spawn": "process",
                    "stream_terminal": "terminal",
                    "pty_open": "terminal",
                    "list_ports": "runtime",
                    "proxy_request": "runtime",
                    "list_windows": "runtime",
                    "stream_window": "runtime",
                }
                expected_cid = static_control_channels.get(str(action))
                if expected_cid and cid != expected_cid:
                    result = {
                        "ok": False,
                        "error": f"{action} requires channelId '{expected_cid}'",
                    }
                    if req:
                        await send_control(
                            json.dumps(
                                {
                                    "type": "action_result",
                                    "requestId": req,
                                    "action": action,
                                    "result": result,
                                }
                            )
                        )
                    else:
                        await send_control(
                            json.dumps(
                                {
                                    "type": "agent_message",
                                    "text": f"[control error] {result['error']}",
                                }
                            )
                        )
                    continue
                if not _control_payload_allowed(str(action), payload):
                    result = {
                        "ok": False,
                        "error": f"invalid or undeclared control '{action}' at '{cid or '(unaddressed)'}'",
                    }
                    if req:
                        await send_control(
                            json.dumps(
                                {
                                    "type": "action_result",
                                    "requestId": req,
                                    "action": action,
                                    "result": result,
                                }
                            )
                        )
                    else:
                        await send_control(
                            json.dumps(
                                {
                                    "type": "agent_message",
                                    "text": f"[control error] {result['error']}",
                                }
                            )
                        )
                    continue
                # A member's call starts here (docs/agent-clis.md § what a thread shows): the thread's line of it runs
                # until this command's action_result answers it.
                call = msg.get("call")
                if req and isinstance(call, dict) and isinstance(call.get("id"), str):
                    await send_control(
                        json.dumps({"type": "actuator", "action": action, "call": call, "running": True})
                    )
                # Per-tab routing: input addressed to a watched browser tab goes there over CDP, not the
                # desktop — clicking its tile must land in the tab. Mirrors the host daemon's activeTabs.
                tab_entry = tab_streams.get(cid)
                if (
                    tab_entry
                    and tab_entry.get("tab")
                    and action in ("click", "type", "key", "scroll")
                ):
                    try:
                        await tab_entry["tab"].control(action, payload)
                        await send_control(
                            json.dumps(
                                {
                                    "type": "actuator",
                                    "action": action,
                                    "payload": payload,
                                }
                            )
                        )
                        if req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": action,
                                        "result": {"ok": True},
                                    }
                                )
                            )
                    except Exception as e:  # noqa: BLE001
                        await send_control(
                            json.dumps(
                                {
                                    "type": "agent_message",
                                    "text": f"[control error] {e}",
                                }
                            )
                        )
                        if req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": action,
                                        "result": {"ok": False, "error": str(e)},
                                    }
                                )
                            )
                    continue
                # Per-terminal routing: input addressed to an attached terminal surface goes back via its
                # send mechanism (tmux send-keys / screen stuff) — typing into its tile must not land on
                # the desktop. Mirrors the host daemon's activeTerminals routing.
                entry = terminal_streams.get(cid)
                if entry and entry.get("attach") and action in ("type", "key"):
                    try:
                        await asyncio.to_thread(
                            terminals.terminal_input, entry["attach"], action, payload
                        )
                        await send_control(
                            json.dumps(
                                {
                                    "type": "actuator",
                                    "action": action,
                                    "payload": payload,
                                }
                            )
                        )
                        if req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": action,
                                        "result": {"ok": True},
                                    }
                                )
                            )
                    except Exception as e:  # noqa: BLE001
                        await send_control(
                            json.dumps(
                                {
                                    "type": "agent_message",
                                    "text": f"[control error] {e}",
                                }
                            )
                        )
                        if req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": action,
                                        "result": {"ok": False, "error": str(e)},
                                    }
                                )
                            )
                    continue
                # Per-terminal routing for a SPAWNED subprocess (the interactive-cli kernel): type/key
                # goes into the process's stdin pipe, not the desktop. Mirrors the attach branch above.
                if (
                    entry
                    and entry.get("proc") is not None
                    and action in ("type", "key")
                ):
                    try:
                        await _spawned_terminal_input(entry, action, payload)
                        await send_control(
                            json.dumps(
                                {
                                    "type": "actuator",
                                    "action": action,
                                    "payload": payload,
                                }
                            )
                        )
                        if req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": action,
                                        "result": {"ok": True},
                                    }
                                )
                            )
                    except Exception as e:  # noqa: BLE001
                        await send_control(
                            json.dumps(
                                {
                                    "type": "agent_message",
                                    "text": f"[control error] {e}",
                                }
                            )
                        )
                        if req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": action,
                                        "result": {"ok": False, "error": str(e)},
                                    }
                                )
                            )
                    continue
                # Answering control actions echo their result back keyed by requestId. `req` may be None
                # for fire-and-forget input (pty_input/resize), in which case we just act.
                match action:
                    # ── Interactive PTY control ──────────────────────────────────────────────────────
                    # The IDE's xterm.js terminal drives a real pseudo-terminal: open it (answering, echoes
                    # the new channelId), write raw keystroke bytes, resize on layout change, close on unmount.
                    case "pty_open":
                        try:
                            cols = int(payload.get("cols", 80))
                            rows = int(payload.get("rows", 24))
                            new_cid = _open_pty(
                                cols, rows, payload.get("cwd"), payload.get("shell")
                            )
                            await announce_channels(ws)
                            result = {
                                "ok": True,
                                "channelId": new_cid,
                                "cols": cols,
                                "rows": rows,
                            }
                        except Exception as e:  # noqa: BLE001
                            result = {"ok": False, "error": f"pty_open failed: {e}"}
                        if req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": "pty_open",
                                        "result": result,
                                    }
                                )
                            )
                    case "pty_input":
                        proc = pty_sessions.get(cid)
                        if proc:
                            try:
                                proc.write(
                                    base64.b64decode(str(payload.get("data", "")))
                                )
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "actuator",
                                            "action": action,
                                            "payload": payload,
                                        }
                                    )
                                )
                                if req:
                                    await send_control(
                                        json.dumps(
                                            {
                                                "type": "action_result",
                                                "requestId": req,
                                                "action": action,
                                                "result": {"ok": True},
                                            }
                                        )
                                    )
                            except Exception as e:  # noqa: BLE001
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "agent_message",
                                            "text": f"[pty_input error] {e}",
                                        }
                                    )
                                )
                                if req:
                                    await send_control(
                                        json.dumps(
                                            {
                                                "type": "action_result",
                                                "requestId": req,
                                                "action": action,
                                                "result": {
                                                    "ok": False,
                                                    "error": str(e),
                                                },
                                            }
                                        )
                                    )
                        elif req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": action,
                                        "result": {
                                            "ok": False,
                                            "error": "pty_not_found",
                                        },
                                    }
                                )
                            )
                    case "pty_resize":
                        proc = pty_sessions.get(cid)
                        if proc:
                            try:
                                proc.resize(
                                    int(payload.get("cols", 80)),
                                    int(payload.get("rows", 24)),
                                )
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "actuator",
                                            "action": action,
                                            "payload": payload,
                                        }
                                    )
                                )
                                if req:
                                    await send_control(
                                        json.dumps(
                                            {
                                                "type": "action_result",
                                                "requestId": req,
                                                "action": action,
                                                "result": {"ok": True},
                                            }
                                        )
                                    )
                            except Exception as e:  # noqa: BLE001
                                if req:
                                    await send_control(
                                        json.dumps(
                                            {
                                                "type": "action_result",
                                                "requestId": req,
                                                "action": action,
                                                "result": {
                                                    "ok": False,
                                                    "error": str(e),
                                                },
                                            }
                                        )
                                    )
                        elif req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": action,
                                        "result": {
                                            "ok": False,
                                            "error": "pty_not_found",
                                        },
                                    }
                                )
                            )
                    case "pty_close":
                        closed = _close_pty(cid)
                        if closed:
                            await announce_channels(ws)
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "actuator",
                                        "action": action,
                                        "payload": payload,
                                    }
                                )
                            )
                        if req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": action,
                                        "result": {
                                            "ok": closed,
                                            **(
                                                {}
                                                if closed
                                                else {"error": "pty_not_found"}
                                            ),
                                        },
                                    }
                                )
                            )
                    case "overlay":
                        # Screen overlay: the agent painting a transparent canvas onto the REAL display.
                        # Render it via the X11 overlay helper (transparent, click-through, always-on-top)
                        # so it lands on the actual screen and is captured by the normal screenshot path.
                        try:
                            await asyncio.to_thread(_overlay_send, payload)
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "actuator",
                                        "action": action,
                                        "payload": payload,
                                    }
                                )
                            )
                            if req:
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "action_result",
                                            "requestId": req,
                                            "action": action,
                                            "result": {"ok": True},
                                        }
                                    )
                                )
                        except Exception as e:  # noqa: BLE001
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "agent_message",
                                        "text": f"[overlay error] {e}",
                                    }
                                )
                            )
                            if req:
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "action_result",
                                            "requestId": req,
                                            "action": action,
                                            "result": {"ok": False, "error": str(e)},
                                        }
                                    )
                                )
                    case "present":
                        # Present an opaque Scene the display OWNS (face/canvas/whiteboard/media/mirror/html/tsx),
                        # rendered by the agent/present.py scene-host window. The dual of `overlay`.
                        try:
                            await asyncio.to_thread(
                                _present_send,
                                {"t": "scene", "scene": payload.get("scene") or {}},
                            )
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "actuator",
                                        "action": action,
                                        "payload": payload,
                                    }
                                )
                            )
                            if req:
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "action_result",
                                            "requestId": req,
                                            "action": action,
                                            "result": {"ok": True},
                                        }
                                    )
                                )
                        except Exception as e:  # noqa: BLE001
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "agent_message",
                                        "text": f"[present error] {e}",
                                    }
                                )
                            )
                            if req:
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "action_result",
                                            "requestId": req,
                                            "action": action,
                                            "result": {"ok": False, "error": str(e)},
                                        }
                                    )
                                )
                    case "present_stop":
                        try:
                            await asyncio.to_thread(_present_stop)
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "actuator",
                                        "action": action,
                                        "payload": payload,
                                    }
                                )
                            )
                            if req:
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "action_result",
                                            "requestId": req,
                                            "action": action,
                                            "result": {"ok": True},
                                        }
                                    )
                                )
                        except Exception as e:  # noqa: BLE001
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "agent_message",
                                        "text": f"[present_stop error] {e}",
                                    }
                                )
                            )
                            if req:
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "action_result",
                                            "requestId": req,
                                            "action": action,
                                            "result": {"ok": False, "error": str(e)},
                                        }
                                    )
                                )
                    case "whiteboard":
                        # A live board stroke/replay into a presented `whiteboard` scene.
                        try:
                            if isinstance(payload.get("full"), list):
                                await asyncio.to_thread(
                                    _present_send,
                                    {
                                        "t": "wbState",
                                        "state": {"ops": payload.get("full")},
                                    },
                                )
                            else:
                                await asyncio.to_thread(
                                    _present_send,
                                    {"t": "wbOp", "op": payload.get("op") or {}},
                                )
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "actuator",
                                        "action": action,
                                        "payload": payload,
                                    }
                                )
                            )
                            if req:
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "action_result",
                                            "requestId": req,
                                            "action": action,
                                            "result": {"ok": True},
                                        }
                                    )
                                )
                        except Exception as e:  # noqa: BLE001
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "agent_message",
                                        "text": f"[whiteboard error] {e}",
                                    }
                                )
                            )
                            if req:
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "action_result",
                                            "requestId": req,
                                            "action": action,
                                            "result": {"ok": False, "error": str(e)},
                                        }
                                    )
                                )
                    case "say":
                        # Speak text aloud out of the VM speaker (device-local TTS); moves a presented face's mouth.
                        try:
                            await asyncio.to_thread(_audio_say, payload)
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "actuator",
                                        "action": action,
                                        "payload": payload,
                                    }
                                )
                            )
                            if req:
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "action_result",
                                            "requestId": req,
                                            "action": action,
                                            "result": {"ok": True},
                                        }
                                    )
                                )
                        except Exception as e:  # noqa: BLE001
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "agent_message",
                                        "text": f"[say error] {e}",
                                    }
                                )
                            )
                            if req:
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "action_result",
                                            "requestId": req,
                                            "action": action,
                                            "result": {"ok": False, "error": str(e)},
                                        }
                                    )
                                )
                    case "play_audio":
                        try:
                            await asyncio.to_thread(_audio_play, payload)
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "actuator",
                                        "action": action,
                                        "payload": payload,
                                    }
                                )
                            )
                            if req:
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "action_result",
                                            "requestId": req,
                                            "action": action,
                                            "result": {"ok": True},
                                        }
                                    )
                                )
                        except Exception as e:  # noqa: BLE001
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "agent_message",
                                        "text": f"[play_audio error] {e}",
                                    }
                                )
                            )
                            if req:
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "action_result",
                                            "requestId": req,
                                            "action": action,
                                            "result": {"ok": False, "error": str(e)},
                                        }
                                    )
                                )
                    case "exec":
                        # Interactive-terminal shell exec: an ANSWERING action (like describe/pick) — run one
                        # command in the caller's cwd and echo the structured result back keyed by requestId,
                        # which the web IDE terminal awaits. A real shell, distinct from the agent's `exec` tool.
                        try:
                            result = {
                                "ok": True,
                                **(
                                    await asyncio.to_thread(
                                        computer.run_shell_session,
                                        str(payload.get("command", "")),
                                        payload.get("cwd"),
                                        int(payload.get("timeoutSec", 120)),
                                    )
                                ),
                            }
                        except Exception as e:  # noqa: BLE001
                            result = {
                                "ok": False,
                                "output": f"[exec error] {e}",
                                "exitCode": 1,
                                "cwd": payload.get("cwd") or "",
                            }
                        if req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": "exec",
                                        "result": result,
                                    }
                                )
                            )
                    case "spawn":
                        # Shell-free execution: spawn argv[0] directly and feed the payload on stdin. An
                        # empty argv is the CAPABILITY PROBE — answer immediately so a caller can tell
                        # "this machine can spawn" from "this machine never replies" without timing out.
                        argv = [str(a) for a in (payload.get("argv") or []) if str(a)]
                        if not argv:
                            result = {
                                "ok": False,
                                "error": "spawn needs a non-empty argv",
                                "supported": True,
                            }
                        else:
                            try:
                                r = await asyncio.to_thread(
                                    computer.run_process,
                                    argv,
                                    payload.get("stdin"),
                                    payload.get("cwd"),
                                    int(payload.get("timeoutSec", 120)),
                                )
                                result = {"ok": True, "supported": True, **r}
                            except Exception as e:  # noqa: BLE001
                                result = {
                                    "ok": False,
                                    "error": f"spawn failed: {e}",
                                    "supported": True,
                                }
                        if req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": "spawn",
                                        "result": result,
                                    }
                                )
                            )
                    case "list_ports":
                        # Enumerate listening dev-server ports so the IDE preview can offer a target. ANSWERING.
                        try:
                            result = {
                                "ok": True,
                                "ports": await asyncio.to_thread(_list_listening_ports),
                            }
                        except Exception as e:  # noqa: BLE001
                            result = {
                                "ok": False,
                                "ports": [],
                                "error": f"list_ports failed: {e}",
                            }
                        if req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": "list_ports",
                                        "result": result,
                                    }
                                )
                            )
                    case "proxy_request":
                        # Tunnel one HTTP request to a dev server on 127.0.0.1:<port> and echo the response
                        # back keyed by requestId (the edge's preview proxy awaits it). ANSWERING — never throws.
                        try:
                            result = {
                                **(await asyncio.to_thread(_proxy_http, payload)),
                                "ok": True,
                            }
                        except Exception as e:  # noqa: BLE001
                            result = {
                                "ok": False,
                                "statusCode": 502,
                                "headers": {
                                    "content-type": "text/plain; charset=utf-8"
                                },
                                "body": base64.b64encode(
                                    f"[proxy error] {e}".encode("utf-8")
                                ).decode("ascii"),
                                "bodyEncoding": "base64",
                                "truncated": False,
                            }
                        if req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": "proxy_request",
                                        "result": result,
                                    }
                                )
                            )
                    case "list_windows":
                        # Enumerate open application windows so the IDE preview pane can offer them as a
                        # source. ANSWERING — mirrors the agent loop's list_windows tool.
                        try:
                            result = {
                                "ok": True,
                                "windows": await asyncio.to_thread(
                                    computer.list_windows
                                ),
                            }
                        except Exception as e:  # noqa: BLE001
                            result = {
                                "ok": False,
                                "windows": [],
                                "error": f"list_windows failed: {e}",
                            }
                        if req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": "list_windows",
                                        "result": result,
                                    }
                                )
                            )
                    case "stream_window":
                        # Start an occlusion-aware per-window stream as its own `win:<id>` channel (the same
                        # mechanism the agent's stream_window uses), so a user can mirror one app window into
                        # the preview pane. Match by window id (exact) or title substring. ANSWERING.
                        try:
                            wid = str(payload.get("windowId") or "")
                            win = None
                            if wid:
                                win = next(
                                    (
                                        w
                                        for w in await asyncio.to_thread(
                                            computer.list_windows
                                        )
                                        if str(w["id"]) == wid
                                    ),
                                    None,
                                )
                            if win is None:
                                win = await asyncio.to_thread(
                                    computer.find_window, str(payload.get("match", ""))
                                )
                            if not win:
                                result = {"ok": False, "error": "no_match"}
                            else:
                                new_cid = f"win:{win['id']}"
                                window_streams[new_cid] = win["id"]
                                await announce_channels(ws)
                                result = {
                                    "ok": True,
                                    "channelId": new_cid,
                                    "windowId": win["id"],
                                    "title": win["title"],
                                }
                        except Exception as e:  # noqa: BLE001
                            result = {
                                "ok": False,
                                "error": f"stream_window failed: {e}",
                            }
                        if req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": "stream_window",
                                        "result": result,
                                    }
                                )
                            )
                    case "stream_remove":
                        # Stop a per-window stream and re-announce channels. ANSWERING.
                        removed = window_streams.pop(cid, None) is not None
                        if removed:
                            await announce_channels(ws)
                        if req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": "stream_remove",
                                        "result": {"ok": removed},
                                    }
                                )
                            )
                    case "capture_structure":
                        # DOM-eyes: return the compositional structure (per-element bbox + tag/aria/text)
                        # for a display so the agent can query ground-truth structure on demand — the
                        # "open dom eyes" / "ask a targeted question" path. A watched browser tab answers
                        # via CDP; any other channel ("screen" / "win:<id>") via native desktop a11y
                        # (AT-SPI on Linux, UIA on Windows). ANSWERING — never throws.
                        try:
                            want = str(payload.get("channelId") or cid or "")
                            entry = tab_streams.get(want)
                            if (
                                entry is None
                                and len(tab_streams) == 1
                                and not want.startswith("win:")
                                and want != "screen"
                            ):
                                want, entry = next(iter(tab_streams.items()))
                            if entry is not None:
                                tab = entry["tab"]
                                elements = await tab.dom_evidence()
                                vw, vh = await tab.viewport()
                                result = {
                                    "ok": True,
                                    "channelId": want,
                                    "source": "cdp",
                                    "viewport": {"width": vw, "height": vh},
                                    "elements": elements,
                                }
                            else:
                                result = await asyncio.to_thread(
                                    _capture_desktop_structure, want
                                )
                        except Exception as e:  # noqa: BLE001
                            result = {
                                "ok": False,
                                "elements": [],
                                "error": f"capture_structure failed: {e}",
                            }
                        if req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": "capture_structure",
                                        "result": result,
                                    }
                                )
                            )
                    case "stream_terminal":
                        # Supervisor-kernel spawn (interactive-cli / scripted): the DO launches a coding CLI
                        # OR a user Drive-file program here as a streamed subprocess terminal, with the BYO-key
                        # env cascade merged in and a stdin pipe so it can pipe the goal / chat turns. Its
                        # stdout streams back as `term-v1`; the DO surfaces that into chat + learns the
                        # channelId from this action_result.
                        #
                        # SCRIPTED kernel: when `script` (content) + `filename` are present, materialize the
                        # program to a temp file and exec the interpreter chosen by extension (.py→python3,
                        # .js/.mjs/.cjs→node, .sh/.bash/.zsh→bash) — else honor a `#!` shebang (run the file
                        # directly, +x) or default to bash. The materialized command supersedes any `command`.
                        cmd = str(payload.get("command", "")).strip()
                        script = payload.get("script")
                        result = None
                        if isinstance(script, str) and script:
                            try:
                                cmd = _materialize_script(
                                    script, str(payload.get("filename", "") or "script")
                                )
                            except Exception as e:  # noqa: BLE001
                                cmd = ""
                                result = {
                                    "ok": False,
                                    "error": f"stream_terminal: could not materialize script: {e}",
                                }
                        if not cmd:
                            if result is None:
                                result = {
                                    "ok": False,
                                    "error": "stream_terminal: no command",
                                }
                        else:
                            env = (
                                payload.get("env")
                                if isinstance(payload.get("env"), dict)
                                else None
                            )
                            new_cid = await start_terminal_stream(
                                ws, cmd, env=env, stdin=True
                            )
                            inp = str(payload.get("input", ""))
                            if inp:
                                await _spawned_terminal_input(
                                    terminal_streams[new_cid],
                                    "type",
                                    {"text": inp + "\n"},
                                )
                            result = {"ok": True, "channelId": new_cid}
                        if req:
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "action_result",
                                        "requestId": req,
                                        "action": "stream_terminal",
                                        "result": result,
                                    }
                                )
                            )
                    case _:
                        if (
                            action
                            not in DESKTOP_POINTER_ACTIONS
                            + DESKTOP_KEYBOARD_ACTIONS
                            + DESKTOP_CTRL_ACTIONS
                        ):
                            result = {
                                "ok": False,
                                "error": f"unsupported action '{action}'",
                            }
                            if req:
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "action_result",
                                            "requestId": req,
                                            "action": action,
                                            "result": result,
                                        }
                                    )
                                )
                            else:
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "agent_message",
                                            "text": f"[control error] {result['error']}",
                                        }
                                    )
                                )
                            continue
                        try:
                            computer.execute({"type": action, **payload})
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "actuator",
                                        "action": action,
                                        "payload": payload,
                                    }
                                )
                            )
                            if req:
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "action_result",
                                            "requestId": req,
                                            "action": action,
                                            "result": {"ok": True},
                                        }
                                    )
                                )
                        except Exception as e:  # noqa: BLE001
                            await send_control(
                                json.dumps(
                                    {
                                        "type": "agent_message",
                                        "text": f"[control error] {e}",
                                    }
                                )
                            )
                            if req:
                                await send_control(
                                    json.dumps(
                                        {
                                            "type": "action_result",
                                            "requestId": req,
                                            "action": action,
                                            "result": {"ok": False, "error": str(e)},
                                        }
                                    )
                                )


# ── Standalone local HTTP mode (no Cloudflare Durable Objects) ────────────────
_LOCAL_ACT_LOCK = threading.Lock()
_LOCAL_MAX_BODY = 2 * 1024 * 1024


def _normalize_local_action(body: dict) -> dict:
    """Accept either `{type, ...}` or `{action, payload?, ...}` for POST /act."""
    if isinstance(body.get("type"), str) and body["type"]:
        return body
    action = body.get("action")
    if isinstance(action, str) and action:
        payload = body.get("payload")
        if isinstance(payload, dict):
            return {"type": action, **payload}
        rest = {k: v for k, v in body.items() if k != "action"}
        return {"type": action, **rest}
    raise ValueError("action body must include a non-empty 'type' or 'action' string")


def _execute_local_action(body: dict) -> dict:
    """Execute one local computer action synchronously under a lock."""
    action = _normalize_local_action(body)
    kind = str(action["type"])
    with _LOCAL_ACT_LOCK:
        if kind == "wait":
            ms = float(action.get("ms", 0) or 0)
            if ms > 0:
                time.sleep(min(ms, 60_000.0) / 1000.0)
            return {"ok": True, "action": kind}
        computer.execute(action)
    return {"ok": True, "action": kind}


def run_local_http(port: int, host: str | None = None) -> None:
    """Run a self-contained local HTTP server exposing /health, /screenshot, /elements, and /act."""
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from urllib.parse import parse_qs, urlparse

    bind_host = host or os.environ.get("COMMANDAGI_LOCAL_HOST", "0.0.0.0")

    class LocalRuntimeHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:  # noqa: A002
            logging.getLogger("commandagi.local").info("%s - " + format, self.address_string(), *args)

        def _send_json(self, status: int, payload: dict) -> None:
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _send_bytes(self, status: int, content_type: str, data: bytes) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            qs = parse_qs(parsed.query)
            if parsed.path in ("/health", "/healthz"):
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "mode": "local",
                        "platform": HOST_PLATFORM,
                        "display": getattr(computer, "DISPLAY", ""),
                        "viewport": {
                            "width": getattr(computer, "SCREEN_W", 1280),
                            "height": getattr(computer, "SCREEN_H", 800),
                        },
                    },
                )
                return
            if parsed.path == "/screenshot":
                try:
                    raw_scale = (qs.get("scale") or ["1.0"])[0]
                    scale = max(0.1, min(2.0, float(raw_scale)))
                    b64, (width, height) = computer.screenshot(scale=scale)
                except Exception as e:  # noqa: BLE001
                    self._send_json(500, {"ok": False, "error": str(e)})
                    return
                fmt = ((qs.get("format") or [""])[0]).lower()
                accept = (self.headers.get("Accept") or "").lower()
                want_png = fmt == "png" or (not fmt and "image/png" in accept and "application/json" not in accept)
                if want_png:
                    self._send_bytes(200, "image/png", base64.b64decode(b64))
                else:
                    self._send_json(
                        200,
                        {
                            "ok": True,
                            "mime": "image/png",
                            "width": width,
                            "height": height,
                            "base64": b64,
                            "dataUrl": f"data:image/png;base64,{b64}",
                        },
                    )
                return
            if parsed.path == "/elements":
                channel_id = (qs.get("channelId") or ["screen"])[0]
                try:
                    snapshot = _capture_desktop_structure(channel_id)
                except Exception as e:  # noqa: BLE001
                    self._send_json(500, {"ok": False, "elements": [], "error": str(e)})
                    return
                self._send_json(200, snapshot)
                return
            self._send_json(404, {"ok": False, "error": "not_found"})

        def do_POST(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            if parsed.path != "/act":
                self._send_json(404, {"ok": False, "error": "not_found"})
                return
            try:
                length = int(self.headers.get("Content-Length") or "0")
            except ValueError:
                self._send_json(400, {"ok": False, "error": "invalid Content-Length"})
                return
            if length <= 0 or length > _LOCAL_MAX_BODY:
                self._send_json(413 if length > _LOCAL_MAX_BODY else 400, {"ok": False, "error": "invalid body size"})
                return
            try:
                body = json.loads(self.rfile.read(length).decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as e:
                self._send_json(400, {"ok": False, "error": f"invalid JSON: {e}"})
                return
            if not isinstance(body, dict):
                self._send_json(400, {"ok": False, "error": "request body must be a JSON object"})
                return
            try:
                result = _execute_local_action(body)
            except (ValueError, KeyError, TypeError) as e:
                self._send_json(400, {"ok": False, "error": str(e)})
                return
            except Exception as e:  # noqa: BLE001
                self._send_json(500, {"ok": False, "error": str(e)})
                return
            self._send_json(200, result)

    server = ThreadingHTTPServer((bind_host, port), LocalRuntimeHandler)
    logging.getLogger("commandagi.local").info(
        "CommandAGI desktop runtime listening locally at http://%s:%d (display=%s)",
        bind_host,
        port,
        getattr(computer, "DISPLAY", ""),
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


async def run() -> None:
    async for ws in websockets.connect(
        ws_url(),
        user_agent_header="commandagi-runtime/1.0",
        ping_interval=20,
        max_size=8 * 1024 * 1024,
    ):
        try:
            hello = {"type": "status", "status": "live"}
            if HOST_PLATFORM:
                hello["platform"] = HOST_PLATFORM
            await ws.send(json.dumps(hello))
            await announce_channels(ws)
            await asyncio.gather(stream_frames(ws), handle_incoming(ws), pty_pump(ws))
        except websockets.ConnectionClosed:
            await asyncio.sleep(2)  # reconnect


if __name__ == "__main__":
    if LOCAL_MODE:
        run_local_http(int(LOCAL_PORT))
    else:
        asyncio.run(run())
