# gdgoc-bot

The GDGoC IPB University Discord bot: chat, announcements, reminders and staff commands (E12, #1).

It is the same Discord application and bot as the one the website, [gdgoc-web](https://github.com/gdgoc-ipb-university/gdgoc-web), uses to link members' Discord accounts, so members see one bot. The website adds members to the server and syncs roles and channels; the bot never assigns roles or creates channels. The site is the source of truth, and the bot only reads it. Discord shows the bot under the application's name, so no name is written in the code.

## Stack

- Node.js 24 and TypeScript 5.9, compiled by `tsc` to `dist/`. Imports end in `.ts`, so Node can also run the source directly.
- [discord.js](https://discord.js.org) 14.
- pnpm 11, pinned by `packageManager` in `package.json`.
- Vitest 4 for tests, ESLint 10 with type-aware rules from typescript-eslint.

## Scripts

| Command | What it does |
| --- | --- |
| `pnpm check` | ESLint, then TypeScript, as CI runs them |
| `pnpm test` | Vitest, once. Discord is mocked, so no token is needed |
| `pnpm build` | Compiles `src/` to `dist/`, leaving `dist/` as it was when there is a type error |

## Environment variables

The bot reads its settings from the environment and refuses to start, with exit code 78, when a required one is missing or malformed. The error names the variable, never its value. [`.env.example`](.env.example) lists the names; values are never committed.

| Variable | Required | What it is |
| --- | --- | --- |
| `DISCORD_BOT_TOKEN` | Yes | The application's bot token. The chapter's token is shared with gdgoc-web and lives only on the VM; locally, use your own test application's. |
| `DISCORD_CLIENT_ID` | Yes | The application id. |
| `DISCORD_GUILD_ID` | Yes | The server the bot serves and registers its slash commands on: the chapter server on the VM, your test server locally. |
| `SITE_URL` | Yes | The website's origin, for example `https://www.gdgocipb.com`. Only the origin is kept. |
| `BOT_READ_KEY` | No | Read-only key for the site's bot endpoints (gdgoc-ipb-university/gdgoc-web#259). Unused until those exist. |
| `HEALTH_PORT` | No | Port of the health endpoint on 127.0.0.1. Defaults to 3110, because 3104 on the VM is the website's. |
| `LOG_LEVEL` | No | `debug`, `info` (default), `warn` or `error`. |

## Logs

The bot writes one JSON object per line to stdout, which journald keeps on the VM: `time`, `level`, `msg`, and fields such as the command name or an error. It never logs what members write, and a field named `content` is dropped as a last guard.

## Contributing

Every change starts from an issue and lands through a squash-merged pull request; see [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md). GitHub enforces none of the merge rules in this private repository, so read "What GitHub does not enforce here" before your first merge. Decisions are recorded in [`docs/decisions/`](docs/decisions/README.md).
