/** A turn holds its channel at most this long, should it never let go. */
export const LOCK_HOLD_MS = 120_000;

/**
 * One turn at a time posts in a channel (#155), so two turns' messages never interleave: a turn
 * takes the channel at its first message and lets go when it ends, or after `LOCK_HOLD_MS`
 * should it never. A turn that stops waiting gives its place up.
 */
export function createChannelLocks(holdMs = LOCK_HOLD_MS) {
  const tails = new Map<string, Promise<void>>();

  return {
    async acquire(channelId: string, signal: AbortSignal): Promise<() => void> {
      const before = tails.get(channelId) ?? Promise.resolve();
      let free!: () => void;
      const mine = new Promise<void>((resolve) => (free = resolve));
      const tail = before.then(() => mine);
      tails.set(channelId, tail);
      void tail.then(() => {
        if (tails.get(channelId) === tail) tails.delete(channelId);
      });
      if (signal.aborted) {
        free();
        throw new Error("stopped waiting for the channel");
      }
      const waited = await new Promise<boolean>((resolve) => {
        const abort = () => resolve(false);
        signal.addEventListener("abort", abort, { once: true });
        void before.then(() => {
          signal.removeEventListener("abort", abort);
          resolve(true);
        });
      });
      if (!waited) {
        free();
        throw new Error("stopped waiting for the channel");
      }
      const timer = setTimeout(free, holdMs);
      timer.unref();
      return () => {
        clearTimeout(timer);
        free();
      };
    },
  };
}
