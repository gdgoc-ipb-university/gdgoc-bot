# 0036. Gogo's chat runs on Claude Sonnet 5.6 through Hermes on the Anthropic API

- Status: Accepted
- Date: 2026-12-22
- Links: #288, decided by Aldio (Web Tech); supersedes [0035](0035-chat-on-gpt-through-hermes-on-the-codex-plan.md) for the chat model only; /privasi and /ketentuan in gdgoc-ipb-university/gdgoc-web#923

## Context

Since [0035](0035-chat-on-gpt-through-hermes-on-the-codex-plan.md), the chat, images and web search shared one Codex seat's limits. On the morning of 22 December 2026 the seat's usage limit ran out while the ExosAI fallback was in maintenance, so Gogo stopped answering.

## Decision

Claude is Gogo's usual chat model. Production Hermes runs `claude-sonnet-5-6` through its `anthropic` provider with a paid Anthropic API key, since about 08:00 WIB on 22 December 2026. It is not a Claude subscription or an OAuth sign-in.

Nothing else changes:

- **The bot.** `CHAT_PROVIDER=hermes`, Gogo's tools in the bot, the caps and the ExosAI fallback stay as in [0032](0032-model-call-through-hermes-on-the-ultra-plan.md).
- **Images and web search** stay on OpenAI through the Codex seat, with the same caps and access ([0033](0033-image-generation-through-hermes-on-the-codex-plan.md), [0034](0034-web-search-through-hermes-on-the-codex-plan.md)). Claude writes the image prompts and the search queries, and reads the search results.
- **Retention on GDGoC IPB's server.** Hermes keeps replies for at most 7 days and images for at most an hour.

## Consequences

- **Members' data.** Anthropic now gets what OpenAI got for the chat: the messages Gogo weighs or answers with their context, members' images, the memory note, community facts and tool results. By default Anthropic [doesn't train on API inputs and outputs](https://privacy.anthropic.com/en/articles/7996868-i-want-to-opt-out-of-my-prompts-and-results-being-used-for-training-models).
- **Retention at Anthropic.** Its [privacy center](https://privacy.anthropic.com/en/articles/7996866-how-long-is-my-organizations-data-stored) says API inputs and outputs are deleted within 30 days, longer to enforce its usage policy or comply with the law; flagged content is kept for up to 2 years. Its [API docs](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention) say conversation content isn't retained by default except for Covered Models, which don't include `claude-sonnet-5-6`. Gogo's privacy line uses the 30 days, the more cautious of the two.
- **Paid per token.** A one-line question used about 10,600 input tokens. The bot's daily limits count requests, not money, so the limit on cost is a spend limit in the Anthropic Console.
- **Separate limits.** A spent Codex seat now stops only images and search. A spent Anthropic balance or limit stops only Claude, and ExosAI answers.
- **The model is named in text.** Nothing in the bot's configuration says which model Hermes runs. Whoever changes it also changes `SENT_TO.hermes` and `SEARCH_SENT` in [`src/chat/prompt.ts`](../../src/chat/prompt.ts) and the site's /privasi.
- **Rollback.** Restore the Codex model settings in Hermes's config and restart it ([DEPLOY](../DEPLOY.md#chat-through-hermes)).
- **Alerts still speak of a plan.** [`src/chat/alerts.ts`](../../src/chat/alerts.ts) and the failure reasons in [`src/chat/hermes.ts`](../../src/chat/hermes.ts) were written for a plan's sign-in. A rejected Anthropic key posts as a failed sign-in, and a low balance posts nothing. This decision changes no code there.
