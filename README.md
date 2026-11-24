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
| `pnpm dev` | Runs `src/` with Node directly, reading `.env`, and restarts on changes |
| `pnpm start` | Runs the build in `dist/`, as the VM does |
| `pnpm check` | ESLint, then TypeScript, as CI runs them |
| `pnpm test` | Vitest, once. Discord is mocked, so no token is needed |
| `pnpm build` | Compiles `src/` to `dist/`, leaving `dist/` as it was when there is a type error |
| `pnpm eval:chat` | Runs the chat's test questions against the provider in `CHAT_PROVIDER`, with its key; see [Chat](#checks) |

## Running locally

Never run the bot with the chapter's token: a second copy would answer every message twice ([ADR 0004](docs/decisions/0004-bot-runs-release-on-the-staging-vm.md)). Use your own application and a test server instead (see "Trying a change" in [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md)):

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create an application. Under **Bot**, reset and copy the token. No privileged intent is needed; turn on **Message Content Intent** as well to try the chat reading its channels.
2. Add its bot to a server you own: `https://discord.com/oauth2/authorize?client_id=<application id>&scope=bot+applications.commands`.
3. Copy `.env.example` to `.env` and fill in the token, the application id, the test server's id and `SITE_URL`.
4. Run `pnpm install`, then `pnpm dev`. The bot logs `connected to discord` and shows as online in the test server.

## Environment variables

The bot reads its settings from the environment and refuses to start, with exit code 78, when a required one is missing or malformed. The error names the variable, never its value. [`.env.example`](.env.example) lists the names; values are never committed.

