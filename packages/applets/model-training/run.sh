#!/bin/bash
# Entrypoint for the `training` app (docs/architecture/agents/MODELS_TRAINING.md). Two callers, one bundle:
#   • an app_run of the `collect` tool ($CAGI_TOOL=collect, $CAGI_ARGS = the tool params) — pure corpus
#     normalization, no ML deps;
#   • the poller's `train` job executor ($CAGI_TOOL = distill|weights|vendor|policy, $CAGI_ARGS = the job
#     payload, corpus.jsonl materialized into cwd by the handoff, $CAGI_API_URL + $CAGI_TOKEN for the
#     artifact upload).
#
# Contract (same as the Human Body generator): print EXACTLY ONE JSON object to stdout; everything
# else to stderr.
# Success shapes: collect → {"corpus_base64","count",…}; train → {"artifactRef"|"endpoint"|"vendorModelId",
# "reason",…}. Failure → {"error":"..."} (or {"reason":"..."} for an honest-degrade the platform records
# without registering a model).
set -uo pipefail

TOOL="${CAGI_TOOL:-}"
CACHE=/opt/cagi-training

emit_err() { echo "{\"error\":\"$1\"}"; exit 1; }

case "$TOOL" in
  collect)
    python3 collect.py || emit_err "collect_failed"
    ;;
  distill)
    # LoRA-distill the corpus into a small edge model (the measured synthex r11/r12 recipe: teacher
    # pairs → CPU LoRA on a ~0.5B edge → adapter artifact). Deps cached in a venv across runs.
    [ -f corpus.jsonl ] || emit_err "corpus_required"
    if [ ! -x "$CACHE/venv/bin/python" ]; then
      echo "installing training venv (torch-cpu + transformers + peft)…" >&2
      mkdir -p "$CACHE" || emit_err "cache_dir_failed"
      python3 -m venv "$CACHE/venv" >&2 2>&1 || emit_err "venv_create_failed"
      "$CACHE/venv/bin/pip" install --quiet --index-url https://download.pytorch.org/whl/cpu torch >&2 2>&1 || emit_err "torch_install_failed"
      "$CACHE/venv/bin/pip" install --quiet transformers peft accelerate >&2 2>&1 || emit_err "deps_install_failed"
    fi
    "$CACHE/venv/bin/python" distill.py || emit_err "distill_failed"
    ;;
  weights)
    # HONEST-DEGRADE: full-weights GPU training has no GPU on the shared poller host. Report the real
    # reason — the job completes without registering a phantom model (no artifact/endpoint in the result).
    echo '{"reason":"gpu_unavailable"}'
    ;;
  vendor)
    python3 vendor.py || emit_err "vendor_failed"
    ;;
  policy)
    # Fine-tune a small numeric control policy (linear-Gaussian) by feedback-weighted regression toward the base.
    # Pure Python, CPU, seconds: no venv (docs/self-improvement.md).
    [ -f corpus.jsonl ] || emit_err "corpus_required"
    python3 policy.py || emit_err "policy_failed"
    ;;
  *)
    emit_err "unknown_tool_${TOOL:-none}"
    ;;
esac
