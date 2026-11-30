# 0021. The model sends its own messages, and code keeps safety, pacing and limits

- Status: Accepted
- Date: 2026-12-01
- Links: #155, decided by Aldio (Web Tech); builds on [0020](0020-chat-on-claude-sonnet-auto-thinking.md); amends [0011](0011-the-model-decides-when-the-chat-replies.md) (a message for the bot always got words, #108)

## Context

Until now the chat asked the model for one answer and code posted it as one reply to the asker's message. The model had one tool round, for `update_note` and `update_memory`, and then answered with tools closed. In a channel, a tag on its first line (`[balas]`, `[reaksi]`, `[diam]`) chose between words, an emoji and silence.

On 1 December 2026 Aldio decided Gogo should feel like a capable assistant that answers the way a person in a Discord server does: in a few short bubbles, quote-replying the message it answers when others spoke in between, with an emoji when that's enough, or not at all, and that the model makes those choices through tool calls, not code.

What Anthropic documented for Claude Sonnet 5.5, the chat's model since ADR 0020:

- **Text between tool calls** ([migrating to Sonnet 5.5](https://platform.claude.com/docs/en/about-claude/models/migration-guide)): a note longer than a sentence or two that the model writes between tool calls comes back as a `thinking` block, empty by default. In a turn of several tool rounds, plain text is not a reliable way for words to reach Discord; a tool that sends them is.
- **Tool use** ([tool use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview)): every `tool_use` needs a `tool_result`, all of a round's in one user message, `is_error` for a failure the model should see. A forced `tool_choice` (`any` or a named tool) is a 400 on Sonnet 5.5, so the model must be steered by the prompt with `tool_choice` at auto; `strict: true` keeps its input to the schema.
- **Thinking blocks** are tied to the conversation: within a turn they go back unchanged, after the system prompt, the tools and every earlier message, all unchanged.
- **Caching** is a prefix match over the tools, the system prompt and the messages, in that order: a tool list that changes from one request to the next would invalidate the cached instructions and knowledge.

## Decision

- **Tools.** `send_message(content, reply_to?)` sends one message, one bubble, at most 2,000 characters; `reply_to` is a short id the prompt shows on each message from someone else in the conversation (`m1`, `m2`, …), never Discord's, and makes it a quote-reply. `react(emoji, message_id?)` puts one of the bot's ten emoji on the message being answered or another in the conversation. `finish_turn()` ends the turn, after the last message or without any. `update_note` and `update_memory` stay. All five go out on every answer and digest, strict and in the same order; a call a turn may not make is refused with an error result rather than left out.
- **Loop.** Up to 6 requests and 8 tool calls a turn within 90 seconds; each action's waits end after 60. Every call gets a result; malformed input and unknown tools get an error asking the model to call again; handlers never throw. `finish_turn`, a superseded turn, a wait that ran out, or a call past the limits ends the turn. The model's last words, when it sent no message, go out as one message, `finish_turn` or not, except joining in unasked; after a message they're dropped. (Amended the same day after the live eval: Sonnet 5.5 sometimes writes its answer as text and then calls `finish_turn`.)
- **What code keeps** ([`src/chat/delivery.ts`](../../src/chat/delivery.ts)): messages only to the channel, thread or DM of the message being answered, and quote-replies and reactions only on messages in the conversation the model was shown; no pings and the usual cleaning; at most 4 messages and 4 reactions a turn, with one receipt per target and content or emoji, so a retry never posts twice; a check before every action that the turn still stands, `turn_superseded` after a newer message, an edit or a deletion; pacing like typing (a 1.5 s reading pause, then each message's length at 30 to 55 characters a second, 0.6 to 4.5 s), after the writer has finished typing, one turn at a time per channel; a chime-in's slot, and no reaction in place of an answer in a quiet channel.
- **Memory.** Only what was delivered is kept: the exchange is the messages that went out, the note is saved once something was said, and a turn that said nothing keeps nothing.
- **Prompt.** Usually one to three short bubbles; a quote-reply when answering a specific earlier message or when others spoke in between; a reaction for a simple acknowledgement; `finish_turn` when nothing needs saying; no service closers. A message for the bot usually gets words, a reaction when that's enough, and silence only when it plainly needs nothing, which amends #108's "always words". When asked, Gogo lists what it can do from the same registry, in plain words, without ids or keys. In a channel, the model answers with the tools instead of a first-line tag.
- **Its creator** (Aldio, the same day). Gogo says Aldio, Web Tech at GDGoC IPB, made it. With `CREATOR_DISCORD_ID` set, a message of its own may tag that one person, when someone asks who made or maintains it or how to reach them, reports a bug or a problem with Gogo or the website, or when Aldio is in the conversation; never joining in unasked, more than once a turn, or because someone asks it to keep pinging. Code holds the ping to that id, once a turn, not on a chime-in, and not again within 10 minutes in the same conversation; every other mention stays inert.
- **Unchanged.** Triage is one request without tools. Gemini and OpenRouter get no tools: their text is the answer, as before.

## Consequences

- With Anthropic, Gogo may answer in a few messages, quote-reply someone else's message, react without words, or say nothing to a mention. Its messages arrive at about typing speed: a short answer within a couple of seconds of the model's, a long one up to 4.5 seconds after the last.
- A turn may take several requests: one for a message and `finish_turn` together, more after a note, a memory change, or messages sent one round at a time. Answers set a third cache breakpoint so later rounds read the conversation from the cache; the first round writes it, which costs a quarter more on those tokens when no second round follows.
- An edited or deleted question drops its turn, also where the bot doesn't read every message; it isn't answered again.
- The eval judges bubbles (one to three with tools), quote-reply targets, reaction-only answers, silence and the tool list. No live eval ran for this record: the chapter's key is only on Mitya. It should run there before the release.
- The next tools (#156 Discord reads and threads, #157 web, #158 site data) join the same registry and loop, within the same limits, privacy rules included: never read or post across channels, private channels stay private, and other people's messages never leave for outside services.
