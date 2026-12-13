"""Policy backends — π0.5 (openpi server), SmolVLA (in-process), GR00T (adapter).

One interface: `infer(jpeg, instruction, proprio?) -> np.ndarray [chunk, action_dim]` of actions in
the backend's native space. Backends load lazily and report a reason when unavailable; the service
runs with `backend: "off"` when none is present. Action-chunking (8–50 actions per inference) is
the 2026 serving norm — the scheduler in main.py replays a chunk at `hz` and re-infers before it
drains.
"""

from __future__ import annotations

import io
import os
import threading

_lock = threading.Lock()
_state: dict = {"tried": False, "backend": None, "name": "off", "reason": "not loaded", "source": ""}


def _resolve_source(source: str | None) -> str | None:
    """Resolve a registered checkpoint source (docs/ACTION.md A2) into something a backend loads.

    - "hf:<repo>" → a local snapshot dir via huggingface_hub (HF_TOKEN used when present — needed
      for gated/private repos), else the bare repo id so the backend's own `from_pretrained` can
      still pull public weights. Failures raise so the ladder records an honest reason.
    - "r2:<key>" → not supported on this host yet (no presigned-URL plumbing) — honest failure.
    - anything else (a local path, a bare repo id) passes through untouched.
    """
    if not source:
        return None
    if source.startswith("hf:"):
        repo = source[3:]
        token = os.environ.get("HF_TOKEN", "")
        try:
            from huggingface_hub import snapshot_download  # type: ignore
        except ImportError:
            return repo  # backend's from_pretrained pulls public repos itself
        try:
            return snapshot_download(repo, token=token or None)
        except Exception as e:  # noqa: BLE001
            hint = "" if token else " (no HF_TOKEN set — gated/private repos need one)"
            raise RuntimeError(f"hf download of {repo} failed{hint}: {e}") from e
    if source.startswith("r2:"):
        raise RuntimeError("r2 checkpoint sources are not supported on this host yet")
    return source


class _OpenPi:
    """π0.5-class policies served by an openpi policy server (OPENPI_SERVER_URL).
    A checkpoint `source` that looks like a server URL (ws://… / http://…) overrides the env —
    openpi checkpoints live server-side, so "which checkpoint" means "which server"."""

    name = "openpi"

    def __init__(self, source: str | None = None) -> None:
        from openpi_client import websocket_client_policy  # type: ignore

        url = source if source and source.startswith(("ws://", "http://", "wss://", "https://")) else os.environ["OPENPI_SERVER_URL"]
        host, _, port = url.replace("wss://", "").replace("ws://", "").replace("https://", "").replace("http://", "").partition(":")
        self.client = websocket_client_policy.WebsocketClientPolicy(host=host, port=int(port or 8000))

    def infer(self, jpeg: bytes, instruction: str, proprio=None):
        import numpy as np
        from PIL import Image

        with Image.open(io.BytesIO(jpeg)) as im:
            img = np.asarray(im.convert("RGB"))
        request = {"observation/image": img, "prompt": instruction}
        if proprio is not None:
            request["observation/state"] = np.asarray(proprio, dtype=float)
        out = self.client.infer(request)
        return np.asarray(out["actions"], dtype=float)


class _SmolVLA:
    """In-process SmolVLA via lerobot (SMOLVLA_CHECKPOINT, default lerobot/smolvla_base)."""

    name = "smolvla"

    def __init__(self, source: str | None = None) -> None:
        import torch
        from lerobot.common.policies.smolvla.modeling_smolvla import SmolVLAPolicy  # type: ignore

        ckpt = source or os.environ.get("SMOLVLA_CHECKPOINT", "lerobot/smolvla_base")
        self.torch = torch
        self.policy = SmolVLAPolicy.from_pretrained(ckpt)
        self.policy.eval()
        if torch.cuda.is_available():
            self.policy = self.policy.to("cuda")

    def infer(self, jpeg: bytes, instruction: str, proprio=None):
        import numpy as np
        from PIL import Image

        torch = self.torch
        with Image.open(io.BytesIO(jpeg)) as im:
            img = np.asarray(im.convert("RGB"), dtype=np.float32) / 255.0
        device = next(self.policy.parameters()).device
        batch = {
            "observation.image": torch.from_numpy(img).permute(2, 0, 1).unsqueeze(0).to(device),
            "task": [instruction],
        }
        if proprio is not None:
            batch["observation.state"] = torch.as_tensor(proprio, dtype=torch.float32, device=device).unsqueeze(0)
        with torch.no_grad():
            action = self.policy.select_action(batch)
        return np.atleast_2d(action.squeeze(0).cpu().numpy())


