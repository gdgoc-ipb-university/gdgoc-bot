# 0028. The chat can answer on a ChatGPT plan, through Sign in with ChatGPT

- Status: Accepted
- Date: 2026-12-12
- Links: #211, decided by Aldio (Web Tech)

## Context

On 12 December 2026 the chat's Anthropic key started answering 401, and production moved to `CHAT_PROVIDER=gemini` (gemini-3.5-flash-lite on the free tier) as a stopgap. That provider has no tools: Gogo can't send its own messages, react, keep notes or the community memory, search the web, read the site, see images, triage, chime in or digest. Aldio decided to move Gogo to his own ChatGPT plan, on an IPB workspace account.

OpenAI documents a way for an app to use a person's ChatGPT plan: the plan-usage option of Sign in with ChatGPT. What its docs said when read on 12 December 2026:

- **Who it's for** ([overview](https://developers.openai.com/siwc/token-sharing-open-source)): "These docs explain ChatGPT plan usage for open-source and locally hosted apps. If you're interested in offering it in a paid or remotely hosted app, complete the interest form." An agent host is where the app runs; each host sends its own stable `ext_agent_host_id`, such as `urn:uuid:<UUIDv4>`, and hosts of one user and workspace share one issued `client_id`, its settings and its limits.
- **Sign-in** ([sign in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)): the first authorization uses `client_id=dynamic_agent_client` with `agent_name_hint` and the host id, a loopback `redirect_uri` on `127.0.0.1` (`http://127.0.0.1:1455/auth/callback`), the scopes `openid profile email offline_access resource.invoke chatgpt.tokens.use.direct`, `resource=https://api.openai.com/v1`, PKCE S256, `state` and `nonce`. The callback returns the issued `client_id`; the code is exchanged at `https://auth.openai.com/api/accounts/oauth/token` without a secret. The ID token is checked against OpenAI's JWKS (issuer, audience = the issued client id, expiry, nonce), and plan usage only counts as allowed when the granted scopes include `chatgpt.tokens.use.direct`. The credential record is written atomically, owner-only.
- **Sessions** ([accounts and sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions), [token reference](https://developers.openai.com/siwc/token-sharing-open-source/token-reference)): access tokens last an hour; refresh tokens 30 days and rotate on every refresh, and two processes must not race one. Signing out revokes the refresh token at the discovery document's `revocation_endpoint`. "For ChatGPT Plus users, the five-hour usage limit is shared across all apps where they use their ChatGPT plan"; it doesn't apply to Pro.
- **Inference** ([models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference), [preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)): `GET /v1/models` lists the account's models; `POST /v1/responses` with `store: false` and `stream: true`, the whole history in `input`, success only on `response.completed`. "Do not point it at ChatGPT's `backend-api` endpoints." Function tools go in a namespace. `max_output_tokens`, `temperature`, `metadata`, `user`, `previous_response_id` and others are refused; so are system-role input items (use `instructions`), image generation, file search, hosted MCP and `tool_search`. "Web search remains subject to model and account/workspace policy." Images are accepted when the model takes them.
- **Errors** ([errors and recovery](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery)): `subscription_sharing_user_not_eligible` (403) when the user, workspace or policy doesn't allow plan usage; `subscription_sharing_usage_limit_exceeded` (429) when a plan or app limit is reached, with no reset time to infer; `subscription_sharing_unsupported_capability` (400) names the refused field in `error.param`; a refresh that answers `invalid_grant` or a `refresh_token_*` code means signing in again.
- **A VM** ([self-hosted VMs](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms)): the VM makes its own host id first, the sign-in runs on a computer with a browser, the credential file goes to the VM over SSH keeping the VM's host id, and the VM owns refreshes from then on.

The same day, 12 December 2026, Aldio submitted OpenAI's [Sign in with ChatGPT interest form](https://openai.com/form/sign-in-with-chatgpt-interest/), asking for "Sign in and ChatGPT plan use for AI requests" and describing Gogo as it is: a non-profit student community's bot, remotely hosted, in a private repository, one account's plan answering many members, capped at 1,000 answers a day, with some participants aged 13 to 17. OpenAI had not replied when this record was written: approval is pending.

Options on the table: keep Gemini (no tools), a new Anthropic key (Aldio chose not to), Codex CLI's login and tokens or `chatgpt.com/backend-api` (out: undocumented for apps, and the docs warn against `backend-api`), or this documented flow.

## Decision

- **A fourth provider**, `CHAT_PROVIDER=chatgpt`, that answers through the documented flow only: the sign-in above and `POST https://api.openai.com/v1/responses`. Built from OpenAI's docs, with `fetch` and Node's `crypto`; no SDK. It has the Anthropic path's features: Gogo's tools, images, web search for members, notes, the community memory, triage, chime-ins and digests.
- **Sign-in.** `scripts/chatgpt-auth.ts` registers the client as "Gogo". Mitya makes its own host id; the sign-in runs on Aldio's Mac with a browser; the credential file goes to Mitya over SSH and is imported there with Mitya's host id; Mitya refreshes it from then on, under a lock file so the bot and `pnpm eval:chat` never race a rotating refresh token. The file is `CHATGPT_AUTH_FILE`, by default `~/credentials/gdgoc-bot/chatgpt-auth.json`, 0600 in a 0700 folder. No command prints a token.
- **Model.** `CHATGPT_MODEL` is required: the plan's catalogue is per account, so no default is guessed. `chatgpt-auth models` lists the account's models.
- **Limits.** OpenAI publishes plan limits as usage windows, not request counts, and the plan is also Aldio's own. With ChatGPT, the caps are smaller than Anthropic's so one busy day can't spend the plan's window: `CHAT_DAILY_LIMIT` 300, `CHAT_USER_DAILY_LIMIT` 30, `CHAT_TRIAGE_DAILY_LIMIT` 300; `CHAT_DIGEST_DAILY_LIMIT` 12 and `CHAT_CHIME_DAILY_LIMIT` 30 as with Anthropic. They count the WIB day, and stay under the 1,000 answers a day the interest form named. Aldio decided the provider; the numbers are this record's, to be tuned from /status and [ChatGPT Settings → Usage](https://chatgpt.com/settings/usage).
- **Failures.** A plan limit rests the chat and posts its own incident ("plan limit"); plan use not allowed for the account or workspace posts another, as does a sign-in that stops working. A 401 is refreshed once before it counts.
- **Rollback.** `CHAT_PROVIDER=gemini` (or `anthropic` with a working key) in the environment file, then restart.

## Consequences

Risks Aldio accepted on 12 December 2026, recorded here rather than argued again:

- **Not the documented audience.** OpenAI documents this flow for open-source and locally hosted apps and asks remotely hosted apps to use its [interest form](https://openai.com/form/sign-in-with-chatgpt-interest/). Gogo is a private bot on a server. Aldio submitted the form on 12 December 2026, describing Gogo openly; OpenAI hasn't answered, so this runs without OpenAI's approval for a remotely hosted app until it does, and its answer may change this decision.
- **One plan for the whole server.** OpenAI's Terms of Use say "You may not share your account credentials or make your account available to anyone else", and Gogo answers everyone in the server from Aldio's plan.
- **Stops at the plan's limit.** When the plan's (or the app's) limit is reached, Gogo answers with the resting reply until the limit resets; OpenAI doesn't say when, and doesn't switch to another way of paying. On Plus, Aldio's own ChatGPT use and Gogo's share the five-hour limit.

And otherwise:

- **The workspace may say no.** The account is on an IPB workspace, whose policy may not allow plan usage. The sign-in then lacks `chatgpt.tokens.use.direct`, or requests answer `subscription_sharing_user_not_eligible`; `login`, `check` and the incident alert say so in those words, and nothing retries it.
- **Web search** depends on the model and the workspace's policy. Refused by policy, it turns off for the run and Gogo tells members it can't search, rather than failing every answer.
- **Unsupported fields shape the provider.** No output cap and no sampling settings, so a triage can't be held to 16 tokens as on Anthropic; code still reads only its first line. No `previous_response_id`, so every request sends the whole history, as the other providers do.
- **Data.** Members' messages go to OpenAI under Aldio's account and workspace. The bot's privacy lines name ChatGPT from OpenAI; what OpenAI may do with plan-usage requests on this workspace wasn't checked for this record.
- **Cost** isn't counted in dollars: the daily counts send 0 for ChatGPT, and the tokens are logged.
- **Credentials.** A copy of the credential file left on the Mac would refresh on its own and break Mitya's rotating token, so the Mac's copy is deleted after the import. Revoking a transferred session from one host isn't available yet; disconnecting the app in ChatGPT Settings ends it everywhere.
- **Open: live access.** Nothing here was tried against OpenAI: it needs Aldio's browser sign-in. Unverified until then: inference on the chosen model, the plan's limits, the IPB workspace's policy, and whether web search is allowed.
