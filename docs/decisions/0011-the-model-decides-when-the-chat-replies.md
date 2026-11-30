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
- **Waiting for the writer, not a fixed hold.** The bot listens to Discord's typing events, in memory only. Before posting words, it waits while the writer types after their message: until 10 seconds after their last typing event, at most 20 seconds after the message. Their next message in the meantime drops the draft, and one answer covers both. An emoji is never held. While composing a reply it shows itself typing; never while it only decides.
- **Amended by #108, 23 November 2026.** A mention, a reply to Gogo or a DM always gets words, with no decision line: one retry, then a short fixed line. After triage's reply, the answer is words or an emoji, never silence. In triage, `[diam]` is only for messages not meant for Gogo; one aimed at it gets at least an emoji. Release #106 had stayed silent on mentions after a refusal, with "typing…" and nothing after it.
- What the rest of ADR 0007 says stands: display names, masking, the buffer in memory only, and `CHAT_FOLLOW`.

## Consequences

- **What is sent, and to whom.** Every message in the chat channels that passes the hard filters now goes to the provider, with the 10 before it, for triage, not only when the bot answers there. The bot's privacy lines say so, and gdgoc-web#389 updates `/privasi`; that page change must be released before the bot release that ships this.
- **Cost.**
  - A triage is about a thousand tokens and no thinking, about $0.0001 with Claude Haiku.
  - The cap of 1,000 a day bounds it at about 10 US cents a day, $3 a month.
  - Most chatter ends at triage.
- **Speed and cost, measured.** The live eval ran on Evergarden on 23 November 2026 against `claude-haiku-5-5`, 56 cases, with the account's key read from `arisu`'s credentials and never printed.

  | Run | Cache | Effort | Passed | Answer, mean | Triage, mean | Run cost |
  | --- | --- | --- | --- | --- | --- | --- |
  | Before caching | no | `low` | 48/56 | about 1.2 s | about 1.0 s | $0.042 |
  | Caching | yes | `low` | 48/56 | 1.31 s | 0.96 s | $0.013 |
  | Caching, no thinking | yes | `minimal` | 47/56 | 1.27 s | 0.99 s | $0.013 |
  | Final, with the triage fixes | yes | `low` | 49/56 | 1.27 s | 0.97 s | $0.014 |

  - **Latency.** In the final run, an answer took a median of 1.25 s (p90 1.52 s) and a triage 0.90 s (p90 1.19 s). A message, triage and answer together, took a median of 1.25 s (p90 2.14 s).
  - **Caching.** About 7,400 of an answer's 8,400 prompt tokens are read from the cache. The cost of an answer falls from about $0.0006 to $0.00024; the time hardly changes.
  - **Effort.** `minimal` saved no measurable time and failed one more voice check, so `low` stays the default.
  - **Cost.** A triage costs about $0.00014.
  - **What still fails.** The seven remaining failures are the refusals and the bot question that add a link or a closing offer (#73), the same as before this change.
- **Judgment moves into the prompt.** Code no longer guards against answering talk between members; the triage instructions and the eval's `follow-` and `exchange-` cases do. A run of the eval after a change to the instructions is the check.
- Without a mention, the free providers answer nothing by default. Setting `CHAT_TRIAGE_DAILY_LIMIT` there spends a request of the free quota on every message.

## Amendment, 23 November 2026: joining in (#119)

Aldio asked for a Gogo that joins chats freely (#116). Triage may now also answer `[ikut]` for a message that isn't for the bot: an open question nobody answered that it can answer with confidence, a wrong GDGoC IPB fact, or a light moment that fits a short comment, joke or emoji. The answer request then decides between words, an emoji and silence; silence is allowed only here. A message for the bot still always gets words (#108).

- **Code decides when it may.** Triage is offered `[ikut]` only when code allows a chime-in in that channel now, and an `[ikut]` it wasn't offered is silence. At most one chime-in per channel or thread in 10 minutes, and none again after one until someone talks to the bot there (a mention, a reply, or a follow-up triage judged is for it), or 6 hours pass. None on a staff member's message over 200 characters, which reads as an announcement, nor between two people taking turns (the last four messages within 3 minutes). Code already keeps out replies and mentions between members. After triage chooses to join in, no other attempt in that channel while it's in flight, nor for 2 minutes after; a chime-in claims its slot before typing and gives it back if dropped. A message that is only "Gogo diam dulu" (its name or "go" with a quiet phrase in Indonesian or English, and at most "ya", "deh" or "please") pauses chime-ins in that channel for an hour, answered with 👌 and no request; anything more is a message like any other.
- **The prompt decides whether it should.** The triage and answer instructions rule out serious or sensitive talk, conflicts, announcements, calls to someone else, two members talking, and doubt.
- **Caps.** `CHAT_CHIME_DAILY_LIMIT` chime-ins a quota day, 30 by default with Anthropic and 0 elsewhere, counted when one is posted, words or emoji. A chime-in is also an answer without a mention: it goes through the follow limits and counts in `CHAT_DAILY_LIMIT`, but not in the writer's own daily cap. The bot shows itself typing only once it knows it will post words. The day's count, the last chime-in and the pauses are kept in the store, so a restart forgets none of them.
- **Cost.** At the default caps, 30 chime-ins a day cost about as much as 30 answers, under one US cent a day; triage already reads every message.

## Amendment, 1 December 2026: the model sends its own messages (#155)

With Anthropic, the answer after triage no longer starts with a decision tag: the model sends messages, reacts or ends the turn through its tools ([ADR 0021](0021-the-model-sends-its-own-messages.md)). Triage itself is unchanged. A message for the bot usually gets words, a reaction when that's enough, and silence only when it plainly needs nothing; code still claims a chime-in's slot before its first message or reaction, and refuses a reaction in place of an answer in a quiet channel. Gemini and OpenRouter keep the tags.
