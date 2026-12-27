# Deploying the bot

The bot runs on Mitya, the chapter's production host, as systemd user units of `arisu`, the production user, built from the `release` branch ([ADR 0018](decisions/0018-bot-runs-release-on-mitya.md)). It moved from the staging VM, Tsukuru, to Evergarden on 13 November 2026 (#51), and from Evergarden to Mitya on 26 November 2026 (#146), when production left Evergarden to free it for development work. It is the only copy that uses the chapter's bot token: there is no staging bot, because two copies would answer every message twice.

## How a release reaches the host

Nothing on GitHub connects to the host. The host pulls:

1. `gdgoc-bot-update.timer` starts `gdgoc-bot-update.service` every 5 minutes.
2. It runs [`deploy/update.sh`](../deploy/update.sh), which fetches `release` through a read-only deploy key. When `release` is the last healthy commit, it stops there, silently.
3. Otherwise it resets the checkout to `release`, runs `pnpm install --frozen-lockfile` and `pnpm build`, restarts `gdgoc-bot.service`, and waits up to 90 seconds for `GET /health` to answer 200.
4. When the bot reports healthy, the commit is recorded in `~/.local/state/gdgoc-bot/deployed`. If any step fails, the run exits non-zero and the next run tries again. A failed build leaves the running bot and its `dist/` alone; `tsc` writes nothing when there is a type error.

So a merged release pull request is live within about 5 minutes, plus the install and build.

| File in `deploy/` | Installed as | What it does |
| --- | --- | --- |
| `gdgoc-bot.service` | `~/.config/systemd/user/gdgoc-bot.service` | Runs `node dist/index.js` with the environment file. Restarts on any exit except 78, starts at boot through lingering, and is capped at 512 MB. |
| `gdgoc-bot-update.service` | `~/.config/systemd/user/gdgoc-bot-update.service` | Runs `deploy/update.sh` from the checkout, at a lower CPU priority. |
| `gdgoc-bot-update.timer` | `~/.config/systemd/user/gdgoc-bot-update.timer` | Starts the update every 5 minutes. |
| `update.sh` | Runs from the checkout | The update described above. |
| `gdgoc-bot-heartbeat.service` | `~/.config/systemd/user/gdgoc-bot-heartbeat.service` | Runs `deploy/heartbeat.sh` from the checkout. |
| `gdgoc-bot-heartbeat.timer` | `~/.config/systemd/user/gdgoc-bot-heartbeat.timer` | Starts the heartbeat every minute. |
| `heartbeat.sh` | Runs from the checkout | Pushes the bot's health to Uptime Kuma (see [6. Heartbeat](#6-heartbeat)). |

## One-time setup

The orchestrator does this once on the host, as `arisu`. The `systemctl --user` and `journalctl --user` commands need `arisu`'s own user manager, which lingering keeps running (step 4): SSH in as `arisu`, or from an admin account run `sudo -iu arisu`, then `export XDG_RUNTIME_DIR=/run/user/$(id -u)`. Before starting:

- **Node:** 24.20.0 is in `arisu`'s `~/.nvm`. Both service units put `~/.nvm/versions/node/v24.20.0/bin` on `PATH`, because nvm is not on a non-interactive `PATH`. Mitya's system Node is another version (24.22.3), and the units don't use it.
- **pnpm:** it must be on that Node's `bin`. If `~/.nvm/versions/node/v24.20.0/bin/pnpm` doesn't exist, run `corepack enable pnpm` with that Node. Either way, pnpm switches to the version in `packageManager`.
- **Tools:** `git`, `curl` and `flock` are on `/usr/bin`.
- **systemd 254 or later** (`systemctl --version`) for the growing restart delay. Older versions ignore `RestartSteps` and `RestartMaxDelaySec` and restart every 15 seconds. Mitya has 257.
- **Port:** 3110 is free for the health endpoint (`ss -ltn 'sport = :3110'` prints only the header). Otherwise pick another port and set `HEALTH_PORT`.

### Credentials

Every credential on the chapter's hosts lives under `~/credentials/<project>/` of the account that uses it. The bot's are in `arisu`'s `~/credentials/gdgoc-bot/`, a 0700 folder whose files are 0600:

