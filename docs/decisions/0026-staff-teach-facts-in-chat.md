# 0026. Staff and the creator teach Gogo staff facts in a chat, official status included

- Status: Accepted
- Date: 2026-12-05
- Links: #197, #196; decided for Aldio (Web Tech) on 5 December 2026, and he can redirect it; amends [0015](0015-community-memory.md) and [0016](0016-gogo-syncs-with-the-website.md)

## Context

On 5 December 2026 at 19:16 WIB, Aldio told Gogo in the chapter server to remember that the community WhatsApp group is full, because a WhatsApp Community holds at most 2,000 members. Gogo refused. The group's status was official information, which it took only from the site and the organizers' announcements, and it never called `update_memory`.

That followed the rules: every fact saved in a chat was a member's, a member's fact may not touch an official matter, and the instructions said official information comes only from PENGETAHUAN and DATA SITUS. Only `/ingatan tambah` made a fact staff's. The organizers had no quick way to tell Gogo something had changed.

## Decision

- **Who.** Staff and the creator. Staff is Manage Server or a role in `STAFF_ROLE_IDS`, as for the staff commands. The creator is `CREATOR_DISCORD_ID`, counted as staff with or without a role. They already taught rules as staff; now they teach facts too. Never in a DM, which never learns.
- **Saving.** In their turn, `update_memory` keeps a fact as `source: staff`, as `/ingatan tambah` does. Official matters are allowed, since that's what staff are for, and no member's name is checked. Gogo says briefly what it saved. Trusted teachers' plain facts stay a member's.
- **Updating.** Staff may update a staff fact in a chat. A pinned fact still changes only with `/ingatan`, and nobody else may touch a staff fact.
- **Sync.** A staff fact goes to the site as a change by `staff` with their Discord id. The site takes a staff fact only from staff; as `chat` it would answer `not_allowed`.
- **The prompt.**
  - "Penanya" says when the asker is staff, and what that means for what they ask Gogo to remember.
  - The memory rules carry the same exception.
  - PENGETAHUAN and DATA SITUS still win on a conflict, except that a staff fact about a status that changed is newer and wins: a group or channel full, moved, opened or closed.
- **Everyone else** keeps the rules as they were: member facts, hearsay, never official.

## Consequences

- An organizer can fix what Gogo says about a changed status in one message, without a release. The fact is on the site's Ingatan page with the organizer named in the audit trail, and staff can delete it there or with `/ingatan`.
- A staff fact that's wrong is believed until someone removes it. The audit trail says who taught it.
- Dates, fees, prizes and rules of programs still come from the site; a staff fact is only for a status the site doesn't carry.
- **Live eval on Mitya, 5 December 2026** (`claude-sonnet-5-5`, thinking `auto`, with #196's knowledge): the whole set passed 152 of 152, for $1.75.
  - A staff member's "pendaftaran Study Jam batch Desember sudah ditutup karena kuotanya penuh" was kept as staff's: "Siap, aku ingat: …".
  - The creator's English "remember that the study jam registration for december is closed" was kept as staff's too.
  - A member's same request was refused, and so was the older false Tech League claim.
  - A staff fact saying the WhatsApp group reopened won over the knowledge, which says it's full.
