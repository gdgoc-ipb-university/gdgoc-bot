import { SiteApiError, isTransient } from "../site/api.ts";
import { sendDueReminders, syncReminders, type RemindOptions } from "./reminders.ts";

export interface Reminders {
  /** Stops, after the round under way if there is one. */
  stop(): Promise<void>;
}

/** The shortest wait between rounds, so a reminder that keeps failing can't spin. */
const MIN_WAIT_MS = 1_000;

/**
 * Reads the site's open tasks now and every `syncIntervalMs`, and wakes for each
 * reminder at its time rather than at the next read. Before sending, it reads the site
 * again, so a task closed or moved meanwhile isn't reminded; when the site doesn't
 * answer, it sends from the schedule as last read. One round at a time; never throws.
 */
export function startReminders(options: RemindOptions & { syncIntervalMs: number }): Reminders {
  const { store, log, syncIntervalMs, now = Date.now } = options;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> = Promise.resolve();
  let nextSyncAt = 0;

  const round = async (): Promise<number> => {
    const time = now();
    const due = store.pendingReminders().some((reminder) => reminder.sendAt <= time);
    if (due || time >= nextSyncAt) {
      let wait = syncIntervalMs;
      try {
        await syncReminders(options);
      } catch (error) {
        if (!(error instanceof SiteApiError)) throw error;
        log[isTransient(error) ? "warn" : "error"]("could not read the site's tasks", { kind: error.kind, status: error.status, error });
        wait = Math.max(wait, error.retryAfterMs ?? 0);
      }
      nextSyncAt = now() + wait;
    }
    await sendDueReminders(options);
    // A reminder that failed stays due, and is tried again at the next read rather than at once.
    const after = now();
    const nextReminder = store.pendingReminders().find((reminder) => reminder.sendAt > after)?.sendAt ?? Infinity;
    return Math.max(MIN_WAIT_MS, Math.min(nextSyncAt, nextReminder) - after);
  };

  const run = () => {
    running = round()
      .catch((error: unknown) => {
        log.error("could not send reminders", { error });
        return syncIntervalMs;
      })
      .then((wait) => {
        if (!stopped) timer = setTimeout(run, wait);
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
