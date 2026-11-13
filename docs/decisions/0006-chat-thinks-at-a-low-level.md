# 0006. The chat thinks at Gemini's low level before it answers

- Status: Accepted
- Date: 2026-11-13
- Links: #52, decided by Aldio (Web Tech); follows [0005](0005-chat-on-gemini-free-tier.md)

## Context

[ADR 0005](0005-chat-on-gemini-free-tier.md) put the chat on `gemini-3.5-flash-lite`, on AI Studio's free tier. Its requests set only `maxOutputTokens`, so the model thought at its own default level, which Google documents as `minimal` for this model: little to no thinking. In Web Tech's test on 13 November 2026 the chat followed the conversation poorly, and took a question about the conversation for a request for its instructions (#52).

Gemini 3 and later models take a thinking level in `generationConfig.thinkingConfig.thinkingLevel`; `gemini-3.5-flash-lite` takes `minimal`, `low`, `medium` and `high`. Gemini 2.5 models refuse the field. Thoughts are output tokens: they count against `maxOutputTokens`, and they take time before the answer starts. A larger model would think better, but replaces part of ADR 0005 and needs its own record.

## Decision

- The chat asks for `low`, from the optional `GEMINI_THINKING_LEVEL` (`minimal`, `low`, `medium` or `high`). The model stays `gemini-3.5-flash-lite`.
- `MAX_OUTPUT_TOKENS` goes from 2,048 to 4,096, so thoughts don't cut the answer short.
- `chat answered` logs the thought tokens next to the prompt's and the answer's.

## Consequences

- Thinking adds no requests: the free tier's 500 a day and `CHAT_DAILY_LIMIT` (400) count the same. Output tokens cost nothing on the free tier; a paid tier bills thoughts as output tokens, which a record moving to one has to count.
- Answers take longer, by as long as the thoughts take. When `chat answered` shows times near the 20-second timeout, or `finishReason` `MAX_TOKENS`, lower the level or raise the limit.
- The model in `GEMINI_MODEL` has to take `thinkingLevel` and the level set, or every answer fails as a `request` error. Run `pnpm eval:chat` after changing either.
- Another level is a change to the environment file, not the code.
