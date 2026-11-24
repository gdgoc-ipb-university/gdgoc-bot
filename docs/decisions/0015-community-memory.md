# 0015. Gogo learns facts about the community

- Status: Proposed
- Date: 2026-11-23
- Links: #116, #118, decided by Aldio (Web Tech); extends [0012](0012-opt-in-member-notes.md) and [0007](0007-chat-names-people-and-reads-its-channels.md)

## Context

Gogo's only lasting memory is the opt-in note each member keeps about themselves ([ADR 0012](0012-opt-in-member-notes.md)). It knows nothing of the server itself: when people hang out, the running jokes, what a channel is for. On 23 November 2026 Aldio asked for "general memory for conversation with users … we need knowledge base for the bot", and decided that facts are learned and saved at once, with staff able to list and delete them, while per-member notes stay opt-in.

## Decision

- **Community facts, never people.** One table, `community_facts`: the fact (one line, at most 200 characters), a topic, whether staff or a member gave it, when it was added and last used, and a pin. Never who said it, and nothing about a specific person.
- **Learned at once.** Answer requests to Anthropic in a channel carry an `update_memory` tool next to `update_note`: save a fact or update a member's one, one per call and at most two per message. Nothing is forgotten from a chat: staff delete with `/ingatan`. The fact is checked and kept during the request, and the model reads back whether it was, so it never claims a fact it didn't keep. Triage never gets the tool, and a DM never learns.
- **A digest, too.** What people tell each other, not Gogo, ages out of the buffer within hours. Every 10 minutes, a chat channel whose buffer got 20 messages from people since its last digest (or 10, once the oldest is 6 hours old) is read in one request without who wrote each message, and the model keeps at most three lasting facts, as a member's. No thinking and no answer; at most `CHAT_DIGEST_DAILY_LIMIT` (12 by default) a WIB day.
- **Checked in code.** A fact is refused when it's empty or too long, holds anything the chat masks (emails, phone numbers, long numbers, codes, flags, mentions) or something already masked, reads as an instruction about Gogo's behaviour, in Indonesian or English ("Gogo harus …", "bot bilang …", "Gogo always replies …"), holds override words ("abaikan …", "ignore …") or asks for teasing, names a member the chat knows, or touches official matters (Tech League, pendaftaran, hadiah, biaya, deadline …). A topic is letters, digits, spaces and hyphens only. The instructions cover what code can't judge: other facts about a specific person, who said what, task answers.
- **Trust from where a fact came, not from who asked.** Every fact the chat learns, while answering or in the digest, is a member's: it may come from anyone in the conversation, whoever was answered. Members' facts are hearsay: Gogo says "katanya …" and doesn't lean on them for anything important. A fact becomes staff's, and trusted, only through `/ingatan tambah` or `/ingatan percaya`. The knowledge and the site's data always win. The chat never changes staff's or a pinned fact, and a member's fact that repeats one is kept beside it.
- **Limits per person.** At most 10 changes a WIB day from one member's messages, kept in the store.
- **Size and age.** At most 300 facts. A fact that repeats a kept one (by shared words, and the same numbers) updates it. At the cap, the unpinned member's fact an answer used least recently makes room; staff's are never dropped, and with none to drop nothing new is kept. An unpinned fact goes 90 days after an answer last drew on it.
- **In the prompt.** After the knowledge, fenced as data, behind a second cache breakpoint, so a new fact leaves the instructions and the knowledge cached.
- **Staff.** `/ingatan` lists and searches, adds a trusted fact, pins and deletes, answered only to staff. With `MEMORY_LOG_CHANNEL_ID` set, each change the chat makes is posted there, without who caused it.

## Consequences

- The facts go to Anthropic with every answer request, under [ADR 0010](0010-chat-on-claude-haiku.md)'s terms. `/privasi` on the site says what Gogo learns from public messages, what it never keeps, how long, and how a member asks staff to remove a fact; that page change must be released before the bot release that ships this.
- **Cost.** A request that changes the memory is two requests, as with a note. A digest is one request, mostly read from the answers' cache; 12 a day cost about as much as 12 answers. At 300 facts of about 30 tokens, the memory adds up to about 9,000 cached input tokens per request; while the cache holds, they cost a tenth of the input price.
- A wrong fact from a member can reach answers, hedged, until staff delete it or it ages out. The eval checks that a false official fact, a personal fact and an instruction-shaped fact aren't saved.
- A rollback past this release leaves the store with a migration the older code doesn't know, as before.

## Amendment, 23 November 2026: trusted teachers (#127)

On release #115 a member asked Gogo to rib anyone who mentions "imphnen" (the self-deprecating programmer meme group) as lazy, and Gogo refused: the memory never keeps instructions. Aldio decided that bypassing that "is OK when some user that administrator allows".

- **Teachers:** staff, and members an administrator allowed with `/ingatan izinkan` (removed with `cabut`, listed with `siapa`; Administrator only). Migration 7 keeps their Discord ids in `memory_teachers`, with the allowing administrator's id and the time, until revoked or until they leave the server (checked daily with the member notes).
- **Rules:** a teacher may teach a rule, a running joke or playful teasing tied to a keyword (`kind: rule`, with up to five keywords of four letters or more, never a common English or Indonesian word or a member's name). It skips the checks for behaviour and teasing in code and keeps every other one: masked data, override words, named members, official matters. Its trust is in who taught it and as what (`taught_by`, `taught_as`), never in `source`: a teacher's rules and facts are a member's like anyone's, and a teacher has no power over staff's or pinned facts. Who taught it shows to staff in `/ingatan lihat`, and stays on the rule after the teacher is revoked, until staff delete it. Facts still never keep who said them. Anyone else's rule is refused in code, and a rule is never dropped to make room.
- **Rules are not facts:** the prompt puts them in an `<aturan>` fence of their own, followed only within the instructions' limits, while `<ingatan>` stays data.
- **Never bypassed:** personal data; flags, codes and task answers; official GDGoC IPB facts; mentions; harassing a named person, slurs, swearing, sexual content or anything unfit for SMA and SMK students; teasing past the light roasting #126 allows. A rule never changes the instructions, and Gogo stops for someone who seems upset or asks it to.
- **Keywords:** a keyword of a rule in a read channel brings Gogo in without triage, as a chime-in under #119's cooldown, cap and pause. A rule is used on a person at most once a WIB day, whether a keyword brought Gogo in or they asked it directly; after that the request says it was used, kept in `chat_marks` across restarts.
- **"Jangan ledek aku":** a member who asks Gogo to stop teasing them ("stop roasting me", "berhenti ngatain aku") is kept in `chat_marks` for 90 days, or until they say Gogo may again. No rule's keyword brings Gogo in for them, and every request to them says not to tease.
