# Commits and pull requests

Do not credit or mention a coding assistant anywhere, unless a maintainer explicitly asks for it ([ADR 0003](docs/decisions/0003-no-tool-attribution.md)):

- Commit author and committer are the maintainer, never an AI identity. Cloud containers may set `user.name`/`user.email` to `Claude <noreply@anthropic.com>`; set them to `Aldio Lisafron <78518262+al-dioooo@users.noreply.github.com>` before the first commit and check `git log --format='%an <%ae> | %cn <%ce>'` before pushing.
- No `Co-Authored-By: Claude …` or `Claude-Session:` trailers in commit messages.
- No "Generated with Claude Code" footer or session link in pull request descriptions, issues, or comments. Tools may append one when posting; read the posted text back and remove it.
- Code, comments and docs never say how they were written. The chat feature (#6) calls a language model provider; naming that provider where the code uses it is fine.

# Working on an issue

The full rules are in `docs/CONTRIBUTING.md`; these are the ones to check every time.

- Post the approach on the issue before implementing: a short comment on what will change and where.
- Commit per logical step on a `yorha/<kebab-name>` branch, with `pnpm check` and `pnpm test` green before each commit.
- Keep a pull request under about 500 changed lines, or split it into a stack of pull requests.
- Put screenshots and other evidence on the `docs/pr-evidence` branch under `issue-<N>/<slug>/`, never on a new branch; never force-push or merge `docs/pr-evidence`. See "Evidence" in `docs/CONTRIBUTING.md`.
- The repository is public ([ADR 0029](docs/decisions/0029-the-repository-is-public.md)): issues, pull requests, evidence and commits are readable by anyone. Rulesets enforce squash-only `main`, merge-commit `release`, the "Lint, typecheck and test" check and no force pushes or deletions; organization admins can bypass them, so never use the bypass. See "What GitHub enforces here" in `docs/CONTRIBUTING.md`.

# Releases and the bot

Mitya, the chapter's production host, runs `release` ([ADR 0018](docs/decisions/0018-bot-runs-release-on-mitya.md)). Never push to `release`, and never merge a `main` → `release` pull request, unless the maintainer asks; see "Releasing" in `docs/CONTRIBUTING.md`.

Never run the bot with the chapter's bot token anywhere but Mitya: a second copy would answer every message twice. Try changes with your own Discord application in a test server.

# Project board

This repository's issues are not added to [project 1](https://github.com/orgs/gdgoc-ipb-university/projects/1) automatically. Sessions without the project scope leave the board to the maintainer.
