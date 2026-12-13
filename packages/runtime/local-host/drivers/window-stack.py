"""Which windows are in front of which, over X11 (Linux): the stacking order the accessibility tree does not carry
(docs/computer-use.md § grounding).

The tree says a window's elements; it says nothing about a second window laid over it, so a click at an element of the
covered window reads as an action that changed nothing. The window system knows the order. This helper reads it and
writes one JSON object:

  {"op": "stack"}
      → {"ok": true, "order": "front-first",
         "windows": [{"title": "target", "class": "Target-app.py",
                      "place": {"x": 200, "y": 150, "width": 600, "height": 420}}]}

`class` is the window's WM_CLASS class word, which tells the application it belongs to: an application's popup menu is
an override-redirect window with no entry in the manager's client list, and its class is how the host knows that the
window in front is that application's own.

`windows` is front to back: the first window a click at a shared place reaches is first. Only windows that are shown
and named are here (an application's hidden leader window covers nothing). `place` is screen pixels, the input tool's
units, so the host compares it against the tree's own bounds.

A refusal is an answer: `{"ok": false, "reason": "…"}` and exit 0. The host says nothing about stacking when this
refuses — a screen it cannot read is not a stack it may guess at.
"""
import json
import re
import subprocess
import sys

TIMEOUT_S = 5

# `xwininfo -root -children` prints one line per child window, front to back:
#   0x400003 "beta": ("two.py" "Two.py")  400x300+300+200  +300+200
CHILD = re.compile(r'^\s+(0x[0-9a-fA-F]+) "((?:[^"\\]|\\.)*)":(?:\s*\("((?:[^"\\]|\\.)*)"\s+"((?:[^"\\]|\\.)*)"\))?.*?\s(\d+)x(\d+)\+(-?\d+)\+(-?\d+)\s')


def run(argv):
    """One tool's stdout, or None when it is missing or failed: a tool this host lacks is not an error to raise."""
    try:
        p = subprocess.run(argv, capture_output=True, text=True, timeout=TIMEOUT_S)
    except Exception:
        return None
    return p.stdout if p.returncode == 0 else None


def unescape(title):
    return title.replace('\\"', '"').replace("\\\\", "\\")


def stack():
    listing = run(["xwininfo", "-root", "-children"])
    if listing is None:
        raise RuntimeError("xwininfo is not here: this host cannot read the window stacking order")
    # A window that is not on the screen covers nothing: the leader windows GTK keeps for every application are
    # unmapped children of the root too, and they would read as a window in front of anything at their place.
    shown_ids = run(["xdotool", "search", "--onlyvisible", "--name", ".*"])
    if shown_ids is None:
        raise RuntimeError("xdotool is not here: this host cannot tell which windows are shown")
    shown = set()
    for word in shown_ids.split():
        try:
            shown.add(hex(int(word)))
        except ValueError:
            continue
    out = []
    for line in listing.splitlines():
        m = CHILD.match(line)
        if not m:
            continue
        wid, title, instance, klass, width, height, x, y = m.groups()
        if wid not in shown:
            continue
        out.append({"title": unescape(title), "class": unescape(klass or instance or ""), "place": {"x": int(x), "y": int(y), "width": int(width), "height": int(height)}})
    return {"windows": out}


def answer(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def main():
    try:
        cmd = json.loads(sys.argv[1]) if len(sys.argv) > 1 else {}
        if cmd.get("op") != "stack":
            raise RuntimeError(f"unknown op {cmd.get('op')!r}: stack")
        answer({"ok": True, "order": "front-first", **stack()})
    except Exception as e:
        # A refusal is an answer: the host reads `ok: false` and says nothing about stacking.
        answer({"ok": False, "reason": str(e)})
    return 0


if __name__ == "__main__":
    sys.exit(main())
