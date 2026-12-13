"""Install-time bootstrap for the gated SAM 3D Objects backend.

╔══════════════════════════════════════════════════════════════════════════════════════════╗
║ LICENSE WARNING — RESTRICTED, QUARANTINED                                                  ║
║                                                                                            ║
║ SAM 3D Objects ships under Meta's custom SAM license with use restrictions — NOT the clean ║
║ MIT/Apache/BSD zone. It is also no longer the product's 3D path at all: 7-DoF object boxes ║
║ come from the depth-backed cuboid fitter (cuboid.py, commercial-clean numpy geometry).     ║
║ This adapter remains DORMANT research code for mesh-reconstruction visuals only.           ║
║                                                                                            ║
║ The bootstrap therefore refuses to run unless COMMANDAGI_ALLOW_NONCOMMERCIAL=1 is set in   ║
║ addition to HF_TOKEN — the operator's explicit attestation that the deployment is          ║
║ research-only (or that the license terms have been reviewed for the use). The production   ║
║ poller must never set that flag.                                                           ║
╚══════════════════════════════════════════════════════════════════════════════════════════╝

The research release is distributed as a GitHub package plus Hugging Face-gated weights, so it
cannot be baked into the public image. When permitted (see above; service containers only — the
provisioner never passes credentials to user VMs), this module installs the package and pulls the
checkpoint at startup, in the background, so the stream comes up immediately on the depth-lift
fallback and upgrades in place once the download lands.

Envs: COMMANDAGI_ALLOW_NONCOMMERCIAL=1 (required attestation), HF_TOKEN (enables the bootstrap),
SAM3D_OBJECTS_REPO (pip source, default the facebookresearch GitHub), SAM3D_HF_REPO (weights repo
id), SAM3D_CHECKPOINT (set automatically to the snapshot dir unless already provided).
"""

from __future__ import annotations

import os
import subprocess
import sys
import threading

_lock = threading.Lock()
_state: dict = {"started": False, "done": False, "reason": ""}

_PIP_SOURCE = os.environ.get("SAM3D_OBJECTS_REPO", "git+https://github.com/facebookresearch/sam-3d-objects")
_HF_REPO = os.environ.get("SAM3D_HF_REPO", "facebook/sam-3d-objects")


def _noncommercial_allowed() -> bool:
    """The operator's explicit research-only attestation (see the license warning above)."""
    return os.environ.get("COMMANDAGI_ALLOW_NONCOMMERCIAL") == "1"


def status() -> str:
    """One honest line for the service status surface."""
    if not os.environ.get("HF_TOKEN"):
        return "off (no HF_TOKEN)"
    if not _noncommercial_allowed():
        return "off (restricted license — research deployments must set COMMANDAGI_ALLOW_NONCOMMERCIAL=1)"
    if _state["done"]:
        return "ready" if not _state["reason"] else f"failed ({_state['reason']})"
    if _state["started"]:
        return "installing…"
    return "pending"


def kickoff() -> None:
    """Start the bootstrap in the background. Safe to call more than once."""
    if not os.environ.get("HF_TOKEN") or not _noncommercial_allowed():
        return
    with _lock:
        if _state["started"]:
            return
        _state["started"] = True
    threading.Thread(target=_bootstrap, name="sam3d-gated-bootstrap", daemon=True).start()


def _bootstrap() -> None:
    try:
        try:
            import sam_3d_objects  # type: ignore  # noqa: F401 — already baked in
        except ImportError:
            print(f"[gated] installing sam-3d-objects from {_PIP_SOURCE}", flush=True)
            r = subprocess.run(
                [sys.executable, "-m", "pip", "install", "--no-cache-dir", _PIP_SOURCE],
                capture_output=True,
                text=True,
                timeout=1800,
            )
            if r.returncode != 0:
                _state.update(done=True, reason=f"pip install failed: {(r.stderr or r.stdout)[-200:]}")
                return
        if not os.environ.get("SAM3D_CHECKPOINT"):
            from huggingface_hub import snapshot_download

            print(f"[gated] downloading {_HF_REPO} weights", flush=True)
            path = snapshot_download(repo_id=_HF_REPO, token=os.environ["HF_TOKEN"])
            os.environ["SAM3D_CHECKPOINT"] = path
        _state.update(done=True, reason="")
        print("[gated] sam-3d-objects ready", flush=True)
    except Exception as e:  # noqa: BLE001 — bootstrap failure must never kill the service
        _state.update(done=True, reason=f"{type(e).__name__}: {str(e)[:200]}")
        print(f"[gated] bootstrap failed: {_state['reason']}", flush=True)
