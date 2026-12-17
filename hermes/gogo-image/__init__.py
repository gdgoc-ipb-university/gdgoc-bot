"""gogo-image: one gpt-image-2 image through Codex's Images endpoint for Gogo (#250, ADR 0033).

The request is the one Codex CLI and Hermes's bundled ``openai-codex`` backend make: ``POST
{base_url}/images/generations``, or ``/images/edits`` with one reference image, using Hermes's own
Codex sign-in (``resolve_codex_runtime_credentials``) and Hermes's own identity headers
(``codex_cloudflare_headers``). The fields are fixed: ``gpt-image-2``, one image, an opaque
background, a size from the aspect ratio and the quality from ``GOGO_IMAGE_QUALITY``. The image stays
in memory, a reference image is taken only as a ``data:`` URL, nothing is written to disk and the
logs name only the outcome and the HTTP status. Hermes modules are imported only when used, so the
tests run on plain Python with fakes.
"""

import base64
import binascii
import json
import logging
import os
import re
import urllib.error
import urllib.request
import uuid

PROVIDER_ID = "gogo-image"
MODEL = "gpt-image-2"
SIZES = {"square": "1024x1024", "landscape": "1536x1024", "portrait": "1024x1536"}
QUALITIES = ("low", "medium", "high")
# Production's tier: on the seat, low took 24.6 s and medium 83 s, past TIMEOUT_SECONDS (#248).
DEFAULT_QUALITY = "low"
# Within the bot's 90 s turn; Hermes's bundled backend waits up to 300 s.
TIMEOUT_SECONDS = 75
# The edit endpoint's own cap on an input image, as in Hermes's bundled backend.
MAX_REFERENCE_BYTES = 25 * 1024 * 1024
MAX_IMAGE_BYTES = 32 * 1024 * 1024
# Room for the base64 of the largest image plus the JSON around it.
MAX_RESPONSE_BYTES = MAX_IMAGE_BYTES * 4 // 3 + 1024 * 1024
MAX_ERROR_BYTES = 64 * 1024

NOT_SENT, SIGNIN, REFUSED, FAILED = "not_sent", "signin", "refused", "failed"
# What Hermes reads in an error response; fixed, so no prompt or upstream text gets in.
ERRORS = {
    NOT_SENT: "The image request was not sent.",
    SIGNIN: "The Codex sign-in is missing or expired.",
    REFUSED: "OpenAI's safety system refused the image.",
    FAILED: "The image could not be made.",
}
_REFUSAL_CODES = ("moderation_blocked", "content_policy_violation")
_REFERENCE = re.compile(r"data:image/(?:png|jpeg|webp|gif);base64,(.+)", re.DOTALL)
_MAGIC = ((b"\x89PNG\r\n\x1a\n", "image/png"), (b"\xff\xd8\xff", "image/jpeg"))

logger = logging.getLogger(__name__)


def quality():
    """``GOGO_IMAGE_QUALITY`` when it names a tier, else low."""
    value = os.environ.get("GOGO_IMAGE_QUALITY", "").strip().lower()
    return value if value in QUALITIES else DEFAULT_QUALITY


def _image_mime(raw):
    for magic, mime in _MAGIC:
        if raw.startswith(magic):
            return mime
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp"
    return None


def _reference_ok(reference):
    """A base64 ``data:`` URL of a PNG, JPEG, WEBP or GIF image whose bytes decode, at most 25 MB."""
    match = _REFERENCE.fullmatch(reference) if isinstance(reference, str) else None
    if match is None or len(match.group(1)) > (MAX_REFERENCE_BYTES + 2) // 3 * 4:
        return False
    try:
        raw = base64.b64decode(match.group(1), validate=True)
    except (binascii.Error, ValueError):
        return False
    return 0 < len(raw) <= MAX_REFERENCE_BYTES


def _outcome(outcome, status=None):
    logger.info("gogo-image: %s (HTTP %s)", outcome, status if status is not None else "-")
    return {"ok": False, "outcome": outcome}


def _image(payload):
    """The response's base64 and its MIME type, or None when it holds no PNG, JPEG or WEBP image."""
    data = payload.get("data") if isinstance(payload, dict) else None
    first = data[0] if isinstance(data, list) and data and isinstance(data[0], dict) else {}
    b64 = first.get("b64_json")
    if not isinstance(b64, str) or not b64 or len(b64) > (MAX_IMAGE_BYTES + 2) // 3 * 4:
        return None
    try:
        raw = base64.b64decode(b64, validate=True)
    except (binascii.Error, ValueError):
        return None
    mime = _image_mime(raw)
    return (b64, mime) if mime and len(raw) <= MAX_IMAGE_BYTES else None


def _refused(error_body):
    """A 400 from OpenAI's safety system rather than from the request."""
    try:
        payload = json.loads(error_body)
    except ValueError:
        return False
    error = payload.get("error") if isinstance(payload, dict) else None
    if not isinstance(error, dict):
        return False
    message = error.get("message")
    return error.get("code") in _REFUSAL_CODES or (isinstance(message, str) and "safety system" in message.lower())


