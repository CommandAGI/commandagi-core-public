"""Detector selection stays configurable while YOLOE-26 is the realtime default."""

from __future__ import annotations

import sys
import types
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from semantic_video import detect


class _FakeModel:
    def __init__(self, checkpoint: str) -> None:
        self.checkpoint = checkpoint


class _FakePredictModel:
    def __init__(self) -> None:
        self.class_calls: list[list[str]] = []
        self.predict_calls: list[tuple[np.ndarray, dict]] = []
        self.results: list[object] = []

    def set_classes(self, classes: list[str]) -> None:
        self.class_calls.append(classes)

    def predict(self, frame: np.ndarray, **kwargs: object) -> list[object]:
        self.predict_calls.append((frame, kwargs))
        return self.results


class DetectorBackendTests(unittest.TestCase):
    def setUp(self) -> None:
        self.original = sys.modules.get("ultralytics")
        self.original_vocab = detect._MODEL_VOCAB
        self.original_vocab_owner = detect._MODEL_VOCAB_OWNER
        detect._MODEL_VOCAB = None
        detect._MODEL_VOCAB_OWNER = None
        module = types.ModuleType("ultralytics")
        module.YOLO = lambda checkpoint: ("world", _FakeModel(checkpoint))
        module.YOLOE = lambda checkpoint: ("yoloe", _FakeModel(checkpoint))
        sys.modules["ultralytics"] = module

    def tearDown(self) -> None:
        if self.original is None:
            sys.modules.pop("ultralytics", None)
        else:
            sys.modules["ultralytics"] = self.original
        detect._MODEL_VOCAB = self.original_vocab
        detect._MODEL_VOCAB_OWNER = self.original_vocab_owner

    def test_current_realtime_default_is_yoloe_26_nano(self) -> None:
        self.assertEqual(detect.DEFAULT_MODEL, "yoloe-26n-seg.pt")
        backend, model = detect._new_model(detect.DEFAULT_MODEL)
        self.assertEqual(backend, "yoloe")
        self.assertEqual(model.checkpoint, detect.DEFAULT_MODEL)

        backend, model = detect._new_model("/models/yoloe-26s-seg.pt")
        self.assertEqual(backend, "yoloe")
        self.assertEqual(model.checkpoint, "/models/yoloe-26s-seg.pt")

    def test_legacy_or_custom_ultralytics_checkpoint_remains_configurable(self) -> None:
        backend, model = detect._new_model("yolov8s-world.pt")
        self.assertEqual(backend, "world")
        self.assertEqual(model.checkpoint, "yolov8s-world.pt")

    def test_vocabulary_cache_is_owned_by_the_model_instance(self) -> None:
        first = _FakePredictModel()
        second = _FakePredictModel()

        detect._set_vocabulary(first, ["forklift", "person"])
        detect._set_vocabulary(first, ["forklift", "person"])
        detect._set_vocabulary(second, ["forklift", "person"])
        detect._set_vocabulary(second, ["person", "forklift"])

        self.assertEqual(first.class_calls, [["forklift", "person"]])
        self.assertEqual(
            second.class_calls,
            [["forklift", "person"], ["person", "forklift"]],
        )

    def test_detect_converts_rgb_to_bgr_and_emits_normalized_result_contract(
        self,
    ) -> None:
        model = _FakePredictModel()
        model.results = [
            SimpleNamespace(
                names={1: "forklift"},
                boxes=SimpleNamespace(
                    xyxy=np.asarray([[20.0, 10.0, 120.0, 60.0]]),
                    conf=np.asarray([0.875]),
                    cls=np.asarray([1.0]),
                ),
            )
        ]
        rgb = np.zeros((100, 200, 3), dtype=np.uint8)
        rgb[0, 0] = [10, 20, 30]

        with (
            patch.object(detect, "unavailable_reason", return_value=None),
            patch.object(detect, "_load_model", return_value=model),
        ):
            detections = detect.detect(rgb, vocabulary=["forklift"], conf=0.4)

        self.assertEqual(model.class_calls, [["forklift"]])
        received, options = model.predict_calls[0]
        np.testing.assert_array_equal(received[0, 0], [30, 20, 10])
        self.assertTrue(received.flags.c_contiguous)
        self.assertEqual(options, {"conf": 0.4, "verbose": False})
        self.assertEqual(len(detections), 1)
        self.assertEqual(detections[0].label, "forklift")
        self.assertEqual(detections[0].bbox, [0.1, 0.1, 0.5, 0.5])
        self.assertEqual(detections[0].conf, 0.875)

    def test_detector_rejects_values_outside_its_rgb_frame_contract(self) -> None:
        for invalid in (
            np.zeros((10, 10), dtype=np.uint8),
            np.zeros((10, 10, 4), dtype=np.uint8),
            np.zeros((10, 10, 3), dtype=np.float32),
            np.zeros((0, 10, 3), dtype=np.uint8),
        ):
            with (
                self.subTest(shape=invalid.shape, dtype=invalid.dtype),
                self.assertRaisesRegex(ValueError, "HxWx3 uint8 RGB"),
            ):
                detect._as_ultralytics_bgr(invalid)


if __name__ == "__main__":
    unittest.main()
