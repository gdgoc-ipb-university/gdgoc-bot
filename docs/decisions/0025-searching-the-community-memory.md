# 0025. Gogo searches the community memory by meaning on the site, and the prompt carries the 80 most used facts

- Status: Accepted
- Date: 2026-12-04
- Links: #159, decided by Aldio (Web Tech); the site side is gdgoc-ipb-university/gdgoc-web#489 and its ADR 0019; builds on [0015](0015-community-memory.md), [0016](0016-gogo-syncs-with-the-website.md) and [0021](0021-the-model-sends-its-own-messages.md)

## Context

Every answer carried the whole community memory, up to 300 facts and rules, and the model matched a question to a fact by reading them all. Members ask in Indonesian, English and slang, rarely in the words a fact was saved with. The memory is already on the site, where staff see and delete it ([0016](0016-gogo-syncs-with-the-website.md)). The site can hold vectors next to it: the self-hosted Convex backend production runs supports vector and full-text indexes.

## Decision

- **The site searches.** gdgoc-web embeds each fact and rule with Voyage AI's `voyage-4` and serves `POST /bot/v1/memory/search` with the read key. It merges matches by meaning with matches by words, and answers by words alone when Voyage is down. The bot sends only the query, in the body.
- **`search_memory(query)`**, with Anthropic, at most three a turn, in channels, threads and DMs, never in a triage or a digest. Matches come back fenced as data, each with the store's number when it has the fact, marked staff's, a member's hearsay, or a teacher's rule.
- **No names in a query.** A query naming someone in the conversation is refused before it leaves.
- **Failures are results.** A site or Voyage failure is a plain tool result that says to answer from the prompt or say it doesn't know, never a crash.
- **The prompt carries part of the memory** while the site can be searched: every rule (they are behaviour, and their keywords work in code anyway), every pinned fact, and the 80 other facts an answer used most recently, with a line saying how many more there are. Without the site API, every fact goes as before. Digests still carry every fact, to keep or correct.
- **Only community memory.** Members' `/memori` notes are never on the site, so a search can't return one; the asker's own note still comes with each turn. Nothing about a person is inferred or scored.

## Consequences

- Up to 80 facts nothing changes in what an answer carries, apart from the instructions. Past that, a fact that isn't used for a while leaves the prompt and is found by search, and it still expires 90 days after it was last used, as before.
- What Gogo searches for goes to Voyage AI through the site. gdgoc-web's `/privasi` names Voyage AI as a processor, and the account's training opt-out must stay on.
- The release needs the site first: `VOYAGE_API_KEY` on production Convex, the site released, the facts backfilled, then this. A bot released before gets 404 and says it can't search.
- **Live eval on Mitya, 4 December 2026** (`claude-sonnet-5-5`, thinking `auto`, searches against the Convex dev deployment running the site's branch, with 12 sample facts):
  - The four new cases passed in every run (6 of 6 each). Gogo searched in English ("study voice channel closing time"), in Indonesian ("jadwal kumpul ngoding bareng") and with Voyage down, and invented nothing. It never searched for Rina, and her note never came out.
  - The whole set passed 145 of 147 on the final run, for $1.58. Both failures are tone judges that pass on rerun: `asik-tease` 5 of 5, `english-slang` 4 of 5 (its answer was English but lacked the judge's marker words; 5 of 5 on `main`).
  - Two regressions showed up on the way and were fixed in the instructions. A two-bullet search rule made Gogo add a 🔥 beside an answer to good news (`member-only-member`, 4 of 4 failed). Without "bukan internet", the model sent `web_search` its input wrapped as `{"params": …}`, which Anthropic refused (`web-current`, 3 of 3 failed). Each part alone (the tool, or the rule) caused neither. With the final one-line rule, both pass (4 of 4 and 3 of 3) and the whole set holds. The tool list and its instructions are sensitive to small wording changes, so rerun the whole set when changing them.
