"""Unit tests for the TubePolish backend.

Run from the backend directory:
    ./venv/bin/python -m unittest -v test_main
"""

import base64
import io
import os
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image

import main


def make_png(width, height, color_fn):
    image = Image.new("RGB", (width, height))
    pixels = image.load()
    for x in range(width):
        for y in range(height):
            pixels[x, y] = color_fn(x, y)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def data_url(raw, mime="image/png"):
    return f"data:{mime};base64,{base64.b64encode(raw).decode()}"


SPLIT_PNG = make_png(320, 180, lambda x, y: (0, 0, 0) if x < 160 else (255, 255, 255))
COLOR_PNG = make_png(
    64, 36, lambda x, y: ((x * 4) % 256, (y * 7) % 256, ((x + y) * 3) % 256)
)


class SplitAndDecodeTests(unittest.TestCase):
    def test_split_data_url_returns_mime_and_payload(self):
        mime, data = main.split_data_url("data:image/jpeg;base64,abc")
        self.assertEqual(mime, "image/jpeg")
        self.assertEqual(data, "abc")

    def test_split_data_url_defaults_to_png(self):
        mime, _ = main.split_data_url("data:;base64,abc")
        self.assertEqual(mime, "image/png")

    def test_split_data_url_rejects_non_data_url(self):
        with self.assertRaises(HTTPException) as context:
            main.split_data_url("https://example.com/image.png")
        self.assertEqual(context.exception.status_code, 400)

    def test_split_data_url_rejects_non_image_mime(self):
        with self.assertRaises(HTTPException) as context:
            main.split_data_url("data:text/plain;base64,aGVsbG8=")
        self.assertEqual(context.exception.status_code, 400)

    def test_decode_image_returns_rgb_image(self):
        mime, image = main.decode_image(data_url(SPLIT_PNG))
        self.assertEqual(mime, "image/png")
        self.assertEqual(image.mode, "RGB")
        self.assertEqual(image.size, (320, 180))

    def test_decode_image_rejects_broken_payload(self):
        with self.assertRaises(HTTPException) as context:
            main.decode_image("data:image/png;base64,AAAA")
        self.assertEqual(context.exception.status_code, 400)


class MeasureImageTests(unittest.TestCase):
    def test_measure_image_known_split_image(self):
        _, image = main.decode_image(data_url(SPLIT_PNG))
        metrics = main.measure_image(image)
        self.assertEqual(metrics["width"], 320)
        self.assertEqual(metrics["height"], 180)
        self.assertEqual(metrics["aspect_ratio"], 1.78)
        self.assertEqual(metrics["brightness"], 0.5)
        self.assertEqual(metrics["contrast"], 0.5)
        self.assertEqual(metrics["saturation"], 0.0)
        self.assertEqual(metrics["colorfulness"], 0.0)
        self.assertEqual(metrics["contrast_at_feed_size"], 0.5)
        self.assertGreater(metrics["edge_density"], 0.0)
        self.assertLess(metrics["edge_density"], 0.05)

    def test_measure_image_is_deterministic(self):
        _, image = main.decode_image(data_url(COLOR_PNG))
        first = main.measure_image(image)
        for _ in range(19):
            self.assertEqual(main.measure_image(image), first)

    def test_measure_image_resizes_to_feed_size(self):
        _, image = main.decode_image(data_url(SPLIT_PNG))
        metrics = main.measure_image(image)
        self.assertAlmostEqual(metrics["contrast_at_feed_size"], metrics["contrast"], places=3)


