"""Linux desktop accessibility capture via AT-SPI2 → flat structure elements.

Mirrors the browser CDP `dom_evidence` shape so the agent reads desktop (non-browser) structure the
same way it reads a tab: a flat list of {bbox:{x,y,width,height}, aria_role, text}. Bboxes are
screen-absolute pixels (ATSPI DESKTOP_COORDS), matching the Xvfb desktop the screenshot uses.

Uses pyatspi (apt: python3-pyatspi) + the at-spi2 registry. Best-effort: any import/runtime failure
returns [] so the agent simply falls back to pixels. Requires the a11y bus to be running and apps to
export accessibility (set GTK_MODULES / QT_ACCESSIBILITY in the runtime env — see the Dockerfile)."""
from __future__ import annotations

CAP = 400  # max elements — bounds the walk + payload on dense desktops.


def capture_structure_desktop(channel_id: str | None = None) -> list[dict]:
    """Walk the AT-SPI desktop tree → flat element list in screen-absolute coordinates.

    `channel_id` is accepted for parity (per-window scoping is applied by the caller, which translates
    screen coords into window-local space); here we always return the whole visible desktop."""
    els: list[dict] = []
    try:
        import pyatspi  # type: ignore
    except Exception:
        return []

    coord = getattr(pyatspi, "DESKTOP_COORDS", 0)

    def walk(node, depth: int) -> None:
        if node is None or len(els) >= CAP or depth > 14:
            return
        try:
            comp = node.queryComponent()
        except Exception:
            comp = None
        if comp is not None:
            try:
                ext = comp.getExtents(coord)
            except Exception:
                ext = None
            if ext is not None and ext.width > 0 and ext.height > 0:
                try:
                    role = node.getRoleName()
                except Exception:
                    role = None
                try:
                    name = node.name or ""
                except Exception:
                    name = ""
                el: dict = {"bbox": {"x": int(ext.x), "y": int(ext.y), "width": int(ext.width), "height": int(ext.height)}}
                if role:
                    el["aria_role"] = role
                if name:
                    el["text"] = name[:80]
                els.append(el)
        try:
            n = node.childCount
        except Exception:
            n = 0
        for i in range(n):
            if len(els) >= CAP:
                break
            try:
                child = node.getChildAtIndex(i)
            except Exception:
                child = None
            walk(child, depth + 1)

    try:
        desktop = pyatspi.Registry.getDesktop(0)
        for i in range(desktop.childCount):
            if len(els) >= CAP:
                break
            try:
                app = desktop.getChildAtIndex(i)
            except Exception:
                app = None
            if app is None:
                continue
            for j in range(app.childCount):
                if len(els) >= CAP:
                    break
                try:
                    win = app.getChildAtIndex(j)
                except Exception:
                    win = None
                walk(win, 0)
    except Exception:
        return els
    return els
