# 0002. `main` accepts squash merges only

- Status: Accepted
- Date: 2026-11-12
- Links: #8; gdgoc-web's ADR 0003, which this follows; `docs/CONTRIBUTING.md`

## Context

Branches collect several small commits, one per finished step, and the board closes an issue when the pull request that says `Closes #N` merges. Merge commits or rebased branches would put every intermediate step on `main`. gdgoc-web enforces squash-only `main` with a repository ruleset, but this repository is private and the organization's free plan offers no rulesets or branch protection for private repositories ([ADR 0001](0001-private-repository.md)).

## Decision

Pull requests merge into `main` with **Squash and merge** only, after "Lint, typecheck and test" passes on the pull request's own head commit. Nobody pushes to `main` directly, force-pushes it or deletes it. GitHub does not enforce any of this here: these are rules people follow.

The repository settings allow squash merges and merge commits, because release pull requests into `release` need merge commits ([ADR 0004](0004-bot-runs-release-on-the-staging-vm.md)). Rebase merging is off, and merged branches are deleted.

## Consequences

- Each pull request is one commit on `main`, titled with the pull request title and its number, so `git log` on `main` reads as a list of shipped issues and any one can be reverted alone.
- Commits on a branch can be as small as a step; their messages survive only in the squash commit body.
- GitHub also offers "Create a merge commit" on pull requests to `main`, and will merge a red pull request. The person merging checks both.
- Stacked pull requests merge in order. After the branch below is merged and deleted, GitHub retargets the next one to `main`.
- If the organization moves to a paid plan, turn these rules into a ruleset like gdgoc-web's "Protect main".
