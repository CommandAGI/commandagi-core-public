# CommandAGI sam3d processor runtime.
#
# CUDA base so Mask2Former + Depth-Anything-V2 run on GPU (both fall back to CPU). The optional
# SAM 3D Objects backend (gated research release) is installed separately on hosts that carry it.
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

# Pre-fetch models so the first frame doesn't stall on a cold download.
RUN python -c "from transformers import AutoImageProcessor, Mask2FormerForUniversalSegmentation; m='facebook/mask2former-swin-tiny-coco-instance'; AutoImageProcessor.from_pretrained(m); Mask2FormerForUniversalSegmentation.from_pretrained(m)" || true
RUN python -c "from transformers import pipeline; pipeline(task='depth-estimation', model='depth-anything/Depth-Anything-V2-Small-hf')" || true

# Optional: bake SAM 3D Objects (gated — needs HF access to facebook/sam-3d-objects):
#   RUN pip install --no-cache-dir "git+https://github.com/facebookresearch/sam-3d-objects" && \
#       python -c "import sam_3d_objects"   # plus set SAM3D_CHECKPOINT at runtime

COPY sam3d /app/sam3d

CMD ["python", "-m", "sam3d.main"]
