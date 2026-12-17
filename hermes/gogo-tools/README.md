# gogo-tools

A Hermes Agent plugin that gives the model Gogo's nine tools (`finish_turn`, `react`, `read_recent_messages`, `read_site`, `search_memory`, `send_message`, `start_thread`, `update_memory`, `update_note`) and runs none of them: each call is forwarded to `gdgoc-bot` over loopback, where the bot checks the turn's capability and runs the tool with its own checks ([ADR 0032](../../docs/decisions/0032-model-call-through-hermes-on-the-ultra-plan.md), #235).

Built and tested against Hermes Agent 1.0.4, commit `3158e0779add50282a6fa69e16e4eb2a26a9a623`; `plugin.yaml` refuses to load on another release.

## What it sends

For each call, `POST` to `GOGO_BRIDGE_URL` (default `http://127.0.0.1:3111/hermes/tool`, the bot's `HERMES_BRIDGE_PORT`) a JSON body `{"session_id", "tool", "args"}`, where `session_id` is the turn id Hermes hands the handler, with `Authorization: Bearer $GOGO_BRIDGE_SECRET` (the bot's `HERMES_BRIDGE_SECRET`). Never through a proxy. The bot's text goes back to the model; a refusal or an unreachable bot goes back as `{"error": …}`. The plugin reads no request metadata and no Hermes internals, and keeps no state.

## Install

Copy this folder to `$HERMES_HOME/plugins/gogo-tools/` of the production Hermes profile, set `GOGO_BRIDGE_SECRET` (and `GOGO_BRIDGE_URL` if the port differs) in its environment, and enable it. Hermes hides plugin tools behind tool search by default, so the profile must also turn tool search off and offer only this toolset; the production profile is #237.

## Schemas

`tools.json` is written from the bot's tool specs in `src/chat/tools.ts` by `node scripts/gogo-tools-schemas.ts`; `src/chat/tools.test.ts` fails when the two differ. Its tests run with `python3 -m unittest discover -s hermes`.
