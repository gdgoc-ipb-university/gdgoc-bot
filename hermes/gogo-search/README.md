# gogo-search

A Hermes Agent plugin that searches the web once with `gpt-6-luna` and OpenAI's server-side `web_search` tool, through Codex's Responses endpoint with Hermes's own Codex sign-in, and hands back a short answer and its sources ([ADR 0034](../../docs/decisions/0034-web-search-through-hermes-on-the-codex-plan.md), #268). `gogo-tools` calls it only after the bot has granted the query; the bot gives the result to the model.

Built and tested against Hermes Agent 1.0.4, commit `3158e0779add50282a6fa69e16e4eb2a26a9a623`; `plugin.yaml` refuses to load on another release, because the two Hermes helpers it uses (`hermes_cli.auth.resolve_codex_runtime_credentials`, `agent.codex_headers.codex_cloudflare_headers`) aren't a stable API.

## Only through gogo-tools

It registers as a Hermes web provider named `gogo-search` so `gogo-tools` can find it, but one that supports neither search nor extract. Hermes's registry routes its own `web_search` and `web_extract` tools only to a provider that supports them, even one named in `web.search_backend`, so nothing in Hermes but `gogo-tools` reaches it; its `search` answers with an error. Hermes's web toolset stays disabled in the production profile anyway.

## What it sends

One streaming `POST` to `{base_url}/responses`, where `base_url` is the one Hermes keeps with the Codex sign-in (`https://chatgpt.com/backend-api/codex`), with the body:

```json
{"model": "gpt-6-luna", "instructions": "<fixed: answer briefly from the results, cite the pages>",
 "input": [{"role": "user", "content": [{"type": "input_text", "text": "<the granted query>"}]}],
 "tools": [{"type": "web_search"}], "store": false, "stream": true}
```

The headers are Hermes's own for Codex (`originator: hermes-agent`, `User-Agent: HermesAgent/1.0.4`, the account id), plus `Authorization: Bearer <token>`, `Content-Type: application/json` and `Accept: text/event-stream`. The token comes from `resolve_codex_runtime_credentials()`, which refreshes one about to expire; a 401 gets one forced refresh and one more try. A proxy from the environment applies, as it does to Hermes's own calls.

## What it reads

- The answer from `response.output_text.delta` events, or from the finished response's message when no deltas came, cut at 2,000 characters.
- The sources from `url_citation` annotations (`response.output_text.annotation.added`): http(s) URLs only, at most 8, each once, without OpenAI's `utm_source=openai`, which is also removed from links in the answer.
- Only a stream that finished (`response.completed`) counts as an answer. It stops after 30 s, when Codex sends nothing for 10 s, or past 1 MB of events.

## What it never does

- Write anything to disk.
- Let the token out. It goes only to the base URL Hermes keeps with it, and never into a log or a result.
- Claim to be Codex CLI. It never sets `originator` or `User-Agent`.
- Log the query, the answer or a response body. The log names the outcome, the HTTP status and how many sources came back.

## Outcomes

`search(query)` returns `{"ok": true, "outcome": "answer", "answer", "sources"}`, or `{"ok": false, "outcome"}` with:

| Outcome | When | Counted by the bot |
| --- | --- | --- |
| `answer` | a finished stream with an answer | yes |
| `failed` | any HTTP error but a sign-in one, no answer, a failed or cut-off stream, a timeout, no connection | yes |
| `signin` | no usable Codex sign-in in Hermes, or a 401 after a refresh, or a 403: someone signs in again on the host | no |
| `not_sent` | a blank query or one over 500 characters; nothing went out | no |

## Install

Copy this folder to `$HERMES_HOME/plugins/web/gogo-search/` of the production Hermes profile and enable it with `hermes plugins enable web/gogo-search`. It needs Hermes's Codex sign-in (`hermes auth add openai-codex`), the one `gogo-image` uses ([DEPLOY](../../docs/DEPLOY.md)).

Its tests run with `python3 -m unittest discover -s hermes`, against a local stub, without Hermes.
