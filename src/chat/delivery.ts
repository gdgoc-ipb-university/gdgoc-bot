import { ANSWER_LIMIT, INCOMPLETE_CODE, WITHHELD, cleanAnswer, droppedLinks, type AllowedLinks } from "./reply.ts";
import { SLOTS, TAGS_PER_TURN, type Roster } from "./tags.ts";
import { MESSAGE_LIMIT, type MadeImage, type ReactInput, type SendInput, type ToolResult, type TurnActions } from "./tools.ts";

/**
 * What code keeps when the model sends its own messages (#155): one delivery per turn, which
 * posts only where the turn is, targets only messages from its context, tags only whom it may, caps and
 * receipts every action, re-checks before each one that the turn still stands, and paces the
 * messages like someone typing them. It knows nothing of discord.js: the chat gives it an outlet.
 */

/** Messages and reactions one turn may make; a call past them is refused. */
export const SENDS_PER_TURN = 4;
export const REACTIONS_PER_TURN = 4;
/** The first message goes out no sooner than this after the bot heard the one it answers, plus its typing time. */
export const READING_MS = 1_500;
/** How fast a message is typed, in characters a second, a little different each time. */
export const TYPING_RATE = { min: 30, max: 55 };
/** And how long typing one takes, whatever its length. */
export const TYPING_MS = { min: 600, max: 4_500 };

/** What the model reads back. `turn_superseded` is the one the loop and the eval look for. */
export const DELIVERY_TEXT = {
  sent: "Terkirim.",
  reacted: "Reaksi terpasang.",
  finished: "Giliran selesai.",
  superseded: "turn_superseded: pesan yang kamu tanggapi sudah digantikan pesan berikutnya, diubah, atau dihapus. Jangan kirim apa-apa lagi.",
  timedOut: "Tidak terkirim: waktu giliran ini habis.",
  tooLong: `Tidak terkirim: lebih dari 2.000 karakter. Pecah jadi beberapa pesan yang lebih pendek.`,
  incompleteCode: "Tidak terkirim: kode terlalu panjang atau blok belum ditutup. Kirim ulang satu program utuh yang lebih ringkas dalam satu blok tertutup, maksimal 1200 karakter termasuk penjelasan.",
  codeSent: "Tidak terkirim: kode sudah terkirim dan tambahan ini melebihi batas jawaban. Panggil finish_turn saja.",
  empty: "Tidak terkirim: tidak ada yang tersisa setelah mention, @everyone, @here, dan tautan yang tidak diberikan kepadamu dibuang. Tulis ulang tanpa itu.",
  withheld: "Tidak terkirim: pesan itu tampak memuat flag, kode tim, atau kode undangan, yang tidak boleh kamu bagikan. Tulis ulang tanpa itu.",
  /** Only Anthropic's model can open a page with web_fetch (#157); ChatGPT's and Hermes's search (#269) can't. */
  uncited: (links: readonly string[], fetches: boolean) =>
    fetches
      ? `Tidak terkirim: ${links.join(", ")} bukan alamat hasil web_search atau halaman yang kamu buka dengan web_fetch di pesan ini, jadi tidak boleh ditulis. Tulis ulang tanpa tautan itu, atau buka dulu halamannya dengan web_fetch.`
      : `Tidak terkirim: ${links.join(", ")} bukan alamat sumber dari hasil web_search di pesan ini, jadi tidak boleh ditulis. Tulis ulang tanpa tautan itu.`,
  unknown: (ref: string) => `Tidak ada pesan dengan id ${ref} di percakapan ini. Panggil lagi dengan id dari id="…" sebuah pesan, atau tanpa id.`,
  sendCap: `Tidak terkirim: paling banyak ${SENDS_PER_TURN} pesan per giliran. Akhiri dengan finish_turn.`,
  reactCap: `Tidak dipasang: paling banyak ${REACTIONS_PER_TURN} reaksi per giliran.`,
  sendFailed: "Tidak terkirim: Discord menolak pesan itu.",
  untagged: (name: string) => `Terkirim, dengan nama ${name} tanpa menandainya: paling banyak ${TAGS_PER_TURN} orang per giliran, masing-masing sekali dan tidak lagi dalam 10 menit di sini, dan tidak saat kamu ikut nimbrung tanpa dipanggil. Jangan kirim ulang untuk menandainya.`,
  reactFailed: "Tidak dipasang: Discord menolak reaksi itu.",
  imagePosted: "Gambar terkirim sebagai balasan pesannya. Kalau perlu, tambahkan satu pesan singkat lewat send_message tanpa mengulang prompt, lalu panggil finish_turn.",
  imageFailed: "Gambar tidak terkirim: Discord menolaknya. Bilang singkat gambarnya gagal dikirim.",
};

