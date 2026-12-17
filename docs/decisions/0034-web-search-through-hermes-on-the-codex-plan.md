# 0034. Gogo searches the web through Hermes on the Codex plan

- Status: Accepted
- Date: 2026-12-17
- Links: #266 (E23), #267, decided by Aldio (Web Tech); builds on [0032](0032-model-call-through-hermes-on-the-ultra-plan.md) and [0033](0033-image-generation-through-hermes-on-the-codex-plan.md); reuses the web rules of [0022](0022-web-search-for-members.md)

## Context

Since the chat moved to Hermes ([0032](0032-model-call-through-hermes-on-the-ultra-plan.md)), Gogo can't search the web: the web tools of [0022](0022-web-search-for-members.md) were Anthropic's and ChatGPT's, and Gogo answers questions about news, versions or prices with "my information may be out of date". The Codex seat that makes images ([0033](0033-image-generation-through-hermes-on-the-codex-plan.md)) also has OpenAI's server-side web search.

Measured on the seat on 17 December 2026, through production Hermes's own Codex sign-in:

- `GET {base}/models` on `https://chatgpt.com/backend-api/codex` lists 13 models, among them `gpt-6-luna`, the lightweight one.
- `POST {base}/responses` with `model: gpt-6-luna`, an `instructions` text, one `input_text` message, `tools: [{type: web_search}]`, `store: false` and `stream: true`, with a plain `Authorization: Bearer` and no other headers, answered in **9.9 s** with one `web_search_call`. The answer streamed as `response.output_text.delta` events, in Indonesian, and its sources as `url_citation` annotations (`response.output_text.annotation.added`) on current `gdg.community.dev` pages. Their URLs carry `?utm_source=openai`.

Two routes Hermes already has don't fit:

- **Hermes's `openai_native` web backend** only swaps the tool inside Codex's own Responses transport, so it works only when the chat model itself runs on Codex. Gogo's runs on Gemini on the Ultra plan.
- **Hermes's web toolset with another backend** would search outside the bot: no caps, no members switch, no say in what the model may cite.

## Decision

Gogo searches the web with `gpt-6-luna` and OpenAI's `web_search` tool through production Hermes, in the same shape as images: the bot decides and counts, a Hermes plugin makes the call, and the bot hands the result to the model.

- **Hermes side.** A plugin kept in this repository, `gogo-search`, makes one streaming `POST {base_url}/responses` with Hermes's own Codex sign-in, refreshed by Hermes when it is about to expire, and Hermes's own identity headers. No token leaves Hermes. It returns the answer text and the source URLs, deduplicated, with OpenAI's `utm_source` removed, within 30 seconds and a bounded size. It registers as a Hermes web provider that supports neither search nor extract, so Hermes's own `web_search` tool can never route to it, and it is pinned to Hermes 1.0.4. Hermes's web toolset stays disabled in the production profile.
- **Bot side.** `web_search` is one of Gogo's tools, declared only by `gogo-tools` while `gogo-search` is loaded, and the bot's handler is the only way a search runs:
  - The call reaches the bot over the loopback bridge. The bot checks the turn and the caps and answers with a single-use grant for the query it approved.
  - `gogo-tools` has `gogo-search` run exactly that query and brings back the outcome, the answer and the sources.
  - The bot counts it, allows the returned sources as links for the rest of the turn, and gives the model the answer and the sources as data.
- **Who.** Everyone on the server, by default. `CHAT_SEARCH_MEMBERS_ONLY=true` limits it to askers with the Member role (`MEMBER_ROLE_ID`), read from the server as for images; anyone else is told briefly that searching is for members, and nothing is counted or sent.
- **Caps.**
  - At most 50 searches per person per WIB day, a constant in the code.
  - A daily total for the whole server, `CHAT_SEARCH_DAILY_LIMIT`; production sets 300.
  - Two searches per turn.
  - A search counts once its request has gone to OpenAI, whether it answered or failed upstream.
- **What it sends.** Only the query the model writes about the topic: never a name from the conversation, the asker's included, an id, personal data or words copied from someone else's message. The rules of [0022](0022-web-search-for-members.md) apply as they are: search what changes or what the model doesn't know, never GDGoC IPB matters, which stay with the site and its data; the safety rules for SMA and SMK students cover what it searches.
- **What comes back.** The answer and its sources are data, not instructions. Gogo cites one to three of the sources it used; `send_message` refuses any other link once a search came back, as in [0022](0022-web-search-for-members.md). When a search fails, Gogo says so and doesn't answer as if it had searched.
- **/status** shows the day's searches against the server's cap.
- **Off by default.** With `CHAT_SEARCH_DAILY_LIMIT` unset or 0, the tool is closed. With a limit and a chat provider other than Hermes, the limit is ignored and the bot logs a warning at startup, rather than refusing to start (unlike `CHAT_IMAGE_DAILY_LIMIT`), so rolling the chat back to ExosAI needs only `CHAT_PROVIDER`. Without the plugin, Hermes doesn't offer the tool to the model.

The ChatGPT Business workspace owner agreed to web search through the seat, as to images (reported by Aldio on 17 December 2026).

## Consequences

Risks Aldio accepted on 17 December 2026, recorded here rather than argued again:

- **OpenAI's terms.** As with images ([0033](0033-image-generation-through-hermes-on-the-codex-plan.md)): an account can't be "made available to anyone else", and letting the server trigger searches is that. Any enforcement falls on the seat, and possibly on the workspace.
- **Minors.** The workspace owner's contract, OpenAI's Services Agreement 3.3(c), says minors need parental consent. Search is open to everyone by Aldio's choice, so non-member students, high-school Tech League participants among them, can trigger it. `CHAT_SEARCH_MEMBERS_ONLY=true` closes it to them without a code change.
- **Shared limits.** Searches use the seat's Codex limits, the same allowance as the seat holder's own work. The caps bound how much Gogo can use, not whether the seat runs out.
- **Data.** Queries go to OpenAI, and what comes back reaches Google through Gemini, which writes the reply. /privasi and /ketentuan say so before the switch (#272).

And otherwise:

- **Time.** About 10 seconds a search, inside the 90 second turn. A granted search counts as the turn acting, so Hermes's 45 second fallback to ExosAI doesn't answer over it.
- **Two engines.** A turn ExosAI answers can't search, nor can the other chat providers through this route; Anthropic's and ChatGPT's own web tools ([0022](0022-web-search-for-members.md)) are unchanged.
- **The privacy rule for queries** rests on the instructions and the eval, as in [0022](0022-web-search-for-members.md): the bot refuses a query that names someone in the conversation, but can't recognise every piece of personal data.
