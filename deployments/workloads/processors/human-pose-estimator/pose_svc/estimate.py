"""2D human pose — RT-DETR person detection + ViTPose keypoints (COCO-17).

Loads lazily and reports a reason when unavailable so the service runs degraded. Returns plain
python structures; the 3D upgrade path (body3d.py / MAMMA) augments them when present.
"""

from __future__ import annotations

import io
import threading
from dataclasses import dataclass, field

_DET_MODEL = "PekingU/rtdetr_r50vd_coco_o365"
_POSE_MODEL = "usyd-community/vitpose-base-simple"
_PERSON_SCORE_MIN = 0.5
_MAX_PEOPLE = 12

_lock = threading.Lock()
_state: dict = {"tried": False, "det": None, "det_proc": None, "pose": None, "pose_proc": None, "reason": "not loaded"}


@dataclass
class Person:
    id: int
    score: float
    bbox: tuple[int, int, int, int]  # x, y, w, h
    joints2d: list[list[float]] = field(default_factory=list)  # COCO-17 [x, y, conf]
    joints3d: list[list[float]] | None = None
    smpl: dict | None = None


def _load() -> None:
    if _state["tried"]:
        return
    with _lock:
        if _state["tried"]:
            return
        _state["tried"] = True
        try:
            import torch
            from transformers import (
                AutoProcessor,
                RTDetrForObjectDetection,
                RTDetrImageProcessor,
                VitPoseForPoseEstimation,
            )

            device = "cuda" if torch.cuda.is_available() else "cpu"
            det_proc = RTDetrImageProcessor.from_pretrained(_DET_MODEL)
            det = RTDetrForObjectDetection.from_pretrained(_DET_MODEL).to(device).eval()
            pose_proc = AutoProcessor.from_pretrained(_POSE_MODEL)
            pose = VitPoseForPoseEstimation.from_pretrained(_POSE_MODEL).to(device).eval()
            _state.update(det=det, det_proc=det_proc, pose=pose, pose_proc=pose_proc, reason="")
        except Exception as e:  # noqa: BLE001
            _state["reason"] = f"{type(e).__name__}: {e}"


def available() -> bool:
    _load()
    return _state["pose"] is not None


def unavailable_reason() -> str:
    return _state["reason"] or "unknown"


def estimate(jpeg: bytes) -> tuple[list[Person], tuple[int, int]]:
    """People in one JPEG frame → (people, (w, h)). Empty when models are unavailable."""
    from PIL import Image

    with Image.open(io.BytesIO(jpeg)) as im:
        image = im.convert("RGB")
        w, h = image.size

    _load()
    if _state["pose"] is None:
        return [], (w, h)

    import torch

    det, det_proc = _state["det"], _state["det_proc"]
    pose, pose_proc = _state["pose"], _state["pose_proc"]
    device = next(pose.parameters()).device

    inputs = det_proc(images=image, return_tensors="pt").to(device)
    with torch.no_grad():
        outputs = det(**inputs)
    det_result = det_proc.post_process_object_detection(
        outputs, target_sizes=torch.tensor([(h, w)]), threshold=_PERSON_SCORE_MIN
    )[0]
    # Label 0 is "person" for this checkpoint (COCO+O365 head).
    keep = det_result["labels"] == 0
    boxes_xyxy = det_result["boxes"][keep][:_MAX_PEOPLE]
    scores = det_result["scores"][keep][:_MAX_PEOPLE]
    if boxes_xyxy.shape[0] == 0:
        return [], (w, h)

    # ViTPose wants COCO xywh person boxes.
    boxes_xywh = boxes_xyxy.clone()
    boxes_xywh[:, 2] = boxes_xyxy[:, 2] - boxes_xyxy[:, 0]
    boxes_xywh[:, 3] = boxes_xyxy[:, 3] - boxes_xyxy[:, 1]

    pose_inputs = pose_proc(image, boxes=[boxes_xywh.cpu().numpy()], return_tensors="pt").to(device)
    with torch.no_grad():
        pose_outputs = pose(**pose_inputs)
    pose_results = pose_proc.post_process_pose_estimation(pose_outputs, boxes=[boxes_xywh.cpu().numpy()])[0]

    people: list[Person] = []
    for i, pr in enumerate(pose_results):
        bx = boxes_xywh[i].tolist()
        kps = pr["keypoints"].cpu().numpy()
        confs = pr["scores"].cpu().numpy()
        people.append(
            Person(
                id=i,
                score=round(float(scores[i]), 3),
                bbox=(int(bx[0]), int(bx[1]), int(bx[2]), int(bx[3])),
                joints2d=[[round(float(x), 1), round(float(y), 1), round(float(c), 3)] for (x, y), c in zip(kps, confs)],
            )
        )
    return people, (w, h)
