# 0001. The bot lives in its own private repository

- Status: Superseded by [0029](0029-the-repository-is-public.md)
- Date: 2026-11-12
- Links: E12 (#1), decided by Aldio (Web Tech); gdgoc-ipb-university/gdgoc-web#241 for the shared Discord application

## Context

The chapter's Discord bot chats with members, posts announcements and reminders, and gives staff a few commands. It uses the same Discord application as the website, which links members' Discord accounts and adds them to the server (E11 in gdgoc-web). The website's repository, `gdgoc-ipb-university/gdgoc-web`, is public and deploys to Vercel and Convex. The options were a folder in that repository or a repository of its own.

- **Security:** the bot's chat instructions, staff commands and abuse limits should not be readable by everyone.
- **A lean site:** the website should not carry an always-on process, a chat client or Discord gateway code.
- **Hosting:** the bot keeps a gateway connection to Discord open all the time. Vercel and Convex cannot hold one, so it needs its own host anyway.

## Decision

The bot lives in `gdgoc-ipb-university/gdgoc-bot`, a private repository in the organization, and follows the same contribution SOP as gdgoc-web (#8). gdgoc-web changes only for what the bot reads from it: read-only endpoints (gdgoc-ipb-university/gdgoc-web#259) and the privacy page (gdgoc-ipb-university/gdgoc-web#260).

## Consequences

- The organization is on GitHub's free plan, which gives private repositories no rulesets and no branch protection. Squash-only `main`, merge-commit `release`, required CI and "never push to `release`" are rules people follow; `docs/CONTRIBUTING.md` says so where it states them.
- The board does not add this repository's issues automatically. Cards for E12's sub-issues are added by hand.
- Evidence images on the `docs/pr-evidence` branch are private too. They are embedded through `github.com/…/blob/…?raw=true` links, which load for signed-in members of the repository, not `raw.githubusercontent.com` links, which do not.
- Actions minutes for private repositories come out of the organization's monthly allowance, so CI stays short and cancels superseded runs.
- The website and the bot share one Discord application and bot token. The site assigns roles and creates channels; the bot never does, so the two never fight over the same change.
