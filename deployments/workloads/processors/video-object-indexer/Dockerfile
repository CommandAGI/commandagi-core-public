# syntax=docker/dockerfile:1
# CommandAGI semantic-video service runtime.
#
# CUDA base so the YOLOE detector and CLIP encoders run on GPU; the image still runs on a CPU
# host (everything falls back to CPU). When torch / the weights are genuinely unavailable, the
# model-dependent endpoints return HTTP 503 and /health reports model_loaded:false — never faked.
FROM pytorch/pytorch:2.4.0-cuda12.1-cudnn9-runtime

ENV PYTHONUNBUFFERED=1 \
    HF_HOME=/models \
    TRANSFORMERS_CACHE=/models \
    PORT=8080

WORKDIR /app

# System libs opencv needs at runtime (headless), plus ffmpeg for broad codec support.
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 libglib2.0-0 ffmpeg git \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

# Pre-fetch both YOLOE-26n and its text encoder, and exercise the exact set_classes path used on every
# frame. A detector image that cannot load its declared model must fail its build, not ship a false-ready
# health endpoint and discover the missing dependency on the first live frame.
RUN python -c "import numpy as np; from ultralytics import YOLOE; m=YOLOE('yoloe-26n-seg.pt'); m.set_classes(['person']); m.predict(np.zeros((64, 64, 3), dtype=np.uint8), imgsz=64, verbose=False)"

COPY semantic_video /app/semantic_video
COPY --from=sample_sink /commandagi_sample_sink /app/commandagi_sample_sink
COPY --from=source_trigger /commandagi_source_trigger /app/commandagi_source_trigger

# Dual-mode entrypoint:
#   * COMMANDAGI_INPUTS set  -> STREAMING PROCESSOR: subscribe to source streams + publish
#                               object/event data-plane streams on our own session DO
#                               (python -m semantic_video.runtime).
#   * COMMANDAGI_INPUTS unset -> BATCH HTTP API on $PORT (/index /embed /query /locate).
COPY docker-entrypoint.sh /app/docker-entrypoint.sh
RUN chmod +x /app/docker-entrypoint.sh

EXPOSE 8080
ENTRYPOINT ["/app/docker-entrypoint.sh"]
