# 0018. The bot runs `release` on Mitya

- Status: Accepted
- Date: 2026-11-26
- Links: #146, decided by Aldio (Web Tech); gdgoc-ipb-university/gdgoc-web ADR 0016; supersedes [0009](0009-bot-runs-release-on-evergarden.md)

## Context

From 13 November 2026 the bot ran on Evergarden, the chapter's production host, as `arisu`'s systemd user units ([0009](0009-bot-runs-release-on-evergarden.md)), beside the website and its self-hosted Convex backend. The same VM carries development sessions, the CI runners and other projects, and it ran short of memory and disk. Aldio moved production off Evergarden on 26 November 2026 to free it for development work: the website and the bot to Mitya, Convex to an AWS VM.

## Decision

The bot runs `release` on Mitya, a small VM, as `arisu`'s systemd user units, set up and updated as before ([`docs/DEPLOY.md`](../DEPLOY.md)): the update timer pulls `release`, builds and restarts the bot, and the heartbeat timer pushes its health to Uptime Kuma. It is still the only copy that runs the chapter's token. Evergarden's units are disabled.

## Consequences

- The bot shares Mitya (4 vCPU, 3.9 GB of memory) with the website, whose release builds are memory-hungry, and with other projects. The unit's 512 MB cap stays, and nothing reserves memory for `arisu` on Mitya.
- The bot reaches the site's Convex backend over its public URLs, as it did before.
- Mitya reuses the deploy key made on Evergarden, which still holds a copy, and Evergarden's units are disabled but not masked. Mitya should get a key of its own, and Evergarden's units should be masked.
- CI's self-hosted runner stays on Evergarden.
