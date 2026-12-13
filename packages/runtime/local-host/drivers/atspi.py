"""The accessibility tree of this computer's applications, over AT-SPI (Linux): what an agent reads instead of guessing
from pixels (docs/computer-use.md § grounding).

The local host (computer.mjs) runs this helper once per call, with no shell, in the session's environment (the bus that
D-Bus names). It reads one JSON object as argv[1] and writes one JSON object on stdout:

  {"op": "tree", "max": 400, "maxDepth": 24}
      → {"ok": true, "app": "target", "elements": [{"path": "0/1/2", "role": "push button", "name": "Save",
         "value": null, "actions": ["press"], "bounds": {"x": 200, "y": 150, "width": 160, "height": 56},
         "focused": true}], "truncated": false}
      `focused` is on the one element that holds the keyboard focus, and absent on the others.
  {"op": "press", "path": "0/1/2", "role": "push button", "name": "Save"}
      → {"ok": true, "pressed": true}      or {"ok": false, "reason": "…"}
  {"op": "set_text", "path": "0/1/1", "role": "text", "name": "", "text": "hi"}
      → {"ok": true}                       or {"ok": false, "reason": "…"}

`path` is the child indices from the desktop root, so the host can name an element it read and check it is still the
same one (role and name) before it acts. `bounds` are screen pixels (the input tool's units), which the host maps to
frame pixels; a widget that reports no size has no bounds. `actions` is what the element takes here, the legal verbs
only: `press` (its own accessible action) and `set_text` (an editable text field). `focused` is present (and true) on
the one element that holds the keyboard focus, when AT-SPI says one does: the input a typed key reaches now.
`disabled` is on a control that declares an action the platform says is not enabled now (no ENABLED and no SENSITIVE):
the action is taken and the application does not act. `hidden` is on a control that is not on the screen (no SHOWING):
a minimised window, a closed menu's items, a widget hidden in a still page. `checked` is present on a role the platform
names as a toggle (check box, radio button, toggle button, check menu item, switch) and says whether it is on.

Nothing here draws, clicks a pointer or types a key: an element's action is the accessibility API's own, and the host
records, arms and paces it like any other input. Every call answers one JSON object and exits 0: a refusal is
`{"ok": false, "reason": "…"}` — never a traceback, never a guess at what was meant.
"""
import json
import sys

MAX_NODES = 4000
NAME_CHARS = 200
VALUE_CHARS = 200
# A widget with no size reports this as its extents (INT_MIN), not a place on the screen.
NO_EXTENT = -2147483648


