# 0005. The chat runs on Gemini 3.5 Flash-Lite, on AI Studio's free tier

- Status: Accepted; superseded in part by [0007](0007-chat-names-people-and-reads-its-channels.md) (display names, and reading the chat channels) and [0008](0008-chat-on-openrouter-free-models.md) (the provider, the model and the budget)
- Date: 2026-11-12
- Links: #6 (comments of 12 November 2026), decided by Aldio (Web Tech); E12 (#1); `/privasi` in gdgoc-ipb-university/gdgoc-web#260

## Context

#6 asks the bot to answer members who mention it, reply to it or write to it in a DM: short, casual Indonesian about the site's public information, with links, refusing anything private. That needs a language model, a key on a chapter account and a budget. The issue suggested Claude Haiku 5.5 with a monthly cost cap. On 12 November 2026 Aldio chose Gemini through Google AI Studio instead, with the key on a chapter Google account, and then AI Studio's free tier rather than a paid one.

What the free tier means, as Google describes it in November 2026:

- **No bill.** Requests are free of charge, within quotas per project and per model. Google doesn't publish the free quotas as a table; AI Studio shows a project's own on its rate-limit page. In October and November 2026 free projects showed about 10 to 15 requests a minute, 250,000 input tokens a minute and 500 requests a day for the Flash-Lite models. Daily quotas reset at midnight Pacific time: 14.00 WIB while the US is on daylight saving time, 15.00 WIB otherwise. Going over any of them answers `429 RESOURCE_EXHAUSTED`.
- **Prompts are used.** Under the Gemini API terms for unpaid services, Google uses prompts and answers to provide, improve and develop its products, and human reviewers may read them, after they're disconnected from the account, key and project. The terms ask not to send sensitive, confidential or personal information. On a paid tier neither applies.
- **18 and over.** The same terms say API clients may not be directed at, or likely to be used by, people under 18.

The official SDK, `@google/genai`, depends on `google-auth-library` (with `gaxios`, `gcp-metadata` and `jws`), `protobufjs`, `ws` and `p-retry`. `protobufjs` runs a postinstall script, which pnpm here blocks unless it's added to `allowBuilds`. The bot needs one endpoint with an API key, which the SDK would reach through all of that.

## Decision

- **Provider and key.** The Gemini API through Google AI Studio, on the free tier, with a key on a chapter Google account. The key is `GEMINI_API_KEY` in the VM's environment file only: never in the repository, on the development VM or on a laptop.
- **Model.** `gemini-3.5-flash-lite`, stable, small and fast enough for short answers. It's the default of `GEMINI_MODEL`, so a successor is a change to the environment file, not to the code.
- **Client.** `src/chat/gemini.ts` calls `models.generateContent` on the REST API with `fetch`, checks the answer field by field, and maps each failure to a kind, like the site API client. No SDK, so no new dependency.
- **Budget.** The free quota is the budget. The bot stays under it with its own limits: a few messages a minute and an hour per person, a few a minute per channel, 8 a minute for all of them together, and `CHAT_DAILY_LIMIT` (400 by default, against the 500 a day the quota showed) requests per quota day, counted in the store. On a 429 or a quota error it answers that it's resting, and asks Google again only after the delay Google gives, or on the next quota day when the daily quota is spent.
- **Nothing private.** A request carries the system instructions, the public knowledge in `content/knowledge/`, the site's programs and coming events, the last few turns of that channel or DM, and the message's text. Never a username, display name, id, role or anyone's profile. Email addresses, phone numbers, long numbers, Tech League invite codes and flag-like strings are masked in the text before it's sent or kept.
- **Where.** Only in the channels listed in `CHAT_CHANNEL_IDS`, and in DMs when `CHAT_DMS` is `true`. While the bot reads the site's staging data, that's `#bot-testing` only, with DMs off.

## Consequences

- The chat costs nothing, but Google can change the free quotas at any time, per project. Lower quotas make the bot rest more often; `CHAT_DAILY_LIMIT` should then follow the quota AI Studio shows.
- Everything members write to the bot may be used and read by Google. `/privasi` (gdgoc-ipb-university/gdgoc-web#260) has to say so, and the masking has to stay. A paid tier would change both and needs a new record, with a monthly cost estimate and a cap.
- The chapter's server is open to SMA and SMK students, some under 18. Before the chat answers outside `#bot-testing`, the maintainer checks the terms' age requirement against that, and records the outcome.
- Google retires models: `gemini-2.5-flash` requests move to `gemini-3.5-flash-lite` on 1 December 2026. When this one is retired, set `GEMINI_MODEL` to its successor and run `pnpm eval:chat` with the key on the VM before relying on it.
- Only `src/chat/gemini.ts` knows Google's API, so another provider replaces that one file and this record.
