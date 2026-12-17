import type { Logger } from "../log.ts";
import type { Store } from "../store/store.ts";
import { WIB, nextQuotaDay, quotaDay } from "./limits.ts";
import type { ImageActions, ImageOutcome, MadeImage, ToolResult } from "./tools.ts";

/**
 * The caps on images Gogo has made through Hermes's `gogo-image` plugin (#251, ADR 0033), so the
 * Codex seat's limits last: per member and for the whole server, per WIB day, kept in the store's
 * marks so a restart forgets neither. An image is counted when it's allowed, before anything goes
 * to OpenAI, and given back only when nothing did.
 */

/** Images one member may have made per WIB day. */
export const IMAGES_PER_MEMBER = 10;

/** What the model reads back from `generate_image` when no image was posted: never Hermes's or OpenAI's words. */
export const IMAGE_TEXT = {
  member: `Tidak dibuat: penanya sudah membuat ${IMAGES_PER_MEMBER} gambar hari ini, batas per orang. Bilang singkat dia bisa minta lagi besok.`,
  server: "Tidak dibuat: jatah gambar server hari ini sudah habis. Bilang singkat bisa minta lagi besok.",
  noReference: "Tidak dibuat: tidak ada gambar di pesan penanya sendiri untuk diubah. Minta dia melampirkan gambarnya, atau buat gambar baru tanpa use_image.",
  refused: "Tidak dibuat: sistem keamanan OpenAI menolak gambar itu. Bilang singkat kamu tidak bisa membuatnya, dan jangan coba lagi dengan prompt lain.",
  failed: "Tidak dibuat: pembuat gambar gagal kali ini. Bilang singkat gambarnya belum bisa dibuat sekarang.",
  unavailable: "Tidak dibuat: pembuat gambar sedang tidak tersedia. Bilang singkat gambarnya belum bisa dibuat sekarang.",
  oneOnly: "Tidak dibuat: paling banyak satu gambar per pesan.",
  notMember:
    "Tidak dibuat: membuat gambar khusus anggota GDGoC IPB yang punya role Member, dan penanya belum punya. Bilang singkat dan sopan bahwa gambar khusus anggota GDGoC IPB, dan kalau dia anggota, dia bisa menghubungkan Discord-nya di situs lewat /profil. Jangan coba lagi.",
} as const;

/** What the model reads for an outcome without an image. */
export const OUTCOME_TEXT: Record<Exclude<ImageOutcome, "image">, string> = {
  refused: IMAGE_TEXT.refused,
  failed: IMAGE_TEXT.failed,
  signin: IMAGE_TEXT.unavailable,
  not_sent: IMAGE_TEXT.unavailable,
};

/** Whether the outcome's request reached OpenAI: an image that didn't is given back. */
const REACHED_OPENAI: Record<ImageOutcome, boolean> = { image: true, refused: true, failed: true, signin: false, not_sent: false };

export interface ImageActionsOptions {
  caps: ImageCaps;
  /** Who asked: their cap is the one counted. */
  asker: string;
  /**
   * Whether the asker has the Member role, which the site gives GDGoC IPB's university students:
   * nobody else gets an image (#247), and nobody does while `MEMBER_ROLE_ID` is unset.
   */
  member: boolean;
  /** The asker's own image in the message being answered, as a `data:` URL; undefined when there's none. */
  reference: () => Promise<string | undefined>;
  post: (image: MadeImage, signal: AbortSignal) => Promise<ToolResult>;
  log: Logger;
  now?: () => number;
}

/** The chat's side of `generate_image` for one turn: the caps, the reference and the posting. */
export function createImageActions({ caps, asker, member, reference, post, log, now = Date.now }: ImageActionsOptions): ImageActions {
  return {
    async reserve(input) {
      // Before anything else: nothing is counted, fetched or sent for someone without the role.
      if (!member) {
        log.info("chat refused an image", { cap: "role" });
        return { content: IMAGE_TEXT.notMember, error: true };
      }
      const source = input.useImage ? await reference() : undefined;
      if (input.useImage && !source) return { content: IMAGE_TEXT.noReference, error: true };
      const taken = caps.take(asker, now());
      if (!taken.ok) {
        log.info("chat refused an image", { cap: taken.cap });
        return { content: IMAGE_TEXT[taken.cap], error: true };
      }
      return {
        prompt: input.prompt,
        aspect: input.aspect,
        reference: source,
        settle(outcome) {
          if (!REACHED_OPENAI[outcome]) taken.giveBack();
          // The outcome only: never the prompt.
          log.info("chat made an image", { outcome, edit: source !== undefined || undefined });
          if (outcome === "signin") log.warn("hermes has no usable codex sign-in for images");
        },
      };
    },
    post,
  };
}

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
