import unittest

from commandagi_sample_sink import (
    ValidatedSample,
    backpressure_result,
    normalize_sample_sink_specs,
    success_result,
    validate_sample_request,
)

DECLARATIONS = [
    {
        "sinkId": "frames",
        "accepts": [{"artifactKind": "frame", "artifactFormat": None}],
        "maxInFlight": 2,
    }
]

REQUEST = {
    "type": "sample",
    "requestId": "request-1",
    "embodimentId": "processor",
    "sinkId": "frames",
    "artifact": {
        "source": {"embodimentId": "camera", "channelId": "rgb"},
        "ref": ".commandagi/cameras/camera/rgb.stream#7",
        "url": "data:image/jpeg;base64,anBlZw==",
        "artifactKind": "frame",
        "artifactFormat": None,
        "capturedAt": 100,
        "seq": 7,
    },
}


class ContractTests(unittest.TestCase):
    def test_declaration_normalization_is_bounded_and_duplicate_poisoned(self):
        self.assertEqual(
            normalize_sample_sink_specs(
                [
                    *DECLARATIONS,
                    *DECLARATIONS,
                    {
                        "sinkId": "events",
                        "accepts": [
                            {"artifactKind": "events", "artifactFormat": None},
                            {"artifactKind": "events", "artifactFormat": None},
                        ],
                    },
                    {
                        "sinkId": "wild",
                        "accepts": [{"artifactKind": "*", "artifactFormat": None}],
                    },
                ]
            ),
            [
                {
                    "sinkId": "events",
                    "accepts": [{"artifactKind": "events", "artifactFormat": None}],
                    "maxInFlight": 1,
                }
            ],
        )

    def test_exact_request_round_trip(self):
        sample, refusal = validate_sample_request(REQUEST, "processor", DECLARATIONS)
        self.assertIsNone(refusal)
        self.assertIsInstance(sample, ValidatedSample)
        assert sample is not None
        self.assertEqual(
            success_result(sample),
            {
                "type": "sample_result",
                "requestId": "request-1",
                "embodimentId": "processor",
                "sinkId": "frames",
                "result": {"ok": True},
            },
        )
        self.assertEqual(
            backpressure_result(sample, "busy", 25)["result"]["retryAfterMs"], 25
        )

    def test_oversized_declarations_fail_closed_instead_of_authorizing_a_prefix(self):
        self.assertEqual(
            normalize_sample_sink_specs(
                [
                    {
                        "sinkId": f"sink-{index}",
                        "accepts": [
                            {"artifactKind": "event", "artifactFormat": None}
                        ],
                    }
                    for index in range(65)
                ]
            ),
            [],
        )
        self.assertEqual(
            normalize_sample_sink_specs(
                [
                    {
                        "sinkId": "too-many-formats",
                        "accepts": [
                            {
                                "artifactKind": f"event-{index}",
                                "artifactFormat": None,
                            }
                            for index in range(65)
                        ],
                    }
                ]
            ),
            [],
        )

    def test_malformed_wrong_target_and_incompatible_requests_are_refused(self):
        for request, expected in (
            ({**REQUEST, "embodimentId": "other"}, "processor"),
            (
                {
                    **REQUEST,
                    "artifact": {**REQUEST["artifact"], "artifactFormat": "image/jpeg"},
                },
                "processor",
            ),
            ({**REQUEST, "extra": "not in contract"}, "processor"),
            (
                {
                    **REQUEST,
                    "artifact": {
                        key: value
                        for key, value in REQUEST["artifact"].items()
                        if key != "artifactFormat"
                    },
                },
                "processor",
            ),
        ):
            with self.subTest(request=request):
                sample, refusal = validate_sample_request(
                    request, expected, DECLARATIONS
                )
                self.assertIsNone(sample)
                self.assertEqual(refusal["result"]["code"], "refused")

    def test_missing_required_declaration_fields_are_not_coerced(self):
        self.assertEqual(
            normalize_sample_sink_specs(
                [
                    {"sinkId": "frames", "accepts": [{"artifactKind": "frame"}]},
                    {"accepts": [{"artifactKind": "frame", "artifactFormat": None}]},
                ]
            ),
            [],
        )

    def test_unaddressable_request_cannot_fabricate_receipt(self):
        for request_id in ("", " request-1 "):
            with self.subTest(request_id=request_id):
                self.assertEqual(
                    validate_sample_request(
                        {**REQUEST, "requestId": request_id}, "processor", DECLARATIONS
                    ),
                    (None, None),
                )


if __name__ == "__main__":
    unittest.main()
