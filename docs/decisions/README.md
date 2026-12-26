# Decision log

Each file here records one decision about the bot or how it is built: what was decided, why, and what it costs. Decisions are made on issues and epics; a record keeps the reason findable after the issue is closed and its thread is long forgotten.

## When to write one

Write a record when a decision settles something a later change could undo by accident: where the bot runs, what it may read, a repository rule. A choice that only affects one file belongs in a code comment or the pull request instead.

## Format

Copy [`0000-template.md`](0000-template.md) to the next free number with a short kebab-case title, for example `0005-reminders-in-cohort-channels.md`, and fill in:

- **Status:** Proposed, Accepted, or Superseded by a later record (link it).
- **Date:** the day the decision was made, not the day it was written down.
- **Links:** the issue, decision number, and pull request where it was made or shipped.
- **Context, Decision, Consequences:** a few sentences each.

Records are not edited after they are accepted, except to mark them superseded. A changed decision gets a new record.

## Records

| No. | Decision | Date |
| --- | --- | --- |
| [0001](0001-private-repository.md) | The bot lives in its own private repository; superseded by [0029](0029-the-repository-is-public.md) | 2026-11-12 |
| [0002](0002-squash-only-merges.md) | `main` accepts squash merges only | 2026-11-12 |
| [0003](0003-no-tool-attribution.md) | No tool attribution in commits, pull requests, code or docs | 2026-11-12 |
| [0004](0004-bot-runs-release-on-the-staging-vm.md) | The bot runs `release` on the staging VM, as a single instance; superseded by [0009](0009-bot-runs-release-on-evergarden.md) | 2026-11-12 |
| [0005](0005-chat-on-gemini-free-tier.md) | The chat runs on Gemini 3.5 Flash-Lite, on AI Studio's free tier | 2026-11-12 |
| [0006](0006-chat-thinks-at-a-low-level.md) | The chat thinks at Gemini's low level before it answers | 2026-11-13 |
| [0007](0007-chat-names-people-and-reads-its-channels.md) | The chat names people by display name, and reads its chat channels | 2026-11-13 |
| [0008](0008-chat-on-openrouter-free-models.md) | The chat answers through OpenRouter's free models | 2026-11-13 |
| [0009](0009-bot-runs-release-on-evergarden.md) | The bot runs `release` on Evergarden, the chapter's production host; superseded by [0018](0018-bot-runs-release-on-mitya.md) | 2026-11-13 |
| [0010](0010-chat-on-claude-haiku.md) | The chat answers through Claude Haiku on Anthropic's API (proposed); partly superseded by [0020](0020-chat-on-claude-sonnet-auto-thinking.md) | 2026-11-22 |
| [0011](0011-the-model-decides-when-the-chat-replies.md) | The model decides when the chat replies, without a hold (proposed); amended by [0021](0021-the-model-sends-its-own-messages.md) | 2026-11-23 |
| [0012](0012-opt-in-member-notes.md) | Gogo keeps an opt-in note per member (proposed) | 2026-11-23 |
| [0013](0013-chat-answers-general-questions.md) | The chat answers general questions, with GDGoC IPB knowledge on top (proposed); amended by [0022](0022-web-search-for-members.md) | 2026-11-23 |
| [0014](0014-chat-reads-images.md) | The chat reads images, stickers and GIFs, not video (proposed) | 2026-11-23 |
| [0015](0015-community-memory.md) | Gogo learns facts about the community (proposed) | 2026-11-23 |
| [0016](0016-gogo-syncs-with-the-website.md) | Gogo syncs its memory and settings with the website (proposed); partly superseded by [0017](0017-private-test-channels-stay-with-the-env.md) | 2026-11-24 |
| [0017](0017-private-test-channels-stay-with-the-env.md) | A private test channel stays with `CHAT_CHANNEL_IDS` under the site's settings | 2026-11-29 |
| [0018](0018-bot-runs-release-on-mitya.md) | The bot runs `release` on Mitya | 2026-11-26 |
| [0019](0019-website-how-to-member-detail-no-plugs.md) | Gogo explains the website, member-only flows only to members, and plugs no event that isn't happening | 2026-11-30 |
| [0020](0020-chat-on-claude-sonnet-auto-thinking.md) | The chat answers through Claude Sonnet 5.5, deciding for itself how much to think | 2026-12-01 |
| [0021](0021-the-model-sends-its-own-messages.md) | The model sends its own messages, and code keeps safety, pacing and limits; amended by [0022](0022-web-search-for-members.md) and [0038](0038-the-chat-tags-people-in-the-conversation.md) | 2026-12-01 |
| [0022](0022-web-search-for-members.md) | Gogo searches the web and reads pages for members | 2026-11-30 |
| [0023](0023-reading-the-channel-and-starting-threads.md) | Gogo reads its own channel's recent messages and starts threads for long help | 2026-12-02 |
| [0024](0024-site-data-on-demand.md) | Gogo reads the site's programs, events and Tech League on demand, and the member oprec on every request; amended by [0027](0027-tech-league-guide-from-the-site.md) | 2026-12-03 |
| [0025](0025-searching-the-community-memory.md) | Gogo searches the community memory by meaning on the site, and the prompt carries the 80 most used facts | 2026-12-04 |
| [0026](0026-staff-teach-facts-in-chat.md) | Staff and the creator teach Gogo staff facts in a chat, official status included; a newer staff status beats the knowledge | 2026-12-05 |
| [0027](0027-tech-league-guide-from-the-site.md) | Gogo reads Tech League's guide and each category's guidebook from the site | 2026-12-07 |
| [0028](0028-chat-on-the-chatgpt-plan.md) | The chat can answer on a ChatGPT plan, through Sign in with ChatGPT | 2026-12-12 |
| [0029](0029-the-repository-is-public.md) | The repository is public | 2026-12-12 |
| [0030](0030-exosai-free-chat.md) | Gogo can answer direct questions on free DeepSeek V4.1 Flash through ExosAI; amended by [0031](0031-exosai-images-and-tools.md) | 2026-12-14 |
| [0031](0031-exosai-images-and-tools.md) | Gogo reads images and uses its own tools on ExosAI | 2026-12-15 |
| [0032](0032-model-call-through-hermes-on-the-ultra-plan.md) | Gogo's model call goes through Hermes on the Google AI Ultra plan, with ExosAI as the fallback; the model and the plan superseded by [0035](0035-chat-on-gpt-through-hermes-on-the-codex-plan.md) | 2026-12-17 |
| [0033](0033-image-generation-through-hermes-on-the-codex-plan.md) | Gogo makes images with GPT Image through Hermes on the Codex plan, capped per member and per day | 2026-12-17 |
| [0034](0034-web-search-through-hermes-on-the-codex-plan.md) | Gogo searches the web with gpt-6-luna through Hermes on the Codex plan, open to everyone with a members-only switch, capped per person and per day | 2026-12-17 |
| [0035](0035-chat-on-gpt-through-hermes-on-the-codex-plan.md) | Gogo's chat runs on gpt-6.2-sol through Hermes on the Codex plan, after Google ended the Ultra plan; the chat model superseded by [0036](0036-chat-on-claude-through-hermes-on-the-anthropic-api.md) | 2026-12-21 |
| [0036](0036-chat-on-claude-through-hermes-on-the-anthropic-api.md) | Gogo's chat runs on Claude Sonnet 5.6 through Hermes on the Anthropic API; images and web search stay on the Codex plan | 2026-12-22 |
| [0037](0037-dms-in-the-website-inbox.md) | DMs with Gogo go to the website's inbox, after a notice, and staff answer there as Gogo | 2026-12-24 |
| [0038](0038-the-chat-tags-people-in-the-conversation.md) | The chat tags people in the conversation, by display name | 2026-12-26 |
