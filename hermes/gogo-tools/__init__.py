"""gogo-tools: Gogo's nine tools for Hermes, run by gdgoc-bot (#235, ADR 0032).

Each tool only forwards its call to the bot's loopback endpoint: the turn id Hermes gives the
handler as ``session_id``, the tool's name and its arguments, with the fixed secret from
``GOGO_BRIDGE_SECRET``. The bot looks the turn's capability up, runs the tool with its own checks
and answers with what the model reads back. Nothing else: no request metadata, no Hermes
internals, no state. The schemas come from the bot's tool specs (``tools.json``).
"""

import json
import os
import urllib.error
import urllib.request
from pathlib import Path

TOOLSET = "gogo-tools"
DEFAULT_URL = "http://127.0.0.1:3111/hermes/tool"
# Longer than the bot's own wait for one message (60 s), so the bot ends a call, not the plugin.
TIMEOUT_SECONDS = 75
# What the model reads when the bot can't be reached or answers nothing it can read.
FAILED = "Alat ini gagal dijalankan."
SCHEMAS = json.loads(Path(__file__).with_name("tools.json").read_text(encoding="utf-8"))

# Never through a proxy from the environment: the call and its secret stay on this host.
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _error(text):
    return json.dumps({"error": text or FAILED}, ensure_ascii=False)


def forward(tool, args, session_id):
    """Sends one call to the bot and returns what the model reads: the bot's text, or an error."""
    url = os.environ.get("GOGO_BRIDGE_URL") or DEFAULT_URL
    secret = os.environ.get("GOGO_BRIDGE_SECRET", "")
    body = json.dumps({"session_id": session_id, "tool": tool, "args": args if isinstance(args, dict) else {}}).encode()
    request = urllib.request.Request(url, data=body, method="POST", headers={
        "Content-Type": "application/json", "Authorization": f"Bearer {secret}"})
    try:
        with _OPENER.open(request, timeout=TIMEOUT_SECONDS) as response:
            payload = json.loads(response.read() or b"{}")
    except urllib.error.HTTPError as refused:
        # A refusal carries the text for the model, such as a closed tool or a finished turn.
        try:
            payload = json.loads(refused.read() or b"{}")
        except ValueError:
            payload = {}
        content = payload.get("content") if isinstance(payload, dict) else None
        return _error(content if isinstance(content, str) else None)
    except (OSError, ValueError):
        return _error(None)
    content = payload.get("content") if isinstance(payload, dict) else None
    if not isinstance(content, str):
        return _error(None)
    return _error(content) if payload.get("error") else content


def _handler(tool):
    # Hermes passes only the keyword arguments a handler declares: here, the turn id.
    def handle(args, session_id=None):
        return forward(tool, args, session_id)

    return handle


def register(ctx):
    for schema in SCHEMAS:
        ctx.register_tool(name=schema["name"], toolset=TOOLSET, schema=schema, handler=_handler(schema["name"]),
                          description=schema["description"])
