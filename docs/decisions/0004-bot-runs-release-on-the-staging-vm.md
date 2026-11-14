# 0004. The bot runs `release` on the staging VM, as a single instance

- Status: Superseded by [0009](0009-bot-runs-release-on-evergarden.md)
- Date: 2026-11-12
- Links: E12 (#1) and #8, decided by Aldio (Web Tech); gdgoc-web's ADR 0006, which this follows; `.github/workflows/release.yml`; "Releasing" in `docs/CONTRIBUTING.md`

## Context

The bot keeps a gateway connection to Discord open all the time, so it needs a host for an always-on Node process. E12's setup listed a platform such as Railway or Fly as one option. The chapter already runs the website's staging preview on a VM, "Tsukuru", which has room for one more small process.

Every copy of the bot that logs in with the bot token receives every event. Two copies would both reply to each mention and DM, and both would race to answer each slash command, with one of them failing. So there can be no staging copy of the bot next to the live one, and nobody runs the chapter's token anywhere else.

gdgoc-web deploys production from a `release` branch and previews `main` on the staging VM. #2 first asked for a merge to `main` to redeploy the bot.

## Decision

- **Host:** the bot runs on the staging VM as a systemd user service, started at boot through lingering and restarted when it exits. It is the only copy that uses the chapter's bot token.
- **Branch:** the VM runs `release`. `main` is the integration branch and is not deployed anywhere. To release, the maintainer runs the **Release** workflow, which opens a `main` → `release` pull request, and merges it with a merge commit.
- **Updates are pulled, never pushed:** a timer on the VM fetches `release` every few minutes through a read-only deploy key. When it has moved, the VM installs, builds, restarts the service and checks its health endpoint. Nothing on GitHub connects to the VM.
- **Trying a change:** run it locally with your own Discord application in a test server, never with the chapter's token.

## Consequences

- A merge to `main` does not reach the bot on its own. It waits for the next release, so a check in the chapter server happens after the release, not after the merge. This replaces "a merge to `main` redeploys it" in #2.
- There is no staging bot. Changes are tried against a test application before they are released, and a bad release is undone by a revert on `main` and another release.
- Each release restarts the bot, which is offline for a few seconds. Slash commands used during the restart fail, and Discord retries nothing.
- The VM is shared with the website's staging build and reboots now and then. The service has a memory cap so the bot cannot starve the build, and lingering brings it back after a reboot.
- GitHub enforces nothing on `release` in this private repository ([ADR 0001](0001-private-repository.md)). Never push to it directly, and merge release pull requests with a merge commit, never a squash, so `release..main` stays exactly what the next release ships.
- Release pull requests are opened with `GITHUB_TOKEN`, which starts no other workflows. They rely on the CI check that already passed on `main`'s tip commit, and the repository must allow GitHub Actions to create pull requests.
