# syntax=docker/dockerfile:1
# CommandAGI stt service — faster-whisper speech-to-text on CPU.
#
# CPU-first (the seed listing resourceClass is `svc.faster-whisper-1`, 8 GiB RAM, no GPU). faster-whisper runs
# entirely on CPU via CTranslate2 (int8). The image is a plain slim-python base — no CUDA — matching
# the marketplace listing's "faster-whisper on CPU" promise (deployments/platform/cloudflare/api-worker/src/data/seed-snapshots.ts,
# image <registry>/stt:latest). GPU can be enabled at runtime
# with COMMANDAGI_STT_DEVICE=cuda on a CUDA host, but the default image needs none.
FROM python:3.11-slim

# Prefetch this faster-whisper size at build so the first clip doesn't stall on a cold download.
# Override with --build-arg STT_MODEL=small (etc.) to bake a different default.
ARG STT_MODEL=base

ENV PYTHONUNBUFFERED=1 \
    HF_HOME=/models \
    COMMANDAGI_STT_MODEL=${STT_MODEL} \
    COMMANDAGI_STT_DEVICE=cpu \
    COMMANDAGI_STT_COMPUTE=int8

WORKDIR /app

# System libs: ffmpeg (broad audio-codec decode alongside PyAV's bundled libs) + libgomp1 (CTranslate2
# OpenMP runtime). Kept minimal.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg libgomp1 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

# Pre-download the CTranslate2 Whisper weights for the default size into HF_HOME (best-effort — a
# build without network still ships; the runtime downloads on first use and reports status honestly).
RUN python -c "from faster_whisper import WhisperModel; WhisperModel('${STT_MODEL}', device='cpu', compute_type='int8')" || true

COPY stt /app/stt
COPY --from=sample_sink /commandagi_sample_sink /app/commandagi_sample_sink
COPY --from=source_trigger /commandagi_source_trigger /app/commandagi_source_trigger
COPY docker-entrypoint.sh /app/docker-entrypoint.sh
RUN chmod +x /app/docker-entrypoint.sh

ENTRYPOINT ["/app/docker-entrypoint.sh"]
