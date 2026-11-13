# 0008. The chat answers through OpenRouter's free models

- Status: Accepted
- Date: 2026-11-13
- Links: #69, decided by Aldio (Web Tech); supersedes part of [0005](0005-chat-on-gemini-free-tier.md) (the provider, the model and the budget)

## Context

[ADR 0005](0005-chat-on-gemini-free-tier.md) put the chat on one model, `gemini-3.5-flash-lite`, on Google AI Studio's free tier. On 13 November 2026 Aldio chose OpenRouter's free models instead, falling back from one to the next, so that one model's outage or limit doesn't stop the chat.

What OpenRouter offered on 13 November 2026, from its docs, its terms (last updated 31 August 2026) and its model pages:

- **The API.** `POST https://openrouter.ai/api/v1/chat/completions` in the OpenAI format. A `models` list is tried in order, and any error moves the request to the next model; the response names the model that answered. A request that falls back to a paid model is billed at that model's price, so only `:free` models keep it free.
- **Limits.** Free models allow 20 requests a minute, and 50 a day while the account has bought fewer than 10 credits in all, 1,000 a day after that. The day is the UTC day, so it starts again at 00:00 UTC, and `GET /api/v1/key` reports what's left of it without spending a request. Both limits answer 429 "Rate limit exceeded", with `X-RateLimit-Limit`, `-Remaining` and `-Reset` headers. The docs don't say whether a fallback to the next model counts as another request.
- **OpenRouter itself** doesn't store prompts or answers unless the account opts in: private input and output logging, and OpenRouter's own use of inputs and outputs for a 1% discount, both off by default. It keeps request metadata (time, model, token counts, latency), for as long as it finds "reasonably necessary". It screens requests for child sexual abuse material and may keep flagged content, and samples a few prompts for categorization, stored without the account. Without a per-user id, a request reaches the provider under one hashed identity for the whole account.
- **The providers behind the free models**, by OpenRouter's data-policy labels, which it calls its best knowledge rather than the providers' word:
  - `google/gemma-4-31b-it:free` and `google/gemma-4-26b-a4b-it:free`: Google AI Studio, under Google Cloud's terms. Doesn't train on prompts; keeps them 55 days.
  - `baidu/ernie-5.5-flash-preview:free`: Baidu, based in China. Doesn't train on prompts; keeps them, for no stated period.
  - The NVIDIA Nemotron models: NVIDIA. Trains on prompts, and its API Trial Terms allow adults only, for trials, not in production.
  - `openrouter/free`: a free model picked at random, which can't be steered; 8 of the 14 free models of the day train on prompts.
  - No free endpoint offers zero data retention. `provider.data_collection: "deny"` leaves out endpoints that train on prompts; whether it also leaves out those that only keep them isn't settled by the docs.
- **Age.** OpenRouter's account holder must be at least 18, and its customers must have their users keep to each model's terms. Google's Gemini API terms, which govern Google AI Studio: users must be 18 or older, and the API may not be used in a service "directed towards or is likely to be accessed by individuals under the age of 18". Gemma 4's own license (Apache 2.0) has no age clause. Baidu's privacy policy says it doesn't knowingly collect personal information from people under 18. NVIDIA's trial terms are for adults only.

## Decision

- **Provider.** `CHAT_PROVIDER=openrouter`, with `OPENROUTER_API_KEY` on the chapter's OpenRouter account in the VM's environment file only. Gemini stays available as `CHAT_PROVIDER=gemini` to go back by configuration, and is the default until the key is in place.
- **Models.** Free models only: the bot refuses to start with anything but a `:free` model or `openrouter/free`. The default order is `google/gemma-4-31b-it:free`, `google/gemma-4-26b-a4b-it:free`, `baidu/ernie-5.5-flash-preview:free`, whose free endpoints don't train on prompts; not NVIDIA's models, and not `openrouter/free`. A live eval per model (`pnpm eval:chat --model`) sets the final order.
- **The account.** Input and output logging off, OpenRouter's use of inputs and outputs off, and free endpoints that may train on inputs off, so a model added later can't reach such an endpoint.
- **Budget.** Aldio buys no credits for now, so the account has 50 free requests a day and 20 a minute. `CHAT_DAILY_LIMIT` defaults to 40 under OpenRouter, counted per UTC day, which leaves 10 for the live eval and retries; it goes to about 950 once the account has bought 10 credits. A 429 for the day's cap makes the bot rest until 00:00 UTC rather than ask again, and the bot's own limits keep it under 20 a minute. ADR 0006's thinking level becomes the reasoning effort, for the models that take one. The bot's limits per minute stay under the 20 free requests a minute.
- **Nothing more about anyone.** As ADR 0005 and 0007 say: display names, never a username, id or role, and masked text. No per-user id goes to OpenRouter.

## Consequences

- Members' messages to the bot, and the channel's recent messages while it reads its channels (ADR 0007), now go to OpenRouter in the United States, then to Google, or to Baidu in China when neither Gemma endpoint answers. Google keeps them up to 55 days and Baidu for an unstated time; neither trains on them by OpenRouter's labels. `/privasi` has to say this instead of Google's free-tier terms.
- **Open for Aldio: age.** The Gemini API's clause on people under 18 still governs the Gemma endpoints, as ADR 0005 flagged for Gemini; OpenRouter's terms pass it on. The server includes SMA and SMK students. This record doesn't settle it.
- 40 requests a day is little for a server, and messages without a mention get a quarter of it, 10. The live eval spends from the same 50, so it compares models with small sets (`core`, `follow-`), one model at a time. Ten credits bought once raise the free limit to 1,000 a day; with only free models listed, nothing is billed.
- Free models change and disappear, and ERNIE 5.5 Flash is a preview: a missing model is skipped like a failing one, and `pnpm eval:chat --model` checks a replacement. Smaller models may keep to the bot's decision line (`[balas]`, `[reaksi]`, `[diam]`) less well, which the eval shows.
- An abuse block one member triggers at a provider can affect the whole account. A hashed id per member would isolate it, but would send a pseudonym of each member; that needs its own decision.
- Only `src/chat/openrouter.ts` knows OpenRouter's API, and only `src/chat/gemini.ts` Google's.
