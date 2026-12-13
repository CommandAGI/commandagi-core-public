# CommandAGI point-cloud processor runtime.
#
# CUDA base so Depth-Anything-V2 runs on GPU and the optional gsplat world model can build. The
# image still runs on a CPU host (depth falls back to CPU; splat reports unavailable and is skipped).
FROM pytorch/pytorch:2.4.0-cuda12.1-cudnn9-runtime

ENV PYTHONUNBUFFERED=1 \
    HF_HOME=/models \
    TRANSFORMERS_CACHE=/models

WORKDIR /app

# System libs opencv needs at runtime (headless).
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

# Optional: bake the live Gaussian-splat engine (GPU only). Safe to skip on CPU images.
# RUN pip install --no-cache-dir gsplat>=1.3

# Optional: the collider stage (cloud → collision mesh). open3d reconstructs+decimates, coacd does
# convex decomposition (concave room → many convex hulls for MuJoCo). Runs on CPU; degrades honestly
# if absent. Enable on the service image:
# RUN pip install --no-cache-dir open3d>=0.18 coacd>=1.0

# Pre-fetch the depth model so the first frame doesn't stall on a cold download.
RUN python -c "from transformers import pipeline; pipeline(task='depth-estimation', model='depth-anything/Depth-Anything-V2-Small-hf')" || true

COPY scene_splat /app/scene_splat

CMD ["python", "-m", "scene_splat.main"]
