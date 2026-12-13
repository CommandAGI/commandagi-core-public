from __future__ import annotations

import unittest

from PIL import Image

from agent import redact


class RedactionTests(unittest.TestCase):
    def setUp(self) -> None:
        redact.set_redaction(None)

    def test_off_returns_original(self) -> None:
        image = Image.new("RGB", (8, 8), (240, 10, 20))
        self.assertIs(redact.apply(image), image)
        self.assertFalse(redact.is_active())

    def test_full_box_removes_every_pixel(self) -> None:
        image = Image.new("RGB", (8, 8), (240, 10, 20))
        redact.set_redaction({"mode": "full", "style": "box"})
        result = redact.apply(image)
        self.assertTrue(redact.is_active())
        self.assertEqual(set(result.getdata()), {(0, 0, 0)})
        self.assertEqual(set(image.getdata()), {(240, 10, 20)})

    def test_region_masks_only_the_bounded_area(self) -> None:
        image = Image.new("RGB", (6, 4), (255, 255, 255))
        result = redact.apply(
            image,
            {"mode": "regions", "style": "box", "regions": [[1, 1, 3, 2]]},
        )
        self.assertEqual(result.getpixel((1, 1)), (0, 0, 0))
        self.assertEqual(result.getpixel((3, 2)), (0, 0, 0))
        self.assertEqual(result.getpixel((0, 0)), (255, 255, 255))
        self.assertEqual(result.getpixel((5, 3)), (255, 255, 255))

    def test_malformed_config_fails_closed(self) -> None:
        image = Image.new("RGB", (4, 4), (255, 0, 0))
        redact.set_redaction(["not", "a", "mapping"])  # type: ignore[arg-type]
        self.assertTrue(redact.is_active())
        self.assertEqual(set(redact.apply(image).getdata()), {(0, 0, 0)})
        self.assertEqual(
            set(redact.apply(image, {"mode": "unexpected"}).getdata()),
            {(0, 0, 0)},
        )


if __name__ == "__main__":
    unittest.main()
