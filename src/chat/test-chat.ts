import { ChannelType, type Message, type MessageCreateOptions, type MessageReplyOptions } from "discord.js";
import { vi } from "vitest";
import type { ChatConfig } from "../config.ts";
import type { MemoryEdit } from "./facts.ts";
import { ModelError, type AnswerOptions, type ChatModel, type ModelAnswer, type WebUse } from "./gemini.ts";
import type { Knowledge } from "./knowledge.ts";
import type { ModelRequest } from "./prompt.ts";
import { SEARCH_OUTCOME_TEXT } from "./searches.ts";
import type { ReactInput, ReadInput, SearchInput, SendInput, SiteInput, ThreadInput, ToolResult, WebOutcome } from "./tools.ts";

/** Made-up ids for the chat's tests. */
export const IDS = {
  bot: "111111111111111111",
  guild: "222222222222222222",
  channel: "333333333333333333",
  otherChannel: "444444444444444444",
  author: "555555555555555555",
  dm: "666666666666666666",
  thread: "777777777777777777",
  other: "999999999999999993",
};

/** Made-up members of the test server, as Discord would fetch them. */
export const MEMBERS: Record<string, { nickname: string | null; globalName: string | null }> = {
  [IDS.author]: { nickname: null, globalName: "Budi Santoso" },
  [IDS.other]: { nickname: "Rina", globalName: "Rina Wulandari" },
};

export const CHAT_CONFIG: ChatConfig = {
  provider: "gemini",
  apiKey: "test-gemini-key",
  models: ["gemini-test"],
  thinkingLevel: "low",
  channelIds: [IDS.channel],
  dms: false,
  follow: true,
  dailyLimit: 100,
  userDailyLimit: 100,
  triageDailyLimit: 100,
};

export const KNOWLEDGE: Knowledge = {
  sections: [
    { title: "Program GDGoC IPB", source: "https://www.example.com/program", text: "Study Jam terbuka untuk umum." },
    { title: "Tech League", source: "https://league.example.com/", text: "Final daring 17 Januari 2027." },
  ],
  links: ["https://www.example.com/program", "https://league.example.com/", "https://www.instagram.com/gdgoc.ipb/"],
};

export interface FakeMessageOptions {
  content?: string;
  /** Where it was sent; `dm` and `thread` override the channel. */
  channelId?: string;
  guildId?: string;
  dm?: boolean;
  thread?: boolean;
  mention?: boolean;
  /** A reply to one of the bot's messages, which says this. */
  replyTo?: string;
  author?: { id?: string; bot?: boolean };
  /** The author's server nickname and global display name; from `MEMBERS` by default. */
  names?: { nickname: string | null; globalName: string | null };
  webhookId?: string;
  /** Its id, and when it was sent; unique and 0 by default. */
  id?: string;
  at?: number;
  /** A reply to someone else's message, or to their own, by its id, who wrote it (the default author), and its text. */
  replyToId?: string;
  replyToAuthor?: string;
  replyToText?: string;
  /** Users it mentions, when it doesn't mention the bot. */
  mentions?: string[];
  /** The channel's messages before it, as Discord fetches them, newest first, maybe later; or the error fetching them throws. */
  earlier?: Message[] | Error | Promise<Message[]>;
  /** The author may manage the server, as staff do. */
  staff?: boolean;
  /** The id Discord gives the bot's reply to it; none by default, as before replies joined the buffer. */
  replyId?: string;
  /** Its attachments, stickers and embeds, as discord.js gives them (#110). */
  attachments?: object[];
  stickers?: object[];
  embeds?: object[];
  /** The media of the message it replies to. */
  replyToAttachments?: object[];
  /** The writer's roles, for `STAFF_ROLE_IDS` (#118) and `MEMBER_ROLE_ID` (#150). */
  memberRoles?: string[];
  /** For a DM: the writer's roles as the server gives them when asked, or the error asking throws; unset, the bot is in no server. */
  serverRoles?: string[] | Error;
  /** Roles it mentions, such as the bot's own managed role. */
  roles?: { id: string; tags?: { botId?: string } }[];
  /** When it was last edited; never by default. */
  editedAt?: number;
  /** Permissions the bot or the author lacks in the channel, as `PermissionFlagsBits`; none by default (#156). */
  lacks?: { bot?: bigint; author?: bigint };
  /** Starting a thread on it throws this (#156). */
  threadError?: Error;
}

let lastId = 0;

