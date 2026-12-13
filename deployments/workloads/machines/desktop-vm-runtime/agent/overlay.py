"""Native screen overlay for the managed VM — shows the agent's drawing on the REAL X11 display.

An overlay is a drawing (code, never pixels: packages/domain/core/src/overlay.ts). The api worker compiles the
agent's `<drawing>` and renders it once as SVG; the `overlay` control carries it as `svg`. This helper shows that SVG
in a transparent, click-through, always-on-top window over every monitor, through the scriptless page
`OVERLAY_PAGE_HTML` (a policy that runs no script and loads nothing). The overlay lands on the actual screen, so the
normal capture path sends it to viewers and to the agent's own screenshots.

Design: an ARGB override-redirect GTK window with an RGBA visual and a transparent WebKit2 WebView; a compositor
(picom, started by entrypoint.sh) blends it over the desktop. The window's input shape is empty, so every pointer and
keyboard event falls through to the UI underneath.

`main.py` spawns this on the first `overlay` control and pipes each program to stdin as one JSON object per line
({svg, ttlMs} — empty clears). OVERLAY_PAGE_HTML comes from the generated `agent/_web_assets.py`
(scripts/gen-web-assets.mjs, from packages/domain/core/src/overlay.ts); edit the page THERE and regenerate.
"""

from __future__ import annotations

import json
import os
import sys
import threading

# WebKit's accelerated compositing can't initialize on a headless Xvfb (no GPU) — force the
# software/non-composited path so the canvas actually paints. Harmless on real GPUs too.
os.environ.setdefault("WEBKIT_DISABLE_COMPOSITING_MODE", "1")
os.environ.setdefault("LIBGL_ALWAYS_SOFTWARE", "1")

import gi  # noqa: E402

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")  # else Gdk defaults to 4.0 and clashes with GTK 3
try:
    gi.require_version("WebKit2", "4.1")
except ValueError:  # older images ship 4.0
    gi.require_version("WebKit2", "4.0")
import cairo  # noqa: E402
from gi.repository import Gdk, GLib, Gtk, WebKit2  # noqa: E402

from agent._web_assets import OVERLAY_PAGE_HTML  # noqa: E402  (@generated: deployments/workloads/machines/desktop-vm-runtime/scripts/gen-web-assets.mjs)


def page(program: object) -> str:
    """The scriptless page that shows a program's SVG (nothing for an empty program)."""
    svg = program.get("svg") if isinstance(program, dict) else None
    svg = svg if isinstance(svg, str) and svg.startswith("<svg") else ""
    return OVERLAY_PAGE_HTML.replace("%BG%", "transparent").replace("%SVG%", svg)


class Overlay(Gtk.Window):
    def __init__(self, x: int, y: int, w: int, h: int) -> None:
        super().__init__(type=Gtk.WindowType.POPUP)  # POPUP = override-redirect: no WM, no focus steal
        self.set_app_paintable(True)
        self.set_accept_focus(False)
        self.set_decorated(False)
        self.set_skip_taskbar_hint(True)
        self.set_skip_pager_hint(True)
        self.set_keep_above(True)

        screen = self.get_screen()
        visual = screen.get_rgba_visual()
        if visual is not None:
            self.set_visual(visual)  # ARGB visual so the canvas can be transparent

        self.set_default_size(w, h)
        self.move(x, y)

        self.webview = WebKit2.WebView()
        self.webview.set_background_color(Gdk.RGBA(0, 0, 0, 0))  # transparent page background
        self.add(self.webview)
        self.webview.load_html(page({}), None)
        self._ttl = 0
        self.connect("realize", self._on_realize)

    def _on_realize(self, *_a: object) -> None:
        # Empty input shape => click-through: every pointer/keyboard event passes to the UI underneath.
        win = self.get_window()
        if win is not None:
            win.input_shape_combine_region(cairo.Region(), 0, 0)

    def apply(self, program: object) -> bool:
        if self._ttl:
            GLib.source_remove(self._ttl)
            self._ttl = 0
        self.webview.load_html(page(program), None)
        ttl = program.get("ttlMs") if isinstance(program, dict) else None
        if isinstance(ttl, (int, float)) and ttl > 0:
            self._ttl = GLib.timeout_add(int(ttl), self._clear)
        return False

    def _clear(self) -> bool:
        self._ttl = 0
        self.webview.load_html(page({}), None)
        return False


def _monitor_geometries() -> list[tuple[int, int, int, int]]:
    """Geometry (x, y, w, h) of every monitor, so the overlay mirrors onto all of them."""
    try:
        display = Gdk.Display.get_default()
        n = display.get_n_monitors()
        geos = []
        for i in range(n):
            g = display.get_monitor(i).get_geometry()
            geos.append((g.x, g.y, g.width, g.height))
        if geos:
            return geos
    except Exception:  # noqa: BLE001
        pass
    # Fallback: the whole (possibly multi-head) screen as one surface.
    screen = Gdk.Screen.get_default()
    return [(0, 0, screen.get_width(), screen.get_height())]


def _stdin_pump(overlays: list[Overlay]) -> None:
    """Read one JSON overlay program per line from stdin; apply each to every monitor's window."""
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            program = json.loads(line)
        except Exception:  # noqa: BLE001
            continue
        for ov in overlays:
            GLib.idle_add(ov.apply, program)
    GLib.idle_add(Gtk.main_quit)


def main() -> None:
    overlays = []
    for x, y, w, h in _monitor_geometries():
        ov = Overlay(x, y, w, h)
        ov.show_all()
        overlays.append(ov)
    threading.Thread(target=_stdin_pump, args=(overlays,), daemon=True).start()
    Gtk.main()


if __name__ == "__main__":
    main()
