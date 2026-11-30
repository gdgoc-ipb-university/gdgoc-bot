# 0020. The chat answers through Claude Sonnet 5.5, deciding for itself how much to think

- Status: Accepted
- Date: 2026-12-01
- Links: #154, decided by Aldio (Web Tech); partly supersedes [0010](0010-chat-on-claude-haiku.md) (the model, the thinking level, the timeout and the budget)

## Context

[ADR 0010](0010-chat-on-claude-haiku.md) put the chat on `claude-haiku-5-5` at the low effort level, with caps sized so Haiku's cost stayed a few dollars a month. On 1 December 2026 Aldio decided to move the chat to Claude Sonnet 5.5, with the model deciding how much to think ("auto"), and that budget is not a concern.

What Anthropic documented for Claude Sonnet 5.5 on 1 December 2026:

- **Price** ([pricing](https://platform.claude.com/docs/en/about-claude/pricing)): $2 per million input tokens and $10 per million output tokens, thinking included; $0.10 per million read from the cache and $2.50 per million written for five minutes. Twenty times Haiku 5.5's price for prompts up to 100,000 tokens.
- **Thinking** ([adaptive thinking](https://platform.claude.com/docs/en/build-with-claude/adaptive-thinking)): adaptive by default, set by an effort level from `low` to `max`, `high` when the request names none; the levels don't mean what they meant on Sonnet 5. `thinking: {type: "disabled"}` is a 400: the model turns thinking off with `{type: "between_tools"}`, which only Sonnet 5.5 takes, only at effort `high` or below, and with no other thinking field. Opus 5.5 and the Fable and Mythos models refuse both and always think. Thinking counts against `max_tokens` even when its text isn't returned.
- **Requests the chat doesn't send.** A forced `tool_choice` (`any` or a named tool), an assistant prefill and a sampling parameter other than its default are each a 400. The chat sends `tool_choice: {type: "none"}` at most, ends every request with a user turn, and sets no sampling parameter.
- **Refusals** ([refusals and fallback](https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback)): Sonnet 5.5's classifiers decline in five categories, `cyber`, `bio`, `frontier_llm`, `reasoning_extraction` and `general_harms`, as a 200 with `stop_reason: "refusal"`. With the beta `server-side-fallback-2026-07-01` and `fallbacks: "default"`, Anthropic retries a `cyber` or `frontier_llm` decline on Claude Sonnet 5 in the same request, at Sonnet 5's price; a `between_tools` request runs there with thinking off. The other categories stay declined. Haiku 5.5 has no server-side fallback.
- **Data.** The same API, account and terms as ADR 0010.

No live eval ran for this record: the chapter's key is only on Mitya, and the change was built and tested without calling the API.

## Decision

- **Model.** `ANTHROPIC_MODEL` defaults to `claude-sonnet-5-5`.
- **Thinking.** A new level, `auto`, puts no level in the request: with Anthropic, adaptive thinking at the model's own effort; with Gemini and OpenRouter, the model's own default. It is read from `CHAT_THINKING_LEVEL`, the provider-neutral name, or from `GEMINI_THINKING_LEVEL` when that is unset, and defaults to `auto` with Anthropic and to `low` otherwise (ADR 0006). The other levels keep their meaning; with Anthropic, `minimal` now thinks as little as the model allows.
- **Quick calls.** The triage decision and the memory digest think as little as the model allows, at effort `low`: `between_tools` on Sonnet 5.5, `thinking` left out on Opus 5.5, Fable and Mythos, `disabled` on the rest, Haiku 5.5 included. Triage keeps its 16 output tokens: without thinking they go to the answer, which needs only its tag and maybe an emoji, and code reads only that first line.
- **Room and time.** A request that thinks gets 12,000 more output tokens (16,096 for an answer); only what is used is billed. The SDK waits 60 seconds per attempt instead of 15, and still retries once.
- **Fallback.** Requests go through the SDK's beta Messages endpoint, with `fallbacks: "default"` on the models that take it: Sonnet 5.5, Opus 5.5, Opus 5, Fable 5.1 and 5.2. A refusal by every model in the chain is answered like a blocked answer, as before.
- **Budget.** Since budget is not a concern, the caps guard against runaway use rather than cost. With Anthropic, `CHAT_DAILY_LIMIT` defaults to 1,000 (was 300), `CHAT_USER_DAILY_LIMIT` to 50 (was 20), and `CHAT_TRIAGE_DAILY_LIMIT` to 2,000 (was 1,000). `CHAT_DIGEST_DAILY_LIMIT` (12) and `CHAT_CHIME_DAILY_LIMIT` (30) stay: they limit how often Gogo speaks up uncalled. Aldio decided the budget; the numbers are this record's.
- **Cost.** The daily counts sent to the site and `pnpm eval:chat` price each answer at the model that gave it, a fallback's included, instead of at Haiku's price.

## Consequences

- **Cost**, estimated from ADR 0010's live eval (7,956 prompt tokens and 94 output tokens an answer) and not yet measured: about 1 to 3 US cents an answer on Sonnet 5.5, less when the instructions are read from the cache and more on questions it thinks long about; at today's 40 or so answers a day, about $12 to $36 a month. At every cap, 1,000 answers and 2,000 triage decisions, about $35 a day. A spend limit on the Anthropic account stays the backstop.
- **Latency.** At its own effort the model thinks briefly before almost every reply, so answers take longer than Haiku's 1.2 seconds. The bot shows itself typing while it composes, and its instructions say an answer can take longer when the question needs thinking. If answers are too slow, `CHAT_THINKING_LEVEL=low` is the first thing to try, before another model.
- **Refusals.** A `cyber` false positive, likelier on a server with CTF tasks, is answered by Sonnet 5 instead. A decline in the other categories reaches the member as the blocked-answer line and the log as `refused to answer`.
- Members' messages still go to Claude from Anthropic, a fallback included, so the bot's privacy lines and `/privasi` stay true.
- Thinking blocks go back to Anthropic only within one answer's tool round, unchanged, so the check that a conversation's history wasn't edited has nothing to reject; earlier turns go back as text.
- Going back to Haiku is configuration: `ANTHROPIC_MODEL=claude-haiku-5-5` and `CHAT_THINKING_LEVEL=low`, then restart.
- **Open: the live eval.** `pnpm eval:chat` on Mitya, with the chapter's key, should measure the pass rate, time and cost an answer, and that triage still writes its tag within 16 tokens. ADR 0010's open questions on minors and on saying it's an AI stay open.
