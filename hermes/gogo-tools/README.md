# gogo-tools

A Hermes Agent plugin that gives the model Gogo's tools (`finish_turn`, `react`, `read_recent_messages`, `read_site`, `search_memory`, `send_message`, `start_thread`, `update_memory`, `update_note`, `generate_image` while [`gogo-image`](../gogo-image/README.md) is loaded, and `web_search` while [`gogo-search`](../gogo-search/README.md) is loaded) and runs none of them: each call is forwarded to `gdgoc-bot` over loopback, where the bot checks the turn's capability and runs the tool with its own checks ([ADR 0032](../../docs/decisions/0032-model-call-through-hermes-on-the-ultra-plan.md), #235).

Built and tested against Hermes Agent 1.0.4, commit `3158e0779add50282a6fa69e16e4eb2a26a9a623`; `plugin.yaml` refuses to load on another release.

## What it sends

For each call, `POST` to `GOGO_BRIDGE_URL` (default `http://127.0.0.1:3111/hermes/tool`, the bot's `HERMES_BRIDGE_PORT`) a JSON body `{"session_id", "tool", "args"}`, where `session_id` is the turn id Hermes hands the handler, with `Authorization: Bearer $GOGO_BRIDGE_SECRET` (the bot's `HERMES_BRIDGE_SECRET`). Never through a proxy. The bot's text goes back to the model; a refusal or an unreachable bot goes back as `{"error": …}`. The plugin reads no request metadata and, but for looking up `gogo-image` below, no Hermes internals, and keeps no state.

## Images

`generate_image` ([ADR 0033](../../docs/decisions/0033-image-generation-through-hermes-on-the-codex-plan.md), #251) takes one step more:

1. The call goes to the bot like any other. When the turn and the caps allow an image, the bot answers with a `grant`: a single-use `id`, the `prompt` and `aspect` it approved, and the asker's own image as a `data:` URL in `reference` for an edit. Otherwise its text goes back to the model, and nothing is made.
2. The plugin has the `gogo-image` provider make exactly that, in this process: `agent.image_gen_registry.get_provider("gogo-image").generate(prompt, aspect, image_url=reference)`.
3. It sends `{"session_id", "grant", "outcome"}` to the sibling path `/hermes/image`, with `"image"` (base64) and `"mime"` when the outcome is `image`. The bot counts the image by its outcome, posts it from memory, and answers with what the model reads.

The image never goes into a tool result, so it never reaches Hermes's `state.db` or the chat model. The tool's `check_fn` offers it only while `gogo-image` is loaded.

## Web search

`web_search` ([ADR 0034](../../docs/decisions/0034-web-search-through-hermes-on-the-codex-plan.md), #269) takes the same steps:

1. The call goes to the bot. When the turn and the caps allow a search, the bot answers with a `grant`: a single-use `id` and the `query` it approved. Otherwise its text goes back to the model, and nothing is searched.
2. The plugin has the `gogo-search` provider run exactly that query, in this process: `agent.web_search_registry.get_provider("gogo-search").gogo_search(query)`.
3. It sends `{"session_id", "grant", "outcome"}` to the sibling path `/hermes/search`, with `"answer"` and `"sources"` when the outcome is `answer`. The bot counts the search by its outcome and answers with what the model reads: the answer and its sources, as data.

Unlike an image, the answer does reach the chat model, and so Hermes's `state.db` and Google. The tool's `check_fn` offers it only while `gogo-search` is loaded.

## Install

Copy this folder to `$HERMES_HOME/plugins/gogo-tools/` of the production Hermes profile, set `GOGO_BRIDGE_SECRET` (and `GOGO_BRIDGE_URL` if the port differs) in its environment, and enable it. Hermes hides plugin tools behind tool search by default, so the profile must also turn tool search off and offer only this toolset; the production profile is #237.

## Schemas

`tools.json` is written from the bot's tool specs in `src/chat/tools.ts` by `node scripts/gogo-tools-schemas.ts`; `src/chat/tools.test.ts` fails when the two differ. Its tests run with `python3 -m unittest discover -s hermes`.