def answer(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def load():
    try:
        import gi
        gi.require_version("Atspi", "2.0")
        from gi.repository import Atspi
        return Atspi
    except Exception as e:  # gi, Atspi or its typelib missing
        raise RuntimeError(f"AT-SPI is not readable here: {e}")


def desktop():
    Atspi = load()
    return Atspi, Atspi.get_desktop(0)


def text_of(node, Atspi):
    """An editable widget's text, or None when it holds none."""
    try:
        t = Atspi.Accessible.get_text_iface(node)
        return Atspi.Text.get_text(t, 0, -1) if t is not None else None
    except Exception:
        return None


def actions_of(node, Atspi):
    """The legal verbs this element takes: press (its own action), set_text (an editable text field)."""
    out = []
    try:
        act = Atspi.Accessible.get_action_iface(node)
        if act is not None:
            names = [Atspi.Action.get_action_name(act, i) for i in range(Atspi.Action.get_n_actions(act))]
            if any(n in ("click", "press", "activate") for n in names):
                out.append("press")
    except Exception:
        pass
    try:
        if Atspi.Accessible.get_editable_text_iface(node) is not None:
            out.append("set_text")
    except Exception:
        pass
    return out


# The roles the platform names as toggles: CHECKED then says whether one is on. A push button's CHECKED says nothing
# (the state is absent), so the role, not the state alone, decides which elements carry the fact.
TOGGLE_ROLES = ("check box", "radio button", "toggle button", "check menu item", "radio menu item", "switch")


def states_of(node, Atspi, role, acting):
    """The facts AT-SPI's state set holds that an agent acts on, beyond the role: whether a control will act, whether
    it is on the screen, and whether a toggle is on.

    A state the platform does not report is not guessed, and a fact is reported only where it changes what an action
    reaches: `disabled` and `hidden` only on an element that declares an action, because an agent's next move is what
    they warn about, and an element taking nothing cannot waste one.
    """
    try:
        state = node.get_state_set()
    except Exception:
        return {}

    def has(name):
        try:
            return bool(state.contains(getattr(Atspi.StateType, name)))
        except Exception:
            return False

    out = {}
    if acting:
        # GTK clears both for an insensitive widget; another toolkit may clear one. Neither says it will act.
        if not has("ENABLED") and not has("SENSITIVE"):
            out["disabled"] = True
        if not has("SHOWING"):
            out["hidden"] = True
    if role in TOGGLE_ROLES:
        out["checked"] = has("CHECKED")
    return out


def focused_of(node, Atspi):
    """Whether this element holds the keyboard focus, by AT-SPI's own FOCUSED state.

    AT-SPI names it FOCUSED on one object at a time (a window is ACTIVE, not focused). Read from the accessibility
    API, never from the click that came before: a field a person focused by another means (Tab, a click at its place,
    an application's default) is the one a typed key reaches, and this says so.
    """
    try:
        return bool(node.get_state_set().contains(Atspi.StateType.FOCUSED))
    except Exception:
        return False


def bounds_of(node, Atspi):
    try:
        comp = Atspi.Accessible.get_component_iface(node)
        if comp is None:
            return None
        r = Atspi.Component.get_extents(comp, Atspi.CoordType.SCREEN)
    except Exception:
        return None
    if r is None or r.width <= 0 or r.height <= 0 or r.x <= NO_EXTENT or r.y <= NO_EXTENT:
        return None
    return {"x": int(r.x), "y": int(r.y), "width": int(r.width), "height": int(r.height)}


def clip(s):
    if s is None:
        return None
    s = " ".join(str(s).split())
    return s[:NAME_CHARS]


def walk(Atspi, node, path, app, depth, max_depth, out, budget):
    """One element per node, depth first, until the budget runs out. → True when it ran out."""
    if len(out) >= budget or depth > max_depth:
        return True
    role = node.get_role_name()
    name = clip(node.get_name()) or ""
    value = clip(text_of(node, Atspi))
    value = None if not value or value == name else value[:VALUE_CHARS]
    acts = actions_of(node, Atspi)
    focused = focused_of(node, Atspi)
    states = states_of(node, Atspi, role, bool(acts))
    # A container that names nothing, holds nothing, takes nothing and holds no focus is not something an agent acts
    # on: its children carry it, so it is left out. A focused widget that names nothing stays: it is where a key goes.
    if name or value or acts or focused:
        out.append({"path": path, "app": app, "role": role, "name": name, "value": value, "actions": acts,
                    **({"focused": True} if focused else {}), **states, "bounds": bounds_of(node, Atspi)})
    try:
        count = node.get_child_count()
    except Exception:
        return False
    for i in range(count):
        try:
            child = node.get_child_at_index(i)
        except Exception:
            continue
        if child is None:
            continue
        if walk(Atspi, child, f"{path}/{i}", app, depth + 1, max_depth, out, budget):
            return True
    return False


def tree(cmd):
    """Every application's tree on this bus, flat: one element per node that names, holds or takes something."""
    Atspi, root = desktop()
    out, truncated = [], False
    for a in range(root.get_child_count()):
        app = root.get_child_at_index(a)
        if app is None:
            continue
        if walk(Atspi, app, str(a), clip(app.get_name()) or "", 0, int(cmd.get("maxDepth", 24)), out, int(cmd.get("max", 400))):
            truncated = True
            break
    answer({"ok": True, "elements": out, "truncated": truncated,
            **({} if out else {"reason": "no application exposes an accessibility tree on this bus: GTK's bridge is off "
                                         "(start the application with GTK_MODULES=gail:atk-bridge) or nothing is "
                                         "running here"})})


def same(want, got):
    """A name the host read is the name here, over the length the host keeps (a longer one is cut for the agent)."""
    return (want or "")[:NAME_CHARS].rstrip("…") == (got or "")


def resolve(Atspi, cmd):
    """The element the host read, at its path, if the place still holds it."""
    root = Atspi.get_desktop(0)
    node = root
    for step in str(cmd.get("path", "")).split("/"):
        if not step.isdigit():
            raise RuntimeError(f"path {cmd.get('path')!r} is not a place in the accessibility tree")
        node = node.get_child_at_index(int(step))
        if node is None:
            raise RuntimeError("the element is not there now (the tree changed); read elements again")
    role, name = node.get_role_name(), clip(node.get_name()) or ""
    want_role, want_name = cmd.get("role"), cmd.get("name") or ""
    if (want_role and role != want_role) or (want_name and not same(want_name, name)):
        raise RuntimeError(f"the element is not there now: that place holds a {role} {name!r}; read elements again")
    return node


def press(cmd):
    Atspi, _ = desktop()
    node = resolve(Atspi, cmd)
    act = Atspi.Accessible.get_action_iface(node)
    if act is None:
        raise RuntimeError(f"{cmd.get('role')} {cmd.get('name')!r} takes no press")
    names = [Atspi.Action.get_action_name(act, i) for i in range(Atspi.Action.get_n_actions(act))]
    for i, n in enumerate(names):
        if n in ("click", "press", "activate"):
            if not Atspi.Action.do_action(act, i):
                raise RuntimeError(f"{cmd.get('name')!r} did not take the press")
            answer({"ok": True, "pressed": n})
            return
    raise RuntimeError(f"{cmd.get('name')!r} takes {', '.join(names) or 'no action'}, not a press")


def set_text(cmd):
    Atspi, _ = desktop()
    node = resolve(Atspi, cmd)
    ed = Atspi.Accessible.get_editable_text_iface(node)
    if ed is None:
        raise RuntimeError(f"{cmd.get('role')} {cmd.get('name')!r} holds no editable text")
    if not Atspi.EditableText.set_text_contents(ed, str(cmd.get("text", ""))):
        raise RuntimeError(f"{cmd.get('name')!r} did not take the text")
    answer({"ok": True})


def main():
    try:
        cmd = json.loads(sys.argv[1]) if len(sys.argv) > 1 else {}
        op = cmd.get("op")
        if op == "tree":
            return tree(cmd)
        if op == "press":
            return press(cmd)
        if op == "set_text":
            return set_text(cmd)
        raise RuntimeError(f"unknown op {op!r}: tree, press or set_text")
    except Exception as e:
        # A refusal is an answer: the host reads `ok: false` and its reason, and reports that nothing was sent.
        answer({"ok": False, "reason": str(e)})
        return 0


if __name__ == "__main__":
    sys.exit(main())
