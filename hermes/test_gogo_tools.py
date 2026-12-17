"""The gogo-tools plugin forwards every call to the bot and nothing else (#235). Standard library only:
python3 -m unittest discover -s hermes"""
import importlib.util
import inspect
import json
import os
import socket
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

PLUGIN = Path(__file__).with_name("gogo-tools")
NINE = ["finish_turn", "react", "read_recent_messages", "read_site", "search_memory", "send_message", "start_thread",
        "update_memory", "update_note"]
SECRET = "a-fixed-loopback-secret-of-at-least-32-chars"
TURN = "gogo-turn-" + "ab" * 16


def load():
    spec = importlib.util.spec_from_file_location("gogo_tools", PLUGIN / "__init__.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class FakeBot(BaseHTTPRequestHandler):
    """Records each request and answers with the status and body the test set."""
    answer = (200, {"content": "Terkirim.", "error": False})
    seen = []

    def log_message(self, *args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        FakeBot.seen.append({"path": self.path, "headers": dict(self.headers), "body": json.loads(body)})
        status, payload = FakeBot.answer
        data = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class Context:
    def __init__(self):
        self.tools = {}

    def register_tool(self, name, toolset, schema, handler, **extra):
        self.tools[name] = {"toolset": toolset, "schema": schema, "handler": handler, **extra}


class GogoToolsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), FakeBot)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.server.server_address[1]}/hermes/tool"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        FakeBot.seen = []
        FakeBot.answer = (200, {"content": "Terkirim.", "error": False})
        env = mock.patch.dict(os.environ, {"GOGO_BRIDGE_URL": self.url, "GOGO_BRIDGE_SECRET": SECRET})
        env.start()
        self.addCleanup(env.stop)
        self.plugin = load()
        self.ctx = Context()
        self.plugin.register(self.ctx)

    def call(self, tool, args, session_id=TURN):
        return self.ctx.tools[tool]["handler"](args, session_id=session_id)

    def test_it_declares_the_nine_tools_from_the_bots_specs(self):
        self.assertEqual(sorted(self.ctx.tools), NINE)
        manifest = (PLUGIN / "plugin.yaml").read_text(encoding="utf-8")
        for name, tool in self.ctx.tools.items():
            self.assertEqual(tool["toolset"], "gogo-tools")
            self.assertEqual(tool["schema"]["name"], name)
            self.assertEqual(tool["schema"]["parameters"]["type"], "object")
            self.assertIn(f"  - {name}\n", manifest)
        self.assertIn('requires_hermes: "==1.0.4"', manifest)

    def test_a_handler_takes_the_turn_id_as_hermes_passes_it(self):
        parameters = inspect.signature(self.ctx.tools["react"]["handler"]).parameters
        # Hermes passes only the keyword arguments a handler declares; no **kwargs, so nothing else arrives.
        self.assertEqual(list(parameters), ["args", "session_id"])

    def test_it_forwards_the_turn_id_the_tool_and_its_arguments_with_the_secret(self):
        result = self.call("send_message", {"content": "Halo!", "reply_to": "m3"})
        self.assertEqual(result, "Terkirim.")
        [request] = FakeBot.seen
        self.assertEqual(request["path"], "/hermes/tool")
        self.assertEqual(request["body"], {"session_id": TURN, "tool": "send_message",
                                           "args": {"content": "Halo!", "reply_to": "m3"}})
        self.assertEqual(request["headers"]["Authorization"], f"Bearer {SECRET}")
        self.assertEqual(request["headers"]["Content-Type"], "application/json")

    def test_it_sends_no_arguments_but_an_object(self):
        self.call("finish_turn", None)
        self.assertEqual(FakeBot.seen[0]["body"]["args"], {})

    def test_the_bots_error_results_and_refusals_reach_the_model_as_errors(self):
        FakeBot.answer = (200, {"content": "Input react tidak valid.", "error": True})
        self.assertEqual(json.loads(self.call("react", {"emoji": "x"})), {"error": "Input react tidak valid."})
        FakeBot.answer = (403, {"error": "finished_turn", "content": "Tidak dijalankan: giliran sudah selesai."})
        self.assertEqual(json.loads(self.call("react", {"emoji": "👍"})), {"error": "Tidak dijalankan: giliran sudah selesai."})
        FakeBot.answer = (401, {"error": "unauthorized"})
        self.assertEqual(json.loads(self.call("react", {"emoji": "👍"})), {"error": self.plugin.FAILED})
        FakeBot.answer = (200, b"not json")
        self.assertEqual(json.loads(self.call("react", {"emoji": "👍"})), {"error": self.plugin.FAILED})

    def test_an_unreachable_bot_is_a_failed_tool_not_an_exception(self):
        with socket.socket() as unused:
            unused.bind(("127.0.0.1", 0))
            port = unused.getsockname()[1]
        with mock.patch.dict(os.environ, {"GOGO_BRIDGE_URL": f"http://127.0.0.1:{port}/hermes/tool"}):
            self.assertEqual(json.loads(self.call("react", {"emoji": "👍"})), {"error": self.plugin.FAILED})

    def test_it_never_goes_through_a_proxy(self):
        with mock.patch.dict(os.environ, {"HTTP_PROXY": "http://127.0.0.1:9", "http_proxy": "http://127.0.0.1:9",
                                          "NO_PROXY": "", "no_proxy": ""}):
            self.assertEqual(self.call("react", {"emoji": "👍"}), "Terkirim.")
        self.assertEqual(len(FakeBot.seen), 1)


if __name__ == "__main__":
    unittest.main()