/** Just enough of discord.js's Message for the chat, from a made-up member with the username budi_test. */
export function fakeMessage(options: FakeMessageOptions = {}) {
  const { content = `<@${IDS.bot}> kapan final Tech League?`, mention = true, replyTo } = options;
  const channelId = options.dm ? IDS.dm : options.thread ? IDS.thread : (options.channelId ?? IDS.channel);
  const replies: MessageReplyOptions[] = [];
  const reactions: string[] = [];
  /** Messages the bot sent to the channel rather than as a reply to this one, also in `replies`, and reactions to other messages (#155). */
  const sent: MessageCreateOptions[] = [];
  const reactedTo: { id: string; emoji: string }[] = [];
  const fetchEarlier = vi.fn(async () => {
    if (options.earlier instanceof Error) throw options.earlier;
    return new Map(((await options.earlier) ?? []).map((earlier) => [earlier.id, earlier]));
  });
  const channel = {
    type: options.dm ? ChannelType.DM : options.thread ? ChannelType.PublicThread : ChannelType.GuildText,
    isThread: () => Boolean(options.thread),
    parentId: options.thread ? IDS.channel : null,
    sendTyping: vi.fn(async () => {}),
    // Whether the bot, by its user, or the author, by their member or id, has every permission asked (#156).
    permissionsFor: (who: unknown) => {
      const lacks = (who as { id?: string } | undefined)?.id === IDS.bot ? options.lacks?.bot : options.lacks?.author;
      return { has: (bits: bigint) => (bits & (lacks ?? 0n)) === 0n };
    },
    send: vi.fn(async (message: MessageCreateOptions) => {
      sent.push(message);
      replies.push(message);
      return { id: `91000000000000${String(sent.length).padStart(4, "0")}` };
    }),
    messages: {
      fetch: fetchEarlier,
      react: vi.fn(async (id: string, emoji: string) => {
        reactedTo.push({ id, emoji });
      }),
    },
  };
  /** The thread the bot started on it, and what it sent and typed there (#156). */
  const threads: { name: string; autoArchiveDuration: number | undefined; sent: MessageCreateOptions[]; typed: number }[] = [];
  const startThread = vi.fn(async ({ name, autoArchiveDuration }: { name: string; autoArchiveDuration?: number }) => {
    if (options.threadError) throw options.threadError;
    const thread = { name, autoArchiveDuration, sent: [] as MessageCreateOptions[], typed: 0 };
    threads.push(thread);
    return {
      id: IDS.thread,
      sendTyping: async () => void thread.typed++,
      send: async (sent: MessageCreateOptions) => {
        thread.sent.push(sent);
        return { id: `92000000000000${String(thread.sent.length).padStart(4, "0")}` };
      },
    };
  });
  const authorId = options.author?.id ?? IDS.author;
  const names = options.names ?? MEMBERS[authorId] ?? { nickname: null, globalName: null };
  const fetchMember = vi.fn(async (id: string) => {
    const member = MEMBERS[id];
    if (!member) throw new Error("Unknown Member");
    return { nickname: member.nickname, user: { globalName: member.globalName } };
  });
  const serverRoles = options.serverRoles;
  const fetchServerMember = vi.fn<(options: { user: string; force: boolean }) => Promise<{ roles: { cache: Map<string, object> } }>>(async () => {
    if (serverRoles instanceof Error) throw serverRoles;
    return { roles: { cache: new Map((serverRoles ?? []).map((id) => [id, {}])) } };
  });
  const message = {
    id: options.id ?? `10000000000000${String(++lastId).padStart(4, "0")}`,
    createdTimestamp: options.at ?? 0,
    editedTimestamp: options.editedAt ?? null,
    content,
    system: false,
    webhookId: options.webhookId ?? null,
    author: { id: authorId, bot: options.author?.bot ?? false, username: "budi_test", globalName: names.globalName },
    member: options.dm ? null : { nickname: names.nickname, permissions: { has: () => options.staff ?? false }, roles: { cache: new Map((options.memberRoles ?? []).map((id) => [id, {}])) } },
    // Members the bot has seen, as discord.js caches them from their messages.
    guild: options.dm ? null : { members: { cache: new Map(Object.entries(MEMBERS).map(([id, member]) => [id, { nickname: member.nickname, user: { globalName: member.globalName } }])), fetch: fetchMember } },
    channelId,
    guildId: options.dm ? null : (options.guildId ?? IDS.guild),
    inGuild: () => !options.dm,
    channel,
    mentions: {
      // A reply that pings the bot also lists it here; one that doesn't only has it as the replied user.
      users: new Map(mention ? [[IDS.bot, {}]] : options.mentions?.map((id) => [id, {}])),
      everyone: false,
      roles: new Map((options.roles ?? []).map((role) => [role.id, role])),
      // A reply to someone else's message names them as the replied user, as Discord does.
      repliedUser: replyTo !== undefined ? { id: IDS.bot } : options.replyToId ? { id: options.replyToAuthor ?? IDS.author } : null,
    },
    reference: replyTo !== undefined ? { messageId: "888888888888888888" } : options.replyToId ? { messageId: options.replyToId } : null,
    fetchReference: vi.fn(async () => ({
      content: replyTo ?? options.replyToText ?? "",
      attachments: new Map((options.replyToAttachments ?? []).map((each, index) => [String(index), each])),
      stickers: new Map(),
      embeds: [],
    })),
    attachments: new Map((options.attachments ?? []).map((each, index) => [String(index), each])),
    stickers: new Map((options.stickers ?? []).map((each, index) => [String(index), each])),
    embeds: options.embeds ?? [],
    react: vi.fn(async (emoji: string) => {
      reactions.push(emoji);
      return {};
    }),
    hasThread: false,
    startThread,
    reply: vi.fn(async (reply: MessageReplyOptions) => {
      replies.push(reply);
      return options.replyId ? { id: options.replyId } : {};
    }),
    client: { user: { id: IDS.bot, displayName: "Gogo" }, guilds: { cache: new Map(serverRoles === undefined ? [] : [[IDS.guild, { members: { fetch: fetchServerMember } }]]) } },
  };
  return { message: message as unknown as Message, raw: message, replies, reactions, sent, reactedTo, channel, fetchServerMember, threads, startThread };
}

