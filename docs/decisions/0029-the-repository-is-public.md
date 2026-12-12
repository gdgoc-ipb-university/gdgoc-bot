# 0029. The repository is public

- Status: Accepted
- Date: 2026-12-12
- Links: #219, decided by Aldio (Web Tech); supersedes [0001](0001-private-repository.md)

## Context

[ADR 0001](0001-private-repository.md) put the bot in a private repository, so its chat instructions, staff commands and abuse limits wouldn't be readable by everyone. On 12 December 2026, around 12:38 UTC, `gdgoc-ipb-university/gdgoc-bot` became public: GitHub's repository record was last updated then, and its visibility reads `public`. Who changed it, and why, is not recorded: reason not recorded.

The change showed first in CI: the organization's self-hosted runner group `ci`, on Evergarden, doesn't take public repositories, so every run waited in the queue for a runner. Aldio confirmed the same day that the repository stays public.

Checked on 12 December 2026:

- **Secrets in the history.** A search of every commit on GitHub for key-like strings (Anthropic, Google, OpenRouter and GitHub keys, private keys, Discord bot tokens and webhook URLs) found none. The bot's secrets have only ever lived on its hosts ([`docs/DEPLOY.md`](../DEPLOY.md)).
- **Settings.** Secret scanning and push protection are on. Workflows get a read-only `GITHUB_TOKEN` by default. Pull requests from first-time contributors' forks wait for approval before their workflows run. No workflow uses `pull_request_target`: CI runs on `pull_request` and pushes to `main`, and Release only by hand (`workflow_dispatch`).
- **GitHub Free** ([rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets), [Actions billing](https://docs.github.com/en/actions/concepts/billing-and-usage)): "Rulesets are available in public repositories with GitHub Free and GitHub Free for organizations"; GitHub Actions usage is free for standard GitHub-hosted runners in public repositories.

Asked the same day whether to add rulesets now that GitHub Free enforces them here, Aldio said yes, and on 12 December 2026, around 13:54 UTC, two were created as copies of gdgoc-web's, both active:

- **"Protect main"**, on the default branch: no deletion, no force push, changes only through a pull request merged by squash only, with no approvals required and every conversation resolved, and the check "Lint, typecheck and test" from GitHub Actions required, not strict (the branch needn't be up to date with `main`).
- **"Protect release"**, on `refs/heads/release`: the same, but merge commits only.
- Organization admins can always bypass both.

## Decision

`gdgoc-ipb-university/gdgoc-bot` is public. Everything in it, issues, pull requests, the `docs/pr-evidence` branch and the history included, is written for anyone to read. Its merge rules are rulesets GitHub enforces, "Protect main" and "Protect release", no longer rules people follow on their own.

## Consequences

- **CI runs on GitHub-hosted runners**: the repository variable `CI_RUNNER` was deleted, so `ci.yml` runs on `ubuntu-latest`, without using the organization's minutes. Set `CI_RUNNER=evergarden` again only if the repository goes private again; the `ci` group refuses public repositories.
- **Forks.** A pull request from a first-time contributor's fork runs no workflow until a maintainer approves it. The default token stays read-only, and no workflow may use `pull_request_target`, which would run a fork's code with this repository's token and secrets.
- **Secrets.** Secret scanning and push protection stay on. The rules in [`docs/CONTRIBUTING.md`](../CONTRIBUTING.md#security) don't change: secrets live only on the hosts, and a secret pushed anyway is rotated first.
- **Readable by everyone.** The chat's instructions, abuse limits and staff commands, the concern of ADR 0001, are public. Safety can't rest on them being secret: code keeps the checks that matter (pings, links, flags, masking, limits). Issues, pull requests and evidence never carry member names, Discord usernames or ids, message contents, roster or probation details, or partner terms.
- **Rulesets.** GitHub now refuses what [`docs/CONTRIBUTING.md`](../CONTRIBUTING.md#what-github-enforces-here) used to ask people not to do: a squash into `release` or a merge commit into `main`, a merge before CI passes or with a conversation open, a push straight to either branch, a force push or a deletion. Organization admins can still bypass them, so they keep following them by hand. What stays a convention: only the release workflow's pull request goes to `release`. If the repository goes private again on GitHub Free, the rulesets stop being enforced, and the guide has to say so again.
- **Evidence.** Images on `docs/pr-evidence` load for anyone, by their blob link with `?raw=true` as before.
- **Unchanged from ADR 0001:** the bot stays in its own repository, shares the website's Discord application, and the board doesn't add this repository's issues on its own.
