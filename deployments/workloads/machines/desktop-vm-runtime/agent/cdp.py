"""Chrome DevTools Protocol client for the cloud VM runtime — the Python twin of
packages/runtime/host-core/src/cdp.ts.

Lets `stream_tab` attach to a real browser tab over Chrome's remote-debugging port: a live JPEG
screenshot (the human's tile) plus a whole-page `dom-v1` text extract (title/url/full text +
interactables — the agent's view of the WHOLE page, not just the scrolled viewport), and per-tab
input routing (click/type/key/scroll) over CDP so driving a tab's tile never lands on the desktop.

Chrome is launched with --remote-debugging-port (see entrypoint.sh); tabs are discovered via
http://127.0.0.1:<port>/json/list and each is driven through its webSocketDebuggerUrl.
"""
from __future__ import annotations

import asyncio
import json
import os

import requests
import websockets

CDP_PORT = int(os.environ.get("COMMANDAGI_CDP_PORT", "9222"))
_UA = {"User-Agent": "commandagi-runtime/1.0"}

# Canonical input space the agent + viewers use (matches the screen stream's 1280x800 coordinate
# space). Tab clicks arrive in these units and are rescaled to the tab's CSS viewport.
CANON_W, CANON_H = 1280, 800


def list_tabs(port: int = CDP_PORT) -> list[dict]:
    """Open page targets via the DevTools HTTP endpoint. [] if the debug port isn't up yet."""
    try:
        r = requests.get(f"http://127.0.0.1:{port}/json/list", headers=_UA, timeout=2)
        if r.status_code != 200:
            return []
        return [
            {
                "id": t["id"],
                "title": t.get("title", ""),
                "url": t.get("url", ""),
                "webSocketDebuggerUrl": t["webSocketDebuggerUrl"],
            }
            for t in r.json()
            if t.get("type") == "page" and t.get("webSocketDebuggerUrl")
        ]
    except Exception:
        return []


# xdotool-style key combo → (CDP key name, printable text or None, windows virtual key code).
_KEY = {
    "return": ("Enter", "\r", 13),
    "enter": ("Enter", "\r", 13),
    "tab": ("Tab", "\t", 9),
    "backspace": ("Backspace", None, 8),
    "delete": ("Delete", None, 46),
    "escape": ("Escape", None, 27),
    "esc": ("Escape", None, 27),
    "space": (" ", " ", 32),
    "up": ("ArrowUp", None, 38),
    "down": ("ArrowDown", None, 40),
    "left": ("ArrowLeft", None, 37),
    "right": ("ArrowRight", None, 39),
    "home": ("Home", None, 36),
    "end": ("End", None, 35),
    "pageup": ("PageUp", None, 33),
    "pagedown": ("PageDown", None, 34),
}
_MOD = {"ctrl": 2, "control": 2, "alt": 1, "shift": 8, "meta": 4, "cmd": 4, "super": 4}


