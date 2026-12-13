#!/usr/bin/env bash
# Build the Windows runtime bootstrap zip — the delivery vehicle for the native Windows runtime, the
# analogue of the Docker image the Linux path pulls. The provisioner's PowerShell user-data downloads
# this zip from WIN_RUNTIME_BOOTSTRAP_URL, expands it to C:\cagi, and runs entrypoint.ps1 in the
# interactive autologon session (deployments/platform/control/vm-provisioner: windowsUserData).
#
# The archive's top level becomes C:\cagi\, so it contains exactly:
#   agent/                  the runtime package (computer_win.py is bound on Windows)
#   entrypoint.ps1          loads cagi.env, binds the Windows backend, runs `python -m agent.main`
#   requirements-win.txt    mss / pyautogui / pygetwindow / Pillow / websockets / requests
#
# Usage:
#   deployments/workloads/machines/desktop-vm-runtime/scripts/build-win-bootstrap.sh [OUT_ZIP]
#   # then publish it so the provisioner can fetch it, e.g. to our own R2 (edge-cached, public read):
#   wrangler r2 object put commandagi-releases/runtime/cagi-runtime-win.zip --file dist/cagi-runtime-win.zip --remote
#   # and point the poller at it: WIN_RUNTIME_BOOTSTRAP_URL=https://<releases-host>/runtime/cagi-runtime-win.zip
#
# Republishing this zip rolls runtime fixes out to new Windows VMs with no AMI rebake.
set -euo pipefail

RUNTIME_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:-$RUNTIME_DIR/dist/cagi-runtime-win.zip}"

mkdir -p "$(dirname "$OUT")"
rm -f "$OUT"

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

# Stage exactly what the Windows box needs, dropping Python bytecode caches.
cp -R "$RUNTIME_DIR/agent" "$STAGE/agent"
find "$STAGE/agent" -name '__pycache__' -type d -prune -exec rm -rf {} + 2>/dev/null || true
find "$STAGE/agent" -name '*.pyc' -delete 2>/dev/null || true
cp "$RUNTIME_DIR/entrypoint.ps1" "$STAGE/entrypoint.ps1"
cp "$RUNTIME_DIR/requirements-win.txt" "$STAGE/requirements-win.txt"

# `python3 -m zipfile` rather than `zip`: this runs on the self-hosted CI runner, where the actions
# user has no passwordless sudo, so the workflow's `apt-get install zip` failed on every run since at
# least 2026-08 and the published bootstrap went stale. Python 3 is already on every runner and on
# every developer box that can run the rest of this repo, so this needs nothing installed. Windows'
# Expand-Archive reads the result identically.
( cd "$STAGE" && python3 -m zipfile -c "$OUT" agent entrypoint.ps1 requirements-win.txt )

echo "built $OUT"
python3 -m zipfile -l "$OUT" | head -n 20
