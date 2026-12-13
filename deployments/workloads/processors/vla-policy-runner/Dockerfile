# CommandAGI VLA policy host runtime.
#
# CUDA base for in-process policies (SmolVLA). π0.5 typically runs as a sidecar openpi policy
# server (OPENPI_SERVER_URL); GR00T installs separately where licensed.
FROM pytorch/pytorch:2.4.0-cuda12.1-cudnn9-runtime

ENV PYTHONUNBUFFERED=1 \
    HF_HOME=/models \
    TRANSFORMERS_CACHE=/models

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

# Optional in-process SmolVLA backend (heavy): bake on GPU images.
# RUN pip install --no-cache-dir "lerobot[smolvla]" && \
#     python -c "from lerobot.common.policies.smolvla.modeling_smolvla import SmolVLAPolicy"
# Optional openpi client for a π0.5 policy server sidecar:
# RUN pip install --no-cache-dir openpi-client

COPY vla /app/vla
COPY --from=sample_sink /commandagi_sample_sink /app/commandagi_sample_sink
COPY --from=source_trigger /commandagi_source_trigger /app/commandagi_source_trigger

CMD ["python", "-m", "vla.main"]