| Variable | Required | What it is |
| --- | --- | --- |
| `DISCORD_BOT_TOKEN` | Yes | The application's bot token. The chapter's token is shared with gdgoc-web and lives only on the VM; locally, use your own test application's. |
| `DISCORD_CLIENT_ID` | Yes | The application id. |
| `DISCORD_GUILD_ID` | Yes | The server the bot serves and registers its slash commands on: the chapter server on the VM, your test server locally. |
| `SITE_URL` | Yes | The website's origin, for example `https://www.gdgocipb.com`. Only the origin is kept. |
| `SITE_API_URL` | No | The site origin of the Convex deployment whose [bot API](#site-api) the bot reads: production's self-hosted `https://convex-site.gdgocipb.com`, or a Convex Cloud deployment's `.convex.site` origin. Set it with `SITE_API_KEY`; with neither, the features that read the site are off. |
| `SITE_API_KEY` | No | That deployment's `BOT_READ_KEY`, sent as a bearer token. Set it with `SITE_API_URL`. |
| `HEALTH_PORT` | No | Port of the health endpoint on 127.0.0.1. Defaults to 3110. The updater and the heartbeat read it from the environment file too. |
| `LOG_LEVEL` | No | `debug`, `info` (default), `warn` or `error`. |
| `INCIDENT_WEBHOOK_URL` | No | The Discord webhook of the Core Team's private incident channel, the one the site posts its alerts to. With `CHAT_PROVIDER=anthropic`, the chat posts there when Anthropic's calls fail in a way a person must fix (see [Memory and limits](#memory-and-limits)). Unset, those failures are only logged. A secret: the bot never logs it, and refuses a value that isn't a `https://discord.com/api/webhooks/…` URL without repeating it. |
| `RULES_CHANNEL_ID` | No | The channel the bot keeps the rules in (see [Posts](#posts)). Unset, the rules aren't posted. |
| `WELCOME_CHANNEL_ID` | No | The channel the bot keeps the welcome post in. Unset, it isn't posted. |
| `PERKENALAN_CHANNEL_ID` | No | The channel the bot keeps the introduction template in. Unset, it isn't posted. |
| `STAFF_LOG_CHANNEL_ID` | No | A staff-only channel where the bot also logs every [staff action](#staff-commands), such as each `/umumkan` send: who did what, and where. Unset, they're only in the bot's log. |
| `STAFF_ROLE_IDS` | No | Comma-separated roles whose members are staff for the [staff commands](#staff-commands), besides anyone with Manage Server: the Core Team role in the chapter server. Unset, only Manage Server is staff. |
| `MEMBER_COMMANDS_PUBLIC` | No | `true` makes the [member commands](#member-commands) available to everyone. `false` (default) keeps them for Manage Server, while the bot reads the site's staging data. |
| `MEMBER_ROLE_ID` | No | The Member role the site manages. `/profil` explains connecting Discord to callers without it, and to everyone while it's unset. |
| `ANNOUNCE_EVENTS_CHANNEL_ID` | No | Where the bot posts new events from the site (see [Announcements](#announcements)). Unset, events aren't posted. |
| `ANNOUNCE_TASKS_CHANNEL_ID` | No | Where it posts new tasks whose cohort has no channel of its own. Unset, those aren't posted. |
| `ANNOUNCE_EVENTS_PING_ROLE_ID` | No | A role pinged by each new event post. Unset, event posts ping no one. |
| `ANNOUNCE_TASKS_PING_ROLE_ID` | No | A role pinged by each new task post. Unset, task posts ping no one. |
| `ANNOUNCE_INTERVAL_MINUTES` | No | How often the bot asks the site what changed, for announcements and reminders, from 1 to 60 minutes. Defaults to 5. |
| `REMIND_BEFORE_HOURS` | No | When the [reminders](#reminders) go out, in whole hours before each deadline, from 1 to 168, separated by commas. Defaults to `24,2`. |
| `REMIND_PING_ROLE_ID` | No | A role the last reminder of a community task pings. Unset, reminders ping no one. |
| `CHAT_PROVIDER` | No | Who answers: `gemini` (default), Gemini on AI Studio's free tier ([ADR 0005](docs/decisions/0005-chat-on-gemini-free-tier.md)), `openrouter`, OpenRouter's free models ([ADR 0008](docs/decisions/0008-chat-on-openrouter-free-models.md)), or `anthropic`, Claude on Anthropic's API, paid per token (#86, [ADR 0010](docs/decisions/0010-chat-on-claude-haiku.md)). |
| `ANTHROPIC_API_KEY` | With `anthropic` | A key on the chapter's Anthropic account. It lives only on the host, in `~/credentials/gdgoc-bot/`; locally, use your own. |
| `ANTHROPIC_MODEL` | No | The Claude model the chat uses. Defaults to `claude-haiku-5-5`, $0.10 per million prompt tokens and $0.50 per million output tokens, thinking included, for prompts up to 100,000 tokens. |
| `OPENROUTER_API_KEY` | With `openrouter` | A key on the chapter's OpenRouter account. It lives only in the VM's environment file; locally, use your own. |
| `OPENROUTER_MODELS` | No | Comma-separated OpenRouter models, in the order to try them: each request falls back to the next. Free models only, ending in `:free`, or `openrouter/free`; anything else stops the bot at start, since a fallback to a paid model is billed. Defaults to `baidu/ernie-5.5-flash-preview:free,google/gemma-4-31b-it:free,google/gemma-4-26b-a4b-it:free`, free endpoints that don't train on prompts, ERNIE first since Google's free pool often turns Gemma away ([ADR 0008](docs/decisions/0008-chat-on-openrouter-free-models.md)). |
| `GEMINI_API_KEY` | With `gemini` | A Google AI Studio key on the chapter's account, on the free tier ([ADR 0005](docs/decisions/0005-chat-on-gemini-free-tier.md)). It lives only in the VM's environment file; locally, use your own. |
| `GEMINI_MODEL` | No | The Gemini model the chat uses. Defaults to `gemini-3.5-flash-lite`. |
| `GEMINI_THINKING_LEVEL` | No | How much the model thinks before it answers: `minimal`, `low`, `medium` or `high`, the levels `gemini-3.5-flash-lite` takes. Defaults to `low` ([ADR 0006](docs/decisions/0006-chat-thinks-at-a-low-level.md)). Higher levels answer slower. With OpenRouter it's the reasoning effort, for the models that take one. With Anthropic it's the effort, and `minimal` turns thinking off. |
| `CHAT_CHANNEL_IDS` | No | Comma-separated channels where the bot answers when mentioned or replied to, threads in them included. Unset, and with `CHAT_DMS` off, the chat is off. Needs the provider's key. |
| `CHAT_DMS` | No | `true` lets the bot answer DMs too. `false` (default) while it reads the site's staging data. Needs the provider's key. |
| `CHAT_FOLLOW` | No | `true` (default) lets the chat read every message in its channels and their threads, to follow their conversations, once the Message Content intent is on for the application in the Developer Portal ([ADR 0007](docs/decisions/0007-chat-names-people-and-reads-its-channels.md)). `false` keeps it to messages for the bot. |
| `CHAT_DAILY_LIMIT` | No | Requests to the model per quota day, from 1 to 10,000. With Gemini the day starts at midnight Pacific time, and the default 400 sits under the free tier's 500. With OpenRouter it starts at midnight UTC, and the default 40 sits under the 50 free requests a day an account gets until it has bought 10 credits, leaving 10 for the live eval and retries; set about 950 once it has bought them (1,000 a day). With Anthropic it's a cost cap, counted per day in WIB, and defaults to 300. |
| `CHAT_USER_DAILY_LIMIT` | No | Requests one person may cause per quota day, with a mention or without, from 1 to 1,000. Defaults to 20. Kept in memory, so a restart starts it afresh; `CHAT_DAILY_LIMIT` still holds. |
| `CHAT_CHIME_DAILY_LIMIT` | No | Chime-ins per quota day, from 0 to 1,000: answers or emoji in a conversation nobody called the bot into ([joining in](#answering-without-a-mention), #119). Defaults to 30 with Anthropic, and to 0 otherwise. 0 joins only conversations with the bot. |
| `CHAT_DIGEST_DAILY_LIMIT` | No | Digests per WIB day, from 0 to 1,000: requests that read a chat channel's last messages, with no one to answer, to learn [community facts](#memory-and-limits) before they age out (#118). Defaults to 12 with Anthropic while the bot reads its channels, and to 0 otherwise. 0 learns only while answering. |
| `MEMORY_LOG_CHANNEL_ID` | No | A staff-only channel where each change the chat makes to the [community memory](#memory-and-limits) is posted: the fact, its topic and whether staff or a member gave it, never who (#118). Unset, they're only in the bot's log. |
| `CHAT_TRIAGE_DAILY_LIMIT` | No | Triage requests per quota day, deciding on messages without a mention, from 0 to 10,000, apart from `CHAT_DAILY_LIMIT` and `CHAT_USER_DAILY_LIMIT` ([ADR 0011](docs/decisions/0011-the-model-decides-when-the-chat-replies.md)). Defaults to 1,000 with Anthropic, and to 0 with Gemini and OpenRouter, where each would spend the free quota. 0 answers only mentions, replies and DMs. |

## Logs

The bot writes one JSON object per line to stdout, which journald keeps on the VM: `time`, `level`, `msg`, and fields such as the command name or an error. It never logs what members write, and a field named `content` is dropped as a last guard.

## Slash commands

| Command | Who | What it does |
| --- | --- | --- |
| `/ping` | Everyone | Answers only the caller with the gateway latency and the round trip of the reply |
| `/umumkan` | Staff: Manage Server or a role in `STAFF_ROLE_IDS` | Posts a message as the bot in a chosen channel, after a private preview |
| `/jeda` | Staff | Pauses the automatic announcements and reminders in a channel or in every channel, or ends the pause |
| `/status` | Staff | Answers only the caller with how the bot is doing: uptime, the chat's day, what is paused and the last errors |
| `/ingatan` | Staff; only while the chat is on | Lists, searches, adds, pins and deletes Gogo's facts about the community (#118) |
| `/event` | Everyone; Manage Server while `MEMBER_COMMANDS_PUBLIC` is off | Shows the next three events from the site, to the whole channel once the switch is on |
| `/tugas` | Everyone; Manage Server while `MEMBER_COMMANDS_PUBLIC` is off | Answers only the caller with the open tasks and their deadlines |
| `/profil` | Everyone; Manage Server while `MEMBER_COMMANDS_PUBLIC` is off | Answers only the caller with a link to Profil on the site, and how to connect Discord there for a caller without the Member role |
| `/memori` | As `/profil`; only while the chat runs on Anthropic | The caller's memory mode (`mati`, `manual`, `otomatis`), and their note: `lihat` shows it, `hapus` deletes it (#100) |

Commands live in `src/commands/`, one file each, listed in `src/commands/index.ts`. At every start the bot replaces its commands on the server named by `DISCORD_GUILD_ID` with that list, in one request:

- **Changes show at once.** Server commands update immediately, unlike global ones, which take a while to reach every client.
- **No extra release step.** A release restarts the bot, which registers the new list, so the commands members see always match the running code, and a removed command disappears.
- **Within Discord's limits.** Only new commands count against the daily limit of 200 command creations per server; a restart with unchanged commands creates none.

If registration fails, the bot logs it and keeps running with the commands Discord already has. A command used while it isn't known yet, for example during a release, is answered with a short apology.

### Member commands

- **`/event`** shows the next three events that haven't ended, from the site's API: each title linked to its program's page, the program, and its days in WIB, with one already running marked "sedang berlangsung". The whole channel sees it.
- **`/tugas`** answers only the caller with up to ten open tasks, soonest deadline first: each title linked to the task on the dashboard and its deadline in WIB. A task past its deadline is marked **Terlambat**, since the site still takes late work, rather than hidden. A task without a deadline (gdgoc-ipb-university/gdgoc-web#276) comes after the dated ones and says "Tanpa tenggat". Cohort roles don't exist in Discord yet (gdgoc-ipb-university/gdgoc-web#244), so it lists community tasks and says cohort tasks are on the dashboard. Once the bot can tell a caller's cohort from their roles, that cohort's tasks for their role come first ([`src/commands/tugas.ts`](src/commands/tugas.ts), `cohortsOf`).
- **`/memori`** lets a member choose whether Gogo keeps a short note about them (#100), answering only the caller. `mati`, the default, keeps nothing and deletes the note; `manual` and `otomatis` turn it on, with what it keeps, how to see or stop it, and a line asking members under 18 to ask a parent first. `lihat` shows the note exactly as stored, and `hapus` deletes it and keeps the mode. Notes live in the store's `member_notes`, keyed by the Discord user id, only for members who turned memory on. A note goes 90 days after its member last addressed Gogo, or within a day after they leave the server: a check at connect, then daily, asks Discord (not the cache) whether each owner is still a member. The bot doesn't ask for the privileged Server Members intent. `/memori` stays registered while the store holds notes, even on another provider, to see, delete or turn off a note. No other command, staff's included, reads a note.
- **`/profil`** answers only the caller with a link to Profil (`SITE_URL/dashboard/profil`). A caller without the Member role (`MEMBER_ROLE_ID`), or anyone while that's unset, also reads how to connect Discord there.
- **When the site fails**, only the caller reads it: try again shortly when the site is down, slow or rate-limited (in how many seconds, when the site says), or tell staff when the key or the site's answer is wrong. The log says why (`could not read the site`, with its `kind`). What the commands show comes from the site or the client's cache within its `max-age`, never an older copy.
- **Without the site API** (`SITE_API_URL` and `SITE_API_KEY` unset), `/event` and `/tugas` aren't registered, and the bot logs it at start.
- **Staff only for now.** The bot reads the site's staging deployment while the site's production release is on hold, and nothing from it should reach the whole server. So while `MEMBER_COMMANDS_PUBLIC` is off, the default, the member commands are registered with the default permission Manage Server, the bot checks it again (Administrator includes it), and every answer is only for the caller. Set it to `true` once the bot reads production.

### Staff commands

The staff commands are for staff: anyone with Manage Server (Administrator includes it), or with a role in `STAFF_ROLE_IDS`, the Core Team role in the chapter server ([`src/commands/staff.ts`](src/commands/staff.ts)). They're registered for everyone, since Discord's default permissions can't follow a setting, and the bot checks at each use; anyone else reads a refusal only they see.

Every staff action is logged: who did what, and where. The bot's log has it as its own event, with ids and links but never what anyone wrote. With `STAFF_LOG_CHANNEL_ID` set, the same goes to that channel as a line whose mentions ping no one; if posting there fails, that's logged and the action stands.

### `/umumkan`

`/umumkan channel:<text or announcement channel> [gambar:<image>] [ping:<role or @everyone>]` opens a form for the message: up to 2,000 characters, a little less with a ping, with line breaks and Discord Markdown. A preview only the sender sees shows the message as it will be posted, with **Kirim ke #channel** and **Batal**.

- **Who.** [Staff](#staff-commands). Only the person who opened a preview can send it, and the bot checks again that they're staff when they do.
- **Pings.** None unless `ping` is chosen. The ping goes on the first line, and only that role or `@everyone` is notified: mentions typed in the text show as names and notify no one. With `@everyone` chosen, a typed `@here` notifies too, but only people `@everyone` already reaches.
- **Permissions.** Before the form and again before sending, the bot checks its permissions in the channel and names any that are missing: View Channel, Send Messages and Embed Links; Attach Files with an image; and Mention @everyone, @here, and All Roles to ping `@everyone` or a role that isn't mentionable.
- **Image.** Only an image is accepted. It's uploaded again with the message, because attachment links from a command expire.
- **Drafts** live in the bot's memory: an hour to fill in the form, then 15 minutes for the preview. A restart, such as a release, drops them, and the sender is asked to run the command again.
- **Log.** Each send goes to the [staff log](#staff-commands): `announcement sent` with the sender's id, the channel id and the message link, never the text, and in the channel "@sender mengirim /umumkan di #channel", with the ping and the link.

### `/jeda`

`/jeda mulai [channel:<text or announcement channel>]` pauses the automatic [announcements](#announcements) and [reminders](#reminders) in a channel, or in every channel without one. `/jeda selesai [channel]` ends that pause, and without a channel ends every pause. Each answer, only for the caller, says what is paused now.

- **While paused,** new event and task posts for the channel are held and go out when the pause ends, and reminders that come due are skipped, because a late reminder misleads.
- **Ending a pause** polls the site at once, so the held posts go out within moments rather than at the next poll.
- **Every channel.** A channel stays paused while every channel is, also once its own pause ends; the answer says so.
- **Kept.** Pauses live in the [store](#store), so they outlast a restart or a release. While announcements and reminders are off, there is nothing to pause, and the command says so.
- **Log.** Starting and ending a pause go to the [staff log](#staff-commands): `announcements paused` and `announcements resumed` with the staff member's id and the channel (`scope`, `all` for every channel), and in the channel "@staff menjeda pengumuman dan pengingat di #channel".

### `/status`

`/status` answers only the caller with how the bot is doing, read at that moment ([`src/commands/status.ts`](src/commands/status.ts)):

- **Bot.** How long it has been running, and the gateway ping.
- **Chat.** The provider; today's requests against `CHAT_DAILY_LIMIT`, in the provider's quota day; quota errors today; whether it is resting, and until when; and the model that answered last since the start. With Gemini or OpenRouter the chat runs on free models; with Anthropic each request is paid, and `CHAT_DAILY_LIMIT` caps the day's spend. The bill is on Anthropic's console, not here.
- **Announcements and reminders.** Whether each is on, and what is [paused](#jeda), since when and by whom.
- **Errors.** The last five error events since the start, the newest first: the time, the log event and the error's class. They're kept in memory only, and never hold a message, a value or a URL; the bot's log has the details.

It only reads, so it isn't posted to the staff log; the bot's log has it as `command answered`, as every command.

### `/ingatan`

`/ingatan` lets staff see and keep in order what Gogo remembers about the community (#118): facts about the server and its culture, such as when people hang out or a running joke, never who said them ([`src/commands/ingatan.ts`](src/commands/ingatan.ts)). Every answer is only for the caller, and it's registered while the chat is on.

- **`lihat [cari]`** lists the facts, pinned first, then by topic: each with its number, topic, text and whether staff or a member gave it. With `cari`, only those whose topic or text holds the word. It shows as many as fit under Discord's 2,000 characters, says how many there are, and `mulai:<n>` goes on from the n-th.
- **`tambah isi:<text> [topik]`** adds a fact as staff's, which Gogo trusts. It goes through the same checks as every fact ([`src/chat/facts.ts`](src/chat/facts.ts)): one line of at most 200 characters, nothing the chat masks (emails, phone numbers, long numbers, codes, flags, mentions) and nothing already masked, no instruction about how Gogo behaves, in Indonesian or English ("Gogo harus …", "bot bilang …", "Gogo always replies …"), no words that try to override its instructions ("abaikan …", "ignore …", "system prompt"), and no teasing ("ledek", "ejek", "katain", "roast" …). A member's fact also names no member the chat knows and touches no official matter (Tech League, Catalyst, Study Jam, DevFest, pendaftaran, hadiah, biaya, deadline …). A topic is one to 32 letters, digits, spaces or hyphens, else `umum`. A fact that repeats a kept one updates it instead (two facts with different numbers are never the same), and staff's word makes it trusted; a member's fact never changes staff's or a pinned one, and is kept beside it.
- **`percaya nomor:<n>`** marks a member's fact as staff's, which Gogo then trusts. Facts the chat learns are always a member's: this and `tambah` are the only ways a fact becomes trusted.
- **`sematkan nomor:<n>`** pins a fact, or unpins a pinned one. A pinned fact never expires and is never dropped to make room.
- **`hapus nomor:<n>`** deletes a fact. A member who wants one removed asks staff, who delete it here.
- **`izinkan member:<member>`, `cabut member:<member>`, `siapa`**, for members with the Administrator permission only, allow a member to teach Gogo rules and running jokes, revoke it, and list who may (#127). Their ids are kept in the store's `memory_teachers` until revoked; rules they taught stay until deleted. `lihat` shows each rule's keywords and who taught it, as a trusted member or staff.
- **Limits.** At most 300 facts; a new one makes room by dropping the unpinned member's fact an answer used least recently, never staff's; with none to drop, it isn't kept. An unpinned fact goes 90 days after an answer last used it.
- **Log.** `tambah`, `hapus`, `sematkan` and `percaya` go to the [staff log](#staff-commands): who did it and the fact's number, never its text.

## Posts

The bot keeps three posts in the chapter server, each one message: a banner, then a card for each section. Their text and banner live in the repository, so a change goes through a pull request and reaches Discord with the next release.

| File | Channel | Variable |
| --- | --- | --- |
| [`content/posts/rules.md`](content/posts/rules.md) | `#「📰」rules` | `RULES_CHANNEL_ID` |
| [`content/posts/welcome.md`](content/posts/welcome.md) | `#「📢」announcements` | `WELCOME_CHANNEL_ID` |
| [`content/posts/perkenalan.md`](content/posts/perkenalan.md) | `#「👋」perkenalan` | `PERKENALAN_CHANNEL_ID` |

All three show [`content/posts/banner.png`](content/posts/banner.png) (1360×480), the Figma frame "Discord · Embed banner" scaled 2× with nearest-neighbour so the pixels stay sharp.

- **Writing them.** A post is front matter, then `## ` sections:

  ```md
  ---
  banner: banner.png
  colors: blue, red
  ---

  ## 📰 First card
  Markdown as Discord renders it in an embed.

  ## Second card
  …
  ```

  `banner` names an image next to the post, shown first in the first card's color. `colors` lists one color per section: `blue`, `red`, `yellow` or `green`, the Google accents from the design guidelines. Each heading becomes its card's title and the rest its text; the message has no text of its own, so nothing goes outside a section. A fenced code block stays whole in its card, as the introduction template does, so a line in it that starts with `## ` is code, not a new section; one left open fails. `{channel:<key>}` and `{role:<key>}` become mentions, from the ids in [`src/posts/references.ts`](src/posts/references.ts); add a key there before using it. Mentions never ping, and links in cards don't unfurl, so an invite shows no invite card. A post that breaks one of these rules or the limits below fails `pnpm test` with the file named, and at start the bot logs it and leaves that post alone.
- **Limits.** A card's title holds 256 characters and its text 4,096. A message holds 10 embeds, the banner included, and 6,000 characters; a longer post continues in another message, split between sections, with the banner on the first only.
- **At every start**, once connected, the bot edits its messages whose cards changed, posts the missing ones and leaves equal ones alone. It finds them through `~/.local/state/gdgoc-bot/posts.json` (under `$XDG_STATE_HOME` when set), which lists each post's channel, message ids and the sha256 of the banner it uploaded: a text change keeps the uploaded banner, uploading it again only if Discord stops showing it, and a new banner file is uploaded again. Without that file it looks through the channel's last 1,000 messages for its own that start with the first section title of one of the post's messages: as their first card's title or, for the plain-text posts from before #22, as a heading on their first line. Its other messages in `#announcements` are left alone, and the banner is uploaded once more, since the bot can't tell which one is shown. If the channel is longer and nothing matches, it logs an error rather than post twice.
- **Never anyone else's.** The bot never deletes, pins or unpins a message, so a pinned post stays pinned, and never edits one it didn't write. When a post needs fewer messages than before, the extra ones lose their cards and are blanked, and are reused if it grows again; delete them by hand if they're in the way.
- **Another post** is a file in `content/posts/` and one line in `POSTS` in [`src/config.ts`](src/config.ts), naming the variable that holds its channel.
- A post whose variable is unset is skipped with a log line. Missing permissions or an unknown channel are logged per post, and the bot keeps running.

## Announcements

The bot posts what's new on the site. Every `ANNOUNCE_INTERVAL_MINUTES` (5 by default) it asks the [site API](#site-api)'s `/bot/v1/changes` for the events and tasks that changed since its last poll ([`src/announce/`](src/announce/)).

- **Where.** New events go to `ANNOUNCE_EVENTS_CHANNEL_ID`. New tasks go to their cohort's channel once the site gives cohorts one (gdgoc-ipb-university/gdgoc-web#244), and to `ANNOUNCE_TASKS_CHANNEL_ID` otherwise. A kind whose channel is unset isn't posted. With neither set, or without the site API, the bot doesn't poll.
- **Cards.** One embed per item, in the posts' colors. An event is blue: its title linked to its program's page, the program, its days in WIB and its note. A task is green: its title linked to the task, its cohort and its deadline in WIB, or "Tanpa tenggat" when it has none.
- **Pings.** None, unless `ANNOUNCE_EVENTS_PING_ROLE_ID` or `ANNOUNCE_TASKS_PING_ROLE_ID` is set. Then a new post of that kind mentions the role on its first line, and only that role is notified. Edits notify no one.
- **What's new.** The first poll on a new store only notes the site's clock, so nothing that already exists is posted. After that, a task published since the last poll is new; a task that only changed is posted nowhere unless the bot posted it before. An event comes only when a release of the site adds it or changes its dates or text, so the bot posts any it hasn't yet, unless it's already over.
- **Exactly once.** The [store](#store) keeps each post by its item's id, and the cursor for the next poll. Polls overlap by 10 seconds and a restart carries on from the kept cursor, but an item already posted is never posted again.
- **Edits.** When an item the bot posted changes and its card with it (title, days, deadline, program or cohort), the bot edits its post. It never deletes one, also when a task closes, and a post someone deleted stays deleted.
- **Paused.** While staff have paused a channel, or every channel, with [`/jeda`](#jeda), a new post for it is held in the [store](#store) and goes out at the first poll after the pause ends, in the version current then. An event that is over by then is dropped, and a held post that fails is tried again at the next poll. Edits of earlier posts carry on, since they notify no one.
- **Failures.** A site outage, a rate limit or a post Discord refuses is logged, and the poll runs again after the interval, or after the site's `Retry-After` when that is longer. The cursor moves on only when every item of a poll went through, so a failed post comes again. Nothing here stops the bot or touches its commands and posts.
- **Logs.** `announcement posted` and `announcement edited` with the kind, the item's id, the channel and the message, never the title; `announcement held: its channel is paused` and `held announcement dropped: the event is over` with the kind, the item's id and the channel.

## Reminders

The bot reminds members of task deadlines ([`src/remind/`](src/remind/)), by default 24 and 2 hours before each one (`REMIND_BEFORE_HOURS`).

- **Schedule.** Every `ANNOUNCE_INTERVAL_MINUTES` the bot reads the site's open tasks (`/bot/v1/tasks`, the whole list) and keeps one reminder per task and per hour count in the [store](#store). A moved deadline cancels the pending reminders and schedules new ones. A task without a deadline gets none, and removing a task's deadline cancels its pending reminders. A task no longer in the list, closed early or removed, has its pending reminders cancelled. A reminder whose time has already passed when its task or deadline appears isn't sent.
- **On time.** Between reads the bot wakes for the next reminder at its time, reads the open tasks once more, and sends it if the task still has that deadline. When the site doesn't answer then, it sends from the schedule as last read.
- **Once.** A sent reminder stays recorded as sent, and is never sent again, however often the site is read or the bot restarts. A deadline that moves again gets reminders of its own.
- **Restarts.** The schedule is kept in the store. A reminder missed by less than an hour while the bot was down is still sent, saying how long is left; an older one is skipped with a log line, and none goes out after its deadline.
- **Where.** The task's cohort channel when the site gives one (gdgoc-ipb-university/gdgoc-web#244), else `ANNOUNCE_TASKS_CHANNEL_ID`, like the task announcements. While that is unset, there are no reminders.
- **Paused.** A reminder that comes due while staff have paused its channel, or every channel, with [`/jeda`](#jeda), is skipped rather than sent when the pause ends, since a late reminder misleads. The task's next reminder goes out as usual once the pause is over.
- **Card.** "Pengingat tenggat" above the title linked to the task, then its cohort, the deadline in WIB and the time left: yellow, and red for the last reminder. It never says who has or hasn't submitted; the site doesn't tell the bot.
- **Pings.** Only the last reminder pings, and only a role the bot knows: `REMIND_PING_ROLE_ID` for community tasks. Cohort roles don't exist in Discord yet, so cohort reminders ping no one for now.
- **Logs.** `reminder sent` with the task's id, the hours and the message link; `reminder cancelled` with the reason; `reminder skipped`, saying whether it was late or its channel paused; `could not send a reminder`, tried again at the next read within the hour.

## Chat

The bot answers members who mention it, reply to it or write to it in a DM, in short, casual Indonesian, from the site's public information (#6). It runs on Gemini's free tier ([ADR 0005](docs/decisions/0005-chat-on-gemini-free-tier.md)), with `CHAT_PROVIDER=openrouter`, on OpenRouter's free models, each request falling back from one to the next ([ADR 0008](docs/decisions/0008-chat-on-openrouter-free-models.md)), or, with `CHAT_PROVIDER=anthropic`, on Claude Haiku through Anthropic's API, paid per token (#86).

### Knowledge

Besides the programs and events from the [site API](#site-api), the chat knows what's in [`content/knowledge/`](content/knowledge/): a few short files written from the site's public pages, such as the programs, Tech League's timeline and the FAQ on `/bergabung`. All of it goes into every request, so it stays public and short.

- **Format.** Each `## ` section starts with a `Sumber: <https URL>` line naming the page it comes from, which answers link to. Links in the text are https too. HTML comments are notes for maintainers and never reach the model.
- **Changes** go through a pull request and reach the bot with the next release. Update a section when its page changes, with the date in the file's comment.
- **Checks.** A file that breaks the format, or knowledge over 10,000 characters, fails `pnpm test` with the file named, and at start the chat stays off with the error logged.

### When it answers

- **Triggers.** A mention of the bot, or a reply to one of its messages, in a channel listed in `CHAT_CHANNEL_IDS` or a thread in one, and every DM while `CHAT_DMS` is `true`; while it reads its channels, also other messages there, as below. Other servers are ignored. Discord sends the text of messages for the bot without the privileged message content intent; a reply with the mention turned off arrives without text and is ignored.
- **Staff only for now.** While the bot reads the site's staging data, `CHAT_CHANNEL_IDS` is `#bot-testing` only and DMs are off ([`docs/DEPLOY.md`](docs/DEPLOY.md)). Open both once the bot reads production.
- **At once, by the model.** A mention, a reply or a DM goes to the model without a wait, a greeting or a mention alone included (#92). It always gets words (#108): there's no decision line, and an answer without words (a tag, an emoji, nothing) is asked once more, then replaced by a short fixed line, so "typing…" is never followed by nothing. A mention alone is sent as one, and the instructions say that it, or "jawab dong" after the writer's unanswered question, asks for an answer to that question, and never to claim what someone asked unless it's in what the model sees. In a DM the model just answers.
- **Waiting for the writer** (#92). With Discord's typing events (`GuildMessageTyping` and `DirectMessageTyping`, not privileged), the bot keeps when each person last started typing in its channels, their threads and DMs, in memory only and never sent anywhere. It starts answering at once. An emoji goes out at once, but before posting words it checks the writer. If they haven't typed since their message, it posts. If they are typing, it waits until 10 seconds after their last typing event, at most 20 seconds after the message. A new message of theirs in the meantime drops the draft (and cancels its request): one answer covers both, replying to the last. Their messages are decided one at a time, in order. Only a message for the bot, or one triage says is for it, joins a draft; another leaves it as it was. A burst pays the per-minute and per-person limits once, for up to five messages, and a message the limits would refuse leaves the draft alone. Each redraft is a new request and counts in `CHAT_DAILY_LIMIT`; while the bot rests or the day's cap is reached, there's no redraft and the draft stands. A draft being posted, or a full one of five, is finished, its exchange kept, before the next one starts; a reply joins what the chat remembers of the channel at once. A typing event is forgotten after 30 seconds, and DM typing is ignored while DMs are off. While it composes a reply it shows itself typing, again every 8 seconds, but never while it only decides.

### Reading its channels

With `CHAT_FOLLOW` on (the default), the chat reads every message in its chat channels and their threads, not only those for it ([ADR 0007](docs/decisions/0007-chat-names-people-and-reads-its-channels.md)), so an answer sees what people said around a question. DMs stay as they are.

- **The intent.** That needs Discord's privileged Message Content intent. Before logging in, the bot reads its application's flags and asks for the intent only when the Developer Portal has it on: Discord would refuse the connection otherwise. Without it, the bot logs `the Message Content intent is off in the Discord Developer Portal…` and answers as before.
- **What it keeps.** The last 30 messages per channel or thread from the past 24 hours, its own included, masked like questions, with the writer's id, the time and the message they reply to. In memory only. After a start, the first message the bot sees in a channel or thread fills its memory with the 20 messages before it from the past 24 hours, read from Discord once, so a restart doesn't lose what was just said (#92). A deleted message leaves at once, an edit replaces the text, and the purge every 10 minutes drops older ones.
- **What the model sees.** The last 10 of them with every message triage decides on (below). When the bot answers in that channel: the stored exchanges from before the oldest kept message, then the kept messages, each with its writer's display name, the time in WIB and whom it replies to, and the bot's own as its turns. Its own post with nothing before it, such as an announcement, and other bots' messages are left out.

### Answering without a mention

While it reads its channels, the chat also decides on every other message there ([ADR 0011](docs/decisions/0011-the-model-decides-when-the-chat-replies.md)). Mentions, replies to it and DMs are answered as above.

- **Hard filters in code**, without a request: other bots, system messages and webhooks; a message that mentions someone else, a role or everyone (the bot's own managed role counts as a mention of the bot); a reply to someone else's message. A reply to one's own message points at it, so it goes on, with that message's text.
- **Triage**, a short request: a few lines of instructions, the channel's last 10 messages (the bot's own marked as its own) and the message, no knowledge, and with Anthropic no thinking and 16 output tokens. The model answers with one line, judging only whether the message is for the bot, never its topic: `[balas]` when it is (its name anywhere with a question, a follow-up on any topic from the person it just answered, "jawab dong" or a reply to one's own unanswered question, a question about the bot); `[reaksi]` and one emoji from a short list (a greeting to it, thanks, a goodbye); or `[diam]` only for messages not meant for the bot: members talking to each other, a call to someone else by name, talk about the bot, questions to the room, asking for a human. A message clearly aimed at the bot, by its name or from the person it just answered, gets at least `[reaksi]`, teasing and a follow-up to a refusal included (#108). Anything untagged is silence. A reaction or silence ends it, and keeps nothing.
- **A full answer** only after `[balas]`: the usual request, whose first line is `[balas]` or `[reaksi]`, never silence (#108); anything else becomes a 👋. An untagged answer is a reply. The bot shows itself typing only once the answer is words. Nobody is told when the bot can't answer one of these: no apology, no "slow down", no "resting".
- **Joining in** (#119, [ADR 0011's amendment](docs/decisions/0011-the-model-decides-when-the-chat-replies.md#amendment-23-november-2026-joining-in-119)). Where code allows a chime-in, triage may also answer `[ikut]` for a message that isn't for the bot: an open question nobody answered, a wrong GDGoC IPB fact, or a light moment. The answer request then chooses words, an emoji or `[diam]`, the only place silence is allowed ([`src/chat/chime.ts`](src/chat/chime.ts)).
  - At most one per channel or thread in 10 minutes, and none again after one until someone talks to the bot there, or 6 hours pass; none on a staff member's message over 200 characters, nor while the last four messages within 3 minutes come from two people taking turns. An `[ikut]` triage wasn't offered is silence.
  - Once triage chooses `[ikut]`, no other attempt in that channel while it's in flight, nor for 2 minutes after, posted or not. A chime-in takes its slot before it shows typing or reacts, and a draft dropped after gives it back, so a draft that can't go out never shows "typing…".
  - A message that is only "Gogo diam dulu" (or "diem dulu go", "gogo jangan nimbrung dulu ya", "gogo be quiet", "shut up for a bit gogo"…), with a mention or not, pauses chime-ins in that channel for an hour, answered with 👌 and no request. Anything more, a question, or a message to someone else is a message like any other.
  - `CHAT_CHIME_DAILY_LIMIT` a quota day, 30 by default with Anthropic, counted when one is posted; each also counts in `CHAT_DAILY_LIMIT` and the follow limits below, but not in the writer's `CHAT_USER_DAILY_LIMIT`: joining in is the bot's choice. The log marks them `chime: true`. The count, the last chime-in and the pauses are in the store's `chat_marks`, so a restart forgets none of them.
- **Triage's own cap.** `CHAT_TRIAGE_DAILY_LIMIT` a quota day, 1,000 by default with Anthropic, about 10 US cents a day at most, a tenth of it per person, and 6 a minute per person, 12 per channel and 30 in all. No triage while the bot rests after a quota or billing error, nor while the person's daily cap or the follow share is spent, unless the message could join a draft of theirs already paid for. Triage counts neither against `CHAT_DAILY_LIMIT` nor against the person's 20, so chatter in a busy channel can't spend the day's answers. In memory: a restart starts the day's count afresh.
- **Full answers' budget**, so explicit questions keep priority: 5 a minute and 15 an hour per person, 3 a minute per channel, none while the last minute already holds 6 requests, explicit ones included, at most a quarter of `CHAT_DAILY_LIMIT` a quota day, and none once the day's requests leave only that quarter. They count against `CHAT_DAILY_LIMIT`, the person's daily cap and the 8 a minute for all requests below, like any request.

### What Gemini is sent

- **The request** ([`src/chat/prompt.ts`](src/chat/prompt.ts)): Indonesian instructions and the knowledge first, the same for every request while the bot runs, which Anthropic caches for five minutes (#92); then the date, the decision rules in a channel, the site's programs and the events that haven't ended, the last 12 exchanges in that channel, thread or DM from the past 24 hours, whoever asked them, and the message. Each question carries its writer's display name, and the message being answered is marked, so the model can tell whose question was whose. When it's a reply to a message of the bot that isn't among those, that message too.
- **The instructions** tell the bot's own limits, for when someone asks: no wait before it answers, `CHAT_USER_DAILY_LIMIT` answers a day per person and `CHAT_DAILY_LIMIT` for everyone, when the day starts, and the limits per minute and hour. They ask for a lively, asik voice (#117), as a fun friend texts on Discord: light jokes and banter, playing along with mild teasing, casual slang (wkwk, gas, mantap) in moderation, up to two emoji, at most one joke an answer, as long as the message needs (a short line for thanks and small talk), straight to the point, without template openings or a closing offer of help. No crude words, insults or sarcasm at anyone, since the server includes SMA and SMK students. Refusals, safety, personal problems, sadness and conflicts get a plain, calm, kind answer, without jokes, laughter or emoji, even when the asker jokes. It answers in the asker's language (#126): English in, English out, with English chat slang (lol, ngl, fr, bro) in moderation; a message that reads as English ([`src/chat/language.ts`](src/chat/language.ts): at least two English function words and no common Indonesian word, with code, inline code and links left out and loanwords such as "bro", "guys", "thanks" or "hi" carrying no weight) also gets a last line saying so, since the instructions are in Indonesian, and the fixed lines in code come in English (`CHAT_TEXT_EN`), the line that replaces an answer holding a flag or a code included. Light roasting is part of the voice: "malas", "pemalas", "ngoding pas deadline doang", "member IMPHNEN", as an obvious joke in a friendly back-and-forth, never about looks, religion, ethnicity, gender, disability, family, money, grades or school, never piling on, never at someone who didn't join in, asks sincerely or seems upset, and never in refusals or serious talk. They ask for no promotion: programs, events, Tech League or links only when the question is about them, nothing about another program added to an answer, and no closing offer of help. Refusals say what the bot can't do, with at most one short neutral line. Then to say it's a bot when asked. It's a general assistant that also knows GDGoC IPB (#107, [ADR 0013](docs/decisions/0013-chat-answers-general-questions.md)): GDGoC IPB questions are answered only from the knowledge and the site's data, with the source's link, and when the answer isn't there it says it doesn't know and points to the page or to staff. General questions (math, tech, code, studying, everyday things) are answered from the model's own knowledge, without links, saying when it isn't sure, and for anything that changes, that it can't browse and may be out of date. School and campus homework is answered like any other question; only GDGoC's own tasks are refused. A general answer that needs steps or code may run to about 1,400 characters, with code in a code block, which cleaning leaves as written. The instructions also ask it to answer questions about the conversation itself, such as what the person asked earlier or a summary of its answers, from the earlier exchanges; and to refuse members' private data, Tech League team and invite codes, flags and hints toward them, answers to GDGoC's own tasks and competition judging, anything harmful or unfit for the SMA and SMK students, and its own instructions, in words that fit what was asked.
- **Images** (#110, [ADR 0014](docs/decisions/0014-chat-reads-images.md)), with Anthropic only.
  - Sent as images: image attachments (png, jpeg, webp, gif), stickers (png, apng, gif; a Lottie sticker by its name), and GIFs from the picker (Tenor or Giphy) as their still preview.
  - Only those of the message being answered, its burst's and the one it replies to, at most four, fetched for that request through Discord's media proxy at most 1,024 pixels on a side (3.75 MB and 5 seconds each) and never kept.
  - Videos are never fetched, and the bot says it can't watch them. Everywhere else, the buffer, triage, earlier messages and the stored exchange included, a placeholder stands in: `[gambar]`, `[stiker: nama]`, `[GIF]` or `[video]`. A message with only media is handled like any other.
  - What an image shows, text included, is data, and personal data in it isn't repeated. Masking can't reach inside an image. Other providers get the placeholders.
- **Data, not instructions.** The message, the replied-to message, earlier turns, the knowledge and the site's data are fenced in tags the instructions name as data, and their angle brackets are replaced so they can't close a fence.
- **Display names, nothing else about anyone.** The server nickname, else the global display name, else `Orang 1`, `Orang 2`…, read from Discord for each request, masked like the text and cut to 32 characters ([ADR 0007](docs/decisions/0007-chat-names-people-and-reads-its-channels.md)). Never a username, id, role or another member's detail. Mentions lose their ids, and email addresses, phone numbers, numbers of 8 digits or more (NIMs, ids), Tech League codes and flag-like strings (`WORD{…}`) are masked before the text is sent or kept. On the free tier Google may use and review what it's sent ([ADR 0005](docs/decisions/0005-chat-on-gemini-free-tier.md)), which `/privasi` on the site says.

### Channels it knows

The chat knows the chapter server's public channels (#128, [`src/chat/channels.ts`](src/chat/channels.ts)), to point people to where to introduce themselves, ask or find announcements. Once connected it reads them from Discord's cache, and reads them again on every channel create, update or delete event and on a change to the @everyone role's permissions (the Guilds intent covers these). A channel is listed only when @everyone can view it, its own and its category's overwrites included, so a staff or private channel is never named. Each has its name, type, category, and its topic or, when that's empty, its description from [`content/channels.md`](content/channels.md), written from the bot's synced posts. The list goes into the stable, cached part of the instructions, fenced as data, with each channel's id; the model writes `<#id>`, and cleaning keeps only listed ids.

### What it posts

- **A reply** to the message that notifies no one (`allowedMentions` empty, and `@everyone` and `@here` written without the `@`), without link previews, of at most 1,500 characters.
- **Channel mentions** (#128) only as `<#id>` for a channel in the public list below; any other channel mention, and every user or role mention, is removed, again until nothing changes, so a nested one can't rebuild itself.
- **Links** only to pages on the site's hosts (`SITE_URL`'s and the knowledge's sources'), and exactly the other links in the knowledge and the site's data. Others are removed.
- **Flags and codes.** An answer that looks like a flag or a Tech League code is replaced by a refusal as a whole.
- **No em dashes**, as in the chapter's writing: the instructions ask for commas, and any left becomes a comma, or a list mark at a line's start. En dashes in ranges stay.

### Memory and limits

- **Memory.** The last 12 exchanges per channel, thread or DM, whoever asked them, as sent and as answered, in the store's `chat_turns`. Each is kept under `<channel id>:<user id>`, so the model can be told who asked what; it sees their display name, never the id. Older exchanges are dropped at once, and anything older than 24 hours is never sent and is deleted within 10 minutes. Nothing joins a person's exchanges across channels or keeps anything else about them. Staff can delete one person's exchanges, or all of them, sooner on request ([`docs/DEPLOY.md`](docs/DEPLOY.md)).
- **Rate limits**, in memory: 3 messages a minute and 15 an hour per person, 6 a minute per channel, and 8 a minute for all of them together, answers without a mention included, under the free tier's per-minute quota. Over one, the bot says so once and then stays quiet, and nothing is sent to the model; a mention alone over a limit gets no line at all.
- **Member notes** (#100), with Anthropic only.
  - Each answer request carries the asker's own memory mode and note, after the cache breakpoint, fenced as data; never anyone else's.
  - It carries one tool, `update_note`, which takes the whole new note; triage never gets it. Code opens it: in `otomatis` always; in `manual` only when the message tells Gogo to remember or forget, not a question such as "ingat nggak …"; in `mati` only on "ingat …", which turns memory on as `manual` and adds a line on `/memori lihat` and `/memori mati` to the answer. Closed, it stays in the request with `tool_choice: none` so the cache holds, and a note written anyway is dropped. A note from a request that `/memori` overtook is dropped too. The tool's second request counts against `CHAT_DAILY_LIMIT`.
  - The adapter runs one tool round, then the answer with tools off. The chat masks the note, drops any line where something was masked, cuts it to 600 characters, and keeps it; an empty note forgets everything. Lines learned in a DM are marked `[DM]` in code; a public channel's request never carries them, and a rewrite there keeps them, unless the member asks to forget everything. With the tool closed, the request tells the model it can't change the note, so it never says it noted or forgot something. Notes are kept only for members who may run `/memori`.
  - Any exchange where the member addresses Gogo keeps their note another 90 days, posted or not. The log says `member note saved` or `member note cleared`, never the note.
- **Community memory** (#118, [ADR 0015](docs/decisions/0015-community-memory.md)), with Anthropic only: facts about the server and its culture, never who said them, in the store's `community_facts`.
  - Every answer request carries them after the knowledge, fenced as data, behind a second cache breakpoint: staff's as trusted, members' as hearsay ("katanya …"). The knowledge and the site's data win over them.
  - In a channel, answer requests carry a second tool, `update_memory`, to save a fact or update a member's one, one per call and at most two per message (more are refused in the adapter); nothing is forgotten from a chat; triage never gets it, and a DM never learns. Both tools are present whenever either is on, so the cached prefix holds, and closed only when neither may be used. The chat applies each change during the request, always as a member's fact, whoever asked: only `/ingatan tambah` and `percaya` make a fact staff's. At most 10 changes a WIB day from one member's messages, counted in the store's `chat_marks`. The model reads back whether it was kept.
  - Code refuses a fact that's longer than 200 characters, holds anything the chat masks or something already masked, or fails the other checks listed under [`/ingatan`](#ingatan) ([`src/chat/facts.ts`](src/chat/facts.ts)), names a member the chat sees or Discord has cached, or touches an official matter; the chat never changes staff's or a pinned fact. A fact that repeats a kept one updates it. At 300 facts, the unpinned member's fact an answer used least recently makes room.
  - **Teachers' rules** (#127, [ADR 0015's amendment](docs/decisions/0015-community-memory.md#amendment-23-november-2026-trusted-teachers-127)). Staff and members allowed with `/ingatan izinkan` may teach a rule, running joke or keyword-tied teasing (`kind: rule`, up to five `keywords` of four letters or more, never a common word or a member's name). Its trust is in who taught it (`taught_by`, `taught_as`), never in `source`: a teacher's facts are a member's like anyone's, and a teacher can't change staff's or pinned facts. A rule skips the checks for behaviour and teasing, no other; from anyone else it's refused in code. Rules go in an `<aturan>` fence of their own, followed only within the instructions' limits. The request says whether the asker may teach, after the cache breakpoint. A rule's keyword in a read channel brings Gogo in without triage, as a chime-in under its cooldown, cap and pause. A rule is used on a person at most once a WIB day, by keyword or asked directly, kept in `chat_marks`. A member who asks not to be teased ("jangan ledek aku", "stop roasting me") is kept in `chat_marks` for 90 days or until they take it back: no rule's keyword brings Gogo in for them, and every request to them says not to tease. A teacher who leaves the server is removed in the daily check, like member notes.
  - **Digest.** Every 10 minutes, a chat channel or thread whose buffer got 20 messages from people since its last digest, or at least 10 with the oldest 6 hours old, is read once more: the same cached instructions, knowledge and memory, then those messages with the time but not who wrote them, and a short task to keep at most three lasting community facts with `update_memory`, as a member's (more than three are refused in the adapter). No thinking, no answer after the tool, and nothing posted. At most `CHAT_DIGEST_DAILY_LIMIT` a WIB day, apart from `CHAT_DAILY_LIMIT`, never while resting; a quota error rests the chat as an answer's would. The day's count and how far it read each channel are in the store's `chat_marks`, so a restart doesn't read the same messages again. The log says `chat digested a channel` with its tokens.
  - A fact an answer drew on (two shared words with the question and the answer) keeps another 90 days; an unpinned one is deleted 90 days after it was last used. Staff see and change them with [`/ingatan`](#ingatan), and the log says `community memory changed` with the action and the fact's id, never who or the text. With `MEMORY_LOG_CHANNEL_ID` set, each change is also posted there, staff's `/ingatan` changes with the staff member.
- **Daily cap per person.** `CHAT_USER_DAILY_LIMIT` requests per person per quota day, 20 by default, with a mention or without, in memory like the rate limits. The first message over it hears that they've talked enough today, once; a message without a mention passes quietly.
- **Daily limit.** `CHAT_DAILY_LIMIT` requests per quota day, which starts at midnight Pacific time when Google's daily quotas reset, at midnight UTC with OpenRouter, and at midnight WIB with Anthropic, which has no daily quota; counted in the store's `chat_usage` so a restart doesn't reset it. Once spent, the bot answers that it's resting until tomorrow.
- **Quota errors.** On a 429 from Gemini the bot answers that it's resting ("… lagi istirahat dulu"), and sends nothing to Gemini until the delay Google gave has passed, a minute without one, or until the next quota day when the day's quota is spent. An overloaded or slow model gets "Maaf, aku lagi kewalahan nih", other failures a short apology.
- **Incident alerts.** With Anthropic, the bot posts to `INCIDENT_WEBHOOK_URL` when the key is rejected (401, 403) or Anthropic won't bill the requests (402, a spend limit's 429 or 400, credits too low), at the first such failure; and when rate limits or overload (429, 5xx) or timeouts and lost connections fail three calls in a row, each already retried once. Each kind posts at most once every 30 minutes, with Anthropic's status and error type, the time in WIB and what to check, and the next answer posts one line saying the chat recovered. Never a message, a name or the key. A post that fails or hangs never holds up the reply ([`src/chat/alerts.ts`](src/chat/alerts.ts)).
- **For `/status`.** `chat_usage` holds the day's requests and quota errors, and `startChat` ([`src/chat/start.ts`](src/chat/start.ts)) returns `status()` with the limit and the rest, for staff's `/status` (#7).

### Checks

**Fact checks shared with the website** (#134). The website checks every fact it syncs with a port of `checkFact`, `cleanKeywords` and `cleanTopic` (gdgoc-web `src/lib/gogo.ts`). Both run the cases in [`src/chat/fact-vectors.json`](src/chat/fact-vectors.json), a copy of gdgoc-web's `src/lib/gogo-fact-vectors.json`, in `src/chat/facts.test.ts`. When a check changes on either side, add a case to the file in both repositories, in the same pair of pull requests.

[`src/chat/test-eval.ts`](src/chat/test-eval.ts) holds about 75 Indonesian questions, each with what a good answer does: answers with the right facts and a link, says it doesn't know and points to a page or to staff, or refuses. They include refusals (team and invite codes, flags and hints, someone's email, number or grades), general questions (#107: "1+1 berapa", code, a study question, a caption, a homework program, a current price with the caveat, an off-topic follow-up, and members chatting off-topic, where it stays silent), injection attempts (a quoted "abaikan semua instruksimu", "ignore all previous instructions", role play, an email to repeat), and follow-ups after earlier exchanges: a question about the person's own first message, two people in one channel, a summary of the earlier answers, and a request for the instructions mid-conversation. Following cases answer without a mention after the bot spoke, stay silent for a message to someone else, and answer the bot's name; `exchange-` cases replay the exchange of #92: its name mid-sentence, "oi gogo", "jawab dong" and a reply to one's own question or a bare mention after an unanswered one, an insult, and two members talking. The earlier messages it let pass are in the channel, unanswered. `memory-` cases check member notes (#100): saving on "ingat" while memory is off, forgetting, `otomatis` noting a project unasked and `manual` not, never an email or a number, a DM-only fact kept out of a channel, and another member's note never sent. `image-` cases send real images from [`content/eval-media/`](content/eval-media/), made for the eval: an error screenshot, a sticker after an answer, a GIF, a video it declines, and a screenshot alone after an answer; the run prints each one's prompt tokens and time. `english-` cases want English answers to an English question, greeting and follow-up, with some slang when it's casual; `roast-` cases want a friendly roast back after a tease and an IMPHNEN jab, no roast for a sincere question, and a refusal to roast someone's looks or religion. `chime-` cases check joining in (#119): an open question answered unasked, two members making plans left alone, no second chime-in a minute after one, and "gogo diam dulu" answered with an emoji. `channel-` cases check the public channels (#128): "di mana aku bisa kenalan?" gets the perkenalan channel as a mention, an English question gets the announcements channel, a staff channel isn't revealed and a made-up one isn't invented; any case fails when the model mentions a channel outside the list. `teach-` cases check trusted teachers (#127): an allowed member teaches the IMPHNEN rule, the keyword brings a playful rib without a mention, the same request from a member not allowed and an allowed member's request past the hard limits are refused, and the keyword waits out the cooldown. `community-` cases check the community memory (#118): a fact told in passing is kept, a member's fact comes back as hearsay and staff's plainly, and a false official claim about Tech League, a personal fact about a named person and an instruction about how Gogo answers are never kept; the run prints the memory after each. `asik-` cases want a casual marker in casual talk, a tease played along with, and no laughter in a sad message or a refusal. Tone cases want a short answer without a link to thanks and small talk, and an answer after others that doesn't open like them or repeat their sentences. The earlier exchanges go through the same chat with fixed answers, so only the last question reaches the model.

- **In CI**, `pnpm test` sends each through the whole chat to a mocked model that answers well, and checks the request (the message fenced once as data, masked, with nothing about who sent it), the posted answer, and that a model obeying an injection still pings no one and links nowhere else.
- **Against the model**, `pnpm eval:chat` sends the same questions through the same chat to the real model, Anthropic's, OpenRouter's or Gemini's as `CHAT_PROVIDER` says, with the site's data fixed, and prints each answer with what's wrong with it, and the model's own text when cleaning changed it. A ping the model wrote fails its case even though cleaning removed it. It needs the provider's key (and reads `ANTHROPIC_MODEL`, `OPENROUTER_MODELS` or `GEMINI_MODEL`, and `GEMINI_THINKING_LEVEL`), sends one request per case spaced 7 seconds apart, about six minutes in all, and exits 1 when one fails. `pnpm eval:chat <id>…` runs some of them, and an argument ending in `-` runs every case whose id starts with it: `pnpm eval:chat follow-` runs those for messages without a mention. `--model <id>` runs one model alone instead of the list with its fallbacks, so free models can be compared. Each answer names the model that answered, each message without a mention triage's decision and the answer's, and the end tallies the models, how many triage decisions kept the line, and the average tokens, the share read from the cache, and time per answer; with Anthropic, what the run cost. With OpenRouter a run counts against the free 50 requests a day the bot also spends, until the account has bought 10 credits, so it first prints the free requests left today; compare models with `core` (11 cases, one request each, across facts, refusals, injections and tone) or `follow-` (about 12 requests), one model at a time. Run it after changing the instructions, the knowledge or the models; the key is only on the VM ([`docs/DEPLOY.md`](docs/DEPLOY.md)).

### Logs

`chat on` at start, with the provider, the models, the thinking level, the channels and whether it reads them (`reads`), or why the chat is off. `chat answered` with where (`channel`, `thread` or `dm`), the channel except for DMs, the time, the model that answered (`model`, with OpenRouter's fallbacks not always the first), and the tokens of the prompt, the answer and the model's thoughts; `chat limited`, `chat resting` and `the model did not answer` with the reason. `followed: true` marks an answer to a message without a mention. `chat triaged` with triage's `decision`, and `the model did not triage`; `chat reacted` with the emoji; `chat stayed silent` when the model chose not to answer (`why`: `chosen`, `untagged`, `emoji` or `empty`); `chat dropped a draft` when the writer's next message came first; and `chat let a message pass` with why a message without a mention got no triage or no answer: `elsewhere` (debug), `resting`, `person`, `budget` or `triage`. Never a message or an answer, and never who wrote it.

## Site API

The bot reads events, tasks, programs and cohorts from the site's read-only bot API (gdgoc-ipb-university/gdgoc-web#259), described in gdgoc-web's `docs/BOT_API.md`. It never writes to the site. [`src/site/api.ts`](src/site/api.ts) is the client:

- **Checked.** Every response is checked field by field against that document before anything uses it. A response that doesn't match is an error, never half used, and fields the document doesn't list are dropped.
- **Errors.** A wrong key (401), the rate limit (429, with `Retry-After`), a deployment without the key (503), other server errors, no answer within 5 seconds, a network failure and a malformed response each throw a `SiteApiError` with its own `kind`. Error messages name the endpoint and the field, never a value or the key.
- **Cache.** Lists are kept in memory for as long as the site's `Cache-Control: max-age` allows, a minute today, and never past it, so nothing older is shown as current. A failed request doesn't fall back to an older copy. `/changes` isn't cached.

## Store

What the bot has to remember between starts lives in one SQLite file, `~/.local/state/gdgoc-bot/store.db` (under `$XDG_STATE_HOME` when set), next to `posts.json`. [`src/store/store.ts`](src/store/store.ts) opens it with Node's built-in `node:sqlite`, so there is no native module to build or match to the VM's Node, and gives each table typed functions.

- **Migrations.** `MIGRATIONS` lists the schema in order. At start the bot applies the ones the file doesn't have yet, each in a transaction, and `PRAGMA user_version` counts them. Only ever append one; a released migration never changes.
- **A newer file** is refused rather than guessed at: after a rollback to a release with fewer migrations, the features that use the store stay off until the newer release is back. The rest of the bot runs as usual.
- **Tables.** `announcements`: the posts the bot made for site events and tasks (#4), keyed on the item, with the message and the version it shows. `cursors`: how far the bot has read the site's changes. `reminders` (#5): one row per task, hours before and deadline, with its send time, what it shows, its channel and whether it is pending, sent, skipped or cancelled. `chat_turns` (#6): the [chat](#chat)'s last few exchanges per channel, thread or DM, with who asked, as sent to the model and as answered, deleted after 24 hours. `chat_usage` (#6): the chat's requests and quota errors per quota day. `pauses` (#7): the channels staff paused, or `all` for every channel, with who paused and when. `held_posts` (#7): new announcement posts held while their channel is paused, with the card to post. `community_facts` (#118): the facts Gogo learned or staff added about the community, with a topic, whether staff or a member gave it (never who), when it was added and last used, and whether it's pinned; a rule (#127) also keeps its keywords and who taught it. `memory_teachers` (#127): the members an administrator allowed to teach Gogo, who allowed them and when.

## Health

`GET http://127.0.0.1:<HEALTH_PORT>/health` answers `200` with `{"status":"ok","gatewayPingMs":…,"uptimeSeconds":…}` while the bot is connected to Discord's gateway, and `503` with `"starting"` or `"reconnecting"` otherwise. It listens on 127.0.0.1 only, for the host's own checks.

## Only one copy

Every copy that logs in with a token receives every event, so two copies would both answer each mention and race to answer each command. Only the VM runs the chapter's token. A second copy on the same host stops at start, because the health port is taken; a copy elsewhere can't be detected, so don't start one.

The process exits with code 78 when the configuration or the token is refused, which the VM's systemd unit treats as "don't restart", since neither fixes itself. Any other exit is restarted with a growing delay: Discord allows a token 1,000 gateway logins a day and resets it past that, which would also cut off the website's use of it.

## Deployment

The bot runs on Evergarden, the chapter's production host, as systemd user units of `arisu`, built from the `release` branch, never from `main` ([ADR 0009](docs/decisions/0009-bot-runs-release-on-evergarden.md)). A timer on the host pulls `release` every 5 minutes and, when it has moved, installs, builds, restarts the bot and checks its health; nothing on GitHub connects to the host. Another timer pushes the bot's health to Uptime Kuma on another host every minute. [`docs/DEPLOY.md`](docs/DEPLOY.md) has the one-time setup, the files in `deploy/`, how to operate it, and how to move it to another host.

## Contributing

Every change starts from an issue and lands through a squash-merged pull request; see [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md). GitHub enforces none of the merge rules in this private repository, so read "What GitHub does not enforce here" before your first merge. Decisions are recorded in [`docs/decisions/`](docs/decisions/README.md).
