"""The gogo-tools plugin forwards every call to the bot and nothing else (#235). Standard library only:
python3 -m unittest discover -s hermes"""
import importlib.util
import inspect
import json
import os
import socket
import sys
import threading
import types
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

PLUGIN = Path(__file__).with_name("gogo-tools")
TOOLS = ["finish_turn", "generate_image", "react", "read_recent_messages", "read_site", "search_memory", "send_message",
         "start_thread", "update_memory", "update_note", "web_search"]
SECRET = "a-fixed-loopback-secret-of-at-least-32-chars"
TURN = "gogo-turn-" + "ab" * 16


def load():
    spec = importlib.util.spec_from_file_location("gogo_tools", PLUGIN / "__init__.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class FakeBot(BaseHTTPRequestHandler):
    """Records each request and answers with the status and body the test set, by path when it set one."""
    answer = (200, {"content": "Terkirim.", "error": False})
    answers = {}
    seen = []

    def log_message(self, *args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        FakeBot.seen.append({"path": self.path, "headers": dict(self.headers), "body": json.loads(body)})
        status, payload = FakeBot.answers.get(self.path, FakeBot.answer)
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


class BridgeCase(unittest.TestCase):
    """The plugin, registered, against a fake bot on loopback."""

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
        FakeBot.answers = {}
        env = mock.patch.dict(os.environ, {"GOGO_BRIDGE_URL": self.url, "GOGO_BRIDGE_SECRET": SECRET})
        env.start()
        self.addCleanup(env.stop)
        self.plugin = load()
        self.ctx = Context()
        self.plugin.register(self.ctx)

    def call(self, tool, args, session_id=TURN):
        return self.ctx.tools[tool]["handler"](args, session_id=session_id)


class GogoToolsTests(BridgeCase):
    def test_it_declares_the_tools_from_the_bots_specs(self):
        self.assertEqual(sorted(self.ctx.tools), TOOLS)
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


class Provider:
    """gogo-image as Hermes would hand it over: records each request and answers with what the test set."""

    def __init__(self, result):
        self.result = result
        self.calls = []

    def generate(self, prompt, aspect_ratio="square", *, image_url=None, **kwargs):
        self.calls.append({"prompt": prompt, "aspect": aspect_ratio, "image_url": image_url})
        if isinstance(self.result, Exception):
            raise self.result
        return self.result


GRANT = {"id": "c" * 32, "prompt": "a cat reading a book", "aspect": "portrait"}
POSTED = "Gambar terkirim sebagai balasan pesannya."


class GenerateImageTests(BridgeCase):
    """generate_image (#251): a grant from the bot, gogo-image makes it, the outcome goes back to the bot."""

    def setUp(self):
        super().setUp()
        self.provider = Provider({"success": True, "image": "data:image/png;base64,iVBORw0KGgo=", "provider": "gogo-image"})
        registry = types.ModuleType("agent.image_gen_registry")
        registry.get_provider = lambda name: self.provider if name == "gogo-image" else None
        modules = mock.patch.dict(sys.modules, {"agent": types.ModuleType("agent"), "agent.image_gen_registry": registry})
        modules.start()
        self.addCleanup(modules.stop)
        FakeBot.answers = {"/hermes/tool": (200, {"content": "Gambar sedang dibuat.", "error": False, "grant": GRANT}),
                           "/hermes/image": (200, {"content": POSTED, "error": False})}

    def draw(self, args=None):
        return self.call("generate_image", args or {"prompt": "a cat reading a book", "aspect": "portrait"})

    def test_it_is_offered_only_while_gogo_image_is_loaded(self):
        check = self.ctx.tools["generate_image"]["check_fn"]
        self.assertTrue(check())
        self.provider = None
        self.assertFalse(check())
        self.assertNotIn("check_fn", self.ctx.tools["react"])

    def test_it_makes_what_the_grant_says_and_brings_the_image_back(self):
        self.assertEqual(self.draw({"prompt": "anything the model wrote"}), POSTED)
        # The bot's approved prompt, not the model's arguments.
        self.assertEqual(self.provider.calls, [{"prompt": GRANT["prompt"], "aspect": "portrait", "image_url": None}])
        ask, back = FakeBot.seen
        self.assertEqual((ask["path"], ask["body"]["tool"]), ("/hermes/tool", "generate_image"))
        self.assertEqual(back["path"], "/hermes/image")
        self.assertEqual(back["body"], {"session_id": TURN, "grant": GRANT["id"], "outcome": "image", "mime": "image/png",
                                        "image": "iVBORw0KGgo="})
        self.assertEqual(back["headers"]["Authorization"], f"Bearer {SECRET}")

    def test_an_edit_sends_the_bots_reference(self):
        reference = "data:image/jpeg;base64,/9j/4AAQ"
        FakeBot.answers["/hermes/tool"] = (200, {"content": "", "error": False, "grant": {**GRANT, "reference": reference}})
        self.draw()
        self.assertEqual(self.provider.calls[0]["image_url"], reference)

    def test_a_refusal_makes_nothing(self):
        FakeBot.answers["/hermes/tool"] = (200, {"content": "Tidak dibuat: jatah gambar server hari ini sudah habis.",
                                                 "error": True})
        self.assertEqual(json.loads(self.draw()), {"error": "Tidak dibuat: jatah gambar server hari ini sudah habis."})
        FakeBot.answers["/hermes/tool"] = (403, {"error": "tool_not_allowed", "content": "Alat ini tidak tersedia di pesan ini."})
        self.assertEqual(json.loads(self.draw()), {"error": "Alat ini tidak tersedia di pesan ini."})
        self.assertEqual(self.provider.calls, [])
        self.assertEqual([request["path"] for request in FakeBot.seen], ["/hermes/tool", "/hermes/tool"])

    def test_each_outcome_without_an_image_goes_back_without_one(self):
        cases = [(Provider({"success": False, "image": None, "error_type": "refused"}), "refused"),
                 (Provider({"success": False, "image": None, "error_type": "signin"}), "signin"),
                 (Provider({"success": False, "image": None, "error_type": "something new"}), "failed"),
                 (Provider(RuntimeError("boom")), "failed"),
                 (None, "not_sent")]
        FakeBot.answers["/hermes/image"] = (200, {"content": "Tidak dibuat.", "error": True})
        for provider, outcome in cases:
            FakeBot.seen = []
            self.provider = provider
            self.assertEqual(json.loads(self.draw()), {"error": "Tidak dibuat."})
            self.assertEqual(FakeBot.seen[-1]["body"], {"session_id": TURN, "grant": GRANT["id"], "outcome": outcome})


class Searcher:
    """gogo-search as Hermes would hand it over: records each query and answers with what the test set."""

    def __init__(self, result):
        self.result = result
        self.queries = []

    def gogo_search(self, query):
        self.queries.append(query)
        if isinstance(self.result, Exception):
            raise self.result
        return self.result


SEARCH_GRANT = {"id": "d" * 32, "query": "rilis python 3.15"}
FOUND = "<hasil_web>Python 3.15 rilis Oktober.</hasil_web>"


class WebSearchTests(BridgeCase):
    """web_search (#269): a grant from the bot, gogo-search runs it, the outcome goes back to the bot."""

    def setUp(self):
        super().setUp()
        self.searcher = Searcher({"ok": True, "outcome": "answer", "answer": "Python 3.15 rilis Oktober.",
                                  "sources": ["https://www.python.org/downloads/", 42]})
        registry = types.ModuleType("agent.web_search_registry")
        registry.get_provider = lambda name: self.searcher if name == "gogo-search" else None
        modules = mock.patch.dict(sys.modules, {"agent": types.ModuleType("agent"), "agent.web_search_registry": registry})
        modules.start()
        self.addCleanup(modules.stop)
        FakeBot.answers = {"/hermes/tool": (200, {"content": "Sedang mencari.", "error": False, "grant": SEARCH_GRANT}),
                           "/hermes/search": (200, {"content": FOUND, "error": False})}

    def search(self, args=None):
        return self.call("web_search", args or {"query": "rilis python 3.15"})

    def test_it_is_offered_only_while_gogo_search_is_loaded(self):
        check = self.ctx.tools["web_search"]["check_fn"]
        self.assertTrue(check())
        self.searcher = None
        self.assertFalse(check())

    def test_it_searches_what_the_grant_says_and_brings_the_answer_back(self):
        self.assertEqual(self.search({"query": "anything the model wrote"}), FOUND)
        # The bot's approved query, not the model's arguments.
        self.assertEqual(self.searcher.queries, [SEARCH_GRANT["query"]])
        ask, back = FakeBot.seen
        self.assertEqual((ask["path"], ask["body"]["tool"]), ("/hermes/tool", "web_search"))
        self.assertEqual(back["path"], "/hermes/search")
        self.assertEqual(back["body"], {"session_id": TURN, "grant": SEARCH_GRANT["id"], "outcome": "answer",
                                        "answer": "Python 3.15 rilis Oktober.",
                                        "sources": ["https://www.python.org/downloads/"]})
        self.assertEqual(back["headers"]["Authorization"], f"Bearer {SECRET}")

    def test_a_refusal_searches_nothing(self):
        FakeBot.answers["/hermes/tool"] = (200, {"content": "Tidak dicari: jatah pencarian internet server hari ini sudah habis.",
                                                 "error": True})
        self.assertEqual(json.loads(self.search()), {"error": "Tidak dicari: jatah pencarian internet server hari ini sudah habis."})
        FakeBot.answers["/hermes/tool"] = (200, {"content": "Sedang mencari.", "error": False, "grant": {"id": "x"}})
        self.assertEqual(self.search(), "Sedang mencari.")
        self.assertEqual(self.searcher.queries, [])
        self.assertEqual([request["path"] for request in FakeBot.seen], ["/hermes/tool", "/hermes/tool"])

    def test_each_outcome_without_an_answer_goes_back_without_one(self):
        cases = [(Searcher({"ok": False, "outcome": "signin"}), "signin"),
                 (Searcher({"ok": False, "outcome": "not_sent"}), "not_sent"),
                 (Searcher({"ok": False, "outcome": "something new"}), "failed"),
                 (Searcher({"ok": True, "outcome": "answer"}), "failed"),
                 (Searcher(RuntimeError("boom")), "failed"),
                 (None, "not_sent")]
        FakeBot.answers["/hermes/search"] = (200, {"content": "Tidak ada hasil.", "error": True})
        for searcher, outcome in cases:
            FakeBot.seen = []
            self.searcher = searcher
            self.assertEqual(json.loads(self.search()), {"error": "Tidak ada hasil."})
            self.assertEqual(FakeBot.seen[-1]["body"], {"session_id": TURN, "grant": SEARCH_GRANT["id"], "outcome": outcome})


if __name__ == "__main__":
    unittest.main()