/** A tool call the fake model makes through the turn's actions, as the Anthropic loop does (#155). */
export type FakeCall = { send: SendInput } | { react: ReactInput } | { read: ReadInput } | { thread: ThreadInput } | { site: SiteInput } | { search: SearchInput } | { webSearch: FakeWebSearch } | { finish: true };

/** `web_search` as the Hermes bridge runs it (#269): the grant, then what `gogo-search` brought back. */
export interface FakeWebSearch extends SearchInput {
  outcome?: WebOutcome;
  answer?: string;
  sources?: readonly string[];
}

export type FakeAnswer =
  | string
  | Error
  | { text: string; finishReason?: string; note?: string; requests?: number; edits?: MemoryEdit[]; calls?: FakeCall[]; finished?: boolean; error?: Error; web?: WebUse };

/**
 * A model that answers with the next text, or the last one again, or fails with an error.
 * Triage requests (`brief`) take theirs from `triage`, and are kept apart in `triages`.
 */
export function fakeModel(answers: FakeAnswer[] = ["Final daring Tech League 17 Januari 2027. https://league.example.com/"], triage: FakeAnswer[] = ["[balas]"]) {
  const requests: ModelRequest[] = [];
  const triages: ModelRequest[] = [];
  /** While set, requests wait for it, and one whose signal aborts meanwhile fails, as the SDK's does. */
  let gate: Promise<void> | undefined;
  const cancelled = { count: 0 };
  /** What the chat said back to each change to the community memory (#118). */
  const remembered: string[] = [];
  /** What the turn's actions gave back to each tool call (#155). */
  const results: ToolResult[] = [];
  const answer = vi.fn(async (request: ModelRequest, options?: AnswerOptions): Promise<ModelAnswer> => {
    const [sent, script] = request.brief ? [triages, triage] : [requests, answers];
    sent.push(request);
    const waiting = gate;
    if (waiting) {
      await new Promise<void>((resolve, reject) => {
        void waiting.then(resolve);
        options?.signal?.addEventListener("abort", () => reject(new ModelError("request", "cancelled")), { once: true });
      }).catch((error: unknown) => {
        cancelled.count++;
        throw error;
      });
    }
    const next = script[Math.min(sent.length, script.length) - 1] ?? "";
    if (next instanceof Error) throw next;
    const { text, finishReason = "STOP", note, requests: count, edits = [], calls = [], finished, error, web } = typeof next === "string" ? { text: next } : next;
    for (const edit of edits) if (request.memoryTool && options?.remember) remembered.push(options.remember(edit));
    const actions = options?.actions;
    const signal = options?.signal ?? new AbortController().signal;
    // What the web brought back reaches the chat before the round's calls run, as with Anthropic (#157).
    if (web) options?.cite?.(web.found);
    for (const call of actions ? calls : []) {
      const closed: ToolResult = { content: "Alat ini tidak tersedia di pesan ini.", error: true };
      const calling = async (): Promise<ToolResult | undefined> => {
        if ("send" in call) return actions?.send(call.send, signal);
        if ("react" in call) return actions?.react(call.react, signal);
        if ("read" in call) return (await actions?.read?.(call.read, signal)) ?? closed;
        if ("thread" in call) return (await actions?.thread?.(call.thread, signal)) ?? closed;
        if ("site" in call) return (await actions?.site?.(call.site, signal)) ?? closed;
        if ("search" in call) return (await actions?.search?.(call.search, signal)) ?? closed;
        if ("webSearch" in call) {
          const { query, outcome = "answer", answer = "", sources = [] } = call.webSearch;
          const grant = actions?.web?.reserve({ query });
          if (!grant) return closed;
          if ("content" in grant) return grant;
          grant.settle(outcome);
          return outcome === "answer" ? actions?.web?.found({ answer, sources }) : { content: SEARCH_OUTCOME_TEXT[outcome], error: true };
        }
        return actions?.finish();
      };
      const result = await calling();
      if (result) results.push(result);
      if (result?.end) break;
    }
    if (error) throw error;
    return {
      ...(finished ? { finished } : {}), text, finishReason, promptTokens: 2000, answerTokens: 30, thoughtTokens: 300, model: "gemini-test", ...(note === undefined ? {} : { note }), ...(count ? { requests: count } : {}), ...(web ? { web } : {}) };
  });
  /** Holds every request until the returned function is called. */
  const pause = () => {
    let release = () => {};
    gate = new Promise<void>((resolve) => (release = resolve));
    return () => {
      gate = undefined;
      release();
    };
  };
  return { model: { answer } satisfies ChatModel, answer, requests, triages, pause, cancelled, remembered, results };
}
