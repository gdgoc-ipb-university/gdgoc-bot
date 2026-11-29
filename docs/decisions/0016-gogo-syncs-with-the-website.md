# 0016. Gogo syncs its memory and settings with the website

- Status: Proposed; partly superseded by [0017](0017-private-test-channels-stay-with-the-env.md) (private channels the settings never set)
- Date: 2026-11-24
- Links: #129, #134, decided by Aldio (Web Tech); the site side is gdgoc-web#401 and its ADR 0014; extends [0015](0015-community-memory.md)

## Context

Gogo's community memory, its trusted teachers and where it reads lived only in the bot's SQLite file and `CHAT_CHANNEL_IDS`, so staff could see and change them only through `/ingatan` in Discord. Aldio chose a staff page on the website, `/dashboard/gogo`, for the memory, the teachers, channel settings and activity counts.

## Decision

- **The bot stays local-first.** It answers from its own store, always. A change made in Discord waits in an outbox and goes to the site about every minute; staff's changes on the page come back with the next pull. When the site can't be reached, the outbox waits and the loop backs off up to 10 minutes. With `SITE_SYNC_KEY` unset, nothing is queued or sent, and the bot works as before.
- **The site is where staff decide.** A one-time import brings the bot's facts and teachers. After it, staff's newer edit wins over a stale local change (`conflict`), and a fact the site refuses is dropped locally, or put back as the site has it. A change carries the version it was made on, taken when it's queued.
- **Another store never empties Gogo's memory.** A restored backup or another deployment gets every fact and teacher the bot has, imported again, before the bot pulls from it.
- **Trust is where the bot keeps it.** A fact's `source` is staff's or a member's; a rule's trust is who taught it (`taught_by`, `taught_as`). The sync maps that to the site's `source` (`staff`, `trusted` or `member`) and back, and names who made each change for the site's audit trail (`chat`, `gogo`, a staff member or a teacher), never who said a learned fact.
- **Channel settings replace `CHAT_CHANNEL_IDS` only once staff save them**, and hand the choice back when staff reset them. They only open a channel @everyone can view now. Quiet, normal and lively, and the pause, are the bot's to interpret.
- **Counts only.** Per WIB day and channel: answers, chime-ins, reactions, requests, limited messages, facts learned and cost. Never message text, who was answered, or members' `/memori` notes.
- **One set of checks.** The site runs a port of the bot's fact checks; both run the same cases (`src/chat/fact-vectors.json`, #134).

## Consequences

- The release needs `BOT_SYNC_KEY` on the production Convex deployment and the same value as `SITE_SYNC_KEY` in the bot's environment file, and the site's dashboard released first.
- A fact learned while the site is down reaches it once it's back, once; tested against a local Convex running the dashboard branches.
- Migration 8 adds the site's ids and versions, refs, the outbox, the sync's state and the daily counts. A rollback past it leaves the store with a migration the older code doesn't know, as before.
