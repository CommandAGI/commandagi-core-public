import base64
import json
import unittest
from unittest.mock import patch

import numpy as np
from semantic_video.runtime import (
    Policy,
    SourceObservation,
    SourceState,
    _derived_data_message,
    _load_frame_url,
    _source_observation_from_binary,
    _source_observation_from_message,
)
from semantic_video.track import Sample, Track


def _decode_json_data_url(url: str):
    head, payload = url.split(",", 1)
    if ";base64" in head:
        return json.loads(base64.b64decode(payload))
    raise AssertionError(f"unexpected JSON URL: {head}")


class SourceObservationTests(unittest.IsolatedAsyncioTestCase):
    async def test_json_frame_preserves_exact_source_ref_time_and_private_artifact(
        self,
    ):
        artifact_url = "data:image/jpeg;base64," + base64.b64encode(b"jpeg").decode(
            "ascii"
        )
        observation = await _source_observation_from_message(
            {
                "t": "frame",
                "embodimentId": "phone",
                "channelId": "rear",
                "ref": ".commandagi/cameras/phone/rear.stream",
                "seq": 7,
                "url": artifact_url,
                "at": 173,
            },
            embodiment_id="phone",
            channel_id="rear",
        )
        self.assertIsNotNone(observation)
        assert observation is not None
        self.assertEqual(observation.blob, b"jpeg")
        self.assertEqual(
            observation.origin,
            {
                "source": {"embodimentId": "phone", "channelId": "rear"},
                "ref": ".commandagi/cameras/phone/rear.stream",
                "seq": 7,
                "at": 173,
            },
        )
        self.assertEqual(observation.artifact_url, artifact_url)
        self.assertEqual(observation.artifact_format, "image/jpeg")

    async def test_missing_or_inexact_causal_identity_fails_closed(self):
        base = {
            "t": "frame",
            "embodimentId": "phone",
            "channelId": "rear",
            "ref": ".commandagi/cameras/phone/rear.stream",
            "url": "data:image/jpeg;base64,anBlZw==",
            "at": 173,
            "seq": 7,
        }
        for override in (
            {"ref": None},
            {"ref": " "},
            {"at": 173.5},
            {"at": float("nan")},
            {"at": -1},
            {"seq": None},
            {"seq": 0},
            {"seq": 2.5},
            {"seq": 2**53},
            {"embodimentId": "other"},
            {"channelId": "front"},
        ):
            with self.subTest(override=override):
                self.assertIsNone(
                    await _source_observation_from_message(
                        {**base, **override},
                        embodiment_id="phone",
                        channel_id="rear",
                    )
                )

    def test_binary_envelope_preserves_exact_identity(self):
        header = json.dumps(
            {
                "d": "robot",
                "c": "eye",
                "k": "radiance",
                "at": 991,
                "r": ".commandagi/cameras/robot/eye.stream",
                "s": 13,
            },
            separators=(",", ":"),
        ).encode("utf-8")
        jpeg = b"exact-jpeg"
        wire = b"\xca\x31" + len(header).to_bytes(2, "little") + header + jpeg
        observation = _source_observation_from_binary(
            wire,
            embodiment_id="robot",
            channel_id="eye",
        )
        self.assertIsNotNone(observation)
        assert observation is not None
        self.assertEqual(observation.blob, jpeg)
        self.assertEqual(observation.origin["at"], 991)
        self.assertEqual(
            observation.origin["ref"], ".commandagi/cameras/robot/eye.stream"
        )
        self.assertEqual(observation.origin["seq"], 13)
        self.assertEqual(observation.artifact_format, "image/jpeg")

    def test_malformed_and_oversized_data_artifacts_fail_closed(self):
        self.assertIsNone(_load_frame_url("data:image/jpeg;base64,%%%"))
        self.assertIsNone(_load_frame_url("ftp://example.test/frame.jpg"))

    def test_scoped_https_artifact_is_fetched_with_a_hard_byte_bound(self):
        class Headers(dict):
            def get_content_type(self):
                return "image/png"

        class Response:
            headers = Headers({"content-length": "4"})

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return None

            def read(self, limit):
                self.assert_limit = limit
                return b"png!"

        response = Response()

        class Opener:
            def open(self, request, timeout):
                self.request = request
                self.timeout = timeout
                return response

        opener = Opener()
        with patch("urllib.request.build_opener", return_value=opener) as build:
            self.assertEqual(
                _load_frame_url(
                    "https://api.example.test/scoped/frame?token=secret",
                    "https://api.example.test/rt/run/service",
                ),
                (b"png!", "image/png"),
            )
        build.assert_called_once()
        redirect_handler = build.call_args.args[0]
        self.assertIsNone(
            redirect_handler.redirect_request(
                None, None, 302, "redirect", {}, "http://private/"
            )
        )
        self.assertEqual(opener.timeout, 8)
        self.assertGreater(response.assert_limit, len(b"png!"))

    def test_remote_artifacts_are_same_origin_only(self):
        with patch("urllib.request.build_opener") as build:
            self.assertIsNone(
                _load_frame_url(
                    "http://169.254.169.254/latest/meta-data",
                    "https://api.example.test",
                )
            )
            self.assertIsNone(
                _load_frame_url(
                    "https://api.example.test.evil.test/frame",
                    "https://api.example.test",
                )
            )
            self.assertIsNone(
                _load_frame_url(
                    "https://user:password@api.example.test/frame",
                    "https://api.example.test",
                )
            )
        build.assert_not_called()


class DerivedObservationTests(unittest.TestCase):
    def test_scene_object_nodes_expose_normalized_centers_for_trigger_projection(self):
        state = SourceState(
            "thread/phone/camera",
            Policy(
                consistencyTracking=False,
                semanticIndexing=False,
                groundPatches=False,
                persistGraph=False,
            ),
        )
        state.tracker._active = [
            Track(
                id="track-1",
                label="forklift",
                samples=[Sample(ts=42, bbox=[0.3, 0.6, 0.24, 0.22], conf=0.94)],
            )
        ]
        nodes, _edges = state.graph_for_frame(np.zeros((10, 10, 3), dtype=np.uint8), 42)
        self.assertEqual(nodes[0]["center"], {"x": 0.42, "y": 0.71})

    def test_compact_value_has_provenance_but_not_source_artifact(self):
        full_frame = "data:image/jpeg;base64,THIS_IS_THE_FULL_FRAME"
        origin = {
            "source": {"embodimentId": "camera", "channelId": "rgb"},
            "ref": ".commandagi/cameras/camera/rgb.stream",
            "at": 42,
        }
        source = SourceObservation(
            blob=b"pixels",
            origin=origin,
            artifact_url=full_frame,
            artifact_kind="visual",
            artifact_format="image/jpeg",
        )
        message = _derived_data_message(
            channel_id="objects",
            kind="objects",
            format="objecttrack1",
            value=[{"label": "cup", "confidence": 0.9}],
            source=source,
            at=100,
        )

        self.assertEqual(message["origins"], [origin])
        self.assertEqual(
            message["originArtifacts"],
            [
                {
                    "origin": origin,
                    "url": full_frame,
                    "kind": "visual",
                    "format": "image/jpeg",
                }
            ],
        )
        self.assertEqual(
            _decode_json_data_url(message["url"]),
            [{"label": "cup", "confidence": 0.9}],
        )
        self.assertNotIn(full_frame, message["url"])
        self.assertNotIn("originArtifacts", _decode_json_data_url(message["url"]))


if __name__ == "__main__":
    unittest.main()
