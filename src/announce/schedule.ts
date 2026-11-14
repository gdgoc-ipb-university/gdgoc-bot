import { pollChanges, type PollOptions } from "./changes.ts";

export interface Announcements {
  /**
   * Polls now rather than at the end of the interval, such as when staff end a pause and
   * held posts may go out; after the poll under way, if there is one. Not while the site
   * asked the bot to wait.
   */
  wake(): void;
  /** Stops polling, after the poll under way if there is one. */
  stop(): Promise<void>;
}

/**
 * Polls the site's changes now, then `intervalMs` after each poll ends, or after the wait
 * the site asked for when that is longer. One poll at a time; a poll never throws.
 */
export function startAnnouncements(options: PollOptions & { intervalMs: number }): Announcements {
  const { now = Date.now } = options;
  let stopped = false;
  /** Set while waiting for the next poll, unset while one runs. */
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> = Promise.resolve();
  let woken = false;
  let restUntil = 0;

  const run = () => {
    timer = undefined;
    running = pollChanges(options).then(({ retryAfterMs = 0 }) => {
      restUntil = retryAfterMs > 0 ? now() + retryAfterMs : 0;
      const wait = woken && retryAfterMs === 0 ? 0 : Math.max(options.intervalMs, retryAfterMs);
      woken = false;
      if (!stopped) timer = setTimeout(run, wait);
    });
  };
  run();

  return {
    wake() {
      if (stopped || now() < restUntil) return;
      if (timer === undefined) {
        woken = true;
        return;
      }
      clearTimeout(timer);
      run();
    },

    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
