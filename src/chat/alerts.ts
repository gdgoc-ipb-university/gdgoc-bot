import { incidentTime, type IncidentPoster } from "../incident.ts";
import type { Logger } from "../log.ts";

/**
 * Tells the Core Team's incident channel when the chat's calls to Anthropic (#86), to the
 * ChatGPT plan (#211) or through Hermes (#236) fail in a way a person must fix: the key or the
 * sign-in, the billing or the plan, or a rate limit, overload or connection problem that lasts.
 * Each kind posts at most once per cooldown, and the next answer after a post says the chat
 * recovered, once. In memory: a restart forgets what was posted.
 *
 * A post carries fixed text, the provider's status and error type or code, and the time: never
 * what a member wrote, a name, the key or a token.
 */

/**
 * A failure someone has to look at: the key or the sign-in, the provider's billing, the ChatGPT
 * plan's limit or the plan behind Hermes's model ending, plan usage not allowed for the account
 * or workspace, a rate limit or overload that lasts, or the connection.
 */
export type IncidentKind = "key" | "billing" | "plan" | "eligibility" | "busy" | "connection";

export interface Incident {
  kind: IncidentKind;
  /** The provider's HTTP status, if it answered. */
  status: number | undefined;
  /** Its error type or code, such as `authentication_error`; for a connection, `timeout` or `connection`. */
  type: string | undefined;
}

/** Called without waiting; whatever it does, the member's reply goes out as before. */
export interface ChatWatch {
  failed(incident: Incident): void;
  /** The provider answered, a refusal included. */
  answered(): void;
}

/** The providers with alerts. */
export type AlertProvider = "anthropic" | "chatgpt" | "hermes";

/**
 * Providers whose alert posts once per outage, not again after the cooldown: a refused key, a lost
 * plan or spent credits stay so until someone acts, and ExosAI answers meanwhile (#236), so one
 * post until Hermes answers again is enough.
 */
const ONCE_PER_OUTAGE = new Set<AlertProvider>(["hermes"]);

/** How long one kind stays quiet after it posts. */
export const ALERT_COOLDOWN_MS = 30 * 60_000;
/** Rate limits, overload and timeouts post only after this many failed calls in a row, each already retried once. */
export const ALERT_STREAK = 3;
/** A failure this long after the one before starts the count again. */
export const ALERT_STREAK_GAP_MS = 30 * 60_000;

/** Kinds that one failure is enough for: nothing gets better until someone acts. */
const AT_ONCE = new Set<IncidentKind>(["key", "billing", "plan", "eligibility"]);

interface Text {
  what: string;
  check: string;
  after: string;
}

const NAMES: Record<AlertProvider, string> = { anthropic: "Anthropic", chatgpt: "ChatGPT", hermes: "Hermes" };

const TEXT: Record<AlertProvider, Partial<Record<IncidentKind, Text>>> = {
  anthropic: {
    key: {
      what: "Anthropic rejected the API key.",
      check: "`ANTHROPIC_API_KEY` in `~/credentials/gdgoc-bot/env` on the bot's host (docs/DEPLOY.md names it), and that the key is still active under API keys in the Anthropic Console. Until then Gogo answers members with a short apology.",
      after: "the rejected key",
    },
    billing: {
      what: "Anthropic won't bill the chat's requests: the credits ran out or a spend limit was reached.",
      check: "the credit balance under Billing and the spend limits under Limits in the Anthropic Console. Gogo rests until the next WIB day, then tries again.",
      after: "the billing problem",
    },
    busy: {
      what: `Anthropic keeps rate limiting the chat or is overloaded: ${ALERT_STREAK} or more failed calls in a row.`,
      check: "status.anthropic.com, and the rate limits under Limits in the Anthropic Console. Meanwhile Gogo tells members it's resting or busy, and tries again by itself.",
      after: "the rate limiting or overload",
    },
    connection: {
      what: `Anthropic keeps timing out or can't be reached: ${ALERT_STREAK} or more failed calls in a row.`,
      check: "the network of the bot's host (docs/DEPLOY.md names it) and status.anthropic.com. Meanwhile Gogo answers members with the busy reply or a short apology.",
      after: "the timeouts or lost connections",
    },
  },
  chatgpt: {
    key: {
      what: "OpenAI no longer accepts the chat's ChatGPT sign-in, or there is none.",
      check: "`pnpm chatgpt-auth status` on the bot's host, then sign in again and import it as in docs/DEPLOY.md (\"Chat on the ChatGPT plan\"). Until then Gogo answers members with a short apology; `CHAT_PROVIDER=gemini` is the rollback.",
      after: "the sign-in problem",
    },
    plan: {
      what: "The ChatGPT plan's usage limit was reached (plan limit).",
      check: "https://chatgpt.com/settings/usage. OpenAI gives no reset time: Gogo tells members it's resting and tries again every 15 minutes.",
      after: "the plan limit",
    },
    eligibility: {
      what: "ChatGPT plan use isn't enabled for the signed-in account or its workspace.",
      check: "whether the workspace allows apps to use the ChatGPT plan, or sign in again with `--consent` (docs/DEPLOY.md). Until then Gogo answers members with a short apology; `CHAT_PROVIDER=gemini` is the rollback.",
      after: "plan use not being enabled",
    },
    busy: {
      what: `OpenAI keeps failing or rate limiting the chat: ${ALERT_STREAK} or more failed calls in a row.`,
      check: "status.openai.com. Meanwhile Gogo tells members it's resting or busy, and tries again by itself.",
      after: "the failures or rate limiting",
    },
    connection: {
      what: `OpenAI keeps timing out or can't be reached: ${ALERT_STREAK} or more failed calls in a row.`,
      check: "the network of the bot's host (docs/DEPLOY.md names it) and status.openai.com. Meanwhile Gogo answers members with the busy reply or a short apology.",
      after: "the timeouts or lost connections",
    },
  },
  // The bot can't see which provider or model Hermes runs, so no text states it.
  hermes: {
    key: {
      what: "The provider behind Hermes's model doesn't accept Hermes's credentials: the API key is missing, rejected or disabled, or a plan's sign-in expired or was revoked.",
      check: "the API key in `/srv/gogo-hermes/.env` on the bot's host, and that it is still active in the Anthropic Console, or with whichever provider Hermes uses now. Only if Hermes is back on a plan such as Codex, sign in again as in docs/DEPLOY.md (\"Signing in to Codex again\"). Until then ExosAI answers members; this posts once until Hermes answers again.",
      after: "the key or sign-in problem",
    },
    billing: {
      what: "The provider behind Hermes's model won't bill the chat's requests: the credits ran out or a spend limit was reached.",
      check: "the credit balance under Billing and the spend limits in the Anthropic Console, or the billing page of whichever provider Hermes uses now. Until then ExosAI answers members; this posts once until Hermes answers again.",
      after: "the billing problem",
    },
    plan: {
      what: "The plan behind Hermes's model ended or no longer allows it: the seat or its plan ended, the workspace refused access, or the account or workspace was deactivated (plan ended).",
      check: "the seat's plan and workspace. Signing in again won't help: move Hermes to another model or provider, or roll the chat back, as in docs/DEPLOY.md (\"Chat through Hermes\"). Until then ExosAI answers members; this posts once until Hermes answers again.",
      after: "the plan ending",
    },
  },
};

