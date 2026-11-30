import { WITHHELD, cleanAnswer, type AllowedLinks } from "./reply.ts";
import { MESSAGE_LIMIT, type ReactInput, type SendInput, type ToolResult, type TurnActions } from "./tools.ts";

/**
 * What code keeps when the model sends its own messages (#155): one delivery per turn, which
 * posts only where the turn is, targets only messages from its context, never pings, caps and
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
  empty: "Tidak terkirim: tidak ada yang tersisa setelah mention, @everyone, @here, dan tautan yang tidak diberikan kepadamu dibuang. Tulis ulang tanpa itu.",
  withheld: "Tidak terkirim: pesan itu tampak memuat flag, kode tim, atau kode undangan, yang tidak boleh kamu bagikan. Tulis ulang tanpa itu.",
  unknown: (ref: string) => `Tidak ada pesan dengan id ${ref} di percakapan ini. Panggil lagi dengan id dari id="…" sebuah pesan, atau tanpa id.`,
  sendCap: `Tidak terkirim: paling banyak ${SENDS_PER_TURN} pesan per giliran. Akhiri dengan finish_turn.`,
  reactCap: `Tidak dipasang: paling banyak ${REACTIONS_PER_TURN} reaksi per giliran.`,
  sendFailed: "Tidak terkirim: Discord menolak pesan itu.",
  reactFailed: "Tidak dipasang: Discord menolak reaksi itu.",
};

/** Where a turn posts: its channel, thread or DM, and nowhere else. */
export interface Outlet {
  /** Posts one message, quote-replying `replyTo` when given, pinging nobody; the id Discord gave it. */
  send(content: string, replyTo: string | undefined): Promise<string | undefined>;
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
  /** Takes the channel, so one turn posts there at a time; resolves to its release. */
  lock: (signal: AbortSignal) => Promise<() => void>;
  /** Waits, before the first message, until the writer has finished typing; false when the turn was superseded meanwhile. */
  ready?: (signal: AbortSignal) => Promise<boolean>;
  /** Before the first message or reaction: false when the turn may not act after all, as a chime-in whose slot was taken. */
  claim?: () => boolean;
  /** Set when this turn may not react: what the model reads instead. */
  noReactions?: string;
  typing?: Typing;
  now?: () => number;
  /** Resolves true after `ms`, or false as soon as `signal` aborts. */
  wait?: (ms: number, signal: AbortSignal) => Promise<boolean>;
  random?: () => number;
}

/** A message the turn delivered, as posted. */
export interface Delivered {
  text: string;
  /** The id Discord gave it, when it said. */
  id: string | undefined;
  /** The Discord id of the message it quote-replies. */
  replyTo: string | undefined;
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

  /**
   * Posts `text` once the writer has finished, the channel is free and it has been typed: the
   * first after the reading pause, each next one after the last. Waits end on `signal`; the post
   * itself is never cut short, so what was sent is reported as sent.
   */
  async function post(text: string, replyTo: string | undefined, signal: AbortSignal): Promise<ToolResult> {
    // Words are certain now: the bot shows itself typing while it waits for the writer and the channel too.
    typing?.start();
    if (!readied) {
      if (options.ready && !(await options.ready(signal))) return stopped();
      readied = true;
    }
    if (!release) {
      try {
        release = await options.lock(signal);
      } catch {
        return stopped();
      }
    }
    const until = (lastAt ?? heardAt + READING_MS) + typingMs(text);
    if (!(await wait(Math.max(0, until - now()), signal))) return stopped();
    if (!current()) return superseded();
    let id: string | undefined;
    try {
      id = await outlet.send(text, replyTo);
    } catch {
      return failed(DELIVERY_TEXT.sendFailed);
    } finally {
      typing?.stop();
    }
    lastAt = now();
    messages.push({ text, id, replyTo });
    return { content: DELIVERY_TEXT.sent };
  }

  const actions: TurnActions = {
    async send({ content, replyTo: ref }: SendInput, signal: AbortSignal): Promise<ToolResult> {
      if (!current()) return superseded();
      if (content.length > MESSAGE_LIMIT) return failed(DELIVERY_TEXT.tooLong);
      const text = cleanAnswer(stripMarkers(content), links, MESSAGE_LIMIT);
      if (text === WITHHELD) return failed(DELIVERY_TEXT.withheld);
      if (!text) return failed(DELIVERY_TEXT.empty);
      const replyTo = resolve(ref);
      if (ref !== undefined && replyTo === undefined) return failed(DELIVERY_TEXT.unknown(ref));
      return once(`send:${replyTo ?? ""}:${text}`, async () => {
        if (sends >= SENDS_PER_TURN) return failed(DELIVERY_TEXT.sendCap);
        sends++;
        if (!claim()) return superseded();
        return post(text, replyTo, signal);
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
      return !(await post(text, replyTo, signal)).error;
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
const MARKERS = /\[(?:balas|reaksi|diam|ikut)\]|<\/?(?:pesan|pesanmu|dibalas|catatan|ingatan|pengetahuan|channel|data_situs|aturan)\b[^<>\n]*>/gi;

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
