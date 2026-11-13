import { ChannelType, MessageFlags, type Message } from "discord.js";
import type { ChatConfig } from "../config.ts";
import type { Logger } from "../log.ts";
import { SiteApiError, type SiteApi } from "../site/api.ts";
import type { Store } from "../store/store.ts";
import { ModelError, type ChatModel, type ModelAnswer } from "./gemini.ts";
import type { Knowledge } from "./knowledge.ts";
import { createBudget, createLimits, type ChatStatus } from "./limits.ts";
import { buildRequest, cleanQuestion, type SiteData } from "./prompt.ts";
import { allowedLinks, cleanAnswer } from "./reply.ts";

/** How long, and how many exchanges, the chat remembers of a channel, thread or DM, from everyone in it. */
export const MEMORY_MS = 24 * 60 * 60_000;
export const HISTORY_TURNS = 12;

/**
 * Labels for the people in a history, in the order they first asked, so the model can tell
 * them apart without a name or an id. The asker gets one too, the next if they're new.
 */
export function labelSpeakers(speakers: readonly string[], asker: string): (id: string) => string {
  const labels = new Map<string, string>();
  for (const id of [...speakers, asker]) if (!labels.has(id)) labels.set(id, `Orang ${labels.size + 1}`);
  return (id) => labels.get(id) ?? `Orang ${labels.size + 1}`;
}

/** What the bot says without asking the model. `name` is the bot's name as Discord shows it. */
export const CHAT_TEXT = {
  hello: (name: string) => `Hai, aku ${name}, bot GDGoC IPB! Tanya aja soal program, event, Tech League, atau cara bergabung.`,
  slowDown: "Pelan-pelan ya, aku cuma bisa jawab beberapa pesan per menit. Coba lagi sebentar lagi.",
  busy: "Lagi rame nih, aku jawab yang lain dulu. Coba lagi sebentar lagi ya.",
  resting: (name: string, siteUrl: string) =>
    `${name} lagi istirahat dulu, coba tanya lagi nanti ya. Sementara itu, info program ada di ${siteUrl}/program`,
  restingToday: (name: string, siteUrl: string) =>
    `${name} udah banyak ngobrol hari ini dan lagi istirahat dulu. Coba lagi besok ya! Info program ada di ${siteUrl}/program`,
  blocked: "Maaf, yang itu aku nggak bisa bantu. Ada pertanyaan lain soal GDGoC IPB?",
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
  log: Logger;
  now?: () => number;
}

type Where = "channel" | "thread" | "dm";

/**
 * Answers a message that mentions the bot or replies to it in an allowed channel, or a DM
 * when DMs are allowed. Never anything else: the bot doesn't join conversations. The model
 * sees the message's text and the conversation's last exchanges, each labelled with who asked
 * it, never their name or id.
 */
export function createChat(options: ChatOptions) {
  const { config, guildId, siteUrl, siteApi, store, model, knowledge, log, now = Date.now } = options;
  const limits = createLimits();
  const budget = createBudget(store, config.dailyLimit);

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

  async function answer(message: Message, where: Where): Promise<void> {
    const startedAt = now();
    const name = message.client.user.displayName;
    const question = cleanQuestion(message.content, message.client.user.id);

    const allowance = limits.take(message.author.id, message.channelId, startedAt);
    if (!allowance.ok) {
      log.info("chat limited", { where, scope: allowance.scope, notified: allowance.notify });
      if (allowance.notify) await reply(message, allowance.scope === "person" ? CHAT_TEXT.slowDown : CHAT_TEXT.busy);
      return;
    }
    if (!question) {
      await reply(message, CHAT_TEXT.hello(name));
      return;
    }
    const spend = budget.spend(startedAt);
    if (!spend.ok) {
      log.info("chat resting", { where, reason: spend.reason, until: new Date(spend.until).toISOString() });
      await reply(message, spend.reason === "daily" ? CHAT_TEXT.restingToday(name, siteUrl) : CHAT_TEXT.resting(name, siteUrl));
      return;
    }

    if ("sendTyping" in message.channel) await message.channel.sendTyping().catch(() => undefined);
    const conversation = message.channelId;
    const turns = store.chatTurns(conversation, startedAt - MEMORY_MS, HISTORY_TURNS);
    const label = labelSpeakers(turns.map((turn) => turn.speaker), message.author.id);
    const history = turns.map((turn) => ({ speaker: label(turn.speaker), question: turn.question, answer: turn.answer }));
    const [site, repliedTo] = await Promise.all([readSite(), repliedText(message, turns.map((turn) => turn.answer))]);
    const request = buildRequest({ name, siteUrl, knowledge, site, now: startedAt, history, asker: label(message.author.id), question, repliedTo });

    let result: ModelAnswer;
    try {
      result = await model.answer(request);
    } catch (error) {
      if (!(error instanceof ModelError)) throw error;
      log.warn("the model did not answer", { where, kind: error.kind, status: error.status, error });
      if (error.kind === "quota") {
        const until = budget.rest(error, now());
        log.warn("chat resting after a quota error", { until: new Date(until).toISOString(), daily: error.daily });
        await reply(message, error.daily ? CHAT_TEXT.restingToday(name, siteUrl) : CHAT_TEXT.resting(name, siteUrl));
      } else {
        await reply(message, error.kind === "blocked" ? CHAT_TEXT.blocked : CHAT_TEXT.failed);
      }
      return;
    }

    // An answer cut by the token limit says so, rather than stop mid-sentence without a sign.
    const raw = result.finishReason === "MAX_TOKENS" ? `${result.text}…` : result.text;
    const text = cleanAnswer(raw, allowedLinks(siteUrl, knowledge, site)) ?? CHAT_TEXT.blocked;
    await reply(message, text);
    try {
      store.addChatTurn({ conversation, speaker: message.author.id, askedAt: startedAt, question, answer: text }, HISTORY_TURNS);
    } catch (error) {
      // Answered all the same; the next question just won't see this one.
      log.error("could not keep the chat's exchange", { error });
    }
    log.info("chat answered", {
      where,
      channelId: where === "dm" ? undefined : message.channelId,
      ms: now() - startedAt,
      finishReason: result.finishReason,
      promptTokens: result.promptTokens,
      answerTokens: result.answerTokens,
      thoughtTokens: result.thoughtTokens,
      changed: text !== result.text,
    });
  }

  return {
    async handle(message: Message): Promise<void> {
      if (message.author.bot || message.system || message.webhookId) return;
      const where = placeOf(message);
      // Without the message content intent, a message that isn't for the bot arrives without text.
      if (!where || !message.content || !isForBot(message, where)) return;
      try {
        await answer(message, where);
      } catch (error) {
        log.error("chat failed", { where, error });
        await reply(message, CHAT_TEXT.failed).catch(() => undefined);
      }
    },

    /** Deletes exchanges older than a day, and forgets old rate-limit entries. Never throws: it runs on a timer. */
    purge(): void {
      const at = now();
      limits.sweep(at);
      try {
        const deleted = store.purgeChatTurns(at - MEMORY_MS);
        if (deleted > 0) log.debug("chat memory purged", { deleted });
      } catch (error) {
        // Tried again on the next tick; meanwhile expired exchanges are still never sent.
        log.error("could not purge the chat's memory", { error });
      }
    },

    status: (): ChatStatus => budget.status(now()),
  };
}

export type Chat = ReturnType<typeof createChat>;
