#!/usr/bin/env sh
# Entrypoint for the CommandAGI stt service.
#
# The service has ONE mode: a streaming producer (python -m stt.runtime) that subscribes to the
# source audio channels named in COMMANDAGI_INPUTS and publishes a rolling transcript-v1 on its own
# session's `transcript` data channel. The provisioner injects COMMANDAGI_INPUTS (+ the control URL,
# tokens) into a `service`/`proc` container — see docs/SERVICES.md §3e.
#
# If COMMANDAGI_INPUTS is unset we still start the runtime; it fails fast with a clear message rather
# than silently idling, so a misprovisioned container is obvious in logs.
set -e

echo "[stt] streaming-producer mode — model=${COMMANDAGI_STT_MODEL:-base} device=${COMMANDAGI_STT_DEVICE:-cpu} inputs=${COMMANDAGI_INPUTS:-<none>}"
exec python -m stt.runtime
