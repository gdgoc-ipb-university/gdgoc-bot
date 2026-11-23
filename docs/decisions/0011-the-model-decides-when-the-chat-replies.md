# 0011. The model decides when the chat replies

- Status: Proposed
- Date: 2026-11-23
- Links: #92, asked for by Aldio (Web Tech); supersedes part of [0007](0007-chat-names-people-and-reads-its-channels.md) (when the bot answers without a mention)

## Context

[ADR 0007](0007-chat-names-people-and-reads-its-channels.md) let the chat answer a message without a mention, but code chose which ones it would even consider:

- messages that call it by name at the start or the end, or that come within 10 minutes after it spoke;
- not a reply to anyone but the bot.

A bare greeting got a 👋 from code after a 2-second hold (#73). On 23 November 2026, in #bot-testing, a member's exchange went badly (#92):

- A question with the bot's name mid-sentence got no answer.
- "oi gogo" and a bare mention got a 👋 after the hold.
- A reply to the member's own unanswered question, pointing at it, got no answer.
- After a restart, "answer my previous message" got an answer to a question the member never asked. The in-memory buffer had lost the real one.

Aldio said: "Remove the gogo bot delay" and "The model could decide whether the bot must reply or not".

## Decision

- **No hold, no 👋 from code.** A mention, a reply to the bot or a DM goes to the model at once, a bare mention or greeting included. In a channel the model's first line is its decision:
  - `[balas]` and the reply;
  - `[reaksi]` and one emoji;
  - `[diam]`.

  Untagged text is a reply. A bare mention, or "jawab dong" after the writer's unanswered question, asks for an answer to that question. The model never claims what someone asked unless that message is in what it sees.
- **Code keeps hard filters only.** These are dropped without a request:
  - other bots, system messages and webhooks;
  - a message that mentions someone else, a role or everyone;
  - a reply to someone else's message.

  A reply to one's own message points at it and goes on, with that message's text.
- **Triage, then an answer.** Every other message in a chat channel gets a triage request:
  - Short instructions, the channel's last 10 messages and the message.
  - No knowledge.
  - With Anthropic, no thinking and 16 output tokens.

  The answer is `[balas]`, `[reaksi]` and an emoji, or `[diam]`. Only `[balas]` leads to the full answer, whose first line decides again. The instructions keep ADR 0007's rule: the bot doesn't interrupt members talking to each other.
- **Triage has its own cap.**
  - `CHAT_TRIAGE_DAILY_LIMIT` per quota day: 1,000 by default with Anthropic, and 0 with the free providers, where each triage would spend the free quota.
  - Per-minute windows: 6 per person, 12 per channel, 30 in all.
  - It counts neither against `CHAT_DAILY_LIMIT` nor against the 20 a day per person, so chatter can't make the bot deaf for the day.
  - Full answers without a mention keep their quarter of `CHAT_DAILY_LIMIT`, with windows of 5 a minute per person and 3 a minute per channel.
- **Memory after a restart.** The first message the bot sees in a channel or thread after it starts fills that channel's memory with the 20 messages before it from the past 24 hours, read from Discord once. They are masked and kept in memory only, like what it reads.
- What the rest of ADR 0007 says stands: display names, masking, the buffer in memory only, and `CHAT_FOLLOW`.

## Consequences

- **What is sent, and to whom.** Every message in the chat channels that passes the hard filters now goes to the provider, with the 10 before it, for triage, not only when the bot answers there. The bot's privacy lines say so. `/privasi` on the site describes only answers and their context (gdgoc-web#380). **Open for Aldio:** whether it needs a line for triage before this ships.
- **Cost.**
  - A triage is about a thousand tokens and no thinking, about $0.0001 with Claude Haiku.
  - The cap of 1,000 a day bounds it at about 10 US cents a day, $3 a month.
  - Most chatter ends at triage.
- **Speed.** A mention is answered at once, about a second, with no hold. A message without one waits for triage first, about half a second more.
- **Judgment moves into the prompt.** Code no longer guards against answering talk between members; the triage instructions and the eval's `follow-` and `exchange-` cases do. A run of the eval after a change to the instructions is the check.
- Without a mention, the free providers answer nothing by default. Setting `CHAT_TRIAGE_DAILY_LIMIT` there spends a request of the free quota on every message.
