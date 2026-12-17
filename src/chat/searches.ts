import type { Logger } from "../log.ts";
import { namesIn } from "./facts.ts";
import { SEARCHES_PER_PERSON, SEARCHES_PER_TURN, createDailyCaps, type DailyCaps, type DailyMarks } from "./limits.ts";
import { webResult } from "./prompt.ts";
import type { WebActions, WebOutcome } from "./tools.ts";

/**
 * Web searches Gogo makes through Hermes's `gogo-search` plugin (#269, ADR 0034): the caps, so the
 * Codex seat's limits last, per person and for the whole server, per WIB day, kept in the store's
 * marks so a restart forgets neither; and the chat's side of `web_search` for one turn. A search
 * is counted when it's allowed, before anything goes to OpenAI, and given back only when nothing did.
 */

/** What the model reads back from `web_search` when nothing came back: never Hermes's or OpenAI's words. */
export const SEARCH_TEXT = {
  member: `Tidak dicari: penanya sudah ${SEARCHES_PER_PERSON} kali dicarikan di internet hari ini, batas per orang. Jawab dari pengetahuanmu sendiri, bilang infonya mungkin sudah tidak terbaru, dan bahwa dia bisa minta dicarikan lagi besok.`,
  server: "Tidak dicari: jatah pencarian internet server hari ini sudah habis. Jawab dari pengetahuanmu sendiri dan bilang infonya mungkin sudah tidak terbaru.",
  failed: "Tidak ada hasil: pencarian internet gagal kali ini. Bilang terus terang kamu tidak bisa mencarinya sekarang, dan jangan menjawab seolah-olah sudah mencari.",
  unavailable: "Tidak dicari: pencarian internet sedang tidak tersedia. Bilang terus terang kamu tidak bisa mencarinya sekarang, dan jangan menjawab seolah-olah sudah mencari.",
  perTurn: `Tidak dicari: paling banyak ${SEARCHES_PER_TURN} pencarian internet per pesan. Jawab dari yang sudah kamu temukan.`,
  named: "Tidak dicari: tulis yang dicari tanpa nama orang.",
  notMember:
    "Tidak dicari: mencari di internet khusus anggota GDGoC IPB yang punya role Member, dan penanya belum punya. Jawab dari pengetahuanmu sendiri dan bilang infonya mungkin sudah tidak terbaru; kalau dia anggota, dia bisa menghubungkan Discord-nya di situs lewat /profil. Jangan coba lagi.",
} as const;

/** What the model reads for an outcome without an answer. */
export const SEARCH_OUTCOME_TEXT: Record<Exclude<WebOutcome, "answer">, string> = {
  failed: SEARCH_TEXT.failed,
  signin: SEARCH_TEXT.unavailable,
  not_sent: SEARCH_TEXT.unavailable,
};

/** Whether the outcome's request reached OpenAI: a search that didn't is given back. */
const REACHED_OPENAI: Record<WebOutcome, boolean> = { answer: true, failed: true, signin: false, not_sent: false };

export function createSearchCaps(marks: DailyMarks, dailyLimit: number, perPerson = SEARCHES_PER_PERSON): DailyCaps {
  return createDailyCaps(marks, "searches", dailyLimit, perPerson);
}

export interface SearchActionsOptions {
  caps: DailyCaps;
  /** Who asked: their cap is the one counted. */
  asker: string;
  /** Whether the asker may have a search: everyone, unless `CHAT_SEARCH_MEMBERS_ONLY` and they lack the Member role. */
  allowed: boolean;
  /** Names a query may not hold: everyone the chat sees in the conversation, the asker included. */
  names: readonly string[];
  /** Allows the sources as links for the rest of the turn. */
  cite: (links: readonly string[]) => void;
  log: Logger;
  now?: () => number;
}

/** The chat's side of `web_search` for one turn: who may, the caps, and what the model reads. */
export function createSearchActions({ caps, asker, allowed, names, cite, log, now = Date.now }: SearchActionsOptions): WebActions {
  return {
    reserve({ query }) {
      // Before anything else: nothing is counted or sent for someone the switch leaves out.
      if (!allowed) {
        log.info("chat refused a web search", { cap: "role" });
        return { content: SEARCH_TEXT.notMember, error: true };
      }
      if (namesIn(query, names)) {
        log.info("chat refused a web search", { cap: "name" });
        return { content: SEARCH_TEXT.named, error: true };
      }
      const taken = caps.take(asker, now());
      if (!taken.ok) {
        log.info("chat refused a web search", { cap: taken.cap });
        return { content: SEARCH_TEXT[taken.cap], error: true };
      }
      return {
        query,
        settle(outcome) {
          if (!REACHED_OPENAI[outcome]) taken.giveBack();
          // The outcome only: never the query.
          log.info("chat searched the web", { outcome });
          if (outcome === "signin") log.warn("hermes has no usable codex sign-in for web search");
        },
      };
    },
    found({ answer, sources }) {
      cite(sources);
      log.info("chat got a web search's answer", { sources: sources.length });
      return webResult(answer, sources);
    },
  };
}
