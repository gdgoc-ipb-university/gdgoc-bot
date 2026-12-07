# 0024. Gogo reads the site's programs, events and Tech League on demand, and the member oprec on every request

- Status: Accepted; amended by [0027](0027-tech-league-guide-from-the-site.md), where the guide's window wins and `LEAGUE_TEAMS` is the fallback
- Date: 2026-12-03
- Links: #158; builds on [0019](0019-website-how-to-member-detail-no-plugs.md), [0021](0021-the-model-sends-its-own-messages.md) and [0023](0023-reading-the-channel-and-starting-threads.md); the oprec endpoint is gdgoc-ipb-university/gdgoc-web#464

## Context

Every answer carried the site's data after the cache breakpoint: all six programs and up to ten events that hadn't ended, about 1,200 tokens with the site as it was on 3 December 2026, though most questions need none of it. Being after the breakpoint, it was never read from the cache.

Two more things were missing:

- **The member oprec.** Since 30 November 2026, member intake runs in batches: owners open and close it on the site, and while it's closed nobody new can finish the kenalan. The knowledge still described the 10–30 November intake, and the join steps as always open. The site serves the state at `GET /bot/v1/member-oprec`, cached for a minute, with the same read key.
- **Tech League's team registration.** Teams can form and join from 00.00 WIB on 7 December 2026 to the end of 6 January 2027, and anyone may register, members or not. The site keeps that window in code (`techLeague.registration`), not in its data, and the bot API has no field for it.

ADR 0019 (#150) already limits what Gogo brings up unasked to events running now or open for registration, chosen by code from the site's dates.

## Decision

- **`read_site(topic)`**, with Anthropic. `topic` is `events`, the events that haven't ended, nearest first, each marked running or open for registration; `programs`; or `tech_league`, the team registration state and Tech League's whole timeline from the site's events, each item marked past, running or open. The result is fenced as `<data_situs>` data. At most three reads a turn. It works in channels, threads and DMs, but not in a triage or a digest.
- **The turn's own read.** The chat still reads the programs and events at the start of each turn, cached by the client for the site's minute, and `read_site` formats that read. Its links are already allowed. If that read failed, the tool reads once more, and any links it brings back are allowed for the rest of the turn.
- **Tech League's window is fixed in the bot.** It uses the same dates as the site's code, so the state is known even when the site can't be read. A change to the window is a gdgoc-web release, and this constant follows it.
- **Every request keeps two short parts**, after the cache breakpoint:
  - `EVENT SEKARANG`: at most three events running or open for registration, unchanged from ADR 0019. This is how Gogo knows something is running when it answers or joins in, and it stays the only thing Gogo may bring up unasked.
  - `OPREC MEMBER`: open or closed, the owners' message as data, and the `/bergabung` link. It goes on every request because it decides how anyone is told to become a member, including the non-member line for member-only sections. A tool call there could be skipped, and the answer would then come from older text. If the oprec can't be read, Gogo says it can't tell and points to `/bergabung`.
- **The rest goes.** The full program and event list leaves the request, and a line points to `read_site`. The instructions say to read before answering about events, programs or Tech League's dates and registration, and that the site's data wins over the knowledge. A question that needs none of it calls nothing.
- **Gemini and OpenRouter keep the full list.** They have no tools, so their requests carry everything as before, with the oprec line added.
- **Digests don't change.** They never carried the site's data: they keep only community facts, and official GDGoC IPB information is never stored.
- **The knowledge** now describes intake in batches, says the state comes from the site, and says Tech League's Daftar is open to anyone, members or not. The 10–30 November requirements are gone.

## Consequences

- **Fewer uncached tokens.** With the site's data of 3 December 2026 (6 programs, 14 events, the oprec closed), the part of an answer's request after the cache breakpoint went from 1,195 to 418 tokens: 777 fewer on every request. The oprec line costs about 100 of the 418. A question that needs the site costs one more round, read almost entirely from the cache.
- **Asked about events, programs or Tech League**, Gogo reads first. In the live eval on Mitya on 3 December 2026 (`claude-sonnet-5-5`, thinking `auto`), the eight new cases passed. Each read the topic it expected, and nothing was read for a general question or the oprec. A chime-in on a light moment, with nothing running and Tech League's final ahead, joined in 3 of 3 times without naming it.
- **The whole set** passed 141 of 143 for $1.47. Neither failure read the site:
  - `chime-open-question` wrote its answer as text instead of sending it, and passed 3 of 3 runs after that.
  - `web-read-page` got `invalid_tool_input` from `web_fetch` on Anthropic's side. It failed 3 of 3 runs on the released code too, and passed 2 of 3 here.
- **"Masih bisa daftar member?"** is answered from the site: closed, intake in batches, news on Instagram and Discord. A non-member asking how to join hears the same, and the join steps only for when it opens again.
- **When the site changes Tech League's window**, `LEAGUE_TEAMS` in `src/chat/prompt.ts` must change with it. A `registration` field in the bot API would remove that step, if it's ever needed.
