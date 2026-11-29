# 0019. Gogo explains the website, member-only flows only to members, and plugs no event that isn't happening

- Status: Accepted
- Date: 2026-11-30
- Links: #150, decided by Aldio (Web Tech); shipped in #151, #152 and #153

## Context

Gogo is meant to be GDGoC IPB's assistant without turning every chat into marketing. Its knowledge covered the programs and Tech League's timeline but not how to use the website, so members asking how to link Discord, hand in a flag task or send an Apresiasi story got nothing reliable. It explained everything the same way to everyone, though the dashboard's flows only work for members. And its instructions still allowed a GDGoC link in general answers, and its knowledge listed the programs as a way to join, so small talk could drift into a plug. The server holds university students and some SMA/SMK students, members and not.

## Decision

1. **The website's how-to for everyone.** `content/knowledge/website.md` explains www.gdgocipb.com and league.gdgocipb.com, written from the site's code and docs, not guessed: signing in and the kenalan, the dashboard and its roles, Profil and the member card, linking Discord, tasks and flag tasks, Apresiasi, Tech League teams, Bogor Run, `/privasi` and `/ketentuan`, and where to get help.
2. **Member-only detail for members, enforced in code.** A knowledge section about a flow only members can use carries `Khusus member: <summary>`. Only someone with the Member role (`MEMBER_ROLE_ID`) gets the whole section in their request; anyone else gets the summary, and is told briefly that it's for members and how to become one. Without `MEMBER_ROLE_ID`, nobody gets the detail.
3. **No plugs unless an event is happening.** Code picks the site's events running now or open for registration, from their WIB dates, and the instructions name only those as ones Gogo may bring up unasked: one, in a short sentence, where the chat fits. With none, programs and events come up only when asked. General answers carry no GDGoC link.

## Consequences

- A how-to answer is only as good as `website.md`: a flow that changes on the site needs its section updated in the same week, from the site's code. The knowledge limit rose from 10,000 to 18,000 characters for it; it stays in the cached part of the instructions.
- Members who haven't linked Discord, or linked before the site's role sync, lack the Member role and get the summaries. The role check costs one Discord call per DM writer every five minutes.
- In a public channel, a member's detailed answer is visible to everyone there; the rule is about who asks, not who reads.
- Between events, Gogo says nothing about GDGoC's programs unless asked, even when one would fit. A long-running item, such as Catalyst's weekly sessions once its schedule is set, makes its program mentionable for its whole run.
