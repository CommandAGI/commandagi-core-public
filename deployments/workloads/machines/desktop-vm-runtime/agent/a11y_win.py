"""Windows desktop accessibility capture via UI Automation → flat structure elements.

Mirrors the browser CDP `dom_evidence` shape so the agent reads desktop (non-browser) structure the
same way it reads a tab: a flat list of {bbox:{x,y,width,height}, aria_role, text}. Bboxes are
screen-absolute pixels (UIA BoundingRectangle), matching the screenshot the agent sees.

Uses the `uiautomation` package (pip: uiautomation). Best-effort: any import/runtime failure returns
[] so the agent simply falls back to pixels."""
from __future__ import annotations

CAP = 400  # max elements — bounds the walk + payload on dense windows.


def capture_structure_desktop(channel_id: str | None = None) -> list[dict]:
    """Walk the foreground window's UIA control tree → flat element list in screen coordinates."""
    els: list[dict] = []
    try:
        import uiautomation as auto  # type: ignore
    except Exception:
        return []

    def walk(ctrl, depth: int) -> None:
        if ctrl is None or len(els) >= CAP or depth > 14:
            return
        try:
            r = ctrl.BoundingRectangle
        except Exception:
            r = None
        if r is not None:
            try:
                w = int(r.right - r.left)
                h = int(r.bottom - r.top)
            except Exception:
                w = h = 0
            if w > 0 and h > 0:
                try:
                    name = (ctrl.Name or "")[:80]
                except Exception:
                    name = ""
                try:
                    role = ctrl.ControlTypeName
                except Exception:
                    role = None
                el: dict = {"bbox": {"x": int(r.left), "y": int(r.top), "width": w, "height": h}}
                if role:
                    el["aria_role"] = str(role)
                if name:
                    el["text"] = name
                els.append(el)
        try:
            children = ctrl.GetChildren()
        except Exception:
            children = []
        for child in children:
            if len(els) >= CAP:
                break
            walk(child, depth + 1)

    try:
        root = auto.GetForegroundControl()
        if root is None:
            root = auto.GetRootControl()
        walk(root, 0)
    except Exception:
        return els
    return els
