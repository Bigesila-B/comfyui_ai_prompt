"""Backend regressions without a ComfyUI server, GPU or external API calls."""
import base64
import importlib
from io import BytesIO
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch

import numpy as np
from PIL import Image

package = types.ModuleType("ai_prompt_test")
package.__path__ = [str(Path(__file__).resolve().parents[1])]
sys.modules[package.__name__] = package
# Importing routes must not register routes against a real running server.
with patch.dict(sys.modules, {"server": types.ModuleType("server")}):
    nodes = importlib.import_module("ai_prompt_test.nodes")


class FakeTensor:
    def __init__(self, pixels):
        self.pixels = pixels

    def detach(self):
        return self

    def float(self):
        return self

    def cpu(self):
        return self

    def numpy(self):
        return self.pixels


class NodeTests(unittest.TestCase):
    def execute(self, **changes):
        options = dict(provider="OpenAI Chat", url="https://example.invalid/v1",
                       api_key="fake", model="test", system_template="template",
                       question="describe", result="", encode_clip=False,
                       direct_mode=False, images="[]")
        return nodes.AIChatPrompt().execute(**(options | changes))

    @patch.object(nodes, "send_chat", return_value="generated")
    def test_upstream_batch_and_uploaded_images_reach_model(self, send):
        batch = np.array([[[[1, 0, 0]]], [[[0, 0.5, 1]]]], dtype=np.float32)
        uploaded = "data:image/png;base64,uploaded"
        self.assertEqual(self.execute(image=FakeTensor(batch), images='["' + uploaded + '"]'), ("generated", None))
        request = send.call_args.args[0]
        self.assertEqual(request.system, "template")
        self.assertEqual(len(request.image_data_urls), 3)
        for url, expected in zip(request.image_data_urls, [(255, 0, 0), (0, 128, 255)]):
            with Image.open(BytesIO(base64.b64decode(url.split(",", 1)[1]))) as image:
                self.assertEqual(image.getpixel((0, 0)), expected)
        self.assertEqual(request.image_data_urls[2], uploaded)

    @patch.object(nodes, "send_chat")
    def test_missing_clip_fails_before_model_request(self, send):
        with self.assertRaisesRegex(ValueError, "CLIP input is required"):
            self.execute(encode_clip=True)
        send.assert_not_called()

    @patch.object(nodes, "send_chat")
    def test_reviewed_text_is_encoded_without_model_request(self, send):
        clip = unittest.mock.Mock()
        clip.tokenize.return_value = "tokens"
        clip.encode_from_tokens_scheduled.return_value = [["conditioning"]]
        self.assertEqual(self.execute(result=" edited prompt ", encode_clip=True, clip=clip),
                         ("edited prompt", [["conditioning"]]))
        clip.tokenize.assert_called_once_with("edited prompt")
        clip.encode_from_tokens_scheduled.assert_called_once_with("tokens")
        send.assert_not_called()

    def test_grayscale_alpha_clipping_and_invalid_tensor(self):
        for channels in (1, 4):
            urls = nodes.tensor_image_data_urls(FakeTensor(np.ones((1, 2, 2, channels)) * 2))
            with Image.open(BytesIO(base64.b64decode(urls[0].split(",", 1)[1]))) as image:
                self.assertEqual(image.size, (2, 2))
                self.assertEqual(np.asarray(image).max(), 255)
        with self.assertRaisesRegex(ValueError, "IMAGE"):
            nodes.tensor_image_data_urls(FakeTensor(np.zeros((2, 2))))


if __name__ == "__main__":
    unittest.main()