/** What stands for an image the turn posted (#251), in the exchange the next question sees: the prompt's own mark for an image. */
export const IMAGE_MARK = "[gambar]";

/** Where a turn posts: its channel, thread or DM, and nowhere else. */
export interface Outlet {
  /** Posts one message, quote-replying `replyTo` when given, pinging nobody but `pings`; the id Discord gave it. `plain` has names for its mentions. */
  send(content: string, replyTo: string | undefined, pings?: readonly string[], plain?: string): Promise<string | undefined>;
  /** Posts one image as a file, quote-replying `replyTo`, pinging nobody; the id Discord gave it. */
  attach(file: { data: Buffer; name: string }, replyTo: string | undefined): Promise<string | undefined>;
  react(messageId: string, emoji: string): Promise<void>;
}

/** The bot's typing indicator. */
export interface Typing {
  start(): void;
  stop(): void;
}

export interface DeliveryOptions {
  outlet: Outlet;
  /** The messages the model may target, by the short id the prompt shows: their Discord ids. */
  targets: ReadonlyMap<string, string>;
  /** The Discord id of the message being answered, which a reaction goes to by default. */
  answering: string;
  /** When the bot heard it, for the reading pause. */
  heardAt: number;
  /** Whether the turn still stands: no newer message took over, and none of its messages was edited or deleted. */
  current: () => boolean;
  links: AllowedLinks;
  /** Keep a code answer within the plain-answer budget, even when sent by tool. */
  compactCode?: boolean;
  /** The model can open a page with web_fetch, so a refused link may be opened first (#157). */
  fetches?: boolean;
  /** Takes the channel, so one turn posts there at a time; resolves to its release. */
  lock: (signal: AbortSignal) => Promise<() => void>;
  /** Waits, before the first message, until the writer has finished typing; false when the turn was superseded meanwhile. */
  ready?: (signal: AbortSignal) => Promise<boolean>;
  /** Before the first message or reaction: false when the turn may not act after all, as a chime-in whose slot was taken. */
  claim?: () => boolean;
  /** Set when this turn may not react: what the model reads instead. */
  noReactions?: string;
  /**
   * Who made Gogo (#155): the one person the model may tag by id, in a message of its own.
   * Anywhere else their mention becomes their name.
   */
  creator?: { id: string; name: string };
  /** The people the model may tag by the name it sees (#298); unset, `@Name` stays as written. */
  roster?: Roster;
  /** Whether this person may be tagged now, asked as the message goes out; `tagged` is told when one was. */
  mayTag?: (id: string) => boolean;
  tagged?: (id: string) => void;
  typing?: Typing;
  now?: () => number;
  /** Resolves true after `ms`, or false as soon as `signal` aborts. */
  wait?: (ms: number, signal: AbortSignal) => Promise<boolean>;
  random?: () => number;
}

/** A message the turn delivered, as posted. */
export interface Delivered {
  /** With names for its mentions: the next question shows it to the model, which sees no ids (#298). */
  text: string;
  /** The id Discord gave it, when it said. */
  id: string | undefined;
  /** The Discord id of the message it quote-replies. */
  replyTo: string | undefined;
  /** Whom it tagged. */
  pinged?: readonly string[];
}

export type Delivery = ReturnType<typeof createDelivery>;

