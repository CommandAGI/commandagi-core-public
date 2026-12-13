"""Install-time bootstrap for the gated MAMMA 3D body backend.

╔══════════════════════════════════════════════════════════════════════════════════════════╗
║ LICENSE WARNING — NOT FOR COMMERCIAL USE                                                   ║
║                                                                                            ║
║ MAMMA (https://mamma.is.tue.mpg.de) is released under the MPI-IS RESEARCH license, and it  ║
║ builds on the SMPL body model, which is itself non-commercial — commercial SMPL use        ║
║ requires a paid license from Meshcapade. Enabling this backend on a revenue-bearing        ║
║ deployment without those licenses is a license violation.                                  ║
║                                                                                            ║
║ This bootstrap therefore refuses to run unless COMMANDAGI_ALLOW_NONCOMMERCIAL=1 is set in  ║
║ addition to the download envs — that flag is the operator's explicit attestation that the  ║
║ deployment is research-only (or separately licensed). The production poller must NEVER set ║
║ it. The commercial path is ViTPose 2D, which this service runs by default.                 ║
╚══════════════════════════════════════════════════════════════════════════════════════════╝

MAMMA sits behind an MPI-IS research-license registration, so there is no token-only download
path like Hugging Face — the operator registers once and provides direct URLs (optionally
credential-protected). When the envs are present (service containers only — the provisioner never
passes them to user VMs), this module installs the package and weights at startup in the
background; the stream comes up immediately on ViTPose 2D and upgrades in place.

Envs: COMMANDAGI_ALLOW_NONCOMMERCIAL=1 (required attestation, see above), MAMMA_WHEEL_URL
(pip-installable wheel/sdist URL — enables the bootstrap), MAMMA_WEIGHTS_URL (optional tar/zip of
weights, extracted to ~/.mamma unless MAMMA_HOME is set), MAMMA_USERNAME / MAMMA_PASSWORD
(optional HTTP basic auth for both URLs).
"""

from __future__ import annotations

import os
import subprocess
import sys
import tarfile
import threading
import zipfile
from pathlib import Path

_lock = threading.Lock()
_state: dict = {"started": False, "done": False, "reason": ""}


def _noncommercial_allowed() -> bool:
    """The operator's explicit research-only attestation (see the license warning above)."""
    return os.environ.get("COMMANDAGI_ALLOW_NONCOMMERCIAL") == "1"


def status() -> str:
    """One honest line for the service status surface."""
    if not os.environ.get("MAMMA_WHEEL_URL"):
        return "off (no MAMMA_WHEEL_URL — research license, register at mamma.is.tue.mpg.de)"
    if not _noncommercial_allowed():
        return "off (MAMMA is non-commercial — research deployments must set COMMANDAGI_ALLOW_NONCOMMERCIAL=1)"
    if _state["done"]:
        return "ready" if not _state["reason"] else f"failed ({_state['reason']})"
    if _state["started"]:
        return "installing…"
    return "pending"


def kickoff() -> None:
    """Start the bootstrap in the background. Safe to call more than once."""
    if not os.environ.get("MAMMA_WHEEL_URL") or not _noncommercial_allowed():
        return
    with _lock:
        if _state["started"]:
            return
        _state["started"] = True
    threading.Thread(target=_bootstrap, name="pose-gated-bootstrap", daemon=True).start()


def _fetch(url: str, dest: Path) -> None:
    import requests

    auth = None
    if os.environ.get("MAMMA_USERNAME"):
        auth = (os.environ["MAMMA_USERNAME"], os.environ.get("MAMMA_PASSWORD", ""))
    with requests.get(url, auth=auth, stream=True, timeout=600, headers={"User-Agent": "commandagi-runtime/1.0"}) as r:
        r.raise_for_status()
        with open(dest, "wb") as f:
            for chunk in r.iter_content(1 << 20):
                f.write(chunk)


def _bootstrap() -> None:
    try:
        try:
            import mamma  # type: ignore  # noqa: F401 — already baked in
        except ImportError:
            wheel_url = os.environ["MAMMA_WHEEL_URL"]
            print("[gated] installing mamma", flush=True)
            wheel = Path("/tmp/mamma-pkg" + Path(wheel_url.split("?")[0]).suffix)
            _fetch(wheel_url, wheel)
            r = subprocess.run(
                [sys.executable, "-m", "pip", "install", "--no-cache-dir", str(wheel)],
                capture_output=True,
                text=True,
                timeout=1800,
            )
            if r.returncode != 0:
                _state.update(done=True, reason=f"pip install failed: {(r.stderr or r.stdout)[-200:]}")
                return
        weights_url = os.environ.get("MAMMA_WEIGHTS_URL", "")
        if weights_url:
            home = Path(os.environ.get("MAMMA_HOME", str(Path.home() / ".mamma")))
            if not home.exists():
                home.mkdir(parents=True, exist_ok=True)
                archive = Path("/tmp/mamma-weights" + Path(weights_url.split("?")[0]).suffix)
                print("[gated] downloading mamma weights", flush=True)
                _fetch(weights_url, archive)
                if archive.suffix == ".zip":
                    with zipfile.ZipFile(archive) as z:
                        z.extractall(home)
                else:
                    with tarfile.open(archive) as t:
                        t.extractall(home)
                os.environ.setdefault("MAMMA_HOME", str(home))
        _state.update(done=True, reason="")
        print("[gated] mamma ready", flush=True)
    except Exception as e:  # noqa: BLE001 — bootstrap failure must never kill the service
        _state.update(done=True, reason=f"{type(e).__name__}: {str(e)[:200]}")
        print(f"[gated] bootstrap failed: {_state['reason']}", flush=True)
