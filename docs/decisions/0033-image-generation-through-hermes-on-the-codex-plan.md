# 0033. Gogo makes images with GPT Image through Hermes on the Codex plan

- Status: Accepted; switched on only after the workspace owner's OK on #247
- Date: 2026-12-17
- Links: #247 (E22), #248 (spike), #249, decided by Aldio (Web Tech)

## Context

Members ask Gogo for pictures, and Gogo can only describe images ([0014](0014-chat-reads-images.md), [0031](0031-exosai-images-and-tools.md)). Its model call goes through a production Hermes Agent ([0032](0032-model-call-through-hermes-on-the-ultra-plan.md)), and no billing method is available. Aldio checked the alternatives on 17 December 2026:

- **Google AI Ultra.** Google refuses it. Production Hermes answered `Model gemini-3.1-flash-image is not supported for per-user quota requests` (HTTP 400), and the same for `gemini-2.5-flash-image`. Google's own page lists image generation among what the Ultra connection doesn't do.
- **Cloudflare Workers AI** (FLUX.1 schnell, free). Rejected on the quality of the samples.
- **Paid APIs** (OpenRouter, OpenAI API, fal). No billing method.

What's left is a Codex seat on a ChatGPT Business workspace. The spike (#248) found:

- Codex CLI makes its images (`$imagegen`) with a separate request to Codex's own Images endpoints: `POST https://chatgpt.com/backend-api/codex/images/generations`, or `…/images/edits` with reference images, for `gpt-image-2`. The image comes back as base64.
- Hermes 1.0.4 has an `openai-codex` provider that signs in with a device code, keeps and refreshes the tokens itself, and takes image backends as plugins.
- Every Hermes request to Codex says it comes from Hermes (`originator: hermes-agent`), as OpenAI asks of third-party tools.

## Decision

Gogo makes images with `gpt-image-2` through production Hermes, signed in to the Codex seat. The bot decides, Hermes makes the image, and the bot posts it.

- **Hermes side.** A plugin kept in this repository, `gogo-image`, asks Codex's Images endpoint for one image using Hermes's own Codex sign-in. No token leaves Hermes. The plugin is pinned to Hermes 1.0.4, keeps the image in memory only, takes a reference image only as data the bot hands it, and never claims to be Codex CLI.
- **Bot side.** `generate_image` is one of Gogo's tools, and the bot's handler is the only way an image gets made:
  - The model's call reaches the bot over the loopback bridge of [0032](0032-model-call-through-hermes-on-the-ultra-plan.md).
  - The bot checks the turn and the caps. If they allow it, it answers with a single-use grant for the prompt it approved.
  - Hermes makes the image and sends it back over loopback.
  - The bot posts it in the turn's channel with the same checks as a message, then lets go of it. Nothing is written to disk on either side, and the image never goes into a tool result, so it never reaches Hermes's `state.db` or Google.
- **Members only.** Only an asker with the site-managed Member role (`MEMBER_ROLE_ID`), which GDGoC IPB's university students get, may have an image. The role is read from the server, also for a DM, and nobody has it while `MEMBER_ROLE_ID` is unset. Anyone else is told briefly that images are for GDGoC IPB members and pointed to `/profil`. Nothing is counted and nothing goes to OpenAI. Aldio decided this on 17 December 2026 because of OpenAI's Services Agreement 3.3(c): the workspace owner won't allow minors without parental consent, and high-school Tech League participants are on the server (#247).
- **Caps.**
  - At most 10 images per member per WIB day.
  - A daily total for the whole server, `CHAT_IMAGE_DAILY_LIMIT`.
  - One image per turn.
  - An image counts once its request has gone to OpenAI, whether it was posted, refused by OpenAI's safety system or failed upstream. The caps are there to make the seat's limits last.
- **Refusals.** Requests that the chat's rules would refuse in words are refused without making anything: sexual, violent or otherwise unsuitable for the server's high-school members, or images of real people from the server.
- **Off by default.** With `CHAT_IMAGE_DAILY_LIMIT` unset, or without Hermes as the chat provider, the tool is closed. Without the plugin, Hermes doesn't offer it to the model.

### The gate

The seat is in another student's workspace, whose admin blocked third-party use of the plan (`3p_delegated_access_policy_denied`). Code, tests and this record may go ahead before the owner agrees. The Codex sign-in on Mitya (#252) and switching the feature on (#254) wait for the owner's OK, recorded as a comment on #247.

## Consequences

Risks Aldio accepted on 17 December 2026, recorded here rather than argued again:

- **OpenAI's terms.** The Terms of Use say an account can't be "made available to anyone else", and OpenAI's Codex image page points programmatic and batch use at the Image API. Letting members trigger images is that. Any enforcement falls on the seat, and possibly on the workspace.
- **Shared limits.** Images use Codex limits 3–5 times faster than a normal turn, from the same allowance as the seat holder's own Codex work. The caps bound how much of it Gogo can use, not whether the seat runs out.
- **The admin's block may still apply.** Hermes signs in with Codex's own OAuth client, but its requests name Hermes. The workspace's policy may refuse them. If it does, the feature stays off: the plugin will not pretend to be another client.
- **Data.** Image prompts, and the asker's own image when they ask for an edit, go to OpenAI. /privasi and /ketentuan say so before the switch (#254).

And otherwise:

- **Time.** Measured on the seat on 17 December 2026 (#248): 24.6 s at low quality and 83 s at medium, against a 90 s turn and the plugin's 75 s limit. Production runs at low (`GOGO_IMAGE_QUALITY=low`, also the plugin's default). A granted image counts as the turn acting, so Hermes's 45 s fallback to ExosAI doesn't answer over it.
- **Made-up details.** GPT Image invents dates, team sizes and buttons on posters. When an image is a poster, flyer or announcement, Gogo says it's an illustration, not official information, and points to the site or the staff's announcements.
- **Two engines.** A turn ExosAI answers (the fallback in [0032](0032-model-call-through-hermes-on-the-ultra-plan.md)) can't make images. Neither can the other chat providers.
- **Not in this decision.** Editing members' images beyond one reference image, video, and images for Gogo Private.
