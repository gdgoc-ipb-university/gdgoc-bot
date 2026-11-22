import { ChannelType, MessageFlags, type Message } from "discord.js";
import type { ChatConfig } from "../config.ts";
import type { Logger } from "../log.ts";
import { SiteApiError, type SiteApi } from "../site/api.ts";
import type { Store } from "../store/store.ts";
import { FOLLOW_WINDOW_MS, GREETING_WAIT_MS, WAVE_GAP_MS, callsBy, createFollowBudget, decide, greetsOnly, weigh } from "./attention.ts";
import { createBuffer, type Seen } from "./buffer.ts";
import { ModelError, type ChatModel, type ModelAnswer } from "./gemini.ts";
import type { Knowledge } from "./knowledge.ts";
import { PACIFIC, WIB, createBudget, createLimits, createPersonDaily, type ChatStatus, type QuotaZone } from "./limits.ts";
import { displayName, nameSpeakers } from "./names.ts";
import { buildRequest, cleanQuestion, type Following, type Said, type SiteData } from "./prompt.ts";
import { allowedLinks, cleanAnswer } from "./reply.ts";

/** How long, and how many exchanges, the chat remembers of a channel, thread or DM, from everyone in it. */
export const MEMORY_MS = 24 * 60 * 60_000;
export const HISTORY_TURNS = 12;

/** What /status shows of the chat: the day's use, and the model that last answered since the start. */
export interface ChatReport extends ChatStatus {
  lastModel: string | undefined;
}

/**
 * What the bot says without asking the model, never plugging a program or a page nobody asked
 * about. `name` is the bot's name as Discord shows it. A bare greeting gets a 👋, not words.
 */
export const CHAT_TEXT = {
  slowDown: "Pelan-pelan ya, aku cuma bisa jawab beberapa pesan per menit. Coba lagi sebentar lagi.",
  busy: "Lagi rame nih, aku jawab yang lain dulu. Coba lagi sebentar lagi ya.",
  resting: (name: string) => `${name} lagi istirahat dulu, coba tanya lagi nanti ya.`,
  restingToday: (name: string) => `${name} udah banyak ngobrol hari ini dan lagi istirahat dulu. Coba lagi besok ya!`,
  enoughToday: (name: string) => `Kamu udah banyak ngobrol sama ${name} hari ini, lanjut besok ya!`,
  overloaded: "Maaf, aku lagi kewalahan nih. Coba tanya lagi sebentar lagi ya.",
  blocked: "Maaf, yang itu aku nggak bisa bantu.",
  failed: "Maaf, aku lagi error. Coba lagi sebentar lagi, atau tanya pengurus lewat Instagram @gdgoc.ipb.",
};

export interface ChatOptions {
  config: ChatConfig;
  guildId: string;
  siteUrl: string;
  /** Unset, the chat answers from its knowledge alone. */
  siteApi: SiteApi | undefined;
  store: Store;
  model: ChatModel;
  knowledge: Knowledge;
  /** Reads every message in its channels, the Message Content intent being on (ADR 0007). */
  reads?: boolean;
  log: Logger;
  now?: () => number;
  /** How long a bare greeting waits for its writer's next message; replaced in tests. */
  greetingMs?: number;
}

type Where = "channel" | "thread" | "dm";
/** Why the chat answers a message without a mention: it spoke there lately, or it's named. */
type Followed = "window" | "name";

/**
 * Answers a message that mentions the bot or replies to it in an allowed channel, or a DM
 * when DMs are allowed. Never anything else: the bot doesn't join conversations. The model
 * sees the message's text and the conversation's last exchanges, each with the display name of
 * who asked it, never their username or id.
 */
