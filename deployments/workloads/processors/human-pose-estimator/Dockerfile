# CommandAGI human-pose processor runtime.
#
# CUDA base so RT-DETR + ViTPose run on GPU (both fall back to CPU). The optional MAMMA 3D body
# backend (MPI-IS research license) is installed separately on hosts that carry it.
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
RUN python -c "from transformers import AutoProcessor, RTDetrForObjectDetection, RTDetrImageProcessor; RTDetrImageProcessor.from_pretrained('PekingU/rtdetr_r50vd_coco_o365'); RTDetrForObjectDetection.from_pretrained('PekingU/rtdetr_r50vd_coco_o365')" || true
RUN python -c "from transformers import AutoProcessor, VitPoseForPoseEstimation; m='usyd-community/vitpose-base-simple'; AutoProcessor.from_pretrained(m); VitPoseForPoseEstimation.from_pretrained(m)" || true

# Optional: bake MAMMA (research license — see https://mamma.is.tue.mpg.de):
#   RUN pip install --no-cache-dir <mamma distribution> && python -c "import mamma"

COPY pose_svc /app/pose_svc

CMD ["python", "-m", "pose_svc.main"]
