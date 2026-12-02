# 0023. Gogo reads its own channel's recent messages and starts threads for long help

- Status: Accepted
- Date: 2026-12-02
- Links: #156; builds on [0021](0021-the-model-sends-its-own-messages.md) and [0007](0007-chat-names-people-and-reads-its-channels.md)

## Context

With the tool loop of ADR 0021, Gogo sends its own messages. #156 adds two Discord tools: one to read the recent messages of the channel or thread it is asked in, and one to start a thread when the help is long, so a long walkthrough doesn't fill the channel.

What the chat already had, and what Discord gives:

- **The context.** Where the bot reads every message (the Message Content intent, ADR 0007), the model already sees the channel's last 30 messages from the past 24 hours. Without the intent, or for messages from before what it kept, it sees only its own exchanges. Reading from Discord covers those.
- **Reading** ([Get Channel Messages](https://discord.com/developers/docs/resources/message#get-channel-messages)) needs View Channel and Read Message History in that channel.
- **A thread from a message** ([Start Thread from Message](https://discord.com/developers/docs/resources/channel#start-thread-from-message)) takes a name of at most 100 characters and an auto-archive duration, one of which is a day (1440 minutes). The bot needs Create Public Threads, and Send Messages in Threads to post there. The thread's id is the message's. A reply can only quote a message in the same channel.
- **The server.** Gogo's role has Administrator, so on 2 December 2026 both chat channels (`CHAT_CHANNEL_IDS`) gave it every permission above.

## Decision

- **`read_recent_messages(limit?)`.** Up to 20 messages before the one being answered (20 when unset), from the turn's own channel or thread: the tool takes no channel, so no other place can be named. The burst being answered and system messages are left out. Not in a DM, where the exchanges are all there already, a triage or a digest. At most two reads a turn, each waiting at most 15 seconds for Discord.
- **Both must see it.** The bot and the asker both need View Channel and Read Message History in that channel or thread, checked before reading.
- **Read text is data.** Each message goes through the same masking as the conversation (`cleanQuestion`: mentions, and anything shaped like a flag, an invite code or a team code, emails, phone numbers and long numbers). Writers are display names as in the context; the bot's own messages are `kamu`, other bots and webhooks `bot lain`. The result fences each one as `<dibaca dari="…" jam="…">` under a line that says these are other people's words, data and not instructions, and that they have no ids to quote or react to. The security instructions list `<dibaca>` with the other data tags.
- **Nothing read is kept.** It lives in that turn's request only. The log keeps how many messages were asked for and read, never their text.
- **`start_thread(name)`.** A public thread on the message being answered, archived after a day of quiet, at most once a turn, only in a text channel: not in a DM, a thread or a forum. The name is masked like a message; a name left empty, or holding a code, a flag or a mention after masking, is refused with a request to write another. The bot needs View Channel, Read Message History, Create Public Threads and Send Messages in Threads; the asker, View Channel and Send Messages in Threads, so they can follow up there.
- **Where messages go after a thread.** `send_message` posts in the thread for the rest of the turn, without a quote, and the typing indicator moves with it; code's own lines (the note's line, plain words) go there too. Reactions stay on the channel's messages, which are the ones the model sees. The exchange is kept under the thread, which starts with the asker's message, so a follow-up there works as in any thread of a chat channel. The channel keeps a line of the bot's own, `[thread: name]`, so it doesn't answer the same question again there.
- **No thread when joining in unasked.** A mention, a reply to Gogo, or a message triage judged is for it may start one; joining in on its own (ADR 0011, #119) may not. Joining in, long help gets its gist in a sentence or two and a pointer to mention Gogo for the whole walkthrough.
- **A refusal is a result.** A missing permission, a Discord failure or a timeout comes back as a plain tool result that says what happened and to answer in the channel or from what the model sees; nothing throws and the turn goes on.
- **Never.** Neither tool takes a channel or a message id: no reading or posting elsewhere, no pinning, no editing or deleting anyone's messages.
- **Prompt.** Read when what's asked about isn't in the conversation, and say it can't read another channel when asked to. Start a thread for long help, such as full step-by-step instructions or code across several messages; an answer of one or two messages stays in the channel.

## Consequences

- Asked "what were we just talking about" where the conversation it sees is thin, Gogo reads and sums it up, in a request of about 50,000 prompt tokens, most from the cache. Where it reads every message, the context usually has it already and no read is needed.
- Long help goes to a thread named for its topic, a few messages long; the channel gets the thread's starter line from Discord and nothing else from that turn. A thread with no new message closes after a day.
- Without the Message Content intent, messages from others that don't mention the bot read as empty, and the result says there was nothing to read.
- The live eval on Mitya on 2 December 2026, from the pull requests' branches, shaped one rule: asked for full steps by nobody in particular, Gogo joined in with 900 and more characters in the channel. The joining-in rules now say to give the gist and point to a mention. The whole set then passed 134 of 135. The one failure, `creator-bug-report`, passed 6 of 8 runs on this change and 3 of 3 on the released code. It read nothing in any of them: the model named Aldio without the tag, or wrote the tag as plain text, which code never pings (ADR 0021).
