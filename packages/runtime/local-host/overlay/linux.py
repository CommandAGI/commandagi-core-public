"""The screen overlay on Linux (X11): one click-through, always-on-top window per monitor that shows an SVG.

The local host (../overlay.mjs) writes one JSON object a line on stdin:
  {"seq": n, "svg": "<svg …>", "x": X, "y": Y, "w": W, "h": H}   show the SVG over the screen region X, Y, W × H
  {"seq": n, "clear": true}                                       show nothing
and reads one answer a line on stdout: {"seq": n, "ok": true} once every window shows it, or {"seq": n, "ok": false,
"error": "..."}. The SVG comes from packages/domain/world/protocols/drawing-overlay.js; this helper renders it with
librsvg and never runs script.

Click-through: every window has an empty input shape, so the pointer reaches what is under it. Without a compositor
(a plain X server, Xvfb) a window cannot be translucent, so its shape is cut to the pixels the SVG draws; with one it
is a translucent window.
"""
import json, sys, threading

import gi
gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("Rsvg", "2.0")
import cairo
from gi.repository import Gdk, GLib, Gtk, Rsvg


class Overlay(Gtk.Window):
    def __init__(self, x, y, w, h):
        super().__init__(type=Gtk.WindowType.POPUP)
        self.origin = (x, y)
        self.size = (w, h)
        self.surface = None
        self.set_app_paintable(True)
        self.set_accept_focus(False)
        self.set_decorated(False)
        self.set_skip_taskbar_hint(True)
        self.set_skip_pager_hint(True)
        self.set_keep_above(True)
        screen = self.get_screen()
        self.composited = screen.is_composited()
        visual = screen.get_rgba_visual()
        if self.composited and visual is not None:
            self.set_visual(visual)
        self.set_default_size(w, h)
        self.move(x, y)
        self.connect("draw", self.on_draw)
        self.connect("realize", self.on_realize)

    def on_realize(self, *_):
        self.get_window().input_shape_combine_region(cairo.Region(), 0, 0)
        self.reshape()

    def render(self, payload):
        w, h = self.size
        surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, w, h)
        if payload.get("svg"):
            handle = Rsvg.Handle.new_from_data(payload["svg"].encode("utf-8"))
            cr = cairo.Context(surface)
            box = Rsvg.Rectangle()
            box.x = float(payload["x"] - self.origin[0])
            box.y = float(payload["y"] - self.origin[1])
            box.width = float(payload["w"])
            box.height = float(payload["h"])
            handle.render_document(cr, box)
        self.surface = surface
        self.reshape()
        self.queue_draw()

    def reshape(self):
        win = self.get_window()
        if win is None or self.composited:
            return
        region = Gdk.cairo_region_create_from_surface(self.surface) if self.surface is not None else cairo.Region()
        win.shape_combine_region(region, 0, 0)

    def on_draw(self, _widget, cr):
        cr.set_operator(cairo.OPERATOR_SOURCE)
        if self.surface is not None:
            cr.set_source_surface(self.surface, 0, 0)
        else:
            cr.set_source_rgba(0, 0, 0, 0)
        cr.paint()
        return True


def monitors():
    display = Gdk.Display.get_default()
    out = []
    for i in range(display.get_n_monitors()):
        g = display.get_monitor(i).get_geometry()
        out.append((g.x, g.y, g.width, g.height))
    if out:
        return out
    s = Gdk.Screen.get_default()
    return [(0, 0, s.get_width(), s.get_height())]


def answer(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def apply(overlays, payload):
    try:
        for ov in overlays:
            ov.render(payload)
        # Draw now, so the answer means the windows show it (a capture right after sees it).
        while Gtk.events_pending():
            Gtk.main_iteration_do(False)
        Gdk.Display.get_default().sync()
        answer({"seq": payload.get("seq"), "ok": True})
    except Exception as e:  # noqa: BLE001 - the answer carries the reason
        answer({"seq": payload.get("seq"), "ok": False, "error": str(e)[:300]})
    return False


def pump(overlays):
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            payload = json.loads(line)
        except ValueError:
            answer({"seq": None, "ok": False, "error": "not JSON"})
            continue
        GLib.idle_add(apply, overlays, payload)
    GLib.idle_add(Gtk.main_quit)


def main():
    overlays = []
    for x, y, w, h in monitors():
        ov = Overlay(x, y, w, h)
        ov.show_all()
        overlays.append(ov)
    answer({"ready": True, "monitors": len(overlays), "composited": overlays[0].composited if overlays else False})
    threading.Thread(target=pump, args=(overlays,), daemon=True).start()
    Gtk.main()


main()
