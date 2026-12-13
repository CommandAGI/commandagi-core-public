#!/usr/bin/env sh
# Dual-mode launcher for the semantic-video service.
#
#   COMMANDAGI_INPUTS set    -> streaming processor (python -m semantic_video.runtime):
#                               subscribes to the source streams listed in COMMANDAGI_INPUTS and
#                               publishes object/event perception streams on the data plane.
#   COMMANDAGI_INPUTS unset  -> batch HTTP API (uvicorn semantic_video.app:app) on $PORT.
#
# Mode is selected purely by the presence of COMMANDAGI_INPUTS — the env the platform injects into a
# provisioned `proc`/service container. No flag, no separate image.
set -e

if [ -n "${COMMANDAGI_INPUTS}" ]; then
  echo "[semantic-video] streaming-processor mode (COMMANDAGI_INPUTS set)"
  exec python -m semantic_video.runtime
else
  echo "[semantic-video] batch HTTP mode on port ${PORT:-8080}"
  exec uvicorn semantic_video.app:app --host 0.0.0.0 --port "${PORT:-8080}"
fi
