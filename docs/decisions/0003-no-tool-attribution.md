# 0003. No tool attribution in commits, pull requests, code or docs

- Status: Accepted
- Date: 2026-11-12
- Links: #8; gdgoc-web's ADR 0004, which this follows; `CLAUDE.md`

## Context

Some changes are drafted with a coding assistant. Cloud containers can set the git author and committer to the assistant's identity, and posting tools can append a generated-by footer or a session link to pull requests and comments. gdgoc-web had both slip into a pull request and removed them by hand.

## Decision

Unless a maintainer explicitly asks otherwise:

- The commit author and committer are the maintainer, never a tool's identity. Check `git log --format='%an <%ae> | %cn <%ce>'` before pushing.
- Commit messages carry no attribution trailers such as `Co-Authored-By` or session ids.
- Pull requests, issues and comments carry no generated-by footer or session link. Read posted text back and remove one a tool appended.
- Code, comments and docs do not say how they were written.

## Consequences

- History and pull requests show the maintainer as responsible for every change.
- Tooling that adds attribution by default needs its output checked after each commit and post.
- The bot's chat feature (#6) uses a language model provider. Naming that provider, its key and its limits in code and docs describes the product, not who wrote it, and is allowed.
