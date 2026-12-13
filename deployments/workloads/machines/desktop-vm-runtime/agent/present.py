"""Scene presenter for the managed VM — the OUTPUT dual of ``agent/overlay.py``.

Where ``overlay.py`` paints a *transparent* click-through layer atop the screen, this owns the surface:
an OPAQUE, keep-above, fullscreen GTK3 + WebKit2 window running the shared scene host, which mounts the
right renderer per scene kind (face | canvas | whiteboard | media | mirror | html). It's the runtime's
port of ``deployments/clients/computer-host-daemon/src/present.ts`` (the ``LINUX_PRESENT_PY`` helper) so the managed VM reaches
parity with the Electron / bare-CLI hosts for the ``present`` display op.

Run as ``python3 -m agent.present``; it reads one JSON command per line on stdin —
``{"t":"scene","scene":{...}}`` | ``{"t":"faceLevel","level":0..1}`` | ``{"t":"wbOp","op":{...}}`` |
``{"t":"wbState","state":{...}}`` | ``{"t":"mirror","url":"..."}`` | ``{"t":"stop"}`` — and drives the
page via ``window.__applyScene`` / ``__faceLevel`` / ``__whiteboardOp`` / ``__whiteboardState`` /
``__mirrorFrame``. EOF quits.

``SCENE_HOST_HTML`` is imported from the generated ``agent/_web_assets.py`` (Python can't import a TS
const), which ``deployments/workloads/machines/desktop-vm-runtime/scripts/gen-web-assets.mjs`` derives from ``deployments/clients/computer-host-daemon/src/present-helpers.ts``.
CI fails on drift — edit the render logic THERE and regenerate, never here.
"""

import json
import os
import sys
import threading

os.environ.setdefault("WEBKIT_DISABLE_COMPOSITING_MODE", "1")
os.environ.setdefault("LIBGL_ALWAYS_SOFTWARE", "1")  # headless Xvfb has no GPU

import gi  # noqa: E402

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
try:
    gi.require_version("WebKit2", "4.1")
except ValueError:
    gi.require_version("WebKit2", "4.0")
from gi.repository import GLib, Gtk, WebKit2  # noqa: E402

from agent._web_assets import SCENE_HOST_HTML  # noqa: E402  (@generated: deployments/workloads/machines/desktop-vm-runtime/scripts/gen-web-assets.mjs)


class Present(Gtk.Window):
    """An opaque, keep-above, fullscreen window running the scene host in a WebKit2 WebView."""

    def __init__(self):
        super().__init__(type=Gtk.WindowType.TOPLEVEL)
        self.set_decorated(False)
        self.set_keep_above(True)
        self.set_skip_taskbar_hint(True)
        try:
            self.fullscreen()
        except Exception:  # noqa: BLE001
            self.maximize()
        self.web = WebKit2.WebView()
        self.add(self.web)
        self._ready = False
        self._pending = []  # commands buffered until the page finishes loading
        self.web.connect("load-changed", self._on_load)
        self.web.load_html(SCENE_HOST_HTML, "file:///")

    def _on_load(self, _web, event):
        if event == WebKit2.LoadEvent.FINISHED:
            self._ready = True
            for cmd in self._pending:
                self._dispatch(cmd)
            self._pending = []

    def _run(self, js):
        try:
            self.web.run_javascript(js, None, None, None)
        except Exception:  # noqa: BLE001
            pass

    def dispatch(self, cmd):
        if not self._ready:
            self._pending.append(cmd)
            return
        self._dispatch(cmd)

    def _dispatch(self, cmd):
        t = cmd.get("t")
        if t == "scene":
            self._run("window.__applyScene && window.__applyScene(%s);" % json.dumps(cmd.get("scene") or {}))
        elif t == "faceLevel":
            self._run("window.__faceLevel && window.__faceLevel(%s);" % json.dumps(cmd.get("level") or 0))
        elif t == "wbOp":
            self._run("window.__whiteboardOp && window.__whiteboardOp(%s);" % json.dumps(cmd.get("op") or {}))
        elif t == "wbState":
            self._run("window.__whiteboardState && window.__whiteboardState(%s);" % json.dumps(cmd.get("state") or {}))
        elif t == "mirror":
            self._run("window.__mirrorFrame && window.__mirrorFrame(%s);" % json.dumps(cmd.get("url") or ""))
        elif t == "stop":
            Gtk.main_quit()


def _stdin_pump(win: "Present"):
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            cmd = json.loads(line)
        except Exception:  # noqa: BLE001
            continue
        GLib.idle_add(win.dispatch, cmd)
    GLib.idle_add(Gtk.main_quit)


def main():
    win = Present()
    win.show_all()
    threading.Thread(target=_stdin_pump, args=(win,), daemon=True).start()
    Gtk.main()


if __name__ == "__main__":
    main()
