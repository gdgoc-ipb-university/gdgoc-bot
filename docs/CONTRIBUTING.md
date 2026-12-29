# Contributing

How a change moves from an issue to the bot in the chapter server. This is gdgoc-web's contribution SOP (its `docs/CONTRIBUTING.md`, from gdgoc-ipb-university/gdgoc-web#124), adapted to a public repository ([ADR 0029](decisions/0029-the-repository-is-public.md)) whose only deployment is the bot on Mitya, the chapter's production host (#8, #51, #146).

The [project board](https://github.com/orgs/gdgoc-ipb-university/projects/1) readme holds the working agreements. Where it already states a rule, this guide quotes it in one line and links the board; the board wins if the two ever disagree.

## What GitHub enforces here

The repository is public, and GitHub Free enforces rulesets on public repositories. Two rulesets, copies of gdgoc-web's, guard the branches since 12 December 2026 ([ADR 0029](decisions/0029-the-repository-is-public.md)):

- **"Protect main"**, on `main`: changes only through a pull request, merged with **Squash and merge** only ([ADR 0002](decisions/0002-squash-only-merges.md)); "Lint, typecheck and test" from GitHub Actions passing on the pull request's head; every conversation resolved. No approval is required ("Human review only when asked for"), and the check isn't strict: the branch needn't be up to date with `main`. No force push, no deletion.
- **"Protect release"**, on `release`: the same, but **Create a merge commit** only, so `release` never gets a commit `main` doesn't have ([ADR 0004](decisions/0004-bot-runs-release-on-the-staging-vm.md)).

Organization admins can bypass both: they follow the rules anyway. What GitHub doesn't check: only the release pull request goes to `release`; GitHub would merge another pull request there that passes the ruleset.

The other settings: rebase merging is off, merged branches are deleted, secret scanning and push protection are on, workflows get a read-only token by default, and a first-time contributor's fork waits for approval before its workflows run. No workflow may use `pull_request_target`: it would run a fork's code with this repository's token. If the repository goes private again, GitHub Free stops enforcing the rulesets: then every rule above is one people follow, and this section has to say so.

### Where CI runs

CI runs on GitHub's runners (`ubuntu-latest`), which are free for public repositories ([ADR 0029](decisions/0029-the-repository-is-public.md)). `ci.yml` runs on `${{ vars.CI_RUNNER || 'ubuntu-latest' }}`, and the repository variable `CI_RUNNER` is unset. The organization's self-hosted runner on Evergarden, in the runner group `ci`, doesn't take public repositories: set `CI_RUNNER` to `evergarden` again (`gh variable set CI_RUNNER --body evergarden --repo gdgoc-ipb-university/gdgoc-bot`) only if this repository goes private again, where Actions minutes count against the organization's 2,000 a month. gdgoc-web has its own `CI_RUNNER`: GitHub Free does not pass organization variables to private repositories. That runner shares the host with development sessions and other projects, though no longer with the bot and the website (they moved to Mitya on 26 November 2026), so it is capped below them and sandboxed away from them; its setup, limits and removal are in gdgoc-web's [`deploy/ci-runner/`](https://github.com/gdgoc-ipb-university/gdgoc-web/tree/main/deploy/ci-runner) (gdgoc-web#422). A job there cannot reach the host's local services, Docker or private networks, and a test that opens a server should listen on port 0, as the health tests do. The Release workflow stays on `ubuntu-latest`: it holds a write token and runs about a dozen times a month.

## How work starts

1. **Issue first.** Every change answers to an issue, opened from the bug, feature or task form. The repository is public, so anyone reads it: no member names, Discord usernames or ids, message contents, roster names, probation details or partner terms in issues.
2. **Approach comment.** Before writing code, post a short comment on the issue: what you will change, where, and anything that needs a decision. Two or three sentences are enough. If the plan needs the Lead or BoD, add the `needs-decision` label and wait.
3. **Board card.** The board does not add this repository's issues on its own, so add the card by hand: open the issue's **Projects** box and pick the board. Every E12 sub-issue (#1) gets one. Then set Priority, Size and Area, and move it to In progress when you start: "In progress: Being worked on. Limit 3" ([board](https://github.com/orgs/gdgoc-ipb-university/projects/1)). An XL item is split into sub-issues before anyone starts it.

## Branches and commits

"Branches are `yorha/<kebab-name>`; commit and PR titles follow Conventional Commits with the Area as scope" ([board](https://github.com/orgs/gdgoc-ipb-university/projects/1)).

- **Trunk.** Branch from `main` and merge back into `main`. `main` is the integration branch; the VM runs `release`, which only takes release pull requests (see [Releasing](#releasing)). The change type goes in the branch slug (`yorha/fix-reminder-time`), not in a `feature/` or `fix/` prefix.
- **Granularity.** One logical change per commit, roughly 5 to 100 lines: a config field, the command that uses it, its tests, the docs. A commit should build and pass the tests on its own.
- **Frequency.** Commit when a step is finished, not at the end of the day. Several small commits on the branch are fine; the pull request is squashed into one commit on `main` ([ADR 0002](decisions/0002-squash-only-merges.md)).
- **Message.** `type(scope): description`, for example `feat(remind): post deadlines a day ahead`.
  - `type` is one of `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `chore`, `ci`.
  - `scope` is the bot's area, in lower-case kebab form: `runtime` (connection, config, logs, health), `deploy` (the files under `deploy/` and the VM), `commands` (member slash commands), `announce`, `remind`, `chat`, `staff`. Repository-wide changes use `repo`, `readme` or `claude`; releases use `release`, and evidence commits use `evidence`.
  - The description is lower-case, says what the change does, and has no full stop. Add a body when the reason is not obvious from the diff.
- **Checks before each commit.** `pnpm check` and `pnpm test` pass. Run `pnpm build` as well when the build config or dependencies change.
- **Authorship.** Commit under your own name and email. Commit messages carry no tool trailers ([ADR 0003](decisions/0003-no-tool-attribution.md)).

## Pull requests

"One issue per PR. The PR body says `Closes #N`, so merging moves the card to Done" ([board](https://github.com/orgs/gdgoc-ipb-university/projects/1)).

- **Title.** `type(scope): description (#issue)`, for example `docs(repo): adopt the contribution SOP from gdgoc-web (#8)`. The squash commit on `main` takes this title.
- **Size.** Keep a pull request under about 500 changed lines, not counting `pnpm-lock.yaml` or images. Larger work becomes a stack: each pull request is based on the previous one's branch, says in its body which part of the stack it is, and merges in order. GitHub retargets the next one to `main` when the branch below it is deleted.
- **Body.** Use the template in `.github/pull_request_template.md`:
  - **Summary:** what changed, `Closes #N`, and the Linear `GDG-xx` issue if there is one.
  - **Problem:** what was wrong or missing, and for whom.
  - **Solution:** how this solves it, and the choices a reader would not guess from the diff.
  - **Test evidence:** the check boxes, plus what you tried with a test application (see [Trying a change](#trying-a-change)) and any evidence (see [Evidence](#evidence)).
  - **Deployment prerequisites:** variables to add to the VM's environment file, intents or permissions to change in the Discord developer portal, files under `deploy/` to reinstall on the VM. "None" when there are none.
  - **Notes:** follow-ups, open questions, and migration steps when they apply.
- **Review.** "Human review only when asked for" ([board](https://github.com/orgs/gdgoc-ipb-university/projects/1)). There are no required reviewers; ask on the pull request when you want one.
- **Merge.** Once "Lint, typecheck and test" passes on the pull request's own head commit and every conversation is resolved, **Squash and merge**, the only method "Protect main" allows (see [What GitHub enforces here](#what-github-enforces-here)). Organization admins can bypass the ruleset: never do so to merge a red or unresolved pull request.
- **Done.** "Done means shipped: `pnpm test`, `pnpm check`, `pnpm build` pass, docs are updated, and user-facing changes are checked on production" ([board](https://github.com/orgs/gdgoc-ipb-university/projects/1)). For the bot, production is the chapter server. The card moves to Done when the pull request merges to `main`; the check in the server follows the next release.

### Trying a change

There is no staging copy of the bot: every copy that logs in with the chapter's bot token receives every event, so two would answer every message twice ([ADR 0004](decisions/0004-bot-runs-release-on-the-staging-vm.md)). Never run the chapter's token outside the VM.

To see a change in Discord before it merges, create your own application in the Discord Developer Portal, add its bot to a test server you own, and run the bot locally with that application's token, client id and server id. Unit tests mock Discord and need no token.

### Evidence

Screenshots, recordings, log excerpts and other evidence for a pull request go on one shared branch, `docs/pr-evidence`, under `issue-<N>/<slug>/`. Discord screenshots come from a test server, or have names and avatars cropped out; log excerpts never contain message text.

- **Embed** each image in the pull request body by its blob URL with `?raw=true`: `https://github.com/gdgoc-ipb-university/gdgoc-bot/blob/docs/pr-evidence/issue-<N>/<slug>/<file>.png?raw=true`. The repository is public, so the blob link loads for anyone; keep it rather than a `raw.githubusercontent.com` link, so the evidence of earlier pull requests reads the same way.
- **Index.** Add a row for the folder to the index table in that branch's README.
- **One branch.** Never create a per-PR evidence branch. `docs/pr-evidence` is never merged and never force-pushed.

The branch does not exist until the first pull request that needs it. Whoever adds the first evidence creates it as an orphan, with a `README.md` modelled on gdgoc-web's: the layout, the link form above, the commands to add files, and the index table.

```sh
git worktree add --orphan -b docs/pr-evidence ../gdgoc-bot-evidence
# write README.md, copy files into issue-<N>/<slug>/, then
git -C ../gdgoc-bot-evidence add README.md issue-<N>
git -C ../gdgoc-bot-evidence commit -m "docs(evidence): <what> for #<N>"
git -C ../gdgoc-bot-evidence push -u origin docs/pr-evidence
```

## Releasing

Mitya runs `release`, not `main` ([ADR 0018](decisions/0018-bot-runs-release-on-mitya.md)). A merge to `main` waits for the next release.

1. The maintainer runs **Actions → Release → Run workflow**. It opens a `main` → `release` pull request, `chore(release): YYYY-MM-DD WIB`, listing every commit, pull request and closed issue it ships. It stops with a notice when `main` has nothing new, and refuses when a release pull request is already open.
2. Before merging, do what the shipped pull requests list under deployment prerequisites: add variables to the VM's environment file, change the application in the Discord developer portal, reinstall changed files under `deploy/`.
3. Merge it with a **merge commit**, the only method "Protect release" allows.
4. Within about 5 minutes the VM fetches `release`, builds, restarts the bot and checks its health ([`docs/DEPLOY.md`](DEPLOY.md)). Check in the chapter server that the bot is online and the shipped changes work; `journalctl --user -u gdgoc-bot-update` on the VM shows the update.

A hotfix is a normal pull request to `main` followed by a release. Never push to `release` directly.

## Documentation

- **README.** `README.md` keeps an overview, the tech stack, how to run it locally, the environment variables, and deployment. A change that touches any of them updates the README in the same pull request.
- **Decisions.** When a decision settles on an issue or epic, record it as an ADR in [`docs/decisions/`](decisions/README.md), so the reason stays findable after the issue closes.

## Security

- Never commit `.env` files, the bot token, the site's read key, deploy keys, the heartbeat's push URL or logs. `.gitignore` ignores `.env*` (except `.env.example`) and `*.log`; check `git status` before you commit anyway.
- The chapter's secrets live only on the host, in `~/credentials/gdgoc-bot/` of the account that runs the bot, outside the checkout ([`docs/DEPLOY.md`](DEPLOY.md)). Your own test application's secrets stay in your local `.env`.
- The bot never logs what members write: no message text in logs, errors or evidence.
- Never commit real member data: exports, screenshots with names, Discord ids. Tests and fixtures use made-up people.
- If a secret is committed, pushed or pasted, rotate it first, then remove it. Rewriting history does not undo the exposure. The bot token is shared with gdgoc-web, so after resetting it in the Discord developer portal, set the new one on production's and staging's gdgoc-api as well as on the VM.