export interface ChatAlertsOptions {
  provider: AlertProvider;
  post: IncidentPoster;
  log: Logger;
  now?: () => number;
}

export interface ChatAlerts extends ChatWatch {
  /** Resolves once every post started so far has finished; for tests. */
  settled(): Promise<void>;
}

export function createChatAlerts({ provider, post, log, now = Date.now }: ChatAlertsOptions): ChatAlerts {
  const postedAt = new Map<IncidentKind, number>();
  /** Kinds posted since the last answer, so the next answer says they've passed. */
  const open = new Set<IncidentKind>();
  const streaks = new Map<IncidentKind, { count: number; lastAt: number }>();
  const pending = new Set<Promise<void>>();

  const send = (content: string, what: Record<string, unknown>) => {
    const sent: Promise<void> = post(content)
      .then((ok) => {
        if (ok) log.info("incident alert posted", what);
      })
      .catch(() => undefined)
      .finally(() => pending.delete(sent));
    pending.add(sent);
  };

  return {
    failed(incident: Incident) {
      const at = now();
      const { kind } = incident;
      const message = alertMessage(provider, incident, at);
      if (!message) return;
      if (!AT_ONCE.has(kind)) {
        const streak = streaks.get(kind);
        const count = streak && at - streak.lastAt <= ALERT_STREAK_GAP_MS ? streak.count + 1 : 1;
        streaks.set(kind, { count, lastAt: at });
        if (count < ALERT_STREAK) return;
      }
      const last = postedAt.get(kind);
      if (last !== undefined && (ONCE_PER_OUTAGE.has(provider) || at - last < ALERT_COOLDOWN_MS)) return;
      postedAt.set(kind, at);
      open.add(kind);
      send(message, { kind, status: incident.status, type: incident.type });
    },

    answered() {
      streaks.clear();
      if (open.size === 0) return;
      const kinds = [...open];
      open.clear();
      // The next outage posts again.
      if (ONCE_PER_OUTAGE.has(provider)) for (const kind of kinds) postedAt.delete(kind);
      send(recoveredMessage(provider, kinds, now()), { kind: "recovered", after: kinds });
    },

    async settled() {
      await Promise.all([...pending]);
    },
  };
}

/** The Discord message for one kind, or none for a kind the provider doesn't have. */
export function alertMessage(provider: AlertProvider, incident: Incident, at: number): string | undefined {
  const text = TEXT[provider][incident.kind];
  if (!text) return undefined;
  const status = incident.status === undefined ? "no response" : String(incident.status);
  return [
    `**Gogo alert** · chat (${NAMES[provider]})`,
    text.what,
    `Status: ${status}${incident.type ? ` ${incident.type}` : ""}`,
    `Time: ${incidentTime(at)}`,
    `Check: ${text.check}`,
  ].join("\n");
}

/** One line once the provider answers again. */
export function recoveredMessage(provider: AlertProvider, kinds: readonly IncidentKind[], at: number): string {
  const answered = provider === "chatgpt" ? "OpenAI" : NAMES[provider];
  return `**Gogo alert** · chat (${NAMES[provider]}) · recovered: ${answered} answered again at ${incidentTime(at)}, after ${kinds.map((kind) => TEXT[provider][kind]?.after ?? kind).join(" and ")}.`;
}