class ChromeTab:
    """A live CDP session bound to one tab (target): JSON-RPC request/response over one WebSocket."""

    def __init__(self, target: dict):
        self.target = target
        self.title = target.get("title", "")
        self.url = target.get("url", "")
        self.closed = False
        self._ws = None
        self._next = 1
        self._pending: dict[int, asyncio.Future] = {}
        self._reader: asyncio.Task | None = None
        self._vp: tuple[int, int] | None = None

    async def connect(self) -> None:
        # Screenshots ride the WS as base64 inside JSON-RPC responses — allow large frames.
        self._ws = await websockets.connect(self.target["webSocketDebuggerUrl"], max_size=64 * 1024 * 1024)
        self._reader = asyncio.create_task(self._read_loop())
        try:
            await self.send("Page.enable")
        except Exception:
            pass

    async def _read_loop(self) -> None:
        try:
            async for raw in self._ws:  # type: ignore[union-attr]
                try:
                    m = json.loads(raw)
                except Exception:
                    continue
                fut = self._pending.pop(m.get("id"), None)
                if fut and not fut.done():
                    if "error" in m:
                        fut.set_exception(RuntimeError(m["error"].get("message", "cdp error")))
                    else:
                        fut.set_result(m.get("result", {}))
        except Exception:
            pass
        finally:
            self.closed = True
            for fut in self._pending.values():
                if not fut.done():
                    fut.set_exception(RuntimeError("cdp closed"))
            self._pending.clear()

    async def send(self, method: str, params: dict | None = None, timeout: float = 10.0):
        if self.closed or self._ws is None:
            raise RuntimeError("cdp not connected")
        mid = self._next
        self._next += 1
        fut: asyncio.Future = asyncio.get_event_loop().create_future()
        self._pending[mid] = fut
        await self._ws.send(json.dumps({"id": mid, "method": method, "params": params or {}}))
        return await asyncio.wait_for(fut, timeout)

    async def screenshot(self) -> str | None:
        """JPEG screenshot (base64), or None when capture fails this tick."""
        try:
            r = await self.send("Page.captureScreenshot", {"format": "jpeg", "quality": 70})
            return r.get("data") or None
        except Exception:
            return None

    async def dom_text(self, cap: int = 12000) -> str | None:
        """dom-v1 JSON string: {title, url, text, interactables[]} — the whole page as text."""
        expr = (
            "(()=>{"
            "const els=[...document.querySelectorAll('a,button,input,select,textarea')].slice(0,120)"
            ".map(el=>({t:el.tagName.toLowerCase(),text:(el.innerText||el.value||el.placeholder||'').trim().slice(0,80),href:el.href||undefined}))"
            ".filter(e=>e.text);"
            "return JSON.stringify({title:document.title,url:location.href,text:document.body?document.body.innerText:'',interactables:els});"
            "})()"
        )
        try:
            r = await self.send("Runtime.evaluate", {"expression": expr, "returnByValue": True})
            raw = (r.get("result") or {}).get("value")
            if not raw:
                return None
            return raw if len(raw) <= cap else raw[:cap] + "…(truncated)"
        except Exception:
            return None

    async def dom_evidence(self, cap: int = 200) -> list[dict]:
        """Structured per-element DOM/accessibility evidence in VIEWPORT space (aligns with the captured
        frame): [{bbox:{x,y,width,height}, tag, class_name, aria_role, text}]. This is what lifts grounding
        from the OCR pixel-floor to the evidence ceiling — the page's own structure names the elements."""
        expr = (
            "(()=>{"
            "const els=[...document.querySelectorAll('a,button,input,select,textarea,[role]')].slice(0," + str(cap) + ");"
            "const out=[];"
            "for(const el of els){const r=el.getBoundingClientRect();"
            "if(r.width<=0||r.height<=0||r.bottom<0||r.right<0||r.top>innerHeight||r.left>innerWidth)continue;"
            "out.push({bbox:{x:Math.round(r.left),y:Math.round(r.top),width:Math.round(r.width),height:Math.round(r.height)},"
            "tag:el.tagName.toLowerCase(),"
            "class_name:((typeof el.className==='string'?el.className:'')||'').slice(0,80)||undefined,"
            "aria_role:el.getAttribute('role')||undefined,"
            "text:((el.getAttribute('aria-label')||el.innerText||el.value||el.placeholder||'')+'').trim().slice(0,80)||undefined,"
            # input VALUE as a distinct field (AV1): aria-label wins the text slot on inputs and never changes
            # on type — the model's typed-input effect attribution needs the live value to verify against.
            "value:(/^(input|textarea|select)$/.test(el.tagName.toLowerCase())?((el.value||'')+'').trim().slice(0,80)||undefined:undefined)});}"
            "return JSON.stringify({evidence:out});})()"
        )
        try:
            r = await self.send("Runtime.evaluate", {"expression": expr, "returnByValue": True})
            raw = (r.get("result") or {}).get("value")
            if not raw:
                return []
            import json as _json
            return (_json.loads(raw) or {}).get("evidence") or []
        except Exception:
            return []

    async def viewport(self) -> tuple[int, int]:
        if self._vp:
            return self._vp
        try:
            r = await self.send("Runtime.evaluate", {"expression": "JSON.stringify({w:innerWidth,h:innerHeight})", "returnByValue": True})
            v = json.loads((r.get("result") or {}).get("value") or "{}")
            self._vp = (int(v.get("w") or CANON_W), int(v.get("h") or CANON_H))
        except Exception:
            self._vp = (CANON_W, CANON_H)
        return self._vp

    async def _xy(self, payload: dict) -> tuple[float, float]:
        w, h = await self.viewport()
        return (float(payload.get("x", 0)) * w / CANON_W, float(payload.get("y", 0)) * h / CANON_H)

    async def control(self, action: str, payload: dict, raw: bool = False) -> None:
        """Route a control action to this tab over CDP. move/drag etc. have no clean tab analogue
        and are dropped rather than mis-aimed at the desktop.

        `raw=True` — the x/y are ALREADY in this tab's CSS-viewport pixels (the a11y pilot: the model
        saw the tab's own screenshot at viewport dims and returned coords in that same space, which is
        exactly the space `dom_evidence()` boxes live in — capture and action share one coordinate
        system by construction). `raw=False` (default) keeps the canonical-1280x800 tile space used by
        the human/agent when driving a tab's stream tile, rescaled to the viewport by `_xy`."""
        if action in ("click", "double_click"):
            x, y = (float(payload.get("x", 0)), float(payload.get("y", 0))) if raw else await self._xy(payload)
            base = {"x": x, "y": y, "button": "left", "clickCount": 2 if action == "double_click" else 1}
            await self.send("Input.dispatchMouseEvent", {"type": "mousePressed", **base})
            await self.send("Input.dispatchMouseEvent", {"type": "mouseReleased", **base})
        elif action == "type":
            await self.send("Input.insertText", {"text": str(payload.get("text", ""))})
        elif action == "key":
            await self._key(str(payload.get("key", "")))
        elif action == "scroll":
            x, y = (float(payload.get("x", 0)), float(payload.get("y", 0))) if raw else await self._xy(payload)
            await self.send("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": x, "y": y, "deltaX": 0, "deltaY": float(payload.get("dy", 0)) * 60})

    async def _key(self, combo: str) -> None:
        parts = [p for p in combo.lower().replace(" ", "").split("+") if p]
        mods = 0
        name = None
        for p in parts:
            if p in _MOD:
                mods |= _MOD[p]
            else:
                name = p
        if name is None:
            return
        spec = _KEY.get(name)
        if spec:
            key, text, code = spec
        elif len(name) == 1:
            key, text, code = name, name, ord(name.upper())
        else:
            key, text, code = name.capitalize(), None, 0
        down: dict = {"type": "keyDown" if text else "rawKeyDown", "key": key, "windowsVirtualKeyCode": code, "modifiers": mods}
        if text and not mods:  # a printable key with no modifier → carry text so it inserts
            down["text"] = text
        await self.send("Input.dispatchKeyEvent", down)
        await self.send("Input.dispatchKeyEvent", {"type": "keyUp", "key": key, "windowsVirtualKeyCode": code, "modifiers": mods})

    async def close(self) -> None:
        self.closed = True
        if self._reader:
            self._reader.cancel()
        if self._ws is not None:
            try:
                await self._ws.close()
            except Exception:
                pass
