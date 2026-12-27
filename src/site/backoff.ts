import type { Logger } from "../log.ts";
import { SiteApiError, isTransient } from "./api.ts";

/** The longest wait between rounds while the site fails. */
export const SYNC_MAX_BACKOFF_MS = 10 * 60_000;

/**
 * How long a loop that talks to the site waits between rounds, and what it logs when one fails (#129): the site being
 * down or busy each time, what needs a person once until a round succeeds. Never the key, and never what was sent.
 */
export function createBackoff({ name, interval, log }: { name: string; interval: number; log: Logger }) {
  let delay = interval;
  let reported: string | undefined;
  return {
    delay: () => delay,
    /** Whether the last round failed. */
    failing: () => delay > interval,
    worked(): void {
      if (reported) log.info(`${name} works again`);
      reported = undefined;
      delay = interval;
    },
    failed(error: unknown, waiting: Record<string, number>): void {
      // No round comes after it.
      if (error instanceof SiteApiError && error.kind === "stopped") return;
      if (!(error instanceof SiteApiError)) {
        log.error(`${name} failed`, { error });
      } else if (isTransient(error) && error.kind !== "unavailable") {
        // Down or busy: what waits keeps waiting, and the next round comes later.
        log.warn(`${name} could not reach the site`, { kind: error.kind, status: error.status, endpoint: error.endpoint, ...waiting });
      } else if (reported !== error.kind) {
        // A wrong key, a missing route, a bad request or a site without the key needs a person.
        reported = error.kind;
        log.error(`${name} needs someone to look`, { kind: error.kind, status: error.status, endpoint: error.endpoint, error });
      }
      const asked = error instanceof SiteApiError ? (error.retryAfterMs ?? 0) : 0;
      delay = Math.min(Math.max(delay * 2, asked), SYNC_MAX_BACKOFF_MS);
    },
  };
}
