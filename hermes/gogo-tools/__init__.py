"""gogo-tools: Gogo's tools for Hermes, run by gdgoc-bot (#235, ADR 0032).

Each tool only forwards its call to the bot's loopback endpoint: the turn id Hermes gives the
handler as ``session_id``, the tool's name and its arguments, with the fixed secret from
``GOGO_BRIDGE_SECRET``. The bot looks the turn's capability up, runs the tool with its own checks
and answers with what the model reads back. Nothing else: no request metadata, no Hermes
internals, no state. The schemas come from the bot's tool specs (``tools.json``).

``generate_image`` (#251, ADR 0033) takes one step more. The bot answers its call with a
single-use grant when the turn and the caps allow an image; this plugin then has the
``gogo-image`` provider make exactly what the grant says, in this process, and brings back the
grant, the outcome and the image to the bot, which posts it. The model reads only the bot's text.
The tool is offered only while ``gogo-image`` is loaded.

``web_search`` (#269, ADR 0034) goes the same way: a grant for the query the bot approved,
``gogo-search`` runs exactly that, and the outcome, answer and sources go back to the bot, whose
answer is what the model reads. It is offered only while ``gogo-search`` is loaded.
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
IMAGE_TOOL = "generate_image"
IMAGE_PROVIDER = "gogo-image"
OUTCOMES = ("refused", "failed", "signin", "not_sent")
SEARCH_TOOL = "web_search"
SEARCH_PROVIDER = "gogo-search"
SEARCH_OUTCOMES = ("failed", "signin", "not_sent")

# Never through a proxy from the environment: the call and its secret stay on this host.
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _error(text):
    return json.dumps({"error": text or FAILED}, ensure_ascii=False)


def _bridge_url(path):
    """The bot's endpoint: the tool calls' URL, or its sibling ``/image`` for an image coming back."""
    url = os.environ.get("GOGO_BRIDGE_URL") or DEFAULT_URL
    return url if path == "tool" else url.rsplit("/", 1)[0] + "/" + path


def _post(path, body):
    """Sends one request to the bot; its JSON answer, or None when it can't be read."""
    secret = os.environ.get("GOGO_BRIDGE_SECRET", "")
    request = urllib.request.Request(_bridge_url(path), data=json.dumps(body).encode(), method="POST", headers={
        "Content-Type": "application/json", "Authorization": f"Bearer {secret}"})
    try:
        with _OPENER.open(request, timeout=TIMEOUT_SECONDS) as response:
            payload = json.loads(response.read() or b"{}")
    except urllib.error.HTTPError as refused:
        # A refusal carries the text for the model, such as a closed tool or a finished turn.
        try:
            payload = json.loads(refused.read() or b"{}")
        except ValueError:
            return None
        return {"content": payload.get("content"), "error": True} if isinstance(payload, dict) else None
    except (OSError, ValueError):
        return None
    return payload if isinstance(payload, dict) else None


def _answer(payload):
    """What the model reads of the bot's answer: its text, or an error."""
    content = payload.get("content") if payload else None
    if not isinstance(content, str):
        return _error(None)
    return _error(content) if payload.get("error") else content


def forward(tool, args, session_id):
    """Sends one call to the bot and returns what the model reads: the bot's text, or an error."""
    return _answer(_post("tool", {"session_id": session_id, "tool": tool, "args": args if isinstance(args, dict) else {}}))


def _image_provider():
    """The ``gogo-image`` provider, when Hermes has it loaded."""
    try:
        from agent.image_gen_registry import get_provider

        return get_provider(IMAGE_PROVIDER)
    except Exception:
        return None


def _made(provider, grant):
    """What ``gogo-image`` made of the grant: the outcome and, for an image, its base64 and type."""
    if provider is None:
        return {"outcome": "not_sent"}
    try:
        result = provider.generate(grant["prompt"], grant["aspect"], image_url=grant.get("reference"))
    except Exception:
        # It may have reached OpenAI before it failed.
        return {"outcome": "failed"}
    image = result.get("image") if isinstance(result, dict) and result.get("success") else None
    if isinstance(image, str) and image.startswith("data:") and ";base64," in image:
        mime, data = image[len("data:"):].split(";base64,", 1)
        return {"outcome": "image", "mime": mime, "image": data}
    outcome = result.get("error_type") if isinstance(result, dict) else None
    return {"outcome": outcome if outcome in OUTCOMES else "failed"}


def generate_image(args, session_id):
    """Asks the bot for a grant, has ``gogo-image`` make it, and brings the outcome back to the bot."""
    payload = _post("tool", {"session_id": session_id, "tool": IMAGE_TOOL, "args": args if isinstance(args, dict) else {}})
    grant = payload.get("grant") if payload and not payload.get("error") else None
    if not (isinstance(grant, dict) and isinstance(grant.get("id"), str) and isinstance(grant.get("prompt"), str)
            and isinstance(grant.get("aspect"), str)):
        # Refused, or the bot can't be reached: nothing is made.
        return _answer(payload)
    made = _made(_image_provider(), grant)
    return _answer(_post("image", {"session_id": session_id, "grant": grant["id"], **made}))


def _search_provider():
    """The ``gogo-search`` provider, when Hermes has it loaded."""
    try:
        from agent.web_search_registry import get_provider

        return get_provider(SEARCH_PROVIDER)
    except Exception:
        return None


def _searched(provider, grant):
    """What ``gogo-search`` found for the grant: the outcome and, for an answer, its text and sources."""
    if provider is None:
        return {"outcome": "not_sent"}
    try:
        result = provider.gogo_search(grant["query"])
    except Exception:
        # It may have reached OpenAI before it failed.
        return {"outcome": "failed"}
    if isinstance(result, dict) and result.get("ok") and isinstance(result.get("answer"), str):
        sources = result.get("sources")
        return {"outcome": "answer", "answer": result["answer"],
                "sources": [each for each in sources if isinstance(each, str)] if isinstance(sources, list) else []}
    outcome = result.get("outcome") if isinstance(result, dict) else None
    return {"outcome": outcome if outcome in SEARCH_OUTCOMES else "failed"}


def web_search(args, session_id):
    """Asks the bot for a grant, has ``gogo-search`` run it, and brings the outcome back to the bot."""
    payload = _post("tool", {"session_id": session_id, "tool": SEARCH_TOOL, "args": args if isinstance(args, dict) else {}})
    grant = payload.get("grant") if payload and not payload.get("error") else None
    if not (isinstance(grant, dict) and isinstance(grant.get("id"), str) and isinstance(grant.get("query"), str)):
        # Refused, or the bot can't be reached: nothing is searched.
        return _answer(payload)
    found = _searched(_search_provider(), grant)
    return _answer(_post("search", {"session_id": session_id, "grant": grant["id"], **found}))


# The tools that take a grant, and whether the provider each needs is loaded.
_GRANTED = {IMAGE_TOOL: (generate_image, lambda: _image_provider() is not None),
            SEARCH_TOOL: (web_search, lambda: _search_provider() is not None)}


def _handler(tool):
    run = _GRANTED[tool][0] if tool in _GRANTED else lambda args, session_id: forward(tool, args, session_id)

    # Hermes passes only the keyword arguments a handler declares: here, the turn id.
    def handle(args, session_id=None):
        return run(args, session_id)

    return handle


def register(ctx):
    for schema in SCHEMAS:
        extra = {"check_fn": _GRANTED[schema["name"]][1]} if schema["name"] in _GRANTED else {}
        ctx.register_tool(name=schema["name"], toolset=TOOLSET, schema=schema, handler=_handler(schema["name"]),
                          description=schema["description"], **extra)