| File | What it is | Used through |
| --- | --- | --- |
| `env` | The environment file, with the bot token and the other keys, the chat's provider key included | `~/.config/gdgoc-bot/env`, a symlink to it, which `gdgoc-bot.service` and `update.sh` read |
| `deploy-key` | The read-only deploy key, titled after its host on GitHub (Mitya still uses Evergarden's; see [1. Deploy key](#1-deploy-key)) | The checkout's `core.sshCommand` |
| `heartbeat` | The Uptime Kuma push URL | `gdgoc-bot-heartbeat.service` (see [6. Heartbeat](#6-heartbeat)) |
| `chatgpt-auth.json`, `chatgpt-host-id` | With `CHAT_PROVIDER=chatgpt`: the ChatGPT plan's sign-in, which the bot refreshes, and this host's id for it; the lock `chatgpt-auth.json.lock` comes and goes beside them | The bot and `pnpm chatgpt-auth` (see [Chat on the ChatGPT plan](#chat-on-the-chatgpt-plan)) |

Each host gets its own deploy key. Copy `env` and `heartbeat` only host to host, over SSH: never through a chat, an issue or a clipboard.

### 1. Deploy key

```sh
install -d -m 700 ~/credentials ~/credentials/gdgoc-bot
ssh-keygen -t ed25519 -N "" -C "$(uname -n) gdgoc-bot read-only" -f ~/credentials/gdgoc-bot/deploy-key
cat ~/credentials/gdgoc-bot/deploy-key.pub
```

Add the public key under **Settings → Deploy keys → Add deploy key** in `gdgoc-ipb-university/gdgoc-bot`, titled after the host, like "Mitya (read-only)", with **Allow write access** off. Or, from a machine where `gh` has admin rights on the repository:

```sh
gh repo deploy-key add deploy-key.pub -R gdgoc-ipb-university/gdgoc-bot -t "Mitya (read-only)"
```

Mitya doesn't have a key of its own yet: the move of 26 November 2026 copied over the key made on Evergarden, titled "Evergarden (read-only)" on GitHub, and Evergarden still holds a copy. An old "Tsukuru staging VM (read-only deploy)" key is on GitHub too. Give Mitya its own key, switch the checkout's `core.sshCommand` to it, then delete the other two.

### 2. Checkout

The checkout lives at `~/gdgoc-bot` and is only ever written by the update script. The key is set for this checkout only, so it doesn't affect other repositories on the host.

```sh
ssh-keyscan github.com >> ~/.ssh/known_hosts   # skip if github.com is already known
GIT_SSH_COMMAND='ssh -i ~/credentials/gdgoc-bot/deploy-key -o IdentitiesOnly=yes' \
  git clone --branch release git@github.com:gdgoc-ipb-university/gdgoc-bot.git ~/gdgoc-bot
git -C ~/gdgoc-bot config core.sshCommand 'ssh -i ~/credentials/gdgoc-bot/deploy-key -o IdentitiesOnly=yes'
```

`release` must exist first; it is created from `main` once.

### 3. Environment file

```sh
install -m 600 /dev/null ~/credentials/gdgoc-bot/env
install -d -m 700 ~/.config/gdgoc-bot
ln -s ~/credentials/gdgoc-bot/env ~/.config/gdgoc-bot/env
```

Then fill in `~/credentials/gdgoc-bot/env` with an editor, one `NAME=value` per line, as in [`.env.example`](../.env.example). The README describes each variable. When moving hosts, copy the file instead (see [Moving to another host](#moving-to-another-host)).

- `DISCORD_BOT_TOKEN`: the same token as `DISCORD_BOT_TOKEN` on gdgoc-web's production Convex deployment.
- `DISCORD_CLIENT_ID`: the application id.
- `DISCORD_GUILD_ID`: the chapter server.
- `SITE_URL=https://www.gdgocipb.com`: the production site, not staging, because this is the chapter's live bot.
- `SITE_API_URL=https://convex-site.gdgocipb.com` and `SITE_API_KEY`: the site's bot API, described in gdgoc-web's `docs/BOT_API.md`, on production's self-hosted site host since the Convex cutover on 13 November 2026 (gdgoc-ipb-university/gdgoc-web#278). The key is the `BOT_READ_KEY` set on that deployment. If the cutover is rolled back, set the URL back to Convex Cloud production's `https://adamant-lobster-969.convex.site`, with the same key, and restart; keep `store.db`, because the data is the same. Leave both out to keep the features that read the site off. The chat also reads `/bot/v1/member-oprec` with the same key (#158, gdgoc-ipb-university/gdgoc-web#464, released on 1 December 2026); a site without it answers 404, and the chat says it can't tell whether the oprec is open. `search_memory` posts to `/bot/v1/memory/search` with the same key (#159, gdgoc-ipb-university/gdgoc-web#489): release the site first, with `VOYAGE_API_KEY` set on its production deployment and the facts backfilled; a site without the route answers 404, which the chat reads as the search being unavailable. Events' `kind` and programs' `scheduleUrl` come with gdgoc-ipb-university/gdgoc-web#538 (#199): release the bot first, since it reads a site without them as serving schedule steps only, and the bot released before it posts a card for every new step. Until the site has `scheduleUrl`, the schedule line links the program's page. The #verifikasi post's "Cek status" asks `/bot/v1/discord/<id>/status` with the same key (#203, gdgoc-ipb-university/gdgoc-web#630); a site without the route answers 404, and the button says the status can't be checked yet.
- `HEALTH_PORT`: only if 3110 is taken.
- `INCIDENT_WEBHOOK_URL`: the same webhook as `INCIDENT_WEBHOOK_URL` in gdgoc-web's `~/credentials/gdgoc-web/web.env`, so the chat's Anthropic alerts reach the Core Team's incident channel with the site's. Copy the line without printing it: `grep '^INCIDENT_WEBHOOK_URL=' ~/credentials/gdgoc-web/web.env >> ~/credentials/gdgoc-bot/env`, then `grep -c '^INCIDENT_WEBHOOK_URL=' ~/credentials/gdgoc-bot/env` prints 1. Leave it out and the failures are only logged.
- `RULES_CHANNEL_ID=1570045531567300641`: `#「📰」rules`, for the rules post.
- `WELCOME_CHANNEL_ID=1570108793042378853`: `#「📢」announcements`, for the welcome post.
- `PERKENALAN_CHANNEL_ID=1570366885113892884`: `#「👋」perkenalan`, for the introduction template. The pinned template already there was posted as the bot, so the first start finds it by its first title, edits it in place and uploads the banner once more; it stays pinned.
- `VERIFY_CHANNEL_ID=1579310907241140366`: `#「✅」verifikasi`, for the post asking members and Tech League participants to link Discord, with the "Cek status" button (#203). Only Gogo and Core Team post there, so the bot's role needs an overwrite that lets it send, as in `#rules`.
- `STAFF_LOG_CHANNEL_ID`: `#moderation-announcements` in Orang Dalam, where AutoMod alerts already go (decided on #7, 14 November 2026), so every staff action is logged there too. Leave it out to keep them in the journal only.
- `STAFF_ROLE_IDS`: the Core Team role's id, so organizers can use the staff commands without Manage Server (decided on #7, 14 November 2026). Add BoD's role, comma-separated, once the site syncs it (gdgoc-ipb-university/gdgoc-web#243), and restart. Leave it out to keep the staff commands for Manage Server only.
- `MEMBER_COMMANDS_PUBLIC`: leave it out, or `false`, while `SITE_API_URL` is the development deployment's, so `/event`, `/tugas` and `/profil` stay with Manage Server and staging data never reaches the whole server. Set `true` once the bot reads production.
- `MEMBER_ROLE_ID=1570125291073048617`: "Member Team", the role the site manages, for `/profil`, for who gets the chat's member-only knowledge in full (#150), and for who gets web search and page reading in the chat (#157).
- `CREATOR_DISCORD_ID=689108865857355930`: Aldio's Discord user id, whom the chat may tag even when he isn't in the conversation (decided on #155, 1 December 2026; others in it, by name, since #298): once a turn, in a message the model sends itself, never when joining in unasked, and not again within 10 minutes in the same channel, thread or DM. Leave it out and Gogo still says Aldio made it, without tagging.
- `ANNOUNCE_EVENTS_CHANNEL_ID=1570312647302320218` and `ANNOUNCE_TASKS_CHANNEL_ID=1570312647302320218`: `#bot-testing` for both while the bot reads the development deployment (decided on #4, 12 November 2026). Event posts move to `#「📢」announcements` (`1570108793042378853`) once it reads production; task posts go to their cohort's channel once the site creates them (gdgoc-ipb-university/gdgoc-web#244), without a change here.
- `ANNOUNCE_EVENTS_PING_ROLE_ID` and `ANNOUNCE_TASKS_PING_ROLE_ID`: leave them out until there are roles to ping, such as the "Kabar …" roles.
- `ANNOUNCE_INTERVAL_MINUTES`: only to poll the site more or less often than every 5 minutes. Reminders read the site at the same interval.
- `REMIND_BEFORE_HOURS`: only to remind at other times than 24 and 2 hours before each deadline. Reminders go where task announcements go, so they're on while `ANNOUNCE_TASKS_CHANNEL_ID` is set.
- `REMIND_PING_ROLE_ID`: leave it out until there is a role for community task reminders to ping.
- `GEMINI_API_KEY`: the chapter's Google AI Studio key, on the free tier ([ADR 0005](decisions/0005-chat-on-gemini-free-tier.md)). It goes here and nowhere else. With it alone, the chat stays off.
- `CHAT_PROVIDER=exosai` and `EXOSAI_API_KEY`: images and Gogo's tools on `deepseek-v4.1-flash:free`, without web search ([ADR 0031](decisions/0031-exosai-images-and-tools.md)). Before switching, confirm the model still has free billing and zero input and output rates in the account catalogue. Keep the key only in the environment file. Remove any overrides for `CHAT_DAILY_LIMIT`, `CHAT_USER_DAILY_LIMIT`, `CHAT_TRIAGE_DAILY_LIMIT`, `CHAT_CHIME_DAILY_LIMIT` and `CHAT_DIGEST_DAILY_LIMIT` for defaults of 400, 20, 0, 0 and 0. Leave the channels and DMs unchanged. Before release, run the chat eval below with `is-bot image-screenshot tools-react-thanks site-program memory-search-decided general-current`. Check `chat on` after restart for `exosai`, the free model, `communityMemory: true` and `web: false`. There is no thinking setting or automatic fallback. To roll back, restore the previous provider and limits and restart.
- `CHAT_PROVIDER=hermes`, `HERMES_API_KEY` and `HERMES_BRIDGE_SECRET`: the chat on `claude-sonnet-5-6` through the production Hermes and Anthropic's API, with `EXOSAI_API_KEY` kept for the fallback ([ADR 0032](decisions/0032-model-call-through-hermes-on-the-ultra-plan.md), [ADR 0036](decisions/0036-chat-on-claude-through-hermes-on-the-anthropic-api.md)). See [Chat through Hermes](#chat-through-hermes).
- `CHAT_PROVIDER`, `OPENROUTER_API_KEY` and `OPENROUTER_MODELS`: to move the chat to OpenRouter's free models ([ADR 0008](decisions/0008-chat-on-openrouter-free-models.md)), add the chapter's OpenRouter key and `CHAT_PROVIDER=openrouter`, then restart; `chat on` names the provider and the models. Leave `CHAT_DAILY_LIMIT` out for 40 a day while the account has bought fewer than 10 credits: OpenRouter allows 50 then, and the rest is for the live eval and retries. Set `CHAT_DAILY_LIMIT=950` once it has bought them. `OPENROUTER_MODELS` only to change the order; with a model that isn't free the bot refuses to start. To go back to Gemini, remove `CHAT_PROVIDER` and restart. In the OpenRouter account's privacy settings, keep input and output logging off, OpenRouter's use of inputs and outputs off, and free endpoints that may train on inputs off ([ADR 0008](decisions/0008-chat-on-openrouter-free-models.md)).
- `CHAT_CHANNEL_IDS=1570312647302320218`: `#bot-testing` only, while `SITE_API_URL` is the development deployment's, so the chat's answers from staging data stay with staff. Add channels once the bot reads production. Once staff save channel settings on the website, those decide for public channels; a private channel listed here, like `#bot-testing`, stays read as a staff test channel ([ADR 0017](decisions/0017-private-test-channels-stay-with-the-env.md)).
- `CHAT_DMS`: leave it out, or `false`, for the same reason. Set `true` once the bot reads production.
- `CHAT_DM_INBOX`: leave it out, or `false`, until the site is live with the DM tab and the `/privasi` text about it (gdgoc-ipb-university/gdgoc-web#929, [ADR 0037](decisions/0037-dms-in-the-website-inbox.md)). Then set `true` and restart: `chat on` logs `dmInbox: true`. It needs `SITE_SYNC_KEY` and `CHAT_DMS=true`. To stop, set `false` and restart; what the site already has stays there for its 30 days, and staff replies wait until it's on again, or fail after 12 hours.
- `GEMINI_MODEL` and `CHAT_DAILY_LIMIT`: only to change the model, or to follow the daily quota AI Studio shows for the project (the default 400 sits under 500).
- `CHAT_FOLLOW`: leave it out. The chat then reads every message in its channels once **Message Content Intent** is on under **Bot** for the application in the Developer Portal ([ADR 0007](decisions/0007-chat-names-people-and-reads-its-channels.md)); until then it logs `the Message Content intent is off…` at start and reads only messages for it. Turn the intent on before you restart, or restart after. `false` stops the reading without touching the portal.
- `CHAT_WEB`: leave it out. With Anthropic, people with the Member role (`MEMBER_ROLE_ID`) then get web search and page reading in the chat, at most three searches and three page reads per request, and everyone else is told it is for members ([ADR 0022](decisions/0022-web-search-for-members.md)). `false` takes it from everyone at the next restart, without touching the member-only knowledge; `chat on` logs `web: true` or `false`. Each search costs $10 per 1,000 on top of the tokens, and the daily cost counts include it.
- `CHAT_PROVIDER=anthropic`, `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL=claude-sonnet-5-5` and `CHAT_THINKING_LEVEL=auto`: the chat on Claude Sonnet 5.5, deciding for itself how much to think, since Aldio's decision of 1 December 2026 ([ADR 0020](decisions/0020-chat-on-claude-sonnet-auto-thinking.md)). Both are the defaults with Anthropic; set them anyway, so the file says what runs. Remove `GEMINI_THINKING_LEVEL` if it is there: `CHAT_THINKING_LEVEL` wins over it, but one name is clearer. To go back to Haiku, set `ANTHROPIC_MODEL=claude-haiku-5-5` and `CHAT_THINKING_LEVEL=low`, and restart.
- `CHAT_DAILY_LIMIT=1000`, `CHAT_USER_DAILY_LIMIT=50` and `CHAT_TRIAGE_DAILY_LIMIT=2000`: the caps with Sonnet, sized against runaway use rather than cost since budget is not a concern (ADR 0020); they are also the defaults with Anthropic. Leave `CHAT_DIGEST_DAILY_LIMIT` (12) and `CHAT_CHIME_DAILY_LIMIT` (30) out: they limit how often Gogo speaks up uncalled, not what it costs. A spend limit on the Anthropic account stays the backstop.
- `CHAT_THINKING_LEVEL` with Gemini or OpenRouter: leave it out for `low` ([ADR 0006](decisions/0006-chat-thinks-at-a-low-level.md)). `minimal` answers fastest, `medium` and `high` think longer and answer slower, `auto` leaves it to the model. A model that doesn't take the level answers every message with an error, so run `pnpm eval:chat` after changing either. `GEMINI_THINKING_LEVEL`, its older name, still works when `CHAT_THINKING_LEVEL` is unset.

In each chat channel the bot needs View Channel, Send Messages and Read Message History, which a reply and reading the last messages after a start need, Send Messages in Threads to answer in its threads, and Add Reactions to react to a message without a mention, or to any message in the conversation when the model chooses an emoji (#155). Without Add Reactions it logs `could not react`, and the model reads that the reaction failed. Quote-replying another message needs Read Message History too, which it already has. With Anthropic the model may read up to 20 earlier messages of the channel or thread it was asked in (#156): that also needs Read Message History, for the bot and for the person asking, or the model is told it can't read there and answers from what it sees. Without the Message Content intent, messages from others that don't mention the bot read as empty. For long help the model may start a public thread on the asker's message, archived after a day ([ADR 0023](decisions/0023-reading-the-channel-and-starting-threads.md)): that needs Create Public Threads and Send Messages in Threads for the bot, and Send Messages in Threads for the person asking. Without them the model is told it can't and answers in the channel; the log says `chat did not start a thread` with `why: bot` or `asker`.

In each announcement channel, and in cohort channels once the site creates them, the bot needs View Channel, Send Messages and Embed Links, and Mention @everyone, @here, and All Roles to ping a role that isn't mentionable.

In the four post channels the bot needs View Channel, Send Messages, Embed Links, Attach Files (for the banner) and Read Message History. `#rules`, `#announcements` and `#verifikasi` are read-only for `@everyone`, so each has a permission overwrite that allows the bot's role to send. The README's "Posts" describes what the bot does there.

For `/umumkan`, the bot needs View Channel, Send Messages and Embed Links in each channel staff post to, Attach Files for images, and Mention @everyone, @here, and All Roles to ping `@everyone` or a role that isn't mentionable. Without one, the command names it instead of posting. In the staff log channel it needs View Channel and Send Messages.

### 4. Units and lingering

```sh
loginctl show-user arisu -p Linger   # Linger=yes keeps user services running without a login, and starts them at boot
mkdir -p ~/.config/systemd/user
install -m 644 ~/gdgoc-bot/deploy/gdgoc-bot.service ~/gdgoc-bot/deploy/gdgoc-bot-update.service \
  ~/gdgoc-bot/deploy/gdgoc-bot-update.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable gdgoc-bot.service
systemctl --user enable --now gdgoc-bot-update.timer
```

If it says `Linger=no`, an admin account runs `sudo loginctl enable-linger arisu` first.

`MemoryMax` only works when the user manager has the memory controller. `cat /sys/fs/cgroup/user.slice/user-$(id -u).slice/user@$(id -u).service/cgroup.controllers` should list `memory`; on Mitya it delegates `cpu memory pids`. On Evergarden, `arisu`'s slice had CPU and memory reserved ahead of development sessions (gdgoc-ipb-university/gdgoc-web#278); Mitya has no such reservation.

### 5. First run

```sh
systemctl --user start gdgoc-bot-update.service   # returns when the update is done
journalctl --user -u gdgoc-bot-update -n 50 --no-pager
systemctl --user status gdgoc-bot --no-pager
curl -s http://127.0.0.1:3110/health
```

The update log ends with `deployed <commit>; the bot is connected`, and health answers `{"status":"ok",…}`. In the chapter server, the bot shows as online and `/ping` answers.

### 6. Heartbeat

The health endpoint listens only on 127.0.0.1, and Uptime Kuma runs on Tsukuru, so Kuma can't reach it. The host pushes instead: every minute `gdgoc-bot-heartbeat.timer` runs [`deploy/heartbeat.sh`](../deploy/heartbeat.sh), which reads `/health` and pushes `up` with the gateway ping, or `down` with a short reason such as `reconnecting` or `no answer from /health`. When the bot, the timer or the whole host stops, the pushes stop and the monitor alerts too. The units move with the others, so the monitor works on whichever host runs the bot, with no change in Kuma.

The monitor, in Uptime Kuma on Tsukuru:

- **Add New Monitor**, type **Push**, named "Gogo bot", with a **Heartbeat Interval** of 180 seconds and **Retries** set to 1.
- **Notifications:** a Discord webhook to a channel on a server Aldio owns, not the chapter's staff channel. Kuma sends it itself, not through the bot.
- Save it and copy its push URL. The URL is a secret: anyone who has it can report the bot as up.

On the bot's host, put the URL in its own file, on one line, with an editor. Whether it keeps the `?status=up&msg=OK&ping=` Kuma shows doesn't matter: the script adds its own. The script never logs the URL, and hands it to `curl` on stdin, so it doesn't show in a process list either.

```sh
install -m 600 /dev/null ~/credentials/gdgoc-bot/heartbeat
```

Then install the units:

```sh
install -m 644 ~/gdgoc-bot/deploy/gdgoc-bot-heartbeat.service ~/gdgoc-bot/deploy/gdgoc-bot-heartbeat.timer \
  ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now gdgoc-bot-heartbeat.timer
systemctl --user start gdgoc-bot-heartbeat.service   # push now
journalctl --user -u gdgoc-bot-heartbeat -n 5 --no-pager
```

A healthy push logs nothing of its own, and the monitor turns green. A `down` push logs `pushed down: <reason>`, and a failed push logs `pushing up failed (HTTP <code>)`; neither fails the unit. Without the file, each run logs `no push URL in …` and pushes nothing, so the units can be installed before the monitor exists. To keep the file elsewhere, set `HEARTBEAT_URL_FILE` with `systemctl --user edit gdgoc-bot-heartbeat.service`.

## Operating

| To | Run |
| --- | --- |
| Follow the bot's log | `journalctl --user -u gdgoc-bot -f` (`-o cat` for the bare JSON lines) |
| See what the updater did | `journalctl --user -u gdgoc-bot-update -n 50 --no-pager` |
| See the next update | `systemctl --user list-timers gdgoc-bot-update.timer` |
| Update now | `systemctl --user start gdgoc-bot-update.service` |
| Redeploy the same commit | `rm ~/.local/state/gdgoc-bot/deployed`, then update now |
| Restart after editing the environment file | `systemctl --user restart gdgoc-bot` |
| Stop the bot | `systemctl --user stop gdgoc-bot`; add `disable` to keep it off after a reboot. Pause the "Gogo bot" monitor in Kuma first, or it alerts. It waits up to 10 seconds for work in flight; `stopping before the work in flight has ended` in the log means something, such as Discord, took longer. What the site hasn't taken stays in the store for the next start |
| See the heartbeat's `down` pushes and failures | `journalctl --user -u gdgoc-bot-heartbeat -n 20 --no-pager` |

- **Unit changes.** A release that changes a file in `deploy/` needs that file installed again, as in step 4, followed by `systemctl --user daemon-reload` and a restart. The update log warns while an installed unit differs from the checkout. `update.sh` itself runs from the checkout, so it needs nothing.
- **Rotating the push URL.** Reset the monitor's token in Kuma, then write the new URL to `~/credentials/gdgoc-bot/heartbeat`. Each run reads the file, so nothing needs a restart.
- **Upgrading Node.** Change the `PATH` line in both service units, install them again, then update now. The version is pinned in the units, not taken from nvm's default.
- **Exit 78.** The bot refused its configuration or Discord refused the token, and systemd doesn't restart it. The log says which. Fix the environment file, then restart.
- **Restart delay.** Any other exit restarts the bot after 15 seconds, growing to 10 minutes on repeated failures. Discord allows a token 1,000 gateway logins a day and resets it past that, which would also break the website's Discord features, so a crash loop must stay slow.
- **Rolling back.** Revert the change on `main` and release again. A release that added a migration to the store (`~/.local/state/gdgoc-bot/store.db`) leaves it newer than the code before it: that code refuses the store and runs without the features that use it. In an emergency, stop the timer (`systemctl --user stop gdgoc-bot-update.timer`), `git -C ~/gdgoc-bot reset --hard <good commit>`, run `pnpm install --frozen-lockfile && pnpm build` there with Node 24 on `PATH`, and restart the bot. Start the timer again once `release` holds the fix, or it will deploy `release` on its next run.
- **Rotating the token.** Reset it in the Discord developer portal, then set it in the environment file and restart, and set it on both of gdgoc-web's Convex deployments.
- **Posts.** At every start the bot brings each post up to date and logs `post synced` with what it posted and edited and whether it uploaded the banner (`bannerUploaded`), or `could not sync post` with the reason. `~/.local/state/gdgoc-bot/posts.json` remembers their message ids and the banner's sha256; if it's lost, the bot finds the posts by their first card's title and uploads the banner once more.
- **Announcements.** At start the bot logs `announcements on` with its channels, or why they're off. Each post logs `announcement posted` with the item and the message link: `journalctl --user -u gdgoc-bot -o cat | grep announcement`. A schedule line logs `schedule change announced` with the program (`grep schedule`); the first poll of the release with #199 logs `schedules noted, nothing announced` and posts nothing. `could not read the site's changes` and `could not post an announcement` say what failed; the next poll tries again.
- **Reminders.** At start the bot logs `reminders on` with the hours, or why they're off. `journalctl --user -u gdgoc-bot -o cat | grep reminder` shows each one sent, cancelled or skipped.
- **Starting announcements over.** Stop the bot and delete `~/.local/state/gdgoc-bot/store.db`. The next start posts nothing that already exists and no longer edits the earlier posts, and notes the programs' schedules again without a line about them. The reminders are scheduled again from the open tasks, and those whose time has passed aren't sent. Delete it when the bot switches from the development deployment to production, so staging items are forgotten. Keep it when `SITE_API_URL` only moves between production hosts, as at the Convex cutover: the data is the same, so nothing is posted twice.
- **Chat.** At start the bot logs `chat on` with the model, thinking level and channels, or why the chat is off. Each answer logs `chat answered`, with its time in `ms` and its tokens, `thoughtTokens` included, and `followed` when nobody mentioned the bot; `chat triaged` with the `decision` on a message without a mention, and `the model did not triage` when that failed; `chat reacted` and `chat stayed silent` when the model chose an emoji or silence; `member note saved` and `member note cleared` when the model wrote a member's note, never its text (#100); `searches`, `reads` and `webErrors` (Anthropic's error codes) on `chat answered` when the model used the web, never a query or an address, and `a web query held a name or a Discord id` when one did, which the instructions forbid (#157); `chat dropped a draft` when the writer's next message came before the answer was posted, and one answer covered both; `chat read the channel's last messages` with how many it `kept`, once per channel or thread after a start, or `could not read the channel's last messages`; `chat read the site for the model` with the `topic`, and for Tech League the `category` and whether the `guide` and the `guidebook` were read; `chat could not read Tech League's guide` with the error's `kind` when the site failed or doesn't have the route yet (404, gdgoc-web#674), and the answer then points to the pages instead (#207); `chat limited`, `chat resting` and `the model did not answer` say why one wasn't: `journalctl --user -u gdgoc-bot -o cat | grep chat`. Never a message's text. To turn the chat off, remove `CHAT_CHANNEL_IDS` and `CHAT_DMS` from the environment file and restart. To rotate the chat's key, create a new one with the provider (Anthropic's console for `ANTHROPIC_API_KEY`), set it in the environment file, restart, and delete the old one there. With `CHAT_PROVIDER=anthropic` every request is paid: `CHAT_DAILY_LIMIT` and `CHAT_USER_DAILY_LIMIT` cap the answers, `CHAT_TRIAGE_DAILY_LIMIT` the triage of messages without a mention, and a spend limit on the Anthropic account caps it again (ADR 0010). With `INCIDENT_WEBHOOK_URL` set, a rejected key, a billing problem, and rate limits, overload or timeouts that last are posted to the incident channel, and logged as `incident alert posted`; `chat on` says whether the alerts are on (`incidentAlerts`). Rotating the webhook on the site's side means copying the line here again and restarting.
- **Forgetting the chat's conversations early.** The chat keeps the last 12 exchanges of each channel, thread or DM for at most 24 hours, each keyed `<channel id>:<user id>` by who asked. When someone asks staff to have theirs deleted sooner, delete theirs with their Discord user id, while the bot runs: `node -e 'const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(process.env.HOME + "/.local/state/gdgoc-bot/store.db"); console.log(db.prepare("DELETE FROM chat_turns WHERE conversation LIKE ?").run("%:" + process.argv[1]).changes, "deleted"); db.close()' <user id>`. To delete everyone's: `node -e 'const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(process.env.HOME + "/.local/state/gdgoc-bot/store.db"); console.log(db.prepare("DELETE FROM chat_turns").run().changes, "deleted"); db.close()'`. Their next answers start without context, nothing else changes. What the provider already received can't be deleted from here: Anthropic deletes it within 30 days (ADR 0010).
- **Checking the chat against its model.** The keys are only here, so `pnpm eval:chat` runs here: `cd ~/gdgoc-bot && node --env-file=$HOME/.config/gdgoc-bot/env scripts/eval-chat.ts`, with Node 24 on `PATH`, against the provider in `CHAT_PROVIDER`; with Anthropic, a full run of about 45 answers and 21 triage requests cost about 1.4 US cents on Haiku and should stay under a dollar on Sonnet 5.5 at `auto`, and prints the tokens, the time (mean, median and p90, per request and per case) and the cost. To compare OpenRouter's free models one by one, add `--model baidu/ernie-5.5-flash-preview:free` (with `CHAT_PROVIDER=openrouter` in front of the command if the file doesn't set it yet). It sends about 45 requests (`pnpm eval:chat follow-` about 12, for messages without a mention) from the same free quota as the bot, so under OpenRouter's 50 a day, which the bot shares, compare models with `core` (11 requests) or `follow-` (about 12) one model at a time until the account has bought 10 credits; it prints the free requests left today first, and prints the answers to its fixed questions, never a member's message. For a branch that isn't released yet, run it from a separate clone rather than in `~/gdgoc-bot`, which only the updater writes.
- **Who sent what.** Every `/umumkan` send logs `announcement sent` with the sender's id, the channel id and the message link: `journalctl --user -u gdgoc-bot -o cat | grep 'announcement sent'`.
- **Commands missing in Discord.** If the bot's log says `could not register slash commands` with `Missing Access`, the bot was added without the `applications.commands` scope. Open `https://discord.com/oauth2/authorize?client_id=<application id>&scope=bot+applications.commands` and pick the chapter server again.

## Chat on the ChatGPT plan

With `CHAT_PROVIDER=chatgpt` the chat answers on Aldio's ChatGPT plan through OpenAI's Sign in with ChatGPT ([ADR 0028](decisions/0028-chat-on-the-chatgpt-plan.md), #211). The sign-in needs a browser, which Mitya doesn't have, so it runs on Aldio's Mac and its credential file is imported on Mitya, as OpenAI's [self-hosted VM guide](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms) describes. Mitya keeps its own host id and refreshes the tokens from then on. No command prints a token; never paste the file anywhere but over SSH.

Before starting: a release with #211's stack is on Mitya, and the Mac has a checkout of this repository at `main` with Node 24 and `pnpm install` done. Below, `mitya` stands for however you SSH to Mitya as `arisu`. On Mitya, the commands run as `arisu` in `~/gdgoc-bot`, with Node 24 on `PATH`: `export PATH=$HOME/.nvm/versions/node/v24.20.0/bin:$PATH`.

1. **Mitya, its own host id**, once for the host's life:

   ```sh
   cd ~/gdgoc-bot && pnpm chatgpt-auth host-id
   ```

2. **Mac, sign in** with the account whose plan Gogo uses. The first sign-in registers the app as "Gogo" and asks to allow plan usage; allow it. The Mac gets its own host id on the way.

   ```sh
   cd <the checkout> && pnpm chatgpt-auth login
   ```

   The browser opens (or open the printed address); the listener waits on `127.0.0.1:1455`. It ends with `ChatGPT plan usage is allowed`. If it says plan usage isn't allowed, the IPB workspace may not let apps use the plan: a workspace admin has to allow it, or, after declining by mistake, `pnpm chatgpt-auth login --consent`. Stop there; Gemini stays on.

3. **Mac, check it and pick the model.** `pnpm chatgpt-auth models` lists the account's models; `pnpm chatgpt-auth check --model <slug>` sends one small response through to `response.completed`. A plan that is out of usage or not allowed says so here. Choose a model that reads images.

4. **Mac to Mitya, the file**, over SSH into the 0700 credentials folder, then delete the Mac's copy: two copies of a rotating refresh token break each other, and Mitya owns it now. Don't `logout` on the Mac: it would revoke Mitya's session too.

   ```sh
   scp ~/credentials/gdgoc-bot/chatgpt-auth.json mitya:credentials/gdgoc-bot/chatgpt-auth.import.json
   rm ~/credentials/gdgoc-bot/chatgpt-auth.json
   ```

5. **Mitya, import and check.** `import` writes `chatgpt-auth.json` with Mitya's host id and deletes the copy; `status` shows the account, `Plan usage: allowed` and Mitya's host id, never a token.

   ```sh
   pnpm chatgpt-auth import ~/credentials/gdgoc-bot/chatgpt-auth.import.json
   pnpm chatgpt-auth status
   pnpm chatgpt-auth check --model <slug>
   ```

6. **Mitya, the environment file.** Change `CHAT_PROVIDER` and add the model, leaving the Gemini and Anthropic lines in place for a rollback:

   ```sh
   CHAT_PROVIDER=chatgpt
   CHATGPT_MODEL=<slug>
   ```

   Leave out `CHATGPT_AUTH_FILE` (the default is the file above), `CHAT_THINKING_LEVEL` (`low`, sent as reasoning effort) and the daily limits (300 answers, 30 per person, 300 triage, 12 digests, 30 chime-ins, counted per WIB day; ADR 0028). Keep `INCIDENT_WEBHOOK_URL`: the plan limit, plan use not enabled and a sign-in OpenAI no longer accepts are posted there.

7. **Restart and watch:** `systemctl --user restart gdgoc-bot`, then `journalctl --user -u gdgoc-bot -o cat | grep 'chat on'` shows `"provider":"chatgpt"` and the model. Ask Gogo something in `#bot-testing`. `/status` shows ChatGPT and the day's requests; [ChatGPT Settings → Usage](https://chatgpt.com/settings/usage) shows what Gogo spends of the plan.

- **Rollback:** `CHAT_PROVIDER=gemini` (or `anthropic` with a working key) in the environment file, then `systemctl --user restart gdgoc-bot`. The sign-in can stay for later.
- **Signing in again**, after an incident post about the sign-in or `status` saying signed out: repeat steps 2 to 5. To keep the same registration, pass its client id, from `pnpm chatgpt-auth status` on Mitya: `pnpm chatgpt-auth login --client-id <id>`. A refresh token lasts 30 days from the last refresh, and the bot refreshes hourly while it runs, so this is rare.
- **Signing out for good:** `pnpm chatgpt-auth logout` on Mitya revokes the session at OpenAI and clears the tokens, then switch the provider back. If it says the revocation wasn't confirmed, disconnect the app under ChatGPT Settings. A leaked file is handled the same way.
- **The eval** runs on Mitya against the plan, spending its usage: `cd ~/gdgoc-bot && node --env-file=$HOME/.config/gdgoc-bot/env scripts/eval-chat.ts core`. It shares the credential file with the bot; the lock keeps their refreshes apart.

## Chat through Hermes

With `CHAT_PROVIDER=hermes` only the model call leaves the bot: each turn goes to a production Hermes Agent 1.0.4 on Mitya ([ADR 0032](decisions/0032-model-call-through-hermes-on-the-ultra-plan.md), #231). Hermes runs `claude-sonnet-5-6` on Anthropic's API since 22 December 2026 ([ADR 0036](decisions/0036-chat-on-claude-through-hermes-on-the-anthropic-api.md)). Images and web search stay on OpenAI, through Hermes's `openai-codex` sign-in on a Codex seat, with the workspace owner's agreement. Hermes's `gogo-tools` plugin forwards every tool call back to the bot, which runs it with its usual checks. When Hermes can't answer, the same turn goes to ExosAI. The profile was set up in #237 and checked in #238.

**What runs on Mitya.** System units under the `gogo-hermes-prod` account, apart from the bot's user units and from Gogo Private's `gogo-hermes`:

| What | Where |
| --- | --- |
| Hermes, the API server | `gogo-hermes-prod.service`, on `127.0.0.1:8642`; its internal listener is on `19762` |
| Image cache purge and `state.db` compaction | `gogo-hermes-prod-purge.timer`, every 10 minutes: deletes cached images older than 50 minutes, and compacts `state.db` about hourly |
| Hermes's home | `HERMES_HOME=/srv/gogo-hermes`, mode 0700, owned by `gogo-hermes-prod` |
| The API server's key | `/srv/gogo-hermes/.env`, the same value as the bot's `HERMES_API_KEY` |
| Anthropic's API key, for the chat | `ANTHROPIC_API_KEY` in `/srv/gogo-hermes/.env`; not in the bot's environment file |
| The bot's endpoint for the plugin | `127.0.0.1:3111` (`HERMES_BRIDGE_PORT`'s default), with `HERMES_BRIDGE_SECRET`, the same value as the profile's `GOGO_BRIDGE_SECRET` |

`/srv/gogo-hermes` is the real directory, not a remapped view. Hermes records absolute paths for its plugin environment, and it refused to start when the service saw a different path than the CLI. Run every `hermes` command against it as `gogo-hermes-prod` with `HERMES_HOME=/srv/gogo-hermes`. Below, `<hermes>` is the CLI the unit runs: `systemctl cat gogo-hermes-prod` shows its path in `ExecStart`.

The bot's environment file holds `HERMES_API_KEY`, `HERMES_BRIDGE_SECRET` and `EXOSAI_API_KEY`; ExosAI answers when Hermes can't, and the bot refuses `hermes` without it. The first two were generated on Mitya and written to both files without being printed. Never print them, and copy a value between the files with `grep … >>`, as for `INCIDENT_WEBHOOK_URL` above. Leave `HERMES_API_URL` and `HERMES_BRIDGE_PORT` out for the defaults. Hermes counts its requests with ExosAI's UTC day and limits, so the limit lines stay as they are for ExosAI.

**The chat's model.** `/srv/gogo-hermes/config.yaml` has `model.provider: anthropic` and `model.default: claude-sonnet-5-6`.
- **The key** is a paid Anthropic API key, not a Claude subscription or an OAuth sign-in. Hermes takes `ANTHROPIC_TOKEN` and `CLAUDE_CODE_OAUTH_TOKEN` before `ANTHROPIC_API_KEY`, so leave those two unset.
- **The package.** Hermes's venv needs the `anthropic` Python package, which its base install leaves out; Hermes 1.0.4 pins `anthropic==0.125.0` in its `anthropic` extra. Without it the provider fails and every turn goes to ExosAI, which broke the first two switch attempts. Before switching, and after rebuilding the venv, check with the venv's own Python: `python -c "import anthropic; print(anthropic.__version__)"`.
- **The cost.** The chat is paid per token: a one-line question used about 10,600 input tokens. The bot's daily limits count requests, not money, so set a monthly spend limit under [Spend limits](https://platform.claude.com/spending/spend-limits) in the Anthropic Console.
- **Changing the model.** Nothing in the bot's configuration says which model Hermes runs, so Gogo's own privacy answer is fixed text. Whoever changes the chat model also changes `SENT_TO.hermes` in [`src/chat/prompt.ts`](../src/chat/prompt.ts), with `SEARCH_SENT` beside it, and the site's /privasi.

**Memory.** Hermes measured about 470 MB; the unit has `MemoryHigh=560M` and `MemoryMax=760M`. With Gogo Private's Hermes, the two use about 0.95 GB, leaving about 1.16 GB available with the website, the bot and Gogo Private running (17 December 2026). Watch website builds.

**Switching.**

1. `sudo systemctl status gogo-hermes-prod` is active, with the model, key and package above. For images and search, `sudo -u gogo-hermes-prod -H env HERMES_HOME=/srv/gogo-hermes <hermes> auth status openai-codex` also shows the sign-in. If it doesn't, sign in again (Signing in to Codex again, below); the chat works without it.
2. Optionally, run the eval against Hermes. It listens on the bot's port for the plugin's calls, so stop the bot first and start it again after: `systemctl --user stop gdgoc-bot`, then `cd ~/gdgoc-bot && CHAT_PROVIDER=hermes node --env-file=$HOME/.config/gdgoc-bot/env scripts/eval-chat.ts core`, then `systemctl --user start gdgoc-bot`.
3. Set `CHAT_PROVIDER=hermes` in `~/credentials/gdgoc-bot/env`, keeping the ExosAI lines, and `systemctl --user restart gdgoc-bot`.
4. `journalctl --user -u gdgoc-bot -o cat | grep 'chat on'` shows `"provider":"hermes"` with Hermes's address and the bridge port. If the log says `could not listen for hermes's tool calls, so the chat is off`, something else holds port 3111. Ask Gogo something in `#bot-testing`: `/status` shows whether Hermes or ExosAI answered, and why ExosAI did.

**Rolling back to Codex.** In `/srv/gogo-hermes/config.yaml`, restore the Codex model settings: `model.provider: openai-codex`, `model.default: gpt-6.2-sol`, reasoning `low` and `supports_vision: true` ([ADR 0035](decisions/0035-chat-on-gpt-through-hermes-on-the-codex-plan.md)). Then `sudo systemctl restart gogo-hermes-prod`. The chat spends the seat's limits again, shared with images and search. Change the texts under Changing the model, above, back too.

**Rolling back to ExosAI.** Set `CHAT_PROVIDER=exosai` in the environment file, remove `CHAT_IMAGE_DAILY_LIMIT` if it is set (with another provider it is a configuration error, and the bot exits with 78), and `systemctl --user restart gdgoc-bot`. `CHAT_SEARCH_DAILY_LIMIT` and `CHAT_SEARCH_MEMBERS_ONLY` may stay: with another provider the bot ignores them and logs `web search is off: CHAT_SEARCH_DAILY_LIMIT needs CHAT_PROVIDER=hermes`, so switching back to `hermes` turns search on again. Hermes can keep running; nothing calls it. To stop it too: `sudo systemctl stop gogo-hermes-prod`. Don't restore `/srv/gogo-hermes/config.yaml.bak-20261221-ultra`: it points the chat back at the Ultra plan, which Google ended, so every turn would fall back to ExosAI.

**When ExosAI answers instead.** The log says `hermes did not answer, so exosai answers` with a `reason`:
- `busy`: Hermes was already running its 4 turns.
- `unreachable`: the service is down.
- `rejected`: the API key differs between the two files.
- `signin`: the provider refused Hermes's credentials (401 or 403), or Hermes has none. Check `ANTHROPIC_API_KEY` in `/srv/gogo-hermes/.env`, and the key in the Anthropic Console. Signing in to Codex again, below, helps only after a rollback to Codex.
- `billing`: the provider won't bill the requests: the credit balance is too low, or a spend limit was reached, the one set in the Anthropic Console or the usage tier's. Add credits under Billing in the Anthropic Console, or raise the limit under [Spend limits](https://platform.claude.com/spending/spend-limits).
- `plan`: with a model on a plan, as on Codex, the plan behind the model ended or no longer allows it: the seat or its plan ended, the workspace refused third-party or Codex access (such as `3p_delegated_access_policy_denied`), the account or workspace was deactivated, or the model isn't in the plan. Google's "doesn't have an active Google AI Ultra plan" is one (ADR 0035). Signing in again won't help: point `model.provider` and `model.default` in `/srv/gogo-hermes/config.yaml` at a model and provider Hermes can still use, then `sudo systemctl restart gogo-hermes-prod`, or roll back (above).
- `quota`: a rate limit, or a plan's usage limit such as Codex's, which resets by itself. It posts nothing.
- `timeout` or `failed`. An error text the bot doesn't recognise is `failed`, and posts nothing. Anthropic's overload is `failed`, and so is a missing `anthropic` package.

After `signin`, `billing`, `plan`, `quota` or `rejected`, turns go straight to ExosAI for 5 minutes before Hermes is tried again. `signin`, `billing` and `plan` each post once to `#incident-report` through `INCIDENT_WEBHOOK_URL`, and again only after Hermes has answered in between. When Hermes answers again, the bot posts that it recovered.

**The Codex sign-in** is now only for images and search, which share Hermes's one `openai-codex` sign-in. Hermes refreshes it by itself. When an image or a search logs `signin`, see Signing in to Codex again, below.

**Images through the Codex seat.** With `CHAT_IMAGE_DAILY_LIMIT` above 0, Gogo makes a picture when a member asks, with GPT Image through Hermes's Codex sign-in ([ADR 0033](decisions/0033-image-generation-through-hermes-on-the-codex-plan.md), #247). The bot's `generate_image` checks the caps (10 per member and `CHAT_IMAGE_DAILY_LIMIT` for the server, per WIB day) and posts the image; Hermes's `gogo-image` plugin only makes it. The sign-in is the `openai-codex` credential added in #252 with `hermes auth add openai-codex`. Never use `hermes login` or `hermes setup` on this profile: they also rewrite `model.provider` and the model the chat runs on. Hermes refreshes the token by itself.

| Where | Setting |
| --- | --- |
| The bot's environment file | `CHAT_IMAGE_DAILY_LIMIT=40`: the server's images per WIB day. 0 or unset keeps images off |
| `/srv/gogo-hermes/.env` | `GOGO_IMAGE_QUALITY=low`. Low took 24.6 s on the seat; medium took 83 s, past `gogo-image`'s 75 s limit (#248). Low is also the plugin's default |
| `/srv/gogo-hermes/.env`, already there | `GOGO_BRIDGE_SECRET`, and `GOGO_BRIDGE_URL` only if the bridge port differs |

Switching images on, after the release that has them. Run each `<hermes>` command as `gogo-hermes-prod` with `HERMES_HOME=/srv/gogo-hermes`, as above:

1. Copy the release's `hermes/gogo-image/` to `/srv/gogo-hermes/plugins/image_gen/gogo-image/` and its `hermes/gogo-tools/` to `/srv/gogo-hermes/plugins/gogo-tools/`, as `gogo-hermes-prod`. That `gogo-tools` declares `generate_image`, and offers it to the model only while `gogo-image` is loaded.
2. `<hermes> plugins enable image_gen/gogo-image`, and add `GOGO_IMAGE_QUALITY=low` to `/srv/gogo-hermes/.env`.
3. Keep Hermes's own `image_generate` tool off. It would make images without the bot's caps and leave copies in Hermes's cache and `state.db`. Keep the toolsets at `[gogo-tools, no_mcp]`, leave `image_gen.provider` unset in `config.yaml`, and don't set `FAL_KEY`. `<hermes> tools list --platform api_server` shows `image_gen` disabled.
4. `sudo systemctl restart gogo-hermes-prod`. `<hermes> plugins list` shows `gogo-image` and `gogo-tools` enabled, and `<hermes> auth status openai-codex` shows the sign-in.
5. Add `CHAT_IMAGE_DAILY_LIMIT=40` to `~/credentials/gdgoc-bot/env` and `systemctl --user restart gdgoc-bot`. `/status` shows `Gambar · 0/40 dibuat hari ini`. Ask Gogo for a picture in `#bot-testing`. The log says `chat made an image` with the `outcome`, and never the prompt.

What the log says:
- `chat made an image` with `outcome`: `image` when it was posted; `refused` when OpenAI's safety system refused it; `failed` when it timed out or failed upstream; `signin` (with `hermes has no usable codex sign-in for images`) when Hermes has no usable Codex sign-in; `not_sent` when nothing went out. Only `signin` and `not_sent` don't count against the caps.
- `chat refused an image` with `cap`: `member` or `server` when a cap was reached, `role` when the asker doesn't have the Member role. Images need `MEMBER_ROLE_ID`: while it's unset, nobody gets one.

**Signing in to Codex again**, after an image or a search logs `signin`: as above, `<hermes> auth add openai-codex`. It uses a device code and needs no port or tunnel. Open the address it prints on any device signed in to the seat, and enter the code within 15 minutes. Signing in to the same account twice revokes the older token, so first remove the old credential with `<hermes> auth list openai-codex` and `<hermes> auth remove openai-codex <id>`.

**Switching images off.** Remove `CHAT_IMAGE_DAILY_LIMIT` from the bot's environment file (or set it to 0) and `systemctl --user restart gdgoc-bot`: the bridge refuses `generate_image`, and no image is made. To stop offering the tool to the model as well, `<hermes> plugins disable image_gen/gogo-image` and `sudo systemctl restart gogo-hermes-prod`.

**Web search through the Codex seat.** With `CHAT_SEARCH_DAILY_LIMIT` above 0, Gogo searches the web when a question needs current information from outside the site, with `gpt-6-luna` and OpenAI's web search through the same `openai-codex` sign-in as images ([ADR 0034](decisions/0034-web-search-through-hermes-on-the-codex-plan.md), #266). The bot's `web_search` checks the caps (50 per person and `CHAT_SEARCH_DAILY_LIMIT` for the server, per WIB day, two per turn) and the members-only switch; Hermes's `gogo-search` plugin only makes the call. It is open to everyone unless `CHAT_SEARCH_MEMBERS_ONLY=true`. Switch it on only after /privasi and /ketentuan say so (#272).

| Where | Setting |
| --- | --- |
| The bot's environment file | `CHAT_SEARCH_DAILY_LIMIT=300`: the server's searches per WIB day. 0 or unset keeps search off |
| The bot's environment file | `CHAT_SEARCH_MEMBERS_ONLY=true` only to limit search to the Member role; unset or `false`, everyone may search |

Installing it (#270), after the release that has it. Run each `<hermes>` command as `gogo-hermes-prod` with `HERMES_HOME=/srv/gogo-hermes`, as above:

1. Copy the release's `hermes/gogo-search/` to `/srv/gogo-hermes/plugins/web/gogo-search/` and its `hermes/gogo-tools/` to `/srv/gogo-hermes/plugins/gogo-tools/`, as `gogo-hermes-prod`. That `gogo-tools` (1.2.0) declares `web_search`, and offers it to the model only while `gogo-search` is loaded.
2. `<hermes> plugins enable web/gogo-search`. It needs no setting of its own.
3. Keep Hermes's own web toolset off: it would search without the bot's caps. Keep the toolsets at `[gogo-tools, no_mcp]` and leave `web.backend` and `web.search_backend` unset in `config.yaml`. `<hermes> tools list --platform api_server` shows `web` disabled. `gogo-search` supports neither search nor extract as a Hermes backend, so even a `web.search_backend: gogo-search` couldn't route Hermes's own `web_search` to it.
4. `sudo systemctl restart gogo-hermes-prod`. `<hermes> plugins list` shows `gogo-search` and `gogo-tools` enabled, and `<hermes> auth status openai-codex` shows the sign-in.
5. Once #272 is live, add `CHAT_SEARCH_DAILY_LIMIT=300` to `~/credentials/gdgoc-bot/env` and `systemctl --user restart gdgoc-bot`. `chat on` in the log shows `"webSearch":{"dailyLimit":300,"membersOnly":false}`, and `/status` shows `Pencarian web · 0/300 hari ini`. Ask Gogo something current in `#bot-testing`, such as the newest Python release: it answers with a source link. The log says `chat searched the web` with the `outcome`, and never the query.

What the log says:
- `chat searched the web` with `outcome`: `answer` when an answer came back, logged with `chat got a web search's answer` and the number of sources; `failed` when it failed, was cut off or timed out upstream; `signin` (with `hermes has no usable codex sign-in for web search`) when Hermes has no usable Codex sign-in, the same fix as for images; `not_sent` when nothing went out. Only `signin` and `not_sent` don't count against the caps.
- `chat refused a web search` with `cap`: `member` or `server` when a cap was reached, `role` when the members-only switch left the asker out, `name` when the query named someone in the conversation.

**Switching search off, or to members only.** Remove `CHAT_SEARCH_DAILY_LIMIT` from the bot's environment file (or set it to 0) and `systemctl --user restart gdgoc-bot`: the bridge refuses `web_search`, and nothing is searched. For members only, set `CHAT_SEARCH_MEMBERS_ONLY=true` and restart the bot; while `MEMBER_ROLE_ID` is unset, that is nobody. To stop offering the tool to the model as well, `<hermes> plugins disable web/gogo-search` and `sudo systemctl restart gogo-hermes-prod`.

**Plugin updates.** The profile runs `gogo-tools` as of `main` at `29fbf10`, `gogo-image` from the release that switches images on, and `gogo-search` from the release that installs it (#270). A release that changes `hermes/gogo-tools/`, `hermes/gogo-image/` or `hermes/gogo-search/` needs that folder copied to `/srv/gogo-hermes/plugins/gogo-tools/`, `/srv/gogo-hermes/plugins/image_gen/gogo-image/` or `/srv/gogo-hermes/plugins/web/gogo-search/` as `gogo-hermes-prod`, then `sudo systemctl restart gogo-hermes-prod`. Every `plugin.yaml` refuses any Hermes release other than 1.0.4 ([`hermes/gogo-tools`](../hermes/gogo-tools/README.md), [`hermes/gogo-image`](../hermes/gogo-image/README.md), [`hermes/gogo-search`](../hermes/gogo-search/README.md)).

## Moving to another host

The bot moved from Tsukuru to Evergarden this way on 13 November 2026 (#51), and from Evergarden to Mitya on 26 November 2026 (#146); it moves again, or back, the same way. In the move to Mitya, Evergarden's units were disabled but not masked: mask them as in step 2 of the switch. Two copies must never run at once, so the old copy's updater stops first and the old bot is masked before the new one starts. The bot is offline for 2 to 5 minutes: slash commands during the gap fail, and Discord doesn't retry them. Pause the "Gogo bot" monitor in Kuma during the switch, or it alerts.

### Preparing the new host

As the new host's production user, follow the one-time setup, with these changes:

- **Deploy key:** a new one, titled after the host, like "Mitya (read-only)". The old host keeps its own until the rollback window ends.
- **Credentials:** copy the environment file and the push URL file from the old host, host to host over SSH, into `~/credentials/gdgoc-bot/` as 0600 files, and link the environment file as in step 3. No values change in a move.
- **Build by hand:** `cd ~/gdgoc-bot && pnpm install --frozen-lockfile && pnpm build`, with Node 24 on `PATH`. Don't run `update.sh` or start `gdgoc-bot-update.service` before the switch: `update.sh` restarts `gdgoc-bot.service`, which would start a second copy.
- **Units:** install them as in steps 4 and 6, and run `daemon-reload`, but enable and start nothing yet.

### The switch

1. **Old host, updater off:** `systemctl --user disable --now gdgoc-bot-update.timer`. Wait until `systemctl --user is-active gdgoc-bot-update.service` prints `inactive`, so a running update can't restart the bot.
2. **Old host, bot and heartbeat off:** `systemctl --user disable --now gdgoc-bot.service gdgoc-bot-heartbeat.timer`, then mask the bot, so neither a reboot nor anyone else can start it. `systemctl --user mask` fails while the unit file itself is in `~/.config/systemd/user/`, as the files from `deploy/` are, so rename it first:

   ```sh
   mv ~/.config/systemd/user/gdgoc-bot.service ~/.config/systemd/user/gdgoc-bot.service.moved-to-<new host>
   systemctl --user daemon-reload
   systemctl --user mask gdgoc-bot.service
   ```

3. **Check it's off:** `systemctl --user is-active gdgoc-bot` prints `inactive`, `curl http://127.0.0.1:3110/health` refuses the connection, and the bot shows offline in the server.
4. **Move the state:** copy `~/.local/state/gdgoc-bot/` (`store.db`, `posts.json`, `deployed`) host to host, now that the bot has stopped and the SQLite file is consistent. Leave `update.lock` behind. With the store, announcements aren't posted twice and reminders already sent aren't sent again. With `deployed`, the first update doesn't rebuild.
5. **New host, bot on:** `systemctl --user enable --now gdgoc-bot.service`. Health answers `{"status":"ok",…}`, the log shows `post synced` with nothing new posted, plus `announcements on`, `reminders on` and `chat on` as before, and `/ping` answers in the server.
6. **New host, updater on:** `systemctl --user enable --now gdgoc-bot-update.timer`. Its first run finds `release` already deployed and stops silently.
7. **New host, heartbeat on:** `systemctl --user enable --now gdgoc-bot-heartbeat.timer`. Resume the monitor in Kuma, and it turns green.

### Rolling back

Until the rollback window ends, 14 days after the move or at gdgoc-ipb-university/gdgoc-web#278's rollback point if that comes later, the old host keeps its checkout, deploy key and environment file. To go back, the same order applies in reverse:

1. **New host, off:** switch steps 1 to 3 there: the updater off, then the bot and the heartbeat off, and the bot masked, its unit file renamed to `gdgoc-bot.service.moved-to-<old host>`.
2. **Move the state back:** copy `~/.local/state/gdgoc-bot/` back to the old host.
3. **Old host, on:** unmask the bot and rename its unit file back, then start the bot and the updater:

   ```sh
   systemctl --user unmask gdgoc-bot.service
   mv ~/.config/systemd/user/gdgoc-bot.service.moved-to-<new host> ~/.config/systemd/user/gdgoc-bot.service
   systemctl --user daemon-reload
   systemctl --user enable --now gdgoc-bot.service gdgoc-bot-update.timer
   ```

   Tsukuru has no heartbeat units yet: install them there as in step 6, with the same push URL, so the monitor carries on.

### After the rollback window

Remove the old host's key under **Settings → Deploy keys**, then delete its checkout, credentials, state and units, so no other copy of the token is left. For Tsukuru, around 27 November 2026, that is `durin`'s "Tsukuru (read-only)" key, `~/gdgoc-bot`, `~/.ssh/gdgoc-bot-deploy*`, `~/.config/gdgoc-bot/`, `~/.local/state/gdgoc-bot/`, and, after `systemctl --user unmask gdgoc-bot.service`, the `gdgoc-bot*` files in `~/.config/systemd/user/`.
