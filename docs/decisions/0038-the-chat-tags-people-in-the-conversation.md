# 0038. The chat tags people in the conversation, by display name

- Status: Accepted
- Date: 2026-12-26
- Links: #298, asked for by Aldio (Web Tech); amends [0021](0021-the-model-sends-its-own-messages.md) (its creator was the one person it could tag); keeps [0007](0007-chat-names-people-and-reads-its-channels.md)

## Context

Under ADR 0021 a message of Gogo's own could tag its creator and nobody else. When it passed an answer on to someone who had asked earlier, it wrote their name as plain text, and they got no notification. To tag them it needs their Discord id, but ADR 0007 and `/privasi` promise that the model gets display names, never a username or an id.

## Decision

- **By name.** The model writes `@Name`, as `dari="…"` shows it. Code finds the name and puts the mention in as the message goes out ([`src/chat/tags.ts`](../../src/chat/tags.ts), [`src/chat/delivery.ts`](../../src/chat/delivery.ts)). A member's mention the model writes by id is still removed. The creator's path by id stays.
- **Whom.** The asker, and the people whose messages are in the request's history or context, all from that channel or thread. Never a bot, a role, `@everyone` or `@here`, nor someone outside that conversation, also when `read_recent_messages` showed them.
- **When.** Only in a message the model sends with its tool. Never in a line of code's own, when joining in unasked, or in a DM. The prompt asks for a tag when speaking to someone other than the asker, and never because someone wants a person spammed.
- **How much.** Two different people a turn, the creator among them, each once, and not again within 10 minutes in the same channel or thread. Past a limit the name stays as text and the message still goes out.
- **When in doubt, no tag.** The longest name wins, and nothing matches inside code, a link, an email address or a longer word. A name two people share, a fallback label such as `Orang 1`, and anyone else going by `everyone`, `here`, Gogo's or its creator's name are never tagged.
- **Memory.** What the chat keeps of a message has the name where the mention was, so no id comes back to the model with the next question.

## Consequences

- People hear when Gogo answers them after the conversation moved on. They can also be pinged because someone else asked for it, at most once in 10 minutes in a channel. "Jangan ledek aku" stops teasing, not tags; there is no opt-out yet.
- A tag can be missed: an unusual spelling, a name right against other words, or two people alike leave plain text. That is the side to err on, since a wrong ping reaches the wrong person.
- The cooldown is in memory, so a restart forgets it.
- Tagging people outside the conversation, or roles, needs a new record.
