# 0017. A private test channel stays with CHAT_CHANNEL_IDS under the site's settings

- Status: Accepted
- Date: 2026-11-29
- Links: #143, decided by Aldio (Web Tech); partly supersedes [0016](0016-gogo-syncs-with-the-website.md)

## Context

[0016](0016-gogo-syncs-with-the-website.md) let staff's channel settings on the website replace `CHAT_CHANNEL_IDS`, and let them open only channels @everyone can view. Only public channels reach the site's list, so a private channel can never be turned on there. Once staff saved settings, Gogo stopped reading `#bot-testing`, the private staff channel where the chat has been tried since the start, though `CHAT_CHANNEL_IDS` still lists it. The options were to keep reading private channels the env lists, to reset the settings and give up the per-channel choices for public channels, or to make `#bot-testing` public.

## Decision

For a private channel the site's settings never set, `CHAT_CHANNEL_IDS` keeps deciding, as before the settings: listed, Gogo reads it (answers, weighs, learns), may chime in, at normal liveliness. Public channels follow the settings as before, and a channel staff turned on and later made private keeps its setting, so it stays closed.

## Consequences

- Staff can try Gogo in private again without changing the website's settings. The channel stays off the site's list, its counts stay off the site, and Gogo never points members to it.
- Whoever edits the bot's environment file decides which private channels Gogo reads, as before the settings. Only list a private channel there that staff use to try Gogo.
- The site forgets a channel 90 days after it stops being reported. After that, a channel made private loses its setting, and `CHAT_CHANNEL_IDS` decides for it: if it's listed, Gogo reads it again. Take a channel out of `CHAT_CHANNEL_IDS` when it stops being a test channel.
