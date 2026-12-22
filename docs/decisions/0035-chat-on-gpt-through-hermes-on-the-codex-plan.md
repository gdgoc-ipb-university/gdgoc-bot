# 0035. Gogo's chat runs on gpt-6.2-sol through Hermes on the Codex plan

- Status: Accepted; superseded in part by [0036](0036-chat-on-claude-through-hermes-on-the-anthropic-api.md) (the chat model: Hermes runs `claude-sonnet-5-6` on Anthropic's API since 22 December 2026)
- Date: 2026-12-21
- Links: #231 (E21), decided by Aldio (Web Tech); supersedes in part [0032](0032-model-call-through-hermes-on-the-ultra-plan.md) (the model and the plan); the seat of [0033](0033-image-generation-through-hermes-on-the-codex-plan.md) and [0034](0034-web-search-through-hermes-on-the-codex-plan.md); /privasi and /ketentuan in gdgoc-ipb-university/gdgoc-web#920

## Context

Since [0032](0032-model-call-through-hermes-on-the-ultra-plan.md), production Hermes ran Gogo's chat on Gemini 4 through Aldio's Google AI Ultra plan. On 21 December 2026, about 01:16 WIB, Google ended the Ultra plan on that account. Hermes's requests came back with "This Google Account doesn't have an active Google AI Ultra plan", and Gemini stopped answering through it. This isn't a sign-in to renew or a pool to wait out: the route of 0032 is gone, and its pilot end on 9 January 2027 no longer matters.

The bot's [`failureReason`](../../src/chat/hermes.ts) classifies Hermes's errors by Google's words for a lost sign-in and a spent quota. This text matches neither, so the turns counted as `failed`. ExosAI answered them, as for any failure, and nothing posted to `#incident-report`, which only hears about failed sign-ins.

Production Hermes already signs in to a Codex seat in another student's ChatGPT Business workspace, for images ([0033](0033-image-generation-through-hermes-on-the-codex-plan.md)) and web search ([0034](0034-web-search-through-hermes-on-the-codex-plan.md)). Hermes's `openai-codex` provider can run the chat on that same sign-in.

Models checked on the seat on 21 December 2026, through production Hermes:

| Model | Answers | Model time |
| --- | --- | --- |
| `gpt-6.2-sol` | right, 2 of 2 | 2.8 to 3.1 s |
| `gpt-6.3-astra` | right | 5.8 to 6.6 s |
| `gpt-6.1-terra` | wrong | |
| `gpt-6-luna` | wrong | |

## Decision

Production Hermes runs Gogo's chat on `gpt-6.2-sol` through its `openai-codex` sign-in on the Codex seat. `/srv/gogo-hermes/config.yaml` has `model.provider: openai-codex`, `model.default: gpt-6.2-sol`, reasoning `low`, and `supports_vision: true`, so members' images still reach the model. `gpt-6.2-sol` was right and the fastest of the models checked.

The ChatGPT Business workspace owner agreed to chat through the seat, as to images and search (reported by Aldio on 21 December 2026).

Nothing else changes:

- **The bot.** It keeps its code, the release running on Mitya (`f43a7a6`), `CHAT_PROVIDER=hermes` and everything else in [0032](0032-model-call-through-hermes-on-the-ultra-plan.md): Gogo's tools in the bot, the capability per turn, the caps and the ExosAI fallback.
- **What each turn sends.** The model gets the same content per turn as before.
- **Retention on GDGoC IPB's server.** Hermes keeps the final reply text for at most 7 days and images for at most an hour.
- **Images and search.** Images stay members-only and search keeps its caps ([0033](0033-image-generation-through-hermes-on-the-codex-plan.md), [0034](0034-web-search-through-hermes-on-the-codex-plan.md)).

## Consequences

- **Shared limits.** The chat now spends the same Codex limits as images, search and Aldio's own Codex work on the seat. The chat makes far more requests than the other two. When the seat's limit is reached, the chat falls back to ExosAI, and images and search fail until the limit resets. The bot's daily answer limits bound the chat as before, but none of them is sized for the seat.
- **OpenAI's terms.** As with images and search, an account can't be "made available to anyone else", and every chat turn is now that. Enforcement falls on the seat, and possibly on the workspace. It would stop chat, images and search at once, and ExosAI would still answer the chat.
- **Minors.** The workspace owner's contract, OpenAI's Services Agreement 3.3(c), says minors need parental consent. Before this, only searches, and images for members, reached OpenAI. Now every message Gogo weighs or answers does, from anyone on the server, including high-school Tech League participants. Whether the site or the bot needs to do anything about it is an open decision, raised on gdgoc-ipb-university/gdgoc-web#920.
- **Members' data.** Google's Unpaid Services terms and their 18+ rule no longer cover Gogo's usual model. The ChatGPT Business terms already on /privasi for images and search now cover the chat too. This time production changed before /privasi and /ketentuan did (gdgoc-ipb-university/gdgoc-web#920), unlike [0032](0032-model-call-through-hermes-on-the-ultra-plan.md), [0033](0033-image-generation-through-hermes-on-the-codex-plan.md) and [0034](0034-web-search-through-hermes-on-the-codex-plan.md).
- **Rollback.** Set `CHAT_PROVIDER=exosai` in the bot's environment file, remove `CHAT_IMAGE_DAILY_LIMIT` (with another provider it is a configuration error), and restart the bot. `/srv/gogo-hermes/config.yaml.bak-20261221-ultra` holds the Ultra configuration, but restoring it doesn't help: the plan is gone, so every turn would fall back to ExosAI.
- **No alert for a lost plan.** The switch was noticed without the incident channel. Classifying Google's "doesn't have an active Google AI Ultra plan", or any provider's lost-plan text, as `signin` would post it. This decision changes no code. The comments in [`src/chat/hermes.ts`](../../src/chat/hermes.ts) still describe the Ultra plan.
- **Web search.** [0034](0034-web-search-through-hermes-on-the-codex-plan.md) passed over Hermes's `openai_native` web backend because the chat model didn't run on Codex. It now does, but search stays with `gogo-search`, which carries the bot's caps and the members-only switch.
- **Not in this decision.** Gogo Private, and moving the chat to another model on the seat.
