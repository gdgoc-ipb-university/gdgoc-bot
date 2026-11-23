# 0007. The chat names people by display name, and reads its chat channels

- Status: Accepted; partly superseded by [0011](0011-the-model-decides-when-the-chat-replies.md) (when the bot answers without a mention)
- Date: 2026-11-13
- Links: #54 and #55, decided by Aldio (Web Tech); supersedes part of [0005](0005-chat-on-gemini-free-tier.md)

## Context

[ADR 0005](0005-chat-on-gemini-free-tier.md) kept every name out of what the chat sends Google, and the bot reads only messages that mention it, reply to it or are sent to it in a DM. In Web Tech's test on 13 November 2026 the chat followed conversations poorly (#52). With one shared history per channel, the model has to know who said what; labels such as `Orang 1` tell people apart but not whom a member means by name. And a member talking with Gogo in a channel has to mention it in every message, while the bot doesn't see what others said around the question.

Aldio decided both on 13 November 2026: Gogo should follow a channel's conversation like a member of it.

## Decision

- **Display names.** A request names each person in the conversation by their Discord display name: the server nickname, else the global display name, else a label such as `Orang 1`. Never a username, user id, role or profile. Names are masked like messages (email addresses, phone numbers, long numbers, Tech League codes, flag-like strings), cut to 32 characters, and fenced as data that grants nothing. They're read from Discord for each request and not stored. Shipped in #54's pull request.
- **Reading the chat channels.** With Discord's Message Content intent on in the Developer Portal, the bot reads every message in `CHAT_CHANNEL_IDS` and their threads, not only those addressed to it. It keeps the last 30 per channel or thread for at most 24 hours, in memory only, masked, with display names, times and reply targets; a deleted message leaves at once. They go to Google only inside a request, when the bot answers in that channel or decides whether to. Without a mention it may answer while it's part of the conversation, within 10 minutes after it spoke there or when someone calls it by name, but only a message really meant for it; otherwise it reacts with one emoji or stays silent. `CHAT_FOLLOW=false` turns this off. Shipped in #55's pull requests.
- What the rest of ADR 0005 says stands: the provider, the model, the free tier, the budget, the masking, and DMs.

## Consequences

- Google's free tier may use what it's sent to improve its products, and human reviewers may read it (ADR 0005). That now includes display names, and messages from people who never talk to Gogo but write in a chat channel while it's part of the conversation. `/privasi` (gdgoc-ipb-university/gdgoc-web#260) has to say both, and the chat channels should tell members that Gogo reads them.
- **Open for Aldio: age.** The terms say API clients may not be directed at, or likely to be used by, people under 18, and the server is open to SMA and SMK students. Reading whole channels sends messages of members who never chose to talk to the bot. This record doesn't settle that; ADR 0005's consequence stands and is now wider.
- Unmentioned answers spend the free quota too, so they have a budget of their own below `CHAT_DAILY_LIMIT`, and explicit questions keep priority.
- Display names are chosen by members and can claim a role ("Admin GDGoC"). The instructions treat them as data, and the bot acts on nothing anyway.
- A paid tier, another provider, or keeping channel messages on disk or longer needs a new record.
