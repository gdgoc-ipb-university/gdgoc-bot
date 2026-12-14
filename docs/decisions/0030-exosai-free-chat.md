# 0030. Gogo can answer direct questions on free DeepSeek V4.1 Flash through ExosAI

- Status: Accepted; amended by [0031](0031-exosai-images-and-tools.md)
- Date: 2026-12-14
- Links: #222, [Chat Completions](https://docs.exosai.tech/chat-completions), [rate limits](https://docs.exosai.tech/rate-limits)

## Context

The chapter wants a temporary free provider for direct replies. ExosAI offers DeepSeek V4.1 Flash through Chat Completions. OpenRouter's model list, routing headers and reasoning controls aren't part of that contract.

## Decision

`CHAT_PROVIDER=exosai` sends the same masked text and conversation context as the Gemini fallback to `https://api.exosai.tech/v1/chat/completions`. Only `deepseek-v4.1-flash:free` is allowed, including in the eval. Neither the endpoint nor the model is configurable.

## Consequences

No tools, member notes, community memory, web access or images. A quota error pauses replies instead of switching models. The bot counts its own daily caps in UTC; ExosAI's rolling limits and model token allowance are separate. Switching back requires changing the provider and restarting, not a release.
