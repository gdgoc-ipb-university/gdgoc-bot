import type { Store } from "../store/store.ts";
import { WIB, nextQuotaDay, quotaDay } from "./limits.ts";

/**
 * The caps on images Gogo has made through Hermes's `gogo-image` plugin (#251, ADR 0033), so the
 * Codex seat's limits last: per member and for the whole server, per WIB day, kept in the store's
 * marks so a restart forgets neither. An image is counted when it's allowed, before anything goes
 * to OpenAI, and given back only when nothing did.
 */

/** Images one member may have made per WIB day. */
export const IMAGES_PER_MEMBER = 10;

export type ImageMarks = Pick<Store, "mark" | "addMark">;

/** Allowed and counted, with a way to give it back; or which cap refused it. */
export type ImageTake = { ok: true; giveBack(): void } | { ok: false; cap: "member" | "server" };

export interface ImageCaps {
  /** Counts one image for the member when both caps allow it. */
  take(member: string, at: number): ImageTake;
  /** Today's images for the whole server, and the cap, for /status. */
  status(at: number): { made: number; limit: number };
}

export function createImageCaps(marks: ImageMarks, dailyLimit: number, perMember = IMAGES_PER_MEMBER): ImageCaps {
  const serverKey = (day: string) => `images:count:${day}`;
  const memberKey = (member: string, day: string) => `images:${member}:${day}`;

  return {
    take(member, at) {
      const day = quotaDay(at, WIB);
      const mine = memberKey(member, day);
      const all = serverKey(day);
      if ((marks.mark(mine, at) ?? 0) >= perMember) return { ok: false, cap: "member" };
      if ((marks.mark(all, at) ?? 0) >= dailyLimit) return { ok: false, cap: "server" };
      const until = nextQuotaDay(at, WIB);
      marks.addMark(mine, 1, until, at);
      marks.addMark(all, 1, until, at);
      let given = false;
      return {
        ok: true,
        // Back to the day it was taken on, whenever that is.
        giveBack() {
          if (given) return;
          given = true;
          marks.addMark(mine, -1, until, at);
          marks.addMark(all, -1, until, at);
        },
      };
    },

    status(at) {
      return { made: marks.mark(serverKey(quotaDay(at, WIB)), at) ?? 0, limit: dailyLimit };
    },
  };
}
