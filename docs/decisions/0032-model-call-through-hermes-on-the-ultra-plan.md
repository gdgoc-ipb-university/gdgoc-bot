# 0032. Gogo's model call goes through Hermes on the Google AI Ultra plan, with ExosAI as the fallback

- Status: Accepted; superseded in part by [0035](0035-chat-on-gpt-through-hermes-on-the-codex-plan.md) (the model and the plan: Google ended the Ultra plan on 21 December 2026, and Hermes runs `gpt-6.2-sol` through its Codex sign-in)
- Date: 2026-12-17
- Links: #231 (E21), #232 (spike and decision), #233, decided by Aldio (Web Tech)

## Context

Gogo answers through ExosAI's free DeepSeek V4.1 Flash ([0030](0030-exosai-free-chat.md), [0031](0031-exosai-images-and-tools.md)). In the week before this decision ExosAI went down for maintenance (16 December 2026) and refused 4 of 12 eval cases with `content_policy_violation`; the free Gemini tier answered 503 to 6 of 35 answers. A billing account can't be added, so the Ultra plan's monthly API credits can't be claimed.

Google lets a personal Google AI Ultra plan run Gemini 4 models in a few listed apps during a pilot. What [its page](https://aistudio.google.com/docs/google-ai-plan-in-other-apps) said when read on 17 December 2026:

- **Listed apps.** Hermes Agent from Nous Research is one of the seven "officially listed eligible apps".
- **What the sign-in allows.** "Inference-only Gemini plan permission to run Gemini model requests that you start in that app on your device."
- **The warning.** "Only connect your Google AI Ultra plan to the officially listed eligible apps above. Using your subscription in unlisted apps, unofficial plugins, or proxies may result in permanent loss of access to this feature." Its FAQ adds that this "violates our Terms of Service".
- **Lifetime.** "a fixed 30-day pilot (through January 9, 2027)"; "Eligible apps, model availability, quotas, eligible plans, and future pilot duration may change". "Google requires reconnecting every 7 days to renew access." "All available models and connected eligible apps draw from one shared monthly third-party quota allowance."
- **Data.** "Requests made with your Google AI Ultra plan in eligible third-party apps follow the Gemini API Additional Terms of Service for Unpaid Services. Prompts, code context, tool calls, and responses may be logged and used to improve and develop Google products and models."
- **Age.** "You must be 18 or older with a verified age on your Google Account".

The [Unpaid Services terms](https://aistudio.google.com/docs/terms#unpaid-services) add: "Google uses the content you submit to the Services and any generated responses to provide, improve, and develop Google products and services and machine learning technologies"; "human reviewers may read, annotate, and process your API input and output"; "Do not submit sensitive, confidential, or personal information to the Unpaid Services." Their [age requirements](https://aistudio.google.com/docs/terms#age-requirements): "You must be 18 years of age or older to use the APIs. You also will not use the Services as part of a website, application, or other service … that is directed towards or is likely to be accessed by individuals under the age of 18."

Hermes's own API endpoint runs its own agent and ignores tools sent by the caller. The spike (#232) found that request `metadata` never reaches a plugin's tool handler through a supported interface, that `/v1/runs` takes the caller's `session_id` and its `conversation_history`, and that deleting a session still leaves its final reply in `state.db` for Hermes's 7-day retry horizon.

## Decision

Only the model call moves. `gdgoc-bot` keeps Discord, triage, notes, the community memory, roles, the site's data and the privacy rules.

- **Hermes on Mitya.** A production Hermes Agent 1.0.4, pinned to commit `3158e0779add50282a6fa69e16e4eb2a26a9a623`, separate from Gogo Private's, signed in to the Ultra plan on Mitya by the account that runs it. Its API server listens on loopback only, with a key. No token is copied out of Hermes, and nothing but Hermes calls Google.
- **Gogo's tools stay in `gdgoc-bot`.** The nine tools (`finish_turn`, `react`, `read_recent_messages`, `read_site`, `search_memory`, `send_message`, `start_thread`, `update_memory`, `update_note`) run in the bot with today's checks. A Hermes plugin kept in this repository, `gogo-tools`, only declares their schemas and forwards each call over loopback. Hermes has no other tools, no built-in memory and no skills.
- **A capability per turn, by turn id.** For each turn the bot mints a random turn id and keeps, in its own memory, what that turn may do: the asker, the channel, the memory mode, the tools allowed, and a two-minute expiry. The turn goes to `POST /v1/runs` with `session_id` set to the turn id and the conversation in `conversation_history`. The plugin forwards the handler's `session_id` with a fixed loopback secret from its environment; the bot refuses an unknown, expired, finished or out-of-scope turn, and deletes the Hermes session after the turn. The capability never goes to Hermes.
- **Our own caps.** The bot caps each turn's tool calls and run time itself, as on the other providers; Hermes's defaults are unlimited.
- **ExosAI is the fallback.** When Hermes can't answer, the same turn is answered by ExosAI: a failed sign-in, the monthly quota (429), the end of the pilot, a timeout, or Hermes's immediate 429 when it is already running as many turns as it allows, which counts as busy. A failed sign-in posts once to `#incident-report`; busy posts nothing. `/status` shows which engine answered.
- **Retention.** Hermes keeping Gogo's final reply text for 7 days after its session is deleted is accepted, with `state.db` compacted hourly so deleted rows don't linger, quieter logging so `agent.log` drops message previews, and the 7 days disclosed on /privasi.

## Consequences

Risks Aldio accepted on 17 December 2026, recorded here rather than argued again:

- **Google's terms.** The sign-in covers requests "that you start in that app on your device". Production requests are started by members in Discord, not by the account holder, and `gogo-tools` is an unofficial plugin. Google may answer with "permanent loss of access to this feature", which would also cut off Gogo Private and every other Ultra app on the account.
- **Members' data.** Every message Gogo answers on Hermes, its tool calls and results, and the notes and facts it reads are Unpaid Services content: logged, possibly read by human reviewers, and used to improve Google's models. /privasi says so before the switch (#239).
- **The 18+ rule.** Google requires users to be 18 or older and forbids services "likely to be accessed by individuals under the age of 18". The server has participants aged 13 to 17 ([0028](0028-chat-on-the-chatgpt-plan.md)).
- **Lifetime.** The pilot ends 9 January 2027 and may change before then. The sign-in must be renewed every 7 days by hand on Mitya. Gogo Private and production share one monthly pool, and larger models spend it faster. Each of these ends in ExosAI answering, not in silence.
- **Retention.** Hermes keeps each turn's final reply for 7 days, and its prompt, tool schemas and runtime block (host OS, home and working directories) go to Google with every request; the production profile uses neutral directories (#237).
- **Images.** Decided by Aldio on 17 December 2026: Hermes keeps each member image in its cache and names the image's path to the model, so the image cache is purged hourly together with the `state.db` compaction, production Hermes runs from a neutral home path such as `/srv/gogo-hermes`, and /privasi says images are kept at most an hour (#239).

And otherwise:

- **No web search on Hermes.** Web search stays with Anthropic and ChatGPT ([0022](0022-web-search-for-members.md)).
- **What the Ultra connection doesn't do.** Google's page: "Connecting your Google AI Ultra plan in eligible apps does not support Google Search grounding (`google_search`), server-side Deep Research, File Search, image generation, or text-to-speech (TTS)." None of them is in scope. Reading members' images is: Gogo sends the current message's images, stickers and GIF stills to Hermes as image parts, as it sends them to ExosAI ([0031](0031-exosai-images-and-tools.md)), with earlier messages as text with placeholders.
- **Two engines answer one chat.** A fallback turn is ExosAI's, with its limits and content policy ([0031](0031-exosai-images-and-tools.md)). A turn that already sent a message on Hermes is never answered again on ExosAI.
- **The loopback endpoint is a new door into the bot.** It listens on `127.0.0.1` only, takes a fixed secret, and runs a call only for a live turn and only the tools that turn may use, with the same checks as every other provider.
- **Not in this decision.** Hermes running Discord itself, moving memory into Hermes, and changes to Gogo Private. The switch happens only after the go-or-no-go checks in #231.
