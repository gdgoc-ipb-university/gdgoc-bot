"""The gogo-image plugin makes one request to Codex's Images endpoint and keeps the image in memory (#250).
Standard library only, against a local stub and fake Hermes modules: python3 -m unittest discover -s hermes"""
import abc
import base64
import importlib.util
import json
import os
import sys
import tempfile
import threading
import time
import types
import unittest
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

PLUGIN = Path(__file__).with_name("gogo-image")
TOKEN = "codex-access-token-for-tests"
PROMPT = "a red panda reading a book under a banyan tree"
PNG = b"\x89PNG\r\n\x1a\n" + b"\0" * 24
JPEG = b"\xff\xd8\xff\xe0" + b"\0" * 24
WEBP = b"RIFF\0\0\0\0WEBPVP8 " + b"\0" * 24
REFERENCE = "data:image/png;base64," + base64.b64encode(PNG).decode()


def load():
    spec = importlib.util.spec_from_file_location("gogo_image", PLUGIN / "__init__.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def images(raw):
    return {"created": 1, "data": [{"b64_json": base64.b64encode(raw).decode()}]}


class FakeCodex(BaseHTTPRequestHandler):
    """Records each request and answers with the status and body the test set."""
    answer = (200, images(PNG))
    delay = 0
    seen = []

    def log_message(self, *args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        FakeCodex.seen.append({"method": "POST", "path": self.path, "headers": dict(self.headers),
                               "body": json.loads(body)})
        if FakeCodex.delay:
            time.sleep(FakeCodex.delay)
        status, payload = FakeCodex.answer
        data = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except OSError:
            pass  # the client gave up first (the timeout test)


class Hermes:
    """Fakes of the three Hermes modules the plugin uses: the Codex sign-in, its headers and the provider API."""

    def __init__(self, base_url):
        self.credentials = {"api_key": TOKEN, "base_url": base_url}
        self.resolved = []
        self.headers_for = []
        auth = types.ModuleType("hermes_cli.auth")
        auth.resolve_codex_runtime_credentials = self.resolve
        headers = types.ModuleType("agent.codex_headers")
        headers.codex_cloudflare_headers = self.cloudflare_headers
        provider = types.ModuleType("agent.image_gen_provider")
        provider.ImageGenProvider = FakeImageGenProvider
        provider.success_response = lambda **fields: {"success": True, **fields}
        provider.error_response = lambda **fields: {"success": False, "image": None, **fields}
        self.modules = {"hermes_cli": types.ModuleType("hermes_cli"), "hermes_cli.auth": auth,
                        "agent": types.ModuleType("agent"), "agent.codex_headers": headers,
                        "agent.image_gen_provider": provider}

    def resolve(self, *, force_refresh=False, read_only=False):
        self.resolved.append({"read_only": read_only})
        if isinstance(self.credentials, Exception):
            raise self.credentials
        return dict(self.credentials)

    def cloudflare_headers(self, access_token, *, base_url):
        self.headers_for.append((access_token, base_url))
        return {"User-Agent": "HermesAgent/1.0.4", "originator": "hermes-agent", "ChatGPT-Account-ID": "acct-test"}


class FakeImageGenProvider(abc.ABC):
    """The abstract members of Hermes's ``ImageGenProvider`` (via ``CatalogProviderBase``)."""

    @property
    @abc.abstractmethod
    def name(self):
        pass

    @abc.abstractmethod
    def generate(self, prompt, aspect_ratio="landscape", *, image_url=None, reference_image_urls=None, **kwargs):
        pass


class Context:
    def __init__(self):
        self.providers = []

    def register_image_gen_provider(self, provider):
        self.providers.append(provider)


class GogoImageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), FakeCodex)
        threading.Thread(target=cls.server.serve_forever, args=(0.05,), daemon=True).start()
        cls.origin = f"http://127.0.0.1:{cls.server.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        FakeCodex.seen = []
        FakeCodex.answer = (200, images(PNG))
        FakeCodex.delay = 0
        self.home = tempfile.TemporaryDirectory()
        self.addCleanup(self.home.cleanup)
        env = {key: value for key, value in os.environ.items()
               if key.lower() not in ("http_proxy", "https_proxy", "all_proxy", "no_proxy", "gogo_image_quality")}
        env.update({"HERMES_HOME": self.home.name, "NO_PROXY": "127.0.0.1", "no_proxy": "127.0.0.1"})
        patch = mock.patch.dict(os.environ, env, clear=True)
        patch.start()
        self.addCleanup(patch.stop)
        cwd = os.getcwd()
        os.chdir(self.home.name)
        self.addCleanup(os.chdir, cwd)
        self.hermes = Hermes(self.origin + "/backend-api/codex/")
        modules = mock.patch.dict(sys.modules, self.hermes.modules)
        modules.start()
        self.addCleanup(modules.stop)
        self.plugin = load()

    def make(self, prompt=PROMPT, aspect="square", reference=None):
        return self.plugin.make_image(prompt, aspect, reference)

    def assert_not_sent(self, result):
        self.assertEqual(result, {"ok": False, "outcome": "not_sent"})
        self.assertEqual(FakeCodex.seen, [])

    def test_it_asks_for_one_image_with_the_fixed_fields_and_hermess_own_identity(self):
        result = self.make()
        self.assertEqual(result, {"ok": True, "image": base64.b64encode(PNG).decode(), "mime": "image/png"})
        [request] = FakeCodex.seen
        self.assertEqual(request["method"], "POST")
        self.assertEqual(request["path"], "/backend-api/codex/images/generations")
        self.assertEqual(request["body"], {"prompt": PROMPT, "model": "gpt-image-2", "n": 1, "quality": "medium",
                                           "size": "1024x1024", "background": "opaque"})
        headers = {key.lower(): value for key, value in request["headers"].items()}
        self.assertEqual(headers["authorization"], f"Bearer {TOKEN}")
        self.assertEqual(headers["content-type"], "application/json")
        self.assertEqual(headers["chatgpt-account-id"], "acct-test")
        self.assertEqual(uuid.UUID(headers["x-codex-image-turn-id"]).version, 4)
        # Hermes names itself; the plugin never claims to be Codex CLI.
        self.assertEqual(headers["originator"], "hermes-agent")
        self.assertEqual(headers["user-agent"], "HermesAgent/1.0.4")
        self.assertEqual(self.hermes.headers_for, [(TOKEN, self.origin + "/backend-api/codex")])
        self.assertEqual(self.hermes.resolved, [{"read_only": False}])

    def test_each_image_gets_its_own_turn_id(self):
        self.make()
        self.make()
        ids = {value for request in FakeCodex.seen for key, value in request["headers"].items()
               if key.lower() == "x-codex-image-turn-id"}
        self.assertEqual(len(ids), 2)

    def test_the_size_follows_the_aspect_and_an_unknown_one_is_square(self):
        for aspect, size in [("landscape", "1536x1024"), ("portrait", "1024x1536"), ("square", "1024x1024"),
                             ("panorama", "1024x1024"), (None, "1024x1024")]:
            self.make(aspect=aspect)
            self.assertEqual(FakeCodex.seen[-1]["body"]["size"], size, aspect)

    def test_the_quality_comes_from_the_environment_and_anything_else_is_medium(self):
        for value, sent in [("low", "low"), ("high", "high"), ("medium", "medium"), ("ultra", "medium"), ("", "medium")]:
            with mock.patch.dict(os.environ, {"GOGO_IMAGE_QUALITY": value}):
                self.make()
            self.assertEqual(FakeCodex.seen[-1]["body"]["quality"], sent, value)

    def test_a_reference_image_goes_to_the_edit_endpoint(self):
        result = self.make(reference=REFERENCE)
        self.assertTrue(result["ok"])
        [request] = FakeCodex.seen
        self.assertEqual(request["path"], "/backend-api/codex/images/edits")
        self.assertEqual(request["body"], {"prompt": PROMPT, "model": "gpt-image-2", "n": 1, "quality": "medium",
                                           "size": "1024x1024", "background": "opaque",
                                           "images": [{"image_url": REFERENCE}]})

    def test_a_reference_that_is_not_an_inline_image_is_never_sent(self):
        for reference in ["https://example.com/cat.png", "/etc/passwd", "file:///tmp/cat.png",
                          "data:image/svg+xml;base64," + base64.b64encode(b"<svg/>").decode(),
                          "data:image/png," + "plain", "data:image/png;base64,not base64!", "data:image/png;base64,",
                          "", 42]:
            self.assert_not_sent(self.make(reference=reference))

    def test_an_oversize_reference_is_never_sent(self):
        self.plugin.MAX_REFERENCE_BYTES = len(PNG) - 1
        self.assert_not_sent(self.make(reference=REFERENCE))

    def test_a_blank_prompt_is_never_sent(self):
        for prompt in ["", "   \n", None]:
            self.assert_not_sent(self.make(prompt=prompt))

    def test_without_a_codex_sign_in_nothing_is_sent_and_it_asks_for_one(self):
        for credentials in [RuntimeError("no codex credentials"), {"api_key": "", "base_url": self.origin},
                            {"api_key": TOKEN, "base_url": ""}]:
            self.hermes.credentials = credentials
            self.assertEqual(self.make(), {"ok": False, "outcome": "signin"})
        self.assertEqual(FakeCodex.seen, [])

    def test_a_rejected_sign_in_asks_for_a_new_one(self):
        for status in (401, 403):
            FakeCodex.answer = (status, {"error": {"message": "token expired"}})
            self.assertEqual(self.make(), {"ok": False, "outcome": "signin"})

    def test_the_safety_systems_400_is_a_refusal(self):
        for error in [{"code": "moderation_blocked", "message": "blocked"},
                      {"code": "content_policy_violation", "message": "no"},
                      {"message": "Your request was rejected as a result of our safety system."}]:
            FakeCodex.answer = (400, {"error": error})
            self.assertEqual(self.make(), {"ok": False, "outcome": "refused"}, error)

    def test_other_errors_fail(self):
        for answer in [(400, {"error": {"code": "invalid_value", "message": "bad size"}}), (400, b"not json"),
                       (429, {"error": {"code": "moderation_blocked"}}), (500, {"error": {"message": "oops"}}),
                       (202, images(PNG))]:
            FakeCodex.answer = answer
            self.assertEqual(self.make(), {"ok": False, "outcome": "failed"}, answer)

    def test_an_answer_without_a_png_jpeg_or_webp_image_fails(self):
        for payload in [images(b"GIF89a" + b"\0" * 16), images(b""), {"data": [{"b64_json": "%%%"}]}, {"data": []},
                        {"data": [{"url": "https://example.com/a.png"}]}, [], b"not json"]:
            FakeCodex.answer = (200, payload)
            self.assertEqual(self.make(), {"ok": False, "outcome": "failed"}, payload)

    def test_it_returns_jpeg_and_webp_with_their_type(self):
        for raw, mime in [(JPEG, "image/jpeg"), (WEBP, "image/webp")]:
            FakeCodex.answer = (200, images(raw))
            self.assertEqual(self.make(), {"ok": True, "image": base64.b64encode(raw).decode(), "mime": mime})

    def test_an_oversize_image_fails(self):
        self.plugin.MAX_IMAGE_BYTES = len(PNG) - 1
        self.assertEqual(self.make(), {"ok": False, "outcome": "failed"})

    def test_a_slow_answer_times_out_as_failed(self):
        self.plugin.TIMEOUT_SECONDS = 0.1
        FakeCodex.delay = 0.4
        self.assertEqual(self.make(), {"ok": False, "outcome": "failed"})

    def test_an_unreachable_endpoint_fails(self):
        self.hermes.credentials["base_url"] = "http://127.0.0.1:9/backend-api/codex"
        self.assertEqual(self.make(), {"ok": False, "outcome": "failed"})

    def test_a_proxy_from_the_environment_applies(self):
        self.hermes.credentials["base_url"] = "http://codex.invalid/backend-api/codex"
        with mock.patch.dict(os.environ, {"http_proxy": self.origin, "NO_PROXY": "", "no_proxy": ""}):
            self.assertTrue(self.make()["ok"])
        self.assertEqual(FakeCodex.seen[0]["path"], "http://codex.invalid/backend-api/codex/images/generations")

    def test_the_logs_name_only_the_outcome_and_status(self):
        with self.assertLogs(self.plugin.logger, "DEBUG") as logs:
            self.make(reference=REFERENCE)
            FakeCodex.answer = (400, {"error": {"code": "moderation_blocked", "message": "secret upstream text"}})
            self.make()
        self.assertEqual(logs.output, [f"INFO:{self.plugin.logger.name}:gogo-image: image (HTTP 200)",
                                       f"INFO:{self.plugin.logger.name}:gogo-image: refused (HTTP 400)"])

    def test_nothing_is_written_to_disk(self):
        self.make()
        self.make(reference=REFERENCE)
        FakeCodex.answer = (500, {})
        self.make()
        self.assertEqual(list(Path(self.home.name).iterdir()), [])

    def test_register_adds_one_provider_hermes_can_look_up(self):
        ctx = Context()
        self.plugin.register(ctx)
        [provider] = ctx.providers
        self.assertIsInstance(provider, FakeImageGenProvider)
        self.assertEqual(provider.name, "gogo-image")
        self.assertEqual(provider.capabilities(), {"modalities": ["text", "image"], "max_reference_images": 1})
        self.assertEqual(provider.list_models(), [{"id": "gpt-image-2", "display": "GPT Image 2"}])
        self.assertEqual(FakeCodex.seen, [])

    def test_it_is_available_only_with_a_stored_sign_in_and_without_refreshing(self):
        provider = self.plugin.provider_class()()
        self.assertTrue(provider.is_available())
        self.assertEqual(self.hermes.resolved, [{"read_only": True}])
        self.hermes.credentials = RuntimeError("no codex credentials")
        self.assertFalse(provider.is_available())
        self.assertEqual(FakeCodex.seen, [])

    def test_the_provider_returns_the_image_as_a_data_url(self):
        provider = self.plugin.provider_class()()
        result = provider.generate(PROMPT, "portrait")
        self.assertEqual(result, {"success": True, "image": "data:image/png;base64," + base64.b64encode(PNG).decode(),
                                  "model": "gpt-image-2", "prompt": PROMPT, "aspect_ratio": "portrait",
                                  "provider": "gogo-image", "modality": "text"})
        result = provider.generate(PROMPT, "landscape", image_url=REFERENCE, reference_image_urls=None, upscale=True)
        self.assertEqual((result["success"], result["modality"]), (True, "image"))
        self.assertEqual([request["path"].rsplit("/", 1)[1] for request in FakeCodex.seen], ["generations", "edits"])

    def test_the_provider_reports_the_outcome_as_the_error_type(self):
        provider = self.plugin.provider_class()()
        FakeCodex.answer = (400, {"error": {"code": "moderation_blocked", "message": "no"}})
        result = provider.generate(PROMPT)
        self.assertEqual((result["success"], result["image"], result["error_type"], result["provider"]),
                         (False, None, "refused", "gogo-image"))
        self.assertEqual(result["error"], self.plugin.ERRORS["refused"])
        self.assertEqual(provider.generate(PROMPT, image_url="https://example.com/a.png")["error_type"], "not_sent")

    def test_the_manifest_pins_hermes_and_names_the_quality_setting(self):
        manifest = (PLUGIN / "plugin.yaml").read_text(encoding="utf-8")
        self.assertIn("name: gogo-image\n", manifest)
        self.assertIn("kind: backend\n", manifest)
        self.assertIn('requires_hermes: "==1.0.4"', manifest)
        self.assertIn("  - GOGO_IMAGE_QUALITY\n", manifest)


if __name__ == "__main__":
    unittest.main()
