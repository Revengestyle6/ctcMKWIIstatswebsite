import base64
import io
import json
import unittest
from unittest.mock import MagicMock, patch
from urllib.parse import parse_qs, urlsplit

from flask import Flask
from PIL import Image
from requests import Timeout
from routes.lorenzi import lorenzi_api

PATH = "/api/matches/lorenzi-table"
TABLE = "A - Alpha\nFable [us] 15+2|8\n\nB - Beta\nEmber 10|9"


def sample_png():
    buffer = io.BytesIO()
    Image.new("RGB", (2, 2), "blue").save(buffer, format="PNG")
    return buffer.getvalue()


class LorenziTests(unittest.TestCase):
    def setUp(self):
        app = Flask(__name__)
        app.register_blueprint(lorenzi_api)
        self.client = app.test_client()
        self.provider = self.enterContext(patch("routes.lorenzi.requests.request"))
        self.upstream = MagicMock(
            status_code=200,
            headers={"Content-Type": "image/png"},
        )
        self.upstream.iter_content.return_value = [sample_png()]
        self.provider.return_value.__enter__.return_value = self.upstream

    def render(self, renderer, *, background=None, **options):
        form = {"settings": json.dumps({"data": TABLE, "renderer": renderer, **options})}
        if background is not None:
            form["background"] = (io.BytesIO(background), "background.png")
        return self.client.post(PATH, data=form, content_type="multipart/form-data")

    def test_legacy_uses_encoded_get_and_serves_png(self):
        response = self.render("legacy")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.mimetype, "image/png")
        self.assertEqual(response.get_data(), sample_png())
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        method, url = self.provider.call_args.args
        parsed = urlsplit(url)
        self.assertEqual(
            (method, parsed.netloc, parsed.path), ("GET", "gb.hlorenzi.com", "/table.png")
        )
        self.assertEqual(parse_qs(parsed.query), {"data": [TABLE]})
        self.assertFalse(self.provider.call_args.kwargs["allow_redirects"])

    def test_v2_sends_settings_and_a_reencoded_background(self):
        response = self.render(
            "v2",
            resolutionScale=2,
            style={"font": "Roboto", "showDate": False},
            background=sample_png(),
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            self.provider.call_args.args, ("POST", "https://gb2.hlorenzi.com/table.png")
        )
        payload = self.provider.call_args.kwargs["json"]
        self.assertEqual((payload["data"], payload["resolutionScale"]), (TABLE, 2))
        self.assertEqual(payload["style"]["headerFont"], {"name": "Roboto", "weight": 700})
        self.assertFalse(payload["style"]["showDate"])
        prefix, encoded = payload["style"]["bkgSrc"].split(",", 1)
        self.assertEqual(prefix, "data:image/jpeg;base64")
        with Image.open(io.BytesIO(base64.b64decode(encoded))) as image:
            self.assertEqual(image.size, (2, 2))

    def test_rejects_external_assets_and_invalid_backgrounds(self):
        self.assertEqual(
            self.render("v2", style={"bkgSrc": "https://example.com/asset.png"}).status_code, 400
        )
        self.assertEqual(self.render("v2", background=b"not an image").status_code, 400)
        self.assertEqual(self.render("legacy", background=sample_png()).status_code, 400)
        self.provider.assert_not_called()

    def test_provider_failure_is_retryable(self):
        self.upstream.iter_content.return_value = [b"not a PNG"]
        self.assertEqual(self.render("legacy").status_code, 502)
        self.provider.side_effect = Timeout
        self.assertEqual(self.render("v2").status_code, 504)
