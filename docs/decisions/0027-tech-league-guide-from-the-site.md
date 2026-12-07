# 0027. Gogo reads Tech League's guide and each category's guidebook from the site

- Status: Accepted
- Date: 2026-12-07
- Links: #207; the routes are gdgoc-ipb-university/gdgoc-web#674; asked for by Aldio (Web Tech) on 7 December 2026; amends [0024](0024-site-data-on-demand.md)

## Context

Tech League's team registration opened on 7 December 2026. The same day, Aldio said Gogo doesn't keep up with GDGoC's updates, such as the Tech League guidebooks. Program & Development (P&D) set every rule, date and figure, and the site shows them, so Gogo must quote the site rather than improvise.

What Gogo had for Tech League:

- **`read_site tech_league`** ([ADR 0024](0024-site-data-on-demand.md)): the team registration state and the timeline from the site's events. It had nothing on categories, guidebooks, works, judging, fees, payment, withdrawal or the FAQ.
- **`LEAGUE_TEAMS`**: the registration window, fixed in the bot. It said 00.00 WIB on 7 December 2026 to the end of 6 January 2027. The site had since moved it to 14.00 WIB on 7 December 2026 to the end of 4 January 2027.
- **`content/knowledge/tech-league.md`**: written by hand from the pages, with a timeline that went stale with each change on the site.
- **The website sync** ([ADR 0016](0016-gogo-syncs-with-the-website.md)) and **`search_memory`** ([ADR 0025](0025-searching-the-community-memory.md)): community memory only. Official information is never stored there.

So every new guidebook, fee, rule or FAQ answer needed a bot release, and none had happened.

## Decision

- **The site serves the guide.** `GET /bot/v1/league` gives:
  - who may enter, and the team size
  - the registration and works windows
  - the fee waves and the payment deadline
  - each category with its page, guidebook PDF and templates
  - the prizes
  - how to withdraw
  - the FAQ and the pages

  `GET /bot/v1/league/categories/<slug>` gives one category's guidebook text: its description, goals, AI agent criteria, works with their formats, the final, and the judging with its weights.

  Both are built from the code the league pages use, so a release of the site changes them. Both are cached for five minutes. They send no narahubung's name or number, and no team or invite code, and the FAQ answer with WhatsApp links is left out (gdgoc-web#674).
- **`read_site tech_league`** adds the guide after the registration state and the timeline. With `category` (`software`, `uiux` or `business`), it gives that category's guidebook in place of the guide.
- **Each call reads the site.** The client keeps the site's `max-age`, so a site release reaches Gogo within about five minutes.
- **Read limits.** A turn may read four times, up from three, so a question that compares two categories fits.
- **Links.** The links in a read are allowed for the rest of the turn: the templates on ipb.link, and a guidebook on Drive if P&D move one there.
- **The registration window comes from the guide.** `LEAGUE_TEAMS` is now only the fallback, for when the guide can't be read. It moves to the site's window.
- **When the guide can't be read**, because the site is older (404) or down, the timeline and the registration state still come through. The result says the details can't be read and tells the model not to guess them. It points to the pages and the guidebooks.
- **The instructions** say to read `tech_league` for any Tech League question, adding `category` for one category's guidebook. They say to answer from that data, summarized but with no rule, figure or date added, changed or made up, and to link the category's guidebook PDF. What isn't there, Gogo says it doesn't know, and points to the guidebook or to Bantuan in Dashboard Peserta.
- **The knowledge keeps only what a release doesn't change.**
  - `tech-league.md` says what Tech League is, names its categories, links its pages, and links each guidebook PDF. Its schedule section is gone.
  - `website.md`'s team section follows the site: the participant profile instead of the kenalan, no membership needed, dates from the schedule, and leaving a locked team by a statement letter.
- **Gemini and OpenRouter.** They have no tools, so they don't get the guide. They answer from the knowledge's pages and guidebook links, and from the timeline already in their request.

## Consequences

- **P&D changes reach Gogo with the site.** A new rule, fee or FAQ answer needs no bot release, and neither does a guidebook moved to Drive. Two things in the bot still follow the site by hand:
  - the guidebook links in `tech-league.md`, if the PDFs move
  - `LEAGUE_TEAMS`, which is only the fallback
- **What a read costs.** With the site's data on 7 December 2026, the guide is about 9,300 characters and a category's guidebook about 5,600 to 6,500. The read comes once in a turn, and later rounds read it from the cache. The knowledge sent on every request stays about the same size (19,545 characters, 122 more), and the instructions gain one bullet.
- **The evals.** They now have a case for each kind of question participants ask:
  - `league-fee`: the fee wave in force
  - `league-software-works`: Software Development's works and GitLab
  - `league-uiux-judging`: UI/UX's 50/50, then 60/40, judging
  - `league-business-finance`: Business Plan's three-year model and its template
  - `league-withdraw`, `league-deadline`, `league-guidebook`
  - `league-prize-amount`: no amount made up
  - `league-no-guide`: no fee guessed when the route answers 404

  The category cases check that the right category was read. All pass in CI against the mocked model.
- **The live eval** against Sonnet 5.5 hasn't run yet: running it needs the chapter's Anthropic key on the VM.
