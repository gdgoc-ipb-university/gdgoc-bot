import { pollChanges, type PollOptions } from "./changes.ts";

export interface Announcements {
  /** Stops polling, after the poll under way if there is one. */
  stop(): Promise<void>;
}

/**
 * Polls the site's changes now, then `intervalMs` after each poll ends, or after the wait
 * the site asked for when that is longer. One poll at a time; a poll never throws.
 */
export function startAnnouncements(options: PollOptions & { intervalMs: number }): Announcements {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> = Promise.resolve();

  const run = () => {
    running = pollChanges(options).then(({ retryAfterMs = 0 }) => {
      if (!stopped) timer = setTimeout(run, Math.max(options.intervalMs, retryAfterMs));
    });
  };
  run();

  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
