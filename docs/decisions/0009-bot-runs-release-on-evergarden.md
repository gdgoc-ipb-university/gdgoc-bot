# 0009. The bot runs `release` on Evergarden, the chapter's production host

- Status: Superseded by [0018](0018-bot-runs-release-on-mitya.md)
- Date: 2026-11-13
- Links: #51 (comment of 13 November 2026), decided by Aldio (Web Tech); gdgoc-ipb-university/gdgoc-web#278 (D3 and D7); supersedes [0004](0004-bot-runs-release-on-the-staging-vm.md)

## Context

[ADR 0004](0004-bot-runs-release-on-the-staging-vm.md) put the bot on the staging VM, Tsukuru, which had room for one more small process. On 13 November 2026 the chapter moved its production backend, Convex, to a self-hosted host, Evergarden, and decided production belongs there, apart from staging. Tsukuru keeps staging and the monitors.

The bot's health endpoint listens only on 127.0.0.1, so Uptime Kuma on Tsukuru can't reach it once the bot runs on another host.

## Decision

The bot runs on Evergarden as systemd user units of `arisu`, the production user, with lingering, under that user's CPU and memory reservation. Its credentials live in `~/credentials/gdgoc-bot/` of that account, as every credential on these hosts lives under `~/credentials/<project>/` of the account that uses it.

Everything else in 0004 stands: one instance with the chapter's token, `release` pulled every 5 minutes through a read-only deploy key, and no staging bot. A heartbeat timer pushes the bot's health to Uptime Kuma on another host. A host move stops and masks the old copy before the new one starts.

## Consequences

- Evergarden is also a shared development VM. The bot's memory cap stays, and its user's slice is reserved CPU and memory ahead of development sessions.
- Monitoring no longer depends on the host: the heartbeat goes quiet if the bot, its timer or the host stops, and the monitor alerts.
- The bot reads production: Convex Cloud from the Discord launch, then the self-hosted Convex site host, `https://convex-site.gdgocipb.com`, from the Convex cutover.
- Moving hosts again follows "Moving to another host" in [`docs/DEPLOY.md`](../DEPLOY.md). The old host keeps its checkout, deploy key and environment file until the rollback window ends, then loses them, so no other copy of the token is left.