export function createDelivery(options: DeliveryOptions) {
  const { outlet, targets, answering, heardAt, current, links, typing, now = Date.now, wait = sleep, random = Math.random } = options;
  const receipts = new Map<string, Promise<ToolResult>>();
  const messages: Delivered[] = [];
  const reactions: { messageId: string; emoji: string }[] = [];
  let sends = 0;
  let reacts = 0;
  let claimed = false;
  let readied = false;
  let release: (() => void) | undefined;
  let lastAt: number | undefined;
  /** Whom this turn tagged (#155, #298). */
  const tagged = new Set<string>();
  const { creator, roster } = options;
  /** The creator's mention, or a stand-in for `@Name`. */
  const mentions = new RegExp(`${creator ? `<@!?${creator.id}>|` : ""}[${SLOTS}]`, "g");
  /**
   * The text with a mention for each person this turn may still tag, and their name in place of
   * any other; whom it tags, and whom it only names.
   */
  const tag = (text: string, may: boolean): { text: string; pings: string[]; named: string[] } => {
    const pings: string[] = [];
    const named = new Set<string>();
    const out = text.replace(mentions, (match) => {
      const person = match.length > 1 ? creator : roster?.at(match);
      if (!person) return "";
      const { id } = person;
      if (may && !tagged.has(id) && !pings.includes(id) && tagged.size + pings.length < TAGS_PER_TURN && options.mayTag?.(id) === true) {
        pings.push(id);
        return `<@${id}>`;
      }
      const name = match.length > 1 ? person.name : `@${person.name}`;
      named.add(name);
      return name;
    });
    // A mention can be longer than the name it replaces: a message that no longer fits goes out with names.
    return out.length > MESSAGE_LIMIT && pings.length > 0 ? tag(text, false) : { text: out, pings, named: [...named] };
  };

  const failed = (content: string, end = false): ToolResult => ({ content, error: true, ...(end ? { end } : {}) });
  const superseded = () => failed(DELIVERY_TEXT.superseded, true);
  /** A wait that ended early: the turn was superseded, or its time ran out. Nothing was sent either way. */
  const stopped = () => (current() ? failed(DELIVERY_TEXT.timedOut, true) : superseded());
  const resolve = (ref: string | undefined): string | undefined => (ref === undefined ? undefined : targets.get(ref));
  const claim = () => {
    if (claimed) return true;
    claimed = options.claim?.() ?? true;
    return claimed;
  };
  /** The same action again gets its first result: a retry never posts twice. */
  const once = (key: string, act: () => Promise<ToolResult>): Promise<ToolResult> => {
    const known = receipts.get(key);
    if (known) return known;
    const result = act();
    receipts.set(key, result);
    return result;
  };

  /** How long typing `text` takes, at a rate a little different each time. */
  function typingMs(text: string): number {
    const rate = TYPING_RATE.min + random() * (TYPING_RATE.max - TYPING_RATE.min);
    return Math.min(TYPING_MS.max, Math.max(TYPING_MS.min, (text.length / rate) * 1000));
  }

  /** Waits, once a turn, until the writer has finished and the channel is free; false when a wait ended early. */
  async function hold(signal: AbortSignal): Promise<boolean> {
    if (!readied) {
      if (options.ready && !(await options.ready(signal))) return false;
      readied = true;
    }
    if (!release) {
      try {
        release = await options.lock(signal);
      } catch {
        return false;
      }
    }
    return true;
  }

  /**
   * Posts `text` once the writer has finished, the channel is free and it has been typed: the
   * first after the reading pause, each next one after the last. Waits end on `signal`; the post
   * itself is never cut short, so what was sent is reported as sent.
   */
  async function post(text: string, replyTo: string | undefined, signal: AbortSignal, own = false): Promise<ToolResult> {
    // Words are certain now: the bot shows itself typing while it waits for the writer and the channel too.
    typing?.start();
    if (!(await hold(signal))) return stopped();
    const until = (lastAt ?? heardAt + READING_MS) + typingMs(text);
    if (!(await wait(Math.max(0, until - now()), signal))) return stopped();
    if (!current()) return superseded();
    // Whom it may tag is decided now, holding the channel, so two turns can't both.
    const { text: out, pings, named } = tag(text, own);
    const plain = pings.length > 0 ? tag(text, false).text : out;
    let id: string | undefined;
    try {
      id = await outlet.send(out, replyTo, pings, plain);
    } catch {
      return failed(DELIVERY_TEXT.sendFailed);
    } finally {
      typing?.stop();
    }
    lastAt = now();
    for (const each of pings) {
      tagged.add(each);
      options.tagged?.(each);
    }
    messages.push({ text: plain, id, replyTo, ...(pings.length > 0 ? { pinged: pings } : {}) });
    return { content: own && named.length > 0 ? DELIVERY_TEXT.untagged(named.join(", ")) : DELIVERY_TEXT.sent };
  }

  const actions: TurnActions = {
    async send({ content, replyTo: ref }: SendInput, signal: AbortSignal): Promise<ToolResult> {
      if (!current()) return superseded();
      if (content.length > MESSAGE_LIMIT) return failed(options.compactCode && content.includes("```") ? DELIVERY_TEXT.incompleteCode : DELIVERY_TEXT.tooLong);
      // After a search or a read, a link it may not give is refused rather than cut from the middle of a sentence (#157).
      const uncited = (links.cited?.size ?? 0) > 0 ? droppedLinks(stripMarkers(content), links) : [];
      if (uncited.length > 0) return failed(DELIVERY_TEXT.uncited(uncited, options.fetches === true));
      // Stand-ins go in before cleaning, which would change some names, and which strips every mention the model wrote itself.
      const cleaned = cleanAnswer(stripMarkers(roster?.mark(content) ?? content), creator ? { ...links, users: new Set([creator.id]) } : links, MESSAGE_LIMIT);
      if (cleaned === WITHHELD) return failed(DELIVERY_TEXT.withheld);
      if (cleaned === INCOMPLETE_CODE) return failed(DELIVERY_TEXT.incompleteCode);
      if (!cleaned) return failed(DELIVERY_TEXT.empty);
      const replyTo = resolve(ref);
      if (ref !== undefined && replyTo === undefined) return failed(DELIVERY_TEXT.unknown(ref));
      // Keyed by what the model asked to send, so a repeat is the same action whether or not the first tagged.
      const asked = tag(cleaned, false).text;
      return once(`send:${replyTo ?? ""}:${asked}`, async () => {
        if (sends >= SENDS_PER_TURN) return failed(DELIVERY_TEXT.sendCap);
        // Check after deduplication: a repeated call doesn't add another message or separator.
        if (options.compactCode) {
          const codeSent = messages.some((m) => m.text.includes("```"));
          if ((codeSent || cleaned.includes("```")) && messages.reduce((n, m) => n + m.text.length + 2, asked.length) > ANSWER_LIMIT) {
            return failed(codeSent ? DELIVERY_TEXT.codeSent : DELIVERY_TEXT.incompleteCode);
          }
        }
        sends++;
        if (!claim()) return superseded();
        return post(cleaned, replyTo, signal, true);
      });
    },

    async react({ emoji, messageId: ref }: ReactInput): Promise<ToolResult> {
      if (!current()) return superseded();
      if (options.noReactions) return failed(options.noReactions);
      const messageId = ref === undefined ? answering : resolve(ref);
      if (messageId === undefined) return failed(DELIVERY_TEXT.unknown(ref ?? ""));
      return once(`react:${messageId}:${emoji}`, async () => {
        if (reacts >= REACTIONS_PER_TURN) return failed(DELIVERY_TEXT.reactCap);
        reacts++;
        if (!claim() || !current()) return superseded();
        try {
          await outlet.react(messageId, emoji);
        } catch {
          return failed(DELIVERY_TEXT.reactFailed);
        }
        reactions.push({ messageId, emoji });
        return { content: DELIVERY_TEXT.reacted };
      });
    },

    finish: () => ({ content: DELIVERY_TEXT.finished, end: true }),
  };

  return {
    actions,
    /** Posts a line of code's own, such as the model's plain text when it sent nothing, paced and checked like a message. */
    async say(text: string, replyTo: string | undefined, signal: AbortSignal): Promise<boolean> {
      if (!current() || !claim()) return false;
      // Code's own line, the model's plain text among them, never tags anyone (#155).
      return !(await post(text, replyTo, signal)).error;
    },
    /**
     * Posts an image the turn had made (#251) as a reply to the message being answered, checked
     * like a message but without typing: making it took long enough. Never cut short once posting.
     */
    async image({ data, mediaType }: MadeImage, signal: AbortSignal): Promise<ToolResult> {
      if (!current() || !claim()) return superseded();
      if (!(await hold(signal))) return stopped();
      if (!current()) return superseded();
      let id: string | undefined;
      try {
        id = await outlet.attach({ data, name: `gogo.${mediaType.slice("image/".length)}` }, answering);
      } catch {
        return failed(DELIVERY_TEXT.imageFailed);
      }
      lastAt = now();
      messages.push({ text: IMAGE_MARK, id, replyTo: answering });
      return { content: DELIVERY_TEXT.imagePosted };
    },
    /** What the turn delivered, in order. */
    delivered: () => ({ messages: [...messages], reactions: [...reactions] }),
    /** Whether the turn showed anything: a message or a reaction. */
    acted: () => messages.length > 0 || reactions.length > 0,
    /** Lets go of the channel; called once the turn is over, whatever happened. */
    close(): void {
      typing?.stop();
      release?.();
      release = undefined;
    },
  };
}

/** The decision tags and the prompt's own tags, which never belong in a message (#92, #155). */
const MARKERS = /\[(?:balas|reaksi|diam|ikut)\]|<\/?(?:pesan|pesanmu|dibalas|dibaca|catatan|ingatan|pengetahuan|channel|data_situs|aturan)\b[^<>\n]*>/gi;

export function stripMarkers(text: string): string {
  return text.replace(MARKERS, "").trim();
}

/** Resolves true after `ms`, or false as soon as `signal` aborts. */
export function sleep(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (elapsed: boolean) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      resolve(elapsed);
    };
    const abort = () => done(false);
    const timer = setTimeout(() => done(true), ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}
