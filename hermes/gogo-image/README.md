# gogo-image

A Hermes Agent image provider that makes one `gpt-image-2` image through Codex's Images endpoint, with Hermes's own Codex sign-in, and hands it back in memory ([ADR 0033](../../docs/decisions/0033-image-generation-through-hermes-on-the-codex-plan.md), #250). `gogo-tools` calls it only after the bot has granted the image; the bot posts it.

Built and tested against Hermes Agent 1.0.4, commit `3158e0779add50282a6fa69e16e4eb2a26a9a623`; `plugin.yaml` refuses to load on another release, because the two Hermes helpers it uses (`hermes_cli.auth.resolve_codex_runtime_credentials`, `agent.codex_headers.codex_cloudflare_headers`) aren't a stable API.

## What it sends

One `POST` to `{base_url}/images/generations`, where `base_url` is the one Hermes keeps with the Codex sign-in (`https://chatgpt.com/backend-api/codex`), with the body `{"prompt", "model": "gpt-image-2", "n": 1, "quality", "size", "background": "opaque"}`. `size` is `1024x1024` (square, and any aspect it doesn't know), `1536x1024` (landscape) or `1024x1536` (portrait); `quality` is `GOGO_IMAGE_QUALITY`. With a reference image it goes to `{base_url}/images/edits` with `"images": [{"image_url": <the data URL>}]` added.

The headers are Hermes's own for Codex (`originator: hermes-agent`, `User-Agent: HermesAgent/1.0.4`, the account id), plus `Authorization: Bearer <token>`, `Content-Type: application/json` and a fresh `x-codex-image-turn-id`. It gives up after 75 s. A proxy from the environment applies, as it does to Hermes's own calls.

## What it never does

- Write anything to disk. The image stays in memory and goes back as a `data:` URL; Hermes's bundled `openai-codex` backend saves every image under `$HERMES_HOME/cache/generated/`, this one doesn't.
- Fetch a URL or read a file as a reference image. Only a base64 `data:image/png|jpeg|webp|gif` URL of at most 25 MB is sent; anything else isn't.
- Let the token out. It goes only to the base URL Hermes keeps with it, and never into a log or a result.
- Claim to be Codex CLI. It never sets `originator` or `User-Agent`.
- Log the prompt, the image or a response body. The log names the outcome and the HTTP status.

## Outcomes

`generate` returns Hermes's success response with the image as a `data:` URL, or an error response whose `error_type` is one of:

| Outcome | When | Counted by the bot |
| --- | --- | --- |
| image | 200 with a PNG, JPEG or WEBP image of at most 32 MB | yes |
| `refused` | 400 from OpenAI's safety system (`moderation_blocked`, `content_policy_violation`) | yes |
| `failed` | any other HTTP error, a 200 without an image, a timeout, no connection | yes |
| `signin` | no usable Codex sign-in in Hermes, or a 401 or 403 from Codex: someone signs in again on the host | no |
| `not_sent` | a blank prompt or a reference image it won't send; nothing went out | no |

## Install

Copy this folder to `$HERMES_HOME/plugins/image_gen/gogo-image/` of the production Hermes profile and enable it with `hermes plugins enable image_gen/gogo-image`. It needs Hermes's Codex sign-in (`hermes auth add openai-codex`, #252). Production runs at `low`: set `GOGO_IMAGE_QUALITY=low` in the profile's environment ([DEPLOY](../../docs/DEPLOY.md#chat-through-hermes-on-the-codex-plan)). On the Codex seat, low took 24.6 s and medium 83 s, past the plugin's 75 s limit (#248). `medium` or `high` there change the quality; anything else is `low`.

Its tests run with `python3 -m unittest discover -s hermes`, against a local stub, without Hermes.