def make_image(prompt, aspect, reference=None):
    """Makes one image. ``{"ok": True, "image": <base64>, "mime"}`` or ``{"ok": False, "outcome"}``
    with ``not_sent``, ``signin``, ``refused`` or ``failed``; never raises."""
    if not isinstance(prompt, str) or not prompt.strip():
        return _outcome(NOT_SENT)
    if reference is not None and not _reference_ok(reference):
        return _outcome(NOT_SENT)
    try:
        from hermes_cli.auth import resolve_codex_runtime_credentials

        # Signed out, or a refresh OpenAI rejected: someone has to sign in again on the host.
        credentials = resolve_codex_runtime_credentials()
        token, base_url = credentials.get("api_key"), credentials.get("base_url")
    except Exception:
        return _outcome(SIGNIN)
    if not isinstance(token, str) or not token or not isinstance(base_url, str) or not base_url.strip():
        return _outcome(SIGNIN)
    try:
        from agent.codex_headers import codex_cloudflare_headers

        base_url = base_url.strip().rstrip("/")
        # Hermes's identity (originator, User-Agent) and the account headers, never overridden here.
        headers = dict(codex_cloudflare_headers(token, base_url=base_url))
        headers.update({"Authorization": f"Bearer {token}", "Content-Type": "application/json",
                        "x-codex-image-turn-id": str(uuid.uuid4())})
        body = {"prompt": prompt.strip(), "model": MODEL, "n": 1, "quality": quality(),
                "size": SIZES.get(aspect, SIZES["square"]), "background": "opaque"}
        path = "images/generations"
        if reference is not None:
            body["images"] = [{"image_url": reference}]
            path = "images/edits"
        request = urllib.request.Request(f"{base_url}/{path}", data=json.dumps(body).encode(), method="POST",
                                         headers=headers)
    except Exception:
        return _outcome(NOT_SENT)
    try:
        # The default handlers, so a proxy from the environment applies, as it does to Hermes's own calls.
        with urllib.request.build_opener().open(request, timeout=TIMEOUT_SECONDS) as response:
            status = response.status
            raw = response.read(MAX_RESPONSE_BYTES + 1) if status == 200 else b""
    except urllib.error.HTTPError as error:
        status = error.code
        if status in (401, 403):
            return _outcome(SIGNIN, status)
        try:
            refused = status == 400 and _refused(error.read(MAX_ERROR_BYTES))
        except Exception:
            refused = False
        return _outcome(REFUSED if refused else FAILED, status)
    except Exception:
        return _outcome(FAILED)
    try:
        image = _image(json.loads(raw)) if status == 200 and len(raw) <= MAX_RESPONSE_BYTES else None
    except ValueError:
        image = None
    if image is None:
        return _outcome(FAILED, status)
    logger.info("gogo-image: image (HTTP %s)", status)
    return {"ok": True, "image": image[0], "mime": image[1]}


_PROVIDER_CLASS = None


def provider_class():
    """The Hermes provider, built on first use so the module imports without Hermes."""
    global _PROVIDER_CLASS
    if _PROVIDER_CLASS is not None:
        return _PROVIDER_CLASS
    from agent.image_gen_provider import ImageGenProvider, error_response, success_response

    class GogoImageProvider(ImageGenProvider):
        """Gogo's image provider: :func:`make_image` behind Hermes's provider interface."""

        @property
        def name(self):
            return PROVIDER_ID

        @property
        def display_name(self):
            return "Gogo image"

        def is_available(self):
            # The stored sign-in as it is: no refresh, no network, no write (Hermes calls this often).
            try:
                from hermes_cli.auth import resolve_codex_runtime_credentials

                return bool(resolve_codex_runtime_credentials(read_only=True).get("api_key"))
            except Exception:
                return False

        def list_models(self):
            return [{"id": MODEL, "display": "GPT Image 2"}]

        def capabilities(self):
            return {"modalities": ["text", "image"], "max_reference_images": 1}

        def generate(self, prompt, aspect_ratio="square", *, image_url=None, reference_image_urls=None, **kwargs):
            aspect = aspect_ratio if aspect_ratio in SIZES else "square"
            result = make_image(prompt, aspect, image_url)
            if result["ok"]:
                return success_response(image=f"data:{result['mime']};base64,{result['image']}", model=MODEL,
                                        prompt=prompt, aspect_ratio=aspect, provider=PROVIDER_ID,
                                        modality="image" if image_url else "text")
            return error_response(error=ERRORS[result["outcome"]], error_type=result["outcome"],
                                  provider=PROVIDER_ID, model=MODEL, prompt=prompt, aspect_ratio=aspect)

    _PROVIDER_CLASS = GogoImageProvider
    return _PROVIDER_CLASS


def register(ctx):
    ctx.register_image_gen_provider(provider_class()())
