import type { Logger } from "./log.ts";

/**
 * Posts to the Core Team's private incident channel through the Discord webhook the site
 * uses for its own alerts (gdgoc-web#303), in `INCIDENT_WEBHOOK_URL`. The URL is a secret:
 * it is never logged, and a failed post logs only its status or the error's class.
 */

/** A post that takes longer is dropped: an alert is never worth holding anything up. */
export const INCIDENT_POST_TIMEOUT_MS = 4_000;
/** Discord takes 2,000 characters in a message. */
const MAX_LENGTH = 1_900;

/** Posts one message; resolves whether it went out, and never rejects. */
export type IncidentPoster = (content: string) => Promise<boolean>;

/** Unset, every post is skipped with a log line, so a host without the variable runs as before. */
export function createIncidentPoster(webhookUrl: string | undefined, log: Logger, fetcher: typeof fetch = fetch): IncidentPoster {
  return async (content) => {
    if (!webhookUrl) {
      log.warn("incident alert not posted: INCIDENT_WEBHOOK_URL isn't set");
      return false;
    }
    try {
      const response = await fetcher(webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: content.slice(0, MAX_LENGTH), allowed_mentions: { parse: [] } }),
        signal: AbortSignal.timeout(INCIDENT_POST_TIMEOUT_MS),
      });
      if (response.ok) return true;
      log.warn("could not post an incident alert", { status: response.status });
    } catch (error) {
      // Only the class: a fetch error's message or cause can name the host and path.
      log.warn("could not post an incident alert", { errorClass: error instanceof Error ? error.name : typeof error });
    }
    return false;
  };
}

/** "22 Nov 2026, 23:10:05 WIB", as the site's alerts write it. WIB is UTC+7 all year. */
export function incidentTime(at: number): string {
  const date = new Date(at + 7 * 60 * 60_000);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getUTCDate()} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()}, ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} WIB`
  );
}