class NormaliseAnalysisTests(unittest.TestCase):
    def raw(self, scores, **overrides):
        raw = {
            "criteria": [
                {"key": key, "score": score, "pros": ["p1", "p2", "p3", "p4"], "cons": ["c1", "c2", "c3", "c4"]}
                for key, score in zip(main.CRITERION_KEYS, scores)
            ],
            "points": [
                {"criterion": "glance", "x": 150, "y": -10, "label": "A", "comment": "B", "sentiment": "bad"}
                for _ in range(7)
            ],
            "titleSegments": [
                {"text": f"part {i}", "sentiment": "neutral", "label": "L", "comment": "C"}
                for i in range(7)
            ],
        }
        raw.update(overrides)
        return raw

    def test_scores_are_clamped_and_lists_are_capped(self):
        criteria, points, segments, total = main.normalise_analysis(
            self.raw([150, -5, 60, 80])
        )
        self.assertEqual([c.score for c in criteria], [100, 0, 60, 80])
        self.assertEqual([c.name for c in criteria], [item["name"] for item in main.CRITERIA])
        self.assertTrue(all(len(c.pros) == 3 and len(c.cons) == 3 for c in criteria))
        self.assertEqual(len(points), 5)
        self.assertEqual(len(segments), 5)
        self.assertEqual((points[0].x, points[0].y), (1.0, 0.0))
        self.assertEqual(points[0].id, "point-0")
        self.assertIsNone(segments[0].sentiment)
        # 100*0.30 + 0*0.25 + 60*0.20 + 80*0.25 = 62
        self.assertEqual(total, 62)

    def test_total_is_weighted_mean_rounded_half_up(self):
        _, _, _, total = main.normalise_analysis(self.raw([65, 55, 70, 45]))
        # 65*0.30 + 55*0.25 + 70*0.20 + 45*0.25 = 58.5
        self.assertEqual(total, 59)

    def test_unknown_criterion_falls_back_to_simplicity(self):
        raw = self.raw([50, 50, 50, 50])
        raw["points"] = [
            {"criterion": "unknown", "x": 50, "y": 50, "label": "A", "comment": "B", "sentiment": "good"}
        ]
        _, points, _, _ = main.normalise_analysis(raw)
        self.assertEqual(points[0].criterion, "simplicity")
        self.assertEqual(points[0].sentiment, "good")

    def test_missing_criterion_returns_502(self):
        raw = self.raw([50, 50, 50, 50])
        raw["criteria"] = raw["criteria"][:3]
        with self.assertRaises(HTTPException) as context:
            main.normalise_analysis(raw)
        self.assertEqual(context.exception.status_code, 502)


class AnalysisEndpointTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app)

    def test_health_and_root(self):
        self.assertEqual(self.client.get("/health").json(), {"status": "ok"})
        self.assertIn("TubePolish", self.client.get("/").json()["message"])

    def test_config_exposes_catalog_without_secrets(self):
        response = self.client.get("/config")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["analysis_models"], main.ANALYSIS_MODELS)
        self.assertEqual(body["max_variants"], 3)
        ids = [item["id"] for item in body["providers"]]
        self.assertEqual(ids, ["nanobanana", "cloudflare"])
        for item in body["providers"]:
            self.assertEqual(
                {"id", "label", "image_model", "supports_editing", "estimated_cost_usd", "ready"},
                set(item),
            )
        text = response.text
        for secret in ("GEMINI_API_KEY", "NANOBANANA_API_KEY", "CLOUDFLARE_API_TOKEN"):
            self.assertNotIn(secret, text)

    def test_analyze_returns_503_without_key(self):
        with patch.dict(os.environ, {"GEMINI_API_KEY": ""}):
            response = self.client.post("/analyze", json={"title": "Test", "image": data_url(SPLIT_PNG)})
        self.assertEqual(response.status_code, 503)
        self.assertIn("GEMINI_API_KEY", response.json()["detail"])

    def test_analyze_rejects_invalid_image_and_title(self):
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test-key"}):
            bad_image = self.client.post("/analyze", json={"title": "Test", "image": "not-a-data-url"})
            empty_title = self.client.post("/analyze", json={"title": "", "image": data_url(SPLIT_PNG)})
        self.assertEqual(bad_image.status_code, 400)
        self.assertEqual(empty_title.status_code, 422)

    def test_separate_background_rejects_bad_image(self):
        response = self.client.post("/separate-background", json={"image": "nope"})
        self.assertEqual(response.status_code, 400)


class GenerateValidationTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app)

    def test_cloudflare_rejects_reference_image(self):
        response = self.client.post(
            "/generate",
            json={"prompt": "brighten the sky", "provider": "cloudflare", "reference_image": data_url(SPLIT_PNG)},
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("reference", response.json()["detail"].lower())

    def test_request_validation(self):
        cases = [
            {"prompt": "ab"},
            {"prompt": "a test", "variants": 4},
            {"prompt": "a test", "provider": "unknown"},
            {"prompt": "a test", "image_size": "4K"},
        ]
        for payload in cases:
            with self.subTest(payload=payload):
                response = self.client.post("/generate", json=payload)
                self.assertEqual(response.status_code, 422)

    def test_missing_provider_credentials_return_503(self):
        with patch.object(main, "NANOBANANA_API_KEY", ""):
            response = self.client.post("/generate", json={"prompt": "a test", "provider": "nanobanana"})
        self.assertEqual(response.status_code, 503)

        with patch.object(main, "CLOUDFLARE_ACCOUNT_ID", ""), patch.object(main, "CLOUDFLARE_API_TOKEN", ""):
            response = self.client.post("/generate", json={"prompt": "a test", "provider": "cloudflare"})
        self.assertEqual(response.status_code, 503)

        with patch.dict(os.environ, {"GEMINI_API_KEY": ""}):
            response = self.client.post("/generate", json={"prompt": "a test", "provider": "gemini"})
        self.assertEqual(response.status_code, 503)


class PayloadAndUploadTests(unittest.TestCase):
    def test_build_payload_uses_guides_and_reference(self):
        create = main.build_payload(main.GenerateRequest(prompt="a sunset"))
        text = create["contents"][0]["parts"][0]["text"]
        self.assertTrue(text.startswith(main.THUMBNAIL_GUIDE))
        self.assertEqual(len(create["contents"][0]["parts"]), 1)

        edit = main.build_payload(
            main.GenerateRequest(prompt="brighten", reference_image=data_url(SPLIT_PNG))
        )
        parts = edit["contents"][0]["parts"]
        self.assertTrue(parts[0]["text"].startswith(main.EDIT_GUIDE))
        self.assertEqual(len(parts), 2)
        self.assertEqual(parts[1]["inline_data"]["mime_type"], "image/png")

    def test_crop_to_aspect(self):
        square = make_png(64, 64, lambda x, y: (x * 4, y * 4, 100))
        mime, b64 = main.crop_to_aspect(square, "16:9")
        cropped = Image.open(io.BytesIO(base64.b64decode(b64)))
        self.assertEqual(mime, "image/png")
        self.assertEqual(cropped.size, (64, 36))

        wide = make_png(64, 36, lambda x, y: (x * 4, y * 4, 100))
        _, b64 = main.crop_to_aspect(wide, "16:9")
        self.assertEqual(Image.open(io.BytesIO(base64.b64decode(b64))).size, (64, 36))

    def test_nanobanana_ratio_falls_back_to_16_9(self):
        self.assertEqual(main.nanobanana_ratio("16:9"), "16:9")
        self.assertEqual(main.nanobanana_ratio("7:3"), "16:9")

    def test_upload_reference_image_uses_fallback_host(self):
        image = data_url(SPLIT_PNG)
        with patch.object(main, "upload_to_primary_host", return_value=None), patch.object(
            main, "upload_to_fallback_host", return_value="https://example.com/ref.png"
        ) as fallback:
            url = main.upload_reference_image(image)
        self.assertEqual(url, "https://example.com/ref.png")
        fallback.assert_called_once()

    def test_upload_reference_image_prefers_primary_host(self):
        image = data_url(SPLIT_PNG)
        with patch.object(main, "upload_to_primary_host", return_value="https://example.com/primary.png"), patch.object(
            main, "upload_to_fallback_host"
        ) as fallback:
            url = main.upload_reference_image(image)
        self.assertEqual(url, "https://example.com/primary.png")
        fallback.assert_not_called()

    def test_upload_reference_image_reports_total_failure(self):
        with patch.object(main, "upload_to_primary_host", return_value=None), patch.object(
            main, "upload_to_fallback_host", return_value=None
        ):
            with self.assertRaises(HTTPException) as context:
                main.upload_reference_image(data_url(SPLIT_PNG))
        self.assertEqual(context.exception.status_code, 502)

    def test_upload_reference_image_rejects_bad_data_url(self):
        with self.assertRaises(HTTPException) as context:
            main.upload_reference_image("not-a-data-url")
        self.assertEqual(context.exception.status_code, 400)


if __name__ == "__main__":
    unittest.main()
