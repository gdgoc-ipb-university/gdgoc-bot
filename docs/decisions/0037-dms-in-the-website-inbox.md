# 0037. DMs with Gogo go to the website's inbox, after a notice, and staff answer there as Gogo

- Status: Accepted
- Date: 2026-12-24
- Links: gdgoc-ipb-university/gdgoc-web#929, decided by Aldio (Web Tech); the site's side is gdgoc-web ADR 0028; amends [0016](0016-gogo-syncs-with-the-website.md), which said message text is never sent to the site

## Context

Gogo answers every DM since 24 December 2026. Moderators read along in the channels, but no one can see a DM where Gogo is wrong or someone needs a person. Aldio asked for an inbox on the website's Gogo page, where moderators read DMs and answer as Gogo, without realtime connections.

DMs are private and some members are under 18. The bot also runs on one host that restarts with every release, so a reply can be cut off between Discord taking it and the bot noting that.

## Decision

- **A switch, off by default.** `CHAT_DM_INBOX` is turned on only while the site's `/privasi` describes the inbox.
- **Told before stored.** Each person gets one notice in the DM. Only messages newer than the notice are sent to the site: not the one that triggered it, nor Gogo's answer to that one.
- **The sync's channel.** One call, `POST /bot/v1/gogo/dms`, takes DM events and the outcome of staff replies, and brings back waiting replies and the conversations staff hold. It has a loop of its own, every 10 seconds and 3 seconds after a message, because a minute is too slow for a conversation.
- **Its own outbox.** `sync_outbox` drops its oldest changes when full and starts over when the site's store changes. DM events should do neither.
- **Sent once, by looking.** The store says `sending` before Discord is asked. If that is still there later, the bot searches the DM for the message before it sends again. Discord's enforced nonce is used too, but Discord checks it for only a few minutes.
- **Staff's turn is staff's.** While staff hold a conversation the chat stays silent there, a draft in progress included, until they hand it back or 12 hours pass since their last reply.

## Consequences

- Moderators see DMs from the second message on. A question asked only once, before the notice, isn't in the inbox.
- Message text sits in the bot's store until the site has it: seconds as a rule, at most 30 days while the site can't be reached.
- Staff's replies aren't in what the model remembers of a DM. After a hand-back, Gogo doesn't know what staff said unless the person repeats it or replies to that message.
- discord.js now also reports edits and deletes of messages it no longer holds. Those events can lack the text, so listeners have to check for that.
- Someone who writes to Gogo while staff hold the conversation gets no automatic answer, even if no moderator is around, for up to 12 hours.
- Rolling back to a release before this one keeps the chat off until the newer release is back, as with every new store migration.
