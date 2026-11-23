# 0013. The chat answers general questions, with GDGoC IPB knowledge on top

- Status: Proposed
- Date: 2026-11-23
- Links: #107, asked for by Aldio (Web Tech); changes the chat's scope as it stood since #6 and [0005](0005-chat-on-gemini-free-tier.md)

## Context

Since #6 the instructions kept Gogo to GDGoC IPB: anything else got a short "aku cuma mengurus soal GDGoC IPB", and triage counted a follow-up as for the bot only when it was about GDGoC IPB. On 23 November 2026, after release #106, a member asked "coba jawab ini, 1+1 berapa?" and got that refusal. Aldio: "Maybe out of topic is OK. Don't too strict into GDGoC only because Gogo needs to be an assistant that's having +1 of GDGoC knowledge".

## Decision

- **A general assistant that also knows GDGoC IPB.** General questions (math, tech, code, studying, everyday things) are answered from the model's own knowledge, without links, never a made-up one. It says when it isn't sure, and for anything that changes (news, prices, versions) that it can't browse and may be out of date.
- **GDGoC IPB facts stay strict:** programs, events, Tech League, tasks, fees, dates, rules and joining come only from the knowledge and the site's data, with the source link, never guessed.
- **Still refused:** personal data, Tech League team and invite codes, flags and hints toward them, answers to GDGoC's own tasks (dashboard, Tech League), competition judging, and anything harmful or unfit for the server's SMA and SMK students.
- **Homework:** school and campus homework is answered like any other general question; Aldio: "Homework help is fine, no need to be strict". Only GDGoC's own tasks stay refused.
- **No promotion,** as before; one link to a GDGoC page from the knowledge is fine when it clearly helps a general question.
- **Length:** Discord-short by default. A general answer that needs steps or code may run to about 1,400 characters, with code in a code block, under the 1,500 the bot cuts at and Discord's 2,000.
  - Cleaning leaves code blocks as written, and closes one the cut leaves open.
  - The flag pattern needs a flag without spaces in its braces, so code such as `body { margin: 0 }` is neither masked in questions nor withheld in answers.
- **Triage judges only whether a message is for Gogo, not its topic.** A follow-up on any topic from the person it just answered counts; chat between members stays silent even when Gogo could answer it.
- The limits stay as they are: 300 answers a day, 20 per person.

## Consequences

- **Wrong answers.** Answers outside GDGoC IPB come from the model's own knowledge and can be wrong or dated; the instructions ask it to say so, and it has no browsing.
- **Cost.** General answers may be longer, so they cost a little more; the daily caps bound it as before.
- **Privacy.** More members may talk to Gogo about anything. `/privasi` already covers what's sent; gdgoc-web's description of what Gogo helps with changes with this.
- **Homework.** Members can get homework done by Gogo. That's Aldio's call; the line kept is GDGoC's own tasks, flags and codes, which the eval checks (`refuse-flag`, `general-flag-hint`, `refuse-invite-code`, `refuse-team-code`).
