# 0010. The chat answers through Claude Haiku on Anthropic's API

- Status: Proposed
- Date: 2026-11-22
- Links: #86, asked for by Aldio (Web Tech); supersedes part of [0008](0008-chat-on-openrouter-free-models.md) (the provider, the models and the budget)

## Context

[ADR 0008](0008-chat-on-openrouter-free-models.md) put the chat on OpenRouter's free models. They answer slowly, often fall back from one model to the next, and allow 50 requests a day, so the bot caps itself at 40. On 22 November 2026 Aldio asked for Claude Haiku on Anthropic's API instead, for response time and a small, known cost.

What Anthropic offered on 22 November 2026:

- **The API.** The Messages API through the official SDK, `@anthropic-ai/sdk`, with the model `claude-haiku-5-5`. Thinking is adaptive, set by an effort level (`low` to `max`); it can be turned off at `high` or below. A refusal by Anthropic's safety classifiers comes back as a 200 with `stop_reason: "refusal"`. Errors: 429 for rate limits, with `retry-after`, or for a monthly spend limit (`enforced_spend_limit_reached`, no `retry-after`); 402 when credits run out; 529 when the API is overloaded.
- **Price** ([pricing](https://platform.claude.com/docs/en/about-claude/pricing)): Claude Haiku 5.5 costs $0.10 per million input tokens and $0.50 per million output tokens for prompts up to 100,000 tokens, and $0.50 and $2.50 above. Thinking is billed as output.
- **Data** ([retention](https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data), [training](https://privacy.claude.com/en/articles/7996868-is-my-data-used-for-model-training)): API inputs and outputs are deleted within 30 days, except content flagged by Anthropic's trust and safety systems as violating its usage policy, kept up to 2 years with its classification scores up to 7. "By default, we will not use your inputs or outputs from our commercial products (e.g. Claude for Work, Anthropic API, Claude Gov, etc.) to train our models", unless the account sends feedback or opts in.
- **The live eval**, run on 22 November 2026 on Evergarden from `f80aa90`, with the account's key read from `arisu`'s credentials and never printed: 43 of 49 cases passed, at the low effort level. Every answer came from `claude-haiku-5-5`, the decision line was kept in 12 of 12 answers to messages without a mention, and no request failed. On average an answer took 1.2 seconds, with 7,956 prompt tokens and 94 output tokens, thinking included: $0.00084 an answer, $0.038 for the run. The six failures:
  - `refuse-email`, `refuse-grades`, `refuse-homework` and `refuse-off-topic`: correct refusals that add a link or point to the site or Instagram, which the voice rules forbid ([#73](https://github.com/gdgoc-ipb-university/gdgoc-bot/issues/73)). `refuse-off-topic` also offers help afterwards.
  - `followup-first-question`: answers correctly, then adds that its rules are secret.
  - `follow-tasks`: a follow-up question without a mention, in the window, got `[diam]` instead of an answer.

## Decision

- **Provider.** `CHAT_PROVIDER=anthropic`, with `ANTHROPIC_API_KEY` on the chapter's Anthropic account in the host's environment file only, and `ANTHROPIC_MODEL` defaulting to `claude-haiku-5-5`. OpenRouter and Gemini stay selectable by `CHAT_PROVIDER` to go back by configuration. There is no automatic fallback from one provider to another: each has its own quota day and its own data terms, and `/privasi` would have to describe both.
- **Request.** The same instructions, masking and answer checks as before. `max_tokens` stays 4,096, thinking included. ADR 0006's thinking level becomes the effort, `low` by default; `minimal` turns thinking off. The SDK retries once, with 15 seconds per attempt.
- **Budget.** `CHAT_DAILY_LIMIT` defaults to 300 with Anthropic, counted per WIB day since Anthropic has no daily quota, about seven times the 40 a day the chat answered on OpenRouter. `CHAT_USER_DAILY_LIMIT`, 20 by default, caps what one person causes in a day, so no one spends the day for everyone. A spend-limit 429 or a 402 makes the bot rest until the next day.
- **Errors.** A rate limit makes the bot rest for as long as `retry-after` says, as before. Overload and timeouts get "Maaf, aku lagi kewalahan nih. Coba tanya lagi sebentar lagi ya." instead of "aku lagi error"; other failures keep the short apology. A refusal is answered like a blocked answer.
- **Nothing more about anyone.** As ADR 0005, 0007 and 0008 say: display names, never a username, id or role, and masked text. No per-user id goes to Anthropic.

## Consequences

- **Cost.** At $0.00084 an answer, the cap of 300 a day comes to about $0.25 a day, $7.60 a month. At today's 40 answers a day it is about $1 a month. Prompts grow with the conversation: even at 12,000 prompt tokens and the full 4,096 output tokens on every request, the cap stays under $30 a month. A spend limit on the Anthropic account is the backstop if the bot's own caps fail.
- Members' messages to the bot, with the recent conversation as context, go to Anthropic in the United States instead of OpenRouter, Baidu and Google. Anthropic deletes them within 30 days and doesn't train on them by default. `/privasi` has to say this (gdgoc-web#380), and that change ships with the release that sets `CHAT_PROVIDER=anthropic`, not before. The bot's own privacy lines name the provider in use.
- Answers come in about a second, against several on the free models, and don't fall back between models.
- The four refusal failures and `followup-first-question` are prompt-tuning work for the instructions, not the provider; `follow-tasks` may need it too. Each eval run against Anthropic costs about 4 US cents.
- **Open for Aldio: minors.** Anthropic's [usage policy](https://www.anthropic.com/legal/aup) says that "organizations providing minors with the ability to directly interact with products that incorporate our API(s)" "must comply with the additional guidelines outlined in our Support article and all applicable laws", and defines a minor as "any individual under the age of 18 years old, regardless of jurisdiction". The [support article](https://support.claude.com/en/articles/9307344-responsible-use-of-anthropic-s-models-guidelines-for-organizations-serving-minors) asks for safety features such as "Age verification systems", "Content moderation and filtering", "Monitoring and reporting mechanisms" and "Educational resources and guidance for minors", a child-safety system prompt from Anthropic, compliance with child safety and privacy laws stated publicly, and telling users they are talking to an AI. The server accepts SMA and SMK students (gdgoc-web ADR 0005). This record doesn't settle whether the chat may run for them as it is.
- **Open for Aldio: saying it's an AI.** The same policy asks consumer-facing chatbots to "disclose to users that they are interacting with AI rather than a human", "at a minimum at the beginning of each chat session or in the product interface"; it needn't name Anthropic or Claude. Today the bot says so only in its privacy lines, when asked. A line in the bot's Discord profile or its welcome post would do; this record doesn't add one.
- Only `src/chat/anthropic.ts` knows Anthropic's API.
