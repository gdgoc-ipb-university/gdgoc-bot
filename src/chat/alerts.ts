import { incidentTime, type IncidentPoster } from "../incident.ts";
import type { Logger } from "../log.ts";
import type { AnthropicWatch, Incident, IncidentKind } from "./anthropic.ts";

/**
 * Tells the Core Team's incident channel when the chat's calls to Anthropic fail in a way a
 * person must fix (#86): the key, the billing, or a rate limit, overload or connection
 * problem that lasts. Each kind posts at most once per cooldown, and the next answer after a
 * post says the chat recovered, once. In memory: a restart forgets what was posted.
 *
 * A post carries fixed text, Anthropic's status and error type, and the time: never what a
 * member wrote, a name or the key.
 */

/** How long one kind stays quiet after it posts. */
export const ALERT_COOLDOWN_MS = 30 * 60_000;
/** Rate limits, overload and timeouts post only after this many failed calls in a row, each already retried once by the SDK. */
export const ALERT_STREAK = 3;
/** A failure this long after the one before starts the count again. */
export const ALERT_STREAK_GAP_MS = 30 * 60_000;

/** Kinds that one failure is enough for: nothing gets better until someone acts. */
const AT_ONCE = new Set<IncidentKind>(["key", "billing"]);

const TEXT: Record<IncidentKind, { what: string; check: string; after: string }> = {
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
};

const TITLE = "**Gogo alert** · chat (Anthropic)";

export interface AnthropicAlertsOptions {
  post: IncidentPoster;
  log: Logger;
  now?: () => number;
}

export interface AnthropicAlerts extends AnthropicWatch {
  /** Resolves once every post started so far has finished; for tests. */
  settled(): Promise<void>;
}

export function createAnthropicAlerts({ post, log, now = Date.now }: AnthropicAlertsOptions): AnthropicAlerts {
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
      if (!AT_ONCE.has(kind)) {
        const streak = streaks.get(kind);
        const count = streak && at - streak.lastAt <= ALERT_STREAK_GAP_MS ? streak.count + 1 : 1;
        streaks.set(kind, { count, lastAt: at });
        if (count < ALERT_STREAK) return;
      }
      const last = postedAt.get(kind);
      if (last !== undefined && at - last < ALERT_COOLDOWN_MS) return;
      postedAt.set(kind, at);
      open.add(kind);
      send(alertMessage(incident, at), { kind, status: incident.status, type: incident.type });
    },

    answered() {
      streaks.clear();
      if (open.size === 0) return;
      const kinds = [...open];
      open.clear();
      send(recoveredMessage(kinds, now()), { kind: "recovered", after: kinds });
    },

    async settled() {
      await Promise.all([...pending]);
    },
  };
}

/** The Discord message for one kind. */
export function alertMessage(incident: Incident, at: number): string {
  const text = TEXT[incident.kind];
  const status = incident.status === undefined ? "no response" : String(incident.status);
  return [
    TITLE,
    text.what,
    `Status: ${status}${incident.type ? ` ${incident.type}` : ""}`,
    `Time: ${incidentTime(at)}`,
    `Check: ${text.check}`,
  ].join("\n");
}

/** One line once Anthropic answers again. */
export function recoveredMessage(kinds: readonly IncidentKind[], at: number): string {
  return `${TITLE} · recovered: Anthropic answered again at ${incidentTime(at)}, after ${kinds.map((kind) => TEXT[kind].after).join(" and ")}.`;
}