class _Test:
    """Deterministic plumbing-proof backend (model "test") — no ML, no weights.

    Emits slow sinusoidal action chunks so the full path — camera subscription → chunk scheduler →
    actuator mapping → editor-authorized control socket → runtime → physics — can be verified end
    to end (the platform's sim E2E drives a rover with it). Never selected by the fallback ladder;
    it must be requested explicitly.
    """

    name = "test"

    def __init__(self, source: str | None = None) -> None:
        self._step = 0

    def infer(self, jpeg: bytes, instruction: str, proprio=None):
        import math

        import numpy as np

        chunk = []
        for i in range(8):
            t = (self._step + i) * 0.15
            # A gentle forward-biased weave: most action dims push positive, alternates wiggle.
            chunk.append([0.6 * math.sin(t) + 0.3 if d % 2 == 0 else 0.6 * math.cos(t) + 0.3 for d in range(16)])
        self._step += len(chunk)
        return np.asarray(chunk, dtype=float)


class _Groot:
    """NVIDIA Isaac GR00T adapter — activates when the gr00t package + checkpoint are installed."""

    name = "groot"

    def __init__(self, source: str | None = None) -> None:
        import gr00t  # type: ignore

        ckpt = source or os.environ.get("GROOT_CHECKPOINT", "")
        if not ckpt:
            raise RuntimeError("GROOT_CHECKPOINT not set")
        self.engine = gr00t.load(ckpt)  # type: ignore[attr-defined]

    def infer(self, jpeg: bytes, instruction: str, proprio=None):
        import numpy as np
        from PIL import Image

        with Image.open(io.BytesIO(jpeg)) as im:
            img = np.asarray(im.convert("RGB"))
        if proprio is None:
            return np.atleast_2d(np.asarray(self.engine.act(img, instruction), dtype=float))
        try:
            result = self.engine.act(img, instruction, proprio=np.asarray(proprio, dtype=float))
        except TypeError:
            # Older GR00T adapters do not accept proprioception; keep image control available rather than
            # pretending the state was consumed.
            result = self.engine.act(img, instruction)
        return np.atleast_2d(np.asarray(result, dtype=float))


_LADDER: dict[str, type] = {"openpi": _OpenPi, "pi05": _OpenPi, "smolvla": _SmolVLA, "groot": _Groot, "test": _Test}


def load(preferred: str, source: str | None = None) -> None:
    """Load the requested backend, falling through the ladder ("test" never auto-selected).
    `source` is a registered checkpoint's weight source ("hf:<repo>" | path | server URL) and only
    applies to the *preferred* backend — fallbacks load their default weights."""
    if _state["tried"]:
        return
    with _lock:
        if _state["tried"]:
            return
        _state["tried"] = True
        order = [preferred] + [k for k in ("openpi", "smolvla", "groot") if k != preferred]
        reasons = []
        for key in order:
            cls = _LADDER.get(key)
            if cls is None:
                reasons.append(f"{key}: unknown")
                continue
            try:
                src = _resolve_source(source) if (source and key == preferred) else None
                _state.update(backend=cls(src), name=cls.name, reason="", source=src or "")
                return
            except Exception as e:  # noqa: BLE001
                reasons.append(f"{key}: {type(e).__name__}: {e}")
        _state["reason"] = "; ".join(reasons)


def reload(backend: str, source: str | None = None) -> None:
    """Live checkpoint switch (the declared `policy / set_policy` action carried a new checkpoint):
    drop the current backend and run the ladder again with the new preference + source."""
    with _lock:
        _state.update(tried=False, backend=None, name="off", reason="reloading", source="")
    load(backend, source)


def available() -> bool:
    return _state["backend"] is not None


def name() -> str:
    return _state["name"] if available() else "off"


def unavailable_reason() -> str:
    return _state["reason"] or "unknown"


def loaded_source() -> str:
    """The resolved weight source the active backend loaded ("" = its default)."""
    return str(_state.get("source") or "")


def infer(jpeg: bytes, instruction: str, proprio=None):
    """One inference → action chunk [n, action_dim], or None when no backend."""
    b = _state["backend"]
    if b is None:
        return None
    return b.infer(jpeg, instruction, proprio)
