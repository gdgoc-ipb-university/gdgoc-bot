# 0031. Gogo reads images and uses its own tools on ExosAI

- Status: Accepted; amends [0030](0030-exosai-free-chat.md)
- Date: 2026-12-15
- Links: #225, [DeepSeek thinking mode](https://api-docs.deepseek.com/guides/thinking_mode/#tool-calls), [site data](0024-site-data-on-demand.md), [memory search](0025-searching-the-community-memory.md)

## Context

The pinned `deepseek-v4.1-flash:free` model accepted a data URL image and returned function calls in Chat Completions probes. OpenRouter can fall back to a text-only model. Neither the endpoint format nor free billing guarantees these capabilities. The full system prompt was rejected during #222.

## Decision

Send the current question's Discord images before its text and offer the same Gogo functions as on Anthropic and ChatGPT. Keep OpenRouter text-only. ExosAI has no hosted web search, including for members. Triage has no functions, and triage, chimes and digests remain off by default.

Keep the short, audience-filtered knowledge excerpts. As on the other tool providers, include current events and member registration, read the rest with `read_site`, and use `search_memory` beyond the selected facts when available. Tool permissions and delivery limits stay in the shared turn.

DeepSeek requires reasoning to accompany prior responses when continuing with tools. Replay each assistant call with its `reasoning_content` and matching tool results only in that turn. Never put reasoning or images in saved history, logs or replies. New turns start from the visible conversation.

## Consequences

Sending and finishing together takes one request. Reading first normally takes two. Reserve continuations against the UTC daily allowances before sending, including failed attempts. One client limits its traffic to 50 requests per rolling minute; other processes, including a live eval, share the account outside that counter. Provider throttles still pause the bot. A content policy refusal blocks just that message.

Images, permitted notes and tool results now reach ExosAI and DeepSeek. Text masking cannot redact pixels. Check the larger tool requests and history with the live eval before release; a successful single-call probe does not establish multi-round acceptance.
