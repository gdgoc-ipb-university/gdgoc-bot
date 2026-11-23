# 0012. Gogo keeps an opt-in note per member

- Status: Proposed
- Date: 2026-11-23
- Links: #100, decided by Aldio (Web Tech); extends [0007](0007-chat-names-people-and-reads-its-channels.md) and [0011](0011-the-model-decides-when-the-chat-replies.md)

## Context

Gogo forgets everyone after 24 hours ([ADR 0007](0007-chat-names-people-and-reads-its-channels.md)). Members who told it their track, project or team have to say so again. On 23 November 2026 Aldio decided: "Go with opt-in notes, or direct instruction, or auto (like in Claude Code or another agents session)".

## Decision

- **One note per member**, at most 600 characters, about them: track, projects, Tech League team name, preferred language and answer style. A note in the model's words, never a transcript.
- **Three modes**, chosen with `/memori`:
  - `mati`, the default for everyone: no note, and no row in the store;
  - `manual`: Gogo notes only when told to remember or forget;
  - `otomatis`: Gogo also notes lasting, useful facts on its own, and corrects stale ones.

  `/memori lihat` shows the note as stored, `/memori hapus` deletes it and keeps the mode, and `/memori mati` deletes both. "ingat …" while the mode is `mati` is consent for that fact: Gogo saves it, switches to `manual`, and says how to see or stop it. The opt-in replies ask members under 18 to ask a parent first; Aldio to confirm that wording.
- **How it's written.** Answer requests to Anthropic carry an `update_note` tool that takes the whole new note; triage never gets it.
  - Code decides when it's open, not the prompt alone. In `otomatis`, always. In `manual`, only when the message tells Gogo to remember or forget ("ingat", "inget", "catat", "simpan", "lupakan", "hapus"…, but not a question such as "ingat nggak …", "ingatkah", "masih ingat"). In `mati`, only on "remember". Otherwise the tool is present but closed, and anything written anyway is dropped.
  - A note written by a request that `/memori` overtook (`mati`, `hapus` or a new mode) is dropped.
  - Lines told in a DM are marked `[DM]` in code. A public channel's request never carries them, and a rewrite there keeps them, even one that empties the rest, unless the member asks to forget everything; when both don't fit in 600 characters, each side gets at least half.
  - The instructions say when each mode may use it, and what a note never holds: contact details or location; health, religion, politics or finances; grades, task answers, flags or codes; anything about other people or said by them.
  - One tool round, then the answer.
  - The chat masks the note as it masks messages, drops any line where something was masked, and cuts it to 600 characters.
- **Whose note.** A request carries only the asker's own note, after the cache breakpoint. Facts told in a DM are marked `[DM]` and aren't repeated in a public channel.
- **Retention.** A note is deleted 90 days after the member last addressed Gogo, or within a day after they leave the server: a check once the bot connects, then daily, asks Discord (not its cache) whether each note's owner is still a member. The privileged Server Members intent stays off, so there's no leave event. The Discord user id is kept long-term only for members with a row. Everything else keeps ADR 0007's 24 hours. No staff command reads notes.
- Notes are written only with `CHAT_PROVIDER=anthropic`, and only for members who may run `/memori` (everyone once `MEMBER_COMMANDS_PUBLIC` is on). `/memori` stays registered while the store holds notes, so a member can always see, delete or turn off theirs.

## Consequences

- A note goes to Anthropic with every request of its member, under ADR 0010's terms. `/privasi` gets a "Memori Gogo" part (gdgoc-web), which must be released before the bot release that ships this.
- **Cost and time.** A request that writes a note is two requests, the second mostly read from the cache. In the live eval of 23 November 2026, the seven memory cases took a median of 2.2 s against 1.25 s for a plain answer, and $0.003 together.
- Judgment about what to note lives in the instructions. The eval's `memory-` cases check:
  - saving on "ingat";
  - forgetting;
  - `otomatis` noting without being asked, and `manual` not;
  - no contact details;
  - DM-only facts kept out of a channel;
  - another member's note never sent.
- A rollback past this release leaves the store with a migration the older code doesn't know, as before.