export function createChat(options: ChatOptions) {
  const { config, guildId, siteUrl, siteApi, store, model, knowledge, reads = false, log, now = Date.now, greetingMs = GREETING_WAIT_MS } = options;
  const limits = createLimits();
  // Each provider's free day starts at its own midnight; the cap on Anthropic, at the members'.
  const zone: QuotaZone = config.provider === "openrouter" ? "UTC" : config.provider === "anthropic" ? WIB : PACIFIC;
  const budget = createBudget(store, config.dailyLimit, zone);
  const buffer = createBuffer();
  const follows = createFollowBudget(config.dailyLimit, limits, zone);
  const perPerson = createPersonDaily(config.userDailyLimit, zone);
  /** Bare greetings waiting for their writer's next message, by channel and writer. */
  const greetings = new Map<string, { message: Message; timer: NodeJS.Timeout }>();
  /** When each writer last greeted the bot in a channel, which opens the window for them as an answer would; and when it last waved back. */
  const greeted = new Map<string, number>();
  const waved = new Map<string, number>();
  const running = new Set<Promise<void>>();
  /** For /status: the model that last answered, since the start. */
  let lastModel: string | undefined;
  const keyOf = (message: Message) => `${message.channelId}:${message.author.id}`;

  /** When the bot last spoke to this writer there, or was greeted by them, since `since`. */
  function spokeTo(message: Message, since: number): number | undefined {
    const said = buffer.recent(message.channelId, since).findLast((seen) => seen.self)?.at;
    const greetedAt = greeted.get(keyOf(message));
    const latest = Math.max(said ?? -Infinity, greetedAt !== undefined && greetedAt >= since ? greetedAt : -Infinity);
    return Number.isFinite(latest) ? latest : undefined;
  }

  /**
   * A bare greeting to the bot gets no words and no request (#73). Its writer's next message
   * there within `greetingMs` is answered with it; otherwise the bot waves with a 👋, at most
   * once a minute per writer and channel. Either way it opens the window for them.
   */
  function greet(message: Message, where: Where): void {
    const key = keyOf(message);
    const at = now();
    greeted.set(key, at);
    const timer = setTimeout(() => {
      greetings.delete(key);
      if (at - (waved.get(key) ?? -Infinity) < WAVE_GAP_MS) return;
      waved.set(key, at);
      const run = message
        .react("👋")
        .then(() => log.info("chat waved", { where }))
        .catch((error: unknown) => log.warn("could not react", { where, error }))
        .finally(() => running.delete(run));
      running.add(run);
    }, greetingMs);
    timer.unref();
    greetings.set(key, { message, timer });
  }

  /** Keeps a message from a chat channel or thread, the bot's own included, to follow the conversation. */
  function observe(message: Message, where: Where | undefined): void {
    if (!reads || !where || where === "dm" || message.system || message.webhookId) return;
    const self = message.author.id === message.client.user.id;
    if (message.author.bot && !self) return;
    const text = cleanQuestion(message.content, message.client.user.id);
    if (!text) return;
    buffer.add(message.channelId, {
      id: message.id,
      author: message.author.id,
      self,
      at: message.createdTimestamp,
      replyTo: message.reference?.messageId ?? undefined,
      text,
    });
  }

  /** Where the message is, when the chat may answer it there; undefined otherwise. */
  function placeOf(message: Message): Where | undefined {
    if (!message.inGuild()) return message.channel.type === ChannelType.DM && config.dms ? "dm" : undefined;
    if (message.guildId !== guildId) return undefined;
    if (config.channelIds.includes(message.channelId)) return "channel";
    const { channel } = message;
    return channel.isThread() && channel.parentId && config.channelIds.includes(channel.parentId) ? "thread" : undefined;
  }

  function isForBot(message: Message, where: Where): boolean {
    const botId = message.client.user.id;
    // In a DM every message is for the bot; elsewhere only a mention or a reply to it.
    return where === "dm" || message.mentions.users.has(botId) || message.mentions.repliedUser?.id === botId;
  }

  async function reply(message: Message, content: string): Promise<void> {
    await message.reply({ content, allowedMentions: { parse: [], repliedUser: false }, flags: MessageFlags.SuppressEmbeds, failIfNotExists: false });
  }

  async function readSite(): Promise<SiteData | undefined> {
    if (!siteApi) return undefined;
    try {
      const [programs, events] = await Promise.all([siteApi.programs(), siteApi.events()]);
      return { programs: programs.programs, events: events.events, readAt: now() };
    } catch (error) {
      // The answer goes on without the site's data, and says so.
      log.warn("chat could not read the site", { kind: error instanceof SiteApiError ? error.kind : undefined, error });
      return undefined;
    }
  }

  /**
   * The bot's message they replied to, unless it's already among the exchanges the model
   * sees. Masked like a question: it may be an announcement or a /umumkan post, with
   * mentions and whatever staff wrote.
   */
  async function repliedText(message: Message, answers: readonly string[]): Promise<string | undefined> {
    if (!message.reference?.messageId || message.mentions.repliedUser?.id !== message.client.user.id) return undefined;
    try {
      const text = (await message.fetchReference()).content.trim();
      if (!text || answers.includes(text)) return undefined;
      return cleanQuestion(text, message.client.user.id) || undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * A message in a chat channel that doesn't mention the bot or reply to it, weighed in code
   * first (ADR 0007): why it may be for the bot, or undefined when it's let pass.
   */
  function weighFollow(message: Message, where: Where): Followed | undefined {
    const at = now();
    const botId = message.client.user.id;
    const repliedTo = message.mentions.repliedUser?.id;
    // Who else was in the conversation lately, by the names the server shows, to tell a call to one of them.
    const others = new Set(buffer.recent(message.channelId, at - MEMORY_MS).filter((seen) => !seen.self && seen.author !== message.author.id).map((seen) => seen.author));
    const weighing = weigh({
      text: cleanQuestion(message.content, botId),
      name: message.client.user.displayName.split(/\s+/)[0] ?? "",
      botSpokeAt: spokeTo(message, at - FOLLOW_WINDOW_MS),
      now: at,
      forOthers: [...message.mentions.users.keys()].some((id) => id !== botId) || (repliedTo !== undefined && repliedTo !== botId) || message.mentions.everyone || message.mentions.roles.size > 0,
      others: [...others].flatMap((id) => {
        const member = message.guild?.members.cache.get(id);
        return (member && displayName(member, member.user)) ?? [];
      }),
    });
    if (!weighing.ok) {
      log.debug("chat let a message pass", { where, why: weighing.why });
      return undefined;
    }
    return weighing.why;
  }

  /** Answers a message, or weighs one without a mention; `greeting` is the bare greeting it follows. */
  async function answer(message: Message, where: Where, followed?: Followed, greeting?: Message): Promise<void> {
    const startedAt = now();
    const name = message.client.user.displayName;
    const asked = cleanQuestion(message.content, message.client.user.id);
    const question = greeting ? [cleanQuestion(greeting.content, message.client.user.id), asked].filter(Boolean).join("\n") : asked;

    if (followed) {
      // Quietly: nobody asked, so nobody is told to slow down or that the bot rests.
      const requests = budget.status(startedAt).requests;
      // Talking on with the bot, rather than joining in: the bot's last answer there was theirs.
      // A greeting counts as talking with the bot, as its last answer to them would.
      const justGreeted = (greeted.get(keyOf(message)) ?? -Infinity) >= startedAt - FOLLOW_WINDOW_MS;
      const answeredLast = justGreeted || store.chatTurns(message.channelId, startedAt - FOLLOW_WINDOW_MS, 1)[0]?.speaker === message.author.id;
      const spokeAt = spokeTo(message, startedAt - FOLLOW_WINDOW_MS);
      if (!perPerson.allows(message.author.id, startedAt)) {
        log.info("chat let a message pass", { where, why: "person" });
        return;
      }
      if (!question || !follows.take(message.author.id, message.channelId, startedAt, requests, answeredLast)) {
        log.info("chat let a message pass", { where, why: "budget" });
        return;
      }
      const spend = budget.spend(startedAt);
      if (!spend.ok) {
        log.info("chat let a message pass", { where, why: spend.reason });
        return;
      }
      perPerson.count(message.author.id, startedAt);
      return ask(message, where, startedAt, question, { why: followed, answeredLast, spokeAt, greeted: justGreeted });
    }

    const allowance = limits.take(message.author.id, message.channelId, startedAt);
    if (!allowance.ok) {
      log.info("chat limited", { where, scope: allowance.scope, notified: allowance.notify });
      if (allowance.notify) await reply(message, allowance.scope === "person" ? CHAT_TEXT.slowDown : CHAT_TEXT.busy);
      return;
    }
    // A bare greeting never gets here; nothing to ask is nothing to answer.
    if (!question) return;
    if (!perPerson.allows(message.author.id, startedAt)) {
      const notify = perPerson.tell(message.author.id, startedAt);
      log.info("chat limited", { where, scope: "day", notified: notify });
      if (notify) await reply(message, CHAT_TEXT.enoughToday(name));
      return;
    }
    const spend = budget.spend(startedAt);
    if (!spend.ok) {
      log.info("chat resting", { where, reason: spend.reason, until: new Date(spend.until).toISOString() });
      await reply(message, spend.reason === "daily" ? CHAT_TEXT.restingToday(name) : CHAT_TEXT.resting(name));
      return;
    }

    perPerson.count(message.author.id, startedAt);
    if ("sendTyping" in message.channel) await message.channel.sendTyping().catch(() => undefined);
    return ask(message, where, startedAt, question, undefined, greeting);
  }

  async function ask(message: Message, where: Where, startedAt: number, question: string, following?: Following, greeting?: Message): Promise<void> {
    const followed = following?.why;
    const name = message.client.user.displayName;
    const conversation = message.channelId;
    // What the channel said lately, when the bot reads it; the stored exchanges from before that.
    const seen = buffer.recent(conversation, startedAt - MEMORY_MS).filter((other) => other.id !== message.id && other.id !== greeting?.id);
    const turns = store.chatTurns(conversation, startedAt - MEMORY_MS, HISTORY_TURNS).filter((turn) => turn.askedAt < (seen[0]?.at ?? Infinity));
    const said = [...turns.map((turn) => turn.answer), ...seen.filter((other) => other.self).map((other) => other.text)];
    const [site, repliedTo, named] = await Promise.all([
      readSite(),
      repliedText(message, said),
      nameSpeakers(message, [...turns.map((turn) => turn.speaker), ...seen.filter((other) => !other.self).map((other) => other.author)]),
    ]);
    const history = turns.map((turn) => ({ speaker: named(turn.speaker), question: turn.question, answer: turn.answer }));
    const context = seen.map((other) => sayIt(other, seen, named));
    const request = buildRequest({
      name,
      siteUrl,
      knowledge,
      site,
      now: startedAt,
      history,
      context,
      reads,
      provider: config.provider,
      follow: following,
      asker: named(message.author.id),
      question,
      repliedTo,
    });

    let result: ModelAnswer;
    try {
      result = await model.answer(request);
      lastModel = result.model ?? config.models[0];
    } catch (error) {
      if (!(error instanceof ModelError)) throw error;
      log.warn("the model did not answer", { where, followed, kind: error.kind, status: error.status, error });
      if (error.kind === "quota") {
        const until = budget.rest(error, now());
        log.warn("chat resting after a quota error", { until: new Date(until).toISOString(), daily: error.daily });
        if (!followed) await reply(message, error.daily ? CHAT_TEXT.restingToday(name) : CHAT_TEXT.resting(name));
      } else if (!followed) {
        // Overload and slowness pass in a minute or two; say so rather than that something broke.
        const text = error.kind === "blocked" ? CHAT_TEXT.blocked : error.kind === "unavailable" || error.kind === "timeout" ? CHAT_TEXT.overloaded : CHAT_TEXT.failed;
        await reply(message, text);
      }
      return;
    }
    // Nobody asked, so the model decided first: a reply, an emoji, or silence, which is never posted.
    const usage = { model: result.model, ms: now() - startedAt, promptTokens: result.promptTokens, thoughtTokens: result.thoughtTokens };
    const decision = following ? decide(result.text, following.why) : { kind: "reply" as const, text: result.text };
    if (decision.kind === "silent") {
      log.info("chat stayed silent", { where, followed, why: decision.why, ...usage });
      return;
    }
    if (decision.kind === "react") {
      await message.react(decision.emoji).catch((error: unknown) => log.warn("could not react", { where, error }));
      log.info("chat reacted", { where, followed, emoji: decision.emoji, ...usage });
      return;
    }

    // An answer cut by the token limit says so, rather than stop mid-sentence without a sign.
    const raw = result.finishReason === "MAX_TOKENS" ? `${decision.text}…` : decision.text;
    const cleaned = cleanAnswer(raw, allowedLinks(siteUrl, knowledge, site));
    if (!cleaned && following) {
      log.info("chat stayed silent", { where, followed, why: "empty", ...usage });
      return;
    }
    const text = cleaned ?? CHAT_TEXT.blocked;
    await reply(message, text);
    try {
      store.addChatTurn({ conversation, speaker: message.author.id, askedAt: startedAt, question, answer: text }, HISTORY_TURNS);
    } catch (error) {
      // Answered all the same; the next question just won't see this one.
      log.error("could not keep the chat's exchange", { error });
    }
    log.info("chat answered", {
      where,
      followed,
      channelId: where === "dm" ? undefined : message.channelId,
      ms: now() - startedAt,
      finishReason: result.finishReason,
      promptTokens: result.promptTokens,
      answerTokens: result.answerTokens,
      model: result.model,
      thoughtTokens: result.thoughtTokens,
      changed: text !== decision.text,
      untagged: "untagged" in decision ? decision.untagged : undefined,
    });
  }

  return {
    async handle(message: Message): Promise<void> {
      const where = placeOf(message);
      observe(message, where);
      if (message.author.bot || message.system || message.webhookId) return;
      // Without the message content intent, a message that isn't for the bot arrives without text.
      if (!where || !message.content) return;
      const name = message.client.user.displayName.split(/\s+/)[0] ?? "";
      const text = cleanQuestion(message.content, message.client.user.id);
      const forBot = isForBot(message, where);
      // A bare greeting to the bot waits for what its writer says next.
      const pending = greetings.get(keyOf(message));
      if (pending) {
        clearTimeout(pending.timer);
        greetings.delete(keyOf(message));
      }
      const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      if ((forBot || callsBy(words, name.toLowerCase())) && greetsOnly(text, name)) {
        greet(message, where);
        return;
      }
      // Right after a greeting, the next message is for the bot, mention or not.
      const followed = forBot || pending ? undefined : reads && where !== "dm" ? weighFollow(message, where) : undefined;
      if (!forBot && !pending && !followed) return;
      try {
        await answer(message, where, followed, pending?.message);
      } catch (error) {
        log.error("chat failed", { where, followed, error });
        // Nobody asked a message without a mention, so nobody hears of its failure.
        if (!followed) await reply(message, CHAT_TEXT.failed).catch(() => undefined);
      }
    },

    /** An edited message in a chat channel, as Discord sends it. */
    edit(message: Message): void {
      if (reads) buffer.edit(message.channelId, message.id, cleanQuestion(message.content, message.client.user.id));
    },

    /** Messages deleted in a channel leave what the chat remembers of it at once. */
    forget(channelId: string, ids: readonly string[]): void {
      buffer.forget(channelId, ids);
    },

    /** Deletes exchanges and messages older than a day, and forgets old rate-limit entries. Never throws: it runs on a timer. */
    purge(): void {
      const at = now();
      limits.sweep(at);
      follows.sweep(at);
      buffer.purge(at - MEMORY_MS);
      try {
        const deleted = store.purgeChatTurns(at - MEMORY_MS);
        if (deleted > 0) log.debug("chat memory purged", { deleted });
      } catch (error) {
        // Tried again on the next tick; meanwhile expired exchanges are still never sent.
        log.error("could not purge the chat's memory", { error });
      }
    },

    status: (): ChatReport => ({ ...budget.status(now()), lastModel }),

    /** Waits for bare greetings to be followed up or waved at; for tests and the eval. */
    async settled(): Promise<void> {
      while (greetings.size > 0 || running.size > 0) {
        await Promise.all(running);
        if (greetings.size > 0) await new Promise((resolve) => setTimeout(resolve, greetingMs + 1));
      }
    },

    /** Drops the greetings still waiting, when the chat stops. */
    stop(): void {
      for (const { timer } of greetings.values()) clearTimeout(timer);
      greetings.clear();
    },
  };
}

export type Chat = ReturnType<typeof createChat>;

/** A seen message as the model may see it: by display name, with the time and whom it answers. */
function sayIt(seen: Seen, all: readonly Seen[], named: (id: string) => string): Said {
  const replied = seen.replyTo === undefined ? undefined : all.find((other) => other.id === seen.replyTo);
  const to = replied && (replied.self ? "kamu" : named(replied.author));
  return { speaker: seen.self ? undefined : named(seen.author), text: seen.text, at: seen.at, replyTo: to };
}
