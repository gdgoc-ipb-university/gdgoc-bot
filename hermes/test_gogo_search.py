"""The gogo-search plugin makes one streaming request to Codex's Responses endpoint with web search (#268).
Standard library only, against a local stub and fake Hermes modules: python3 -m unittest discover -s hermes"""
import abc
import importlib.util
import json
import os
import sys
import tempfile
import threading
import time
import types
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

PLUGIN = Path(__file__).with_name("gogo-search")
TOKEN = "codex-access-token-for-tests"
QUERY = "jadwal google i/o 2027"


def load():
    spec = importlib.util.spec_from_file_location("gogo_search", PLUGIN / "__init__.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def citation(url, title="A page"):
    return {"type": "response.output_text.annotation.added",
            "annotation": {"type": "url_citation", "url": url, "title": title, "start_index": 0, "end_index": 1}}


def delta(text):
    return {"type": "response.output_text.delta", "delta": text}


COMPLETED = {"type": "response.completed", "response": {"status": "completed"}}
SEARCHED = {"type": "response.output_item.done", "item": {"type": "web_search_call", "status": "completed"}}


def stream(*events):
    return b"".join(f"event: {event.get('type', 'x')}\ndata: {json.dumps(event)}\n\n".encode() for event in events)


ANSWER = stream(SEARCHED, delta("Google I/O 2027 "), delta("digelar 18–19 Mei."),
                citation("https://io.google/2027/?utm_source=openai"),
                citation("https://blog.google/io-2027?ref=x&utm_source=openai"),
                citation("https://io.google/2027/?utm_source=openai"), COMPLETED)


class FakeCodex(BaseHTTPRequestHandler):
    """Records each request and answers with the statuses and bodies the test set, in turn."""
    answers = []
    delay = 0
    seen = []

    def log_message(self, *args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        FakeCodex.seen.append({"path": self.path, "headers": dict(self.headers), "body": json.loads(body)})
        status, payload = FakeCodex.answers.pop(0) if len(FakeCodex.answers) > 1 else FakeCodex.answers[0]
        try:
            self.send_response(status)
            self.send_header("Content-Type", "text/event-stream" if status == 200 else "application/json")
            self.end_headers()
            for line in payload.splitlines(keepends=True):
                if FakeCodex.delay:
                    time.sleep(FakeCodex.delay)
                self.wfile.write(line)
                self.wfile.flush()
        except OSError:
            pass  # the client gave up first (the timeout tests)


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
        provider = types.ModuleType("agent.web_search_provider")
        provider.WebSearchProvider = FakeWebSearchProvider
        self.modules = {"hermes_cli": types.ModuleType("hermes_cli"), "hermes_cli.auth": auth,
                        "agent": types.ModuleType("agent"), "agent.codex_headers": headers,
                        "agent.web_search_provider": provider}

    def resolve(self, *, force_refresh=False, read_only=False):
        self.resolved.append({"force_refresh": force_refresh, "read_only": read_only})
        if isinstance(self.credentials, Exception):
            raise self.credentials
        return dict(self.credentials)

    def cloudflare_headers(self, access_token, *, base_url):
        self.headers_for.append((access_token, base_url))
        return {"User-Agent": "HermesAgent/1.0.4", "originator": "hermes-agent", "ChatGPT-Account-ID": "acct-test"}


class FakeWebSearchProvider(abc.ABC):
    """The abstract members and capability defaults of Hermes's ``WebSearchProvider``."""

    @property
    @abc.abstractmethod
    def name(self):
        pass

    @abc.abstractmethod
    def is_available(self):
        pass

    def supports_search(self):
        return True

    def supports_extract(self):
        return False


class Context:
    def __init__(self):
        self.providers = []

    def register_web_search_provider(self, provider):
        self.providers.append(provider)


class GogoSearchTests(unittest.TestCase):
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
        FakeCodex.answers = [(200, ANSWER)]
        FakeCodex.delay = 0
        self.home = tempfile.TemporaryDirectory()
        self.addCleanup(self.home.cleanup)
        env = {key: value for key, value in os.environ.items()
               if key.lower() not in ("http_proxy", "https_proxy", "all_proxy", "no_proxy")}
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

    def failed(self, answer, outcome="failed"):
        FakeCodex.answers = [answer]
        self.assertEqual(self.plugin.search(QUERY), {"ok": False, "outcome": outcome}, answer)

    def test_it_searches_once_with_the_fixed_fields_and_hermess_own_identity(self):
        result = self.plugin.search(f"  {QUERY} ")
        self.assertEqual(result["outcome"], "answer")
        [request] = FakeCodex.seen
        self.assertEqual(request["path"], "/backend-api/codex/responses")
        self.assertEqual(request["body"], {
            "model": "gpt-6-luna", "instructions": self.plugin.INSTRUCTIONS,
            "input": [{"role": "user", "content": [{"type": "input_text", "text": QUERY}]}],
            "tools": [{"type": "web_search"}], "store": False, "stream": True})
        headers = {key.lower(): value for key, value in request["headers"].items()}
        self.assertEqual(headers["authorization"], f"Bearer {TOKEN}")
        self.assertEqual(headers["content-type"], "application/json")
        self.assertEqual(headers["accept"], "text/event-stream")
        self.assertEqual(headers["chatgpt-account-id"], "acct-test")
        # Hermes names itself; the plugin never claims to be Codex CLI.
        self.assertEqual(headers["originator"], "hermes-agent")
        self.assertEqual(headers["user-agent"], "HermesAgent/1.0.4")
        self.assertEqual(self.hermes.headers_for, [(TOKEN, self.origin + "/backend-api/codex")])
        self.assertEqual(self.hermes.resolved, [{"force_refresh": False, "read_only": False}])

    def test_it_returns_the_answer_and_each_source_once_without_openais_tracking(self):
        self.assertEqual(self.plugin.search(QUERY), {
            "ok": True, "outcome": "answer", "answer": "Google I/O 2027 digelar 18–19 Mei.",
            "sources": ["https://io.google/2027/", "https://blog.google/io-2027?ref=x"]})

    def test_the_tracking_goes_from_links_in_the_answer_too(self):
        cases = {
            "lihat (https://a.example/x?utm_source=openai).": "lihat (https://a.example/x).",
            "https://a.example/x?utm_source=openai&b=1 dan https://a.example/y?b=1&utm_source=openai&c=2":
                "https://a.example/x?b=1 dan https://a.example/y?b=1&c=2",
            "[a](https://a.example/?utm_source=openai#top)": "[a](https://a.example/#top)",
            "utm_source=openaiish stays": "utm_source=openaiish stays",
        }
        for text, clean in cases.items():
            self.assertEqual(self.plugin.untracked(text), clean, text)

    def test_without_deltas_it_reads_the_finished_message(self):
        message = {"type": "message", "content": [{"type": "output_text", "text": "Jawaban akhir.", "annotations": [
            {"type": "url_citation", "url": "https://docs.example/a?utm_source=openai"}]}]}
        FakeCodex.answers = [(200, stream(SEARCHED, {"type": "response.completed", "response": {
            "output": [{"type": "web_search_call"}, message]}}))]
        self.assertEqual(self.plugin.search(QUERY), {"ok": True, "outcome": "answer", "answer": "Jawaban akhir.",
                                                     "sources": ["https://docs.example/a"]})

    def test_a_done_marker_ends_the_stream_like_completion(self):
        FakeCodex.answers = [(200, stream(delta("Ya.")) + b"data: [DONE]\n\n")]
        self.assertEqual(self.plugin.search(QUERY)["answer"], "Ya.")

    def test_only_http_citations_count_and_at_most_eight(self):
        others = [{"type": "response.output_text.annotation.added", "annotation": {"type": "file_citation", "url": "https://f.example/"}},
                  citation("javascript:alert(1)"), citation("ftp://files.example/a"), citation("https:///nohost"),
                  citation(None), citation("https://long.example/" + "a" * 3000)]
        many = [citation(f"https://site{n}.example/") for n in range(12)]
        FakeCodex.answers = [(200, stream(delta("Ok."), *others, *many, COMPLETED))]
        self.assertEqual(self.plugin.search(QUERY)["sources"], [f"https://site{n}.example/" for n in range(8)])

    def test_the_answer_is_cut_at_its_limit(self):
        self.plugin.MAX_ANSWER_CHARS = 10
        FakeCodex.answers = [(200, stream(delta("0123456"), delta("789abcdef"), COMPLETED))]
        self.assertEqual(self.plugin.search(QUERY)["answer"], "0123456789")

    def test_a_blank_or_overlong_query_is_never_sent(self):
        for query in ["", "   \n", None, 42, "x" * 501]:
            self.assertEqual(self.plugin.search(query), {"ok": False, "outcome": "not_sent"}, query)
        self.assertEqual(FakeCodex.seen, [])

    def test_without_a_codex_sign_in_nothing_is_sent_and_it_asks_for_one(self):
        for credentials in [RuntimeError("no codex credentials"), {"api_key": "", "base_url": self.origin},
                            {"api_key": TOKEN, "base_url": " "}]:
            self.hermes.credentials = credentials
            self.assertEqual(self.plugin.search(QUERY), {"ok": False, "outcome": "signin"})
        self.assertEqual(FakeCodex.seen, [])

    def test_a_rejected_token_is_refreshed_once_and_tried_again(self):
        FakeCodex.answers = [(401, b'{"error": "expired"}'), (200, ANSWER)]
        self.assertEqual(self.plugin.search(QUERY)["outcome"], "answer")
        self.assertEqual(len(FakeCodex.seen), 2)
        self.assertEqual([each["force_refresh"] for each in self.hermes.resolved], [False, True])

    def test_a_sign_in_codex_still_rejects_asks_for_a_new_one(self):
        self.failed((401, b"{}"), "signin")
        self.assertEqual(len(FakeCodex.seen), 2)
        FakeCodex.seen = []
        self.failed((403, b"{}"), "signin")
        self.assertEqual(len(FakeCodex.seen), 1)

    def test_other_errors_fail(self):
        for answer in [(429, b'{"error": "usage limit"}'), (500, b"oops"), (400, b'{"detail": "Bad Request"}')]:
            self.failed(answer)

    def test_a_stream_that_failed_or_never_finished_fails(self):
        for events in [stream(delta("Setengah jawaban")), stream(delta("x"), {"type": "response.failed"}, COMPLETED),
                       stream(delta("x"), {"type": "error", "message": "boom"}),
                       stream(delta("x"), {"type": "response.incomplete"}), stream(SEARCHED, COMPLETED),
                       stream(delta("   "), COMPLETED), b"not an event stream\n", b"data: {broken\n\n"]:
            self.failed((200, events))

    def test_a_stream_past_its_size_limit_fails(self):
        self.plugin.MAX_STREAM_BYTES = len(ANSWER) - 10
        self.failed((200, ANSWER))

    def test_a_stream_past_the_deadline_fails(self):
        self.plugin.DEADLINE_SECONDS = 0.2
        FakeCodex.delay = 0.05
        started = time.monotonic()
        self.failed((200, ANSWER))
        self.assertLess(time.monotonic() - started, 1)

    def test_a_stream_that_goes_quiet_fails(self):
        self.plugin.READ_TIMEOUT_SECONDS = 0.1
        FakeCodex.delay = 0.4
        self.failed((200, ANSWER))

    def test_an_unreachable_endpoint_fails(self):
        self.hermes.credentials["base_url"] = "http://127.0.0.1:9/backend-api/codex"
        self.assertEqual(self.plugin.search(QUERY), {"ok": False, "outcome": "failed"})

    def test_a_proxy_from_the_environment_applies(self):
        self.hermes.credentials["base_url"] = "http://codex.invalid/backend-api/codex"
        with mock.patch.dict(os.environ, {"http_proxy": self.origin, "NO_PROXY": "", "no_proxy": ""}):
            self.assertTrue(self.plugin.search(QUERY)["ok"])
        self.assertEqual(FakeCodex.seen[0]["path"], "http://codex.invalid/backend-api/codex/responses")

    def test_the_logs_name_only_the_outcome_the_status_and_the_sources(self):
        with self.assertLogs(self.plugin.logger, "DEBUG") as logs:
            self.plugin.search(QUERY)
            FakeCodex.answers = [(500, b"secret upstream text")]
            self.plugin.search(QUERY)
        name = self.plugin.logger.name
        self.assertEqual(logs.output, [f"INFO:{name}:gogo-search: answer (HTTP 200, 2 sources)",
                                       f"INFO:{name}:gogo-search: failed (HTTP 500)"])

    def test_nothing_is_written_to_disk(self):
        self.plugin.search(QUERY)
        FakeCodex.answers = [(500, b"{}")]
        self.plugin.search(QUERY)
        self.assertEqual(list(Path(self.home.name).iterdir()), [])

    def test_register_adds_a_provider_hermess_own_web_tools_never_use(self):
        ctx = Context()
        self.plugin.register(ctx)
        [provider] = ctx.providers
        self.assertIsInstance(provider, FakeWebSearchProvider)
        self.assertEqual(provider.name, "gogo-search")
        self.assertFalse(provider.supports_search())
        self.assertFalse(provider.supports_extract())
        self.assertFalse(provider.search(QUERY)["success"])
        self.assertEqual(FakeCodex.seen, [])
        self.assertEqual(provider.gogo_search(QUERY)["outcome"], "answer")

    def test_it_is_available_only_with_a_stored_sign_in_and_without_refreshing(self):
        provider = self.plugin.provider_class()()
        self.assertTrue(provider.is_available())
        self.assertEqual(self.hermes.resolved, [{"force_refresh": False, "read_only": True}])
        self.hermes.credentials = RuntimeError("no codex credentials")
        self.assertFalse(provider.is_available())
        self.assertEqual(FakeCodex.seen, [])

    def test_the_manifest_pins_hermes_and_names_the_provider(self):
        manifest = (PLUGIN / "plugin.yaml").read_text(encoding="utf-8")
        self.assertIn("name: gogo-search\n", manifest)
        self.assertIn("kind: backend\n", manifest)
        self.assertIn('requires_hermes: "==1.0.4"', manifest)
        self.assertIn("provides_web_providers:\n  - gogo-search\n", manifest)


if __name__ == "__main__":
    unittest.main()
