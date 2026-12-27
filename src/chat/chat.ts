import { ChannelType, DiscordAPIError, MessageFlags, PermissionFlagsBits, RESTJSONErrorCodes, ThreadAutoArchiveDuration, type AnyThreadChannel, type Message, type TextBasedChannel } from "discord.js";
import { exosaiShaped, usesTools, type ChatConfig } from "../config.ts";
import type { Logger } from "../log.ts";
import { SiteApiError, type SiteApi, type SiteMemberOprec, type SiteMemorySearch } from "../site/api.ts";
import type { NoteMode, Store } from "../store/store.ts";
import type { MemberNotes } from "../commands/memori.ts";
import { mayWrite, mergeNote, noteInstruction, publicNote } from "./notes.ts";
import { fetchImages, mediaOf, withPlaceholders, type Media } from "./media.ts";
import { TRIAGE_CONTEXT, createFollowBudget, createTriageBudget, decide, elsewhere, triaged, type Decision, type Triaged } from "./attention.ts";
import { ANNOUNCEMENT_LENGTH, CHIME_COOLDOWN_MS, asksForQuiet, createChime } from "./chime.ts";
import { isEnglish } from "./language.ts";
import { costMicroUsd } from "./cost.ts";
import { channelPolicy, type ChannelPolicy } from "./policy.ts";
import type { ActivityCounts } from "../store/sync.ts";
import type { PublicChannel } from "./channels.ts";
import { ROAST_OPT_OUT_MS, roastWish } from "./roast.ts";
import { createBuffer, type Seen } from "./buffer.ts";
import type { Inbox } from "./inbox.ts";
import { ModelError, type ChatModel, type ModelAnswer } from "./gemini.ts";
import type { FallbackReason } from "./hermes.ts";
import { createImageActions, createImageCaps } from "./images.ts";
import { createSearchActions, createSearchCaps } from "./searches.ts";
import type { Knowledge } from "./knowledge.ts";
import { PACIFIC, WIB, createBudget, createLimits, createPersonDaily, nextQuotaDay, quotaDay, type ChatStatus, type QuotaZone } from "./limits.ts";
import { displayName, nameSpeakers } from "./names.ts";
import { FACT_RETENTION_MS, applyEdit, namesIn, ruleFor, usedFacts, type Applied, type CommunityFacts, type EditBy, type MemoryEdit } from "./facts.ts";
import { BARE_MENTION, CREATOR, OWN_MESSAGE, REACTIONS, attribute, buildDigest, buildRequest, cleanNote, buildTriage, cleanQuestion, memoryResult, readResult, siteResult, type Deciding, type LeagueRead, type Said, type SiteData } from "./prompt.ts";
import { INCOMPLETE_CODE, WITHHELD, allowedLinks, citedKey, cleanAnswer, normalize } from "./reply.ts";
import { linksIn } from "./knowledge.ts";
import { DELIVERY_TEXT, IMAGE_MARK, createDelivery, sleep, type Outlet, type Typing } from "./delivery.ts";
import { LEAGUE_SLUGS, READ_LIMIT, THREAD_NAME_LIMIT, type LeagueTrack, type ReadInput, type SearchInput, type SiteInput, type ThreadInput, type ToolResult } from "./tools.ts";
import { createChannelLocks } from "./locks.ts";
import { createRoster, type Roster } from "./tags.ts";

/** How long, and how many exchanges, the chat remembers of a channel, thread or DM, from everyone in it. */
export const MEMORY_MS = 24 * 60 * 60_000;
export const HISTORY_TURNS = 12;
/** Facts one member's messages may add or change a WIB day (#118), so no one fills the memory alone. */
export const FACT_SAVES_PER_DAY = 10;
/** A member's note is deleted this long after they last chatted with the bot (#100). */
export const NOTE_RETENTION_MS = 90 * 24 * 60 * 60_000;
/** After a start, the messages a channel's memory is filled with from Discord, once (#92). */
export const REFILL_LIMIT = 20;
/**
 * Discord sends a typing event about every 8 to 10 seconds while someone types, and none when
 * they stop; this long after the last one, they have stopped (#92).
 */
export const TYPING_STALE_MS = 10_000;
/** The longest a reply waits for its writer to finish typing, from their message. */
export const HOLD_CAP_MS = 20_000;
/** Discord shows the bot's typing indicator for about 10 seconds; it is sent again this often while the bot composes. */
export const TYPING_REPEAT_MS = 8_000;
/** A typing event is forgotten this long after it came: it only ever decides a wait of seconds. */
export const TYPING_KEPT_MS = 30_000;
/** A channel is digested once this many messages from people came since its last digest (#118)… */
export const DIGEST_BATCH = 20;
/** …or once at least `DIGEST_MIN` came and the oldest is this old, before the buffer lets go of them. */
export const DIGEST_AGE_MS = 6 * 60 * 60_000;
export const DIGEST_MIN = 10;
/** Two people taking turns this recently are talking to each other, and the bot doesn't join in (#119). */
export const TWO_TALKING_MS = 3 * 60_000;

/**
 * Whether the last four messages, the newest last, came within `TWO_TALKING_MS` from exactly two
 * people taking turns, none of them the bot's.
 */
export function twoTalking(messages: readonly { author: string | undefined; at: number }[], now: number): boolean {
  const last = messages.slice(-4);
  if (last.length < 4 || last.some((each) => each.author === undefined || each.at < now - TWO_TALKING_MS)) return false;
  const [a, b] = [last[0]?.author, last[1]?.author];
  return a !== b && last.every((each, index) => each.author === (index % 2 ? b : a));
}

/** How long the Member role read from the server for a DM is trusted before it's read again (#150). */
export const MEMBERSHIP_MS = 5 * 60_000;

/** Messages one answer covers at most; a longer run of them starts a new burst, which pays again. */
export const BURST_LIMIT = 5;

/** After tagging someone in a channel, thread or DM, the bot names them there rather than tag them again for this long (#155, #298). */
export const TAG_COOLDOWN_MS = 10 * 60_000;

/** What the model reads when it tries to react in a channel set to quiet, joining in or answering unasked (#129, #155). */
export const QUIET_NO_REACTIONS = "Channel ini diatur tenang: jangan beri reaksi sebagai ganti jawaban. Kirim pesan singkat, atau akhiri dengan finish_turn.";

/** What the model reads back when `read_recent_messages` can't read (#156): it carries on from what it sees. */
export const READ_TEXT = {
  bot: "Tidak bisa dibaca: kamu tidak punya izin melihat channel ini atau membaca riwayat pesannya. Jawab dari percakapan yang kamu lihat, dan bilang terus terang kalau tidak bisa melihat pesan yang dimaksud.",
  asker: "Tidak bisa dibaca: orang yang bertanya tidak punya izin melihat channel ini atau membaca riwayat pesannya, jadi kamu juga tidak boleh membacakannya. Jawab dari percakapan yang kamu lihat.",
  failed: "Tidak bisa dibaca: Discord menolak atau tidak menjawab. Jawab dari percakapan yang kamu lihat, dan bilang terus terang kalau tidak bisa melihat pesan yang dimaksud.",
  timedOut: "Tidak bisa dibaca: Discord terlalu lama menjawab. Jawab dari percakapan yang kamu lihat.",
};

/** What the model reads back from `start_thread` (#156). */
export const THREAD_TEXT = {
  started: "Thread dibuka. Pesan-pesanmu berikutnya di giliran ini terkirim ke thread itu, tanpa kutipan.",
  again: "Thread sudah dibuka di giliran ini; pesan-pesanmu sudah terkirim ke sana.",
  chime: "Tidak dibuka: kamu ikut nimbrung tanpa dipanggil, dan thread hanya untuk orang yang bertanya kepadamu. Jawab singkat di sini, atau akhiri dengan finish_turn.",
  inThread: "Tidak dibuka: kamu sudah di thread. Jawab di sini.",
  notHere: "Tidak dibuka: di channel ini tidak bisa dibuat thread. Jawab di sini.",
  hasThread: "Tidak dibuka: pesan ini sudah punya thread. Jawab di sini.",
  name: "Tidak dibuka: judulnya kosong, atau tampak memuat flag, kode, atau mention, setelah dibersihkan. Tulis judul lain yang hanya menyebut topiknya.",
  bot: "Tidak dibuka: kamu tidak punya izin membuat thread atau mengirim pesan di thread di channel ini. Jawab di sini.",
  asker: "Tidak dibuka: orang yang bertanya tidak bisa mengirim pesan di thread di channel ini. Jawab di sini.",
  failed: "Tidak dibuka: Discord menolak atau tidak menjawab. Jawab di sini.",
};

/** What /status shows of the chat: the day's use, and the model that last answered since the start. */
export interface ChatReport extends ChatStatus {
  lastModel: string | undefined;
  /** With Hermes, why ExosAI gave the last answer instead (#236); unset when Hermes did. */
  lastFallback?: FallbackReason | undefined;
  /** With images on (#251): the server's images today, and its daily cap. */
  images?: { made: number; limit: number } | undefined;
  /** With web search on (#269): the server's searches today, and its daily cap. */
  searches?: { made: number; limit: number } | undefined;
}

/**
 * What the bot says without asking the model, never plugging a program or a page nobody asked
 * about. `name` is the bot's name as Discord shows it.
 */
export const CHAT_TEXT = {
  slowDown: "Pelan-pelan ya, aku cuma bisa jawab beberapa pesan per menit. Coba lagi sebentar lagi.",
  busy: "Lagi rame nih, aku jawab yang lain dulu. Coba lagi sebentar lagi ya.",
  resting: (name: string) => `${name} lagi istirahat dulu, coba tanya lagi nanti ya.`,
  restingToday: (name: string) => `${name} udah banyak ngobrol hari ini dan lagi istirahat dulu. Coba lagi besok ya!`,
  enoughToday: (name: string) => `Kamu udah banyak ngobrol sama ${name} hari ini, lanjut besok ya!`,
  /** When the model gave a message for the bot no words, even when asked again (#108). */
  here: "Iya, aku di sini. Ada apa?",
  /** After a note when the model wrote nothing else. */
  noted: "Oke, sudah kucatat.",
  forgot: "Oke, sudah kulupakan.",
  /** After a first note for someone whose memory was off: they asked, so it's on now (#100). */
  notedFirst: "(Aku simpan di catatan memori. Lihat dengan /memori lihat, matikan dengan /memori mati. Kalau kamu di bawah 18 tahun, minta izin orang tua dulu ya.)",
  overloaded: "Maaf, aku lagi kewalahan nih. Coba tanya lagi sebentar lagi ya.",
  blocked: "Maaf, yang itu aku nggak bisa bantu.",
  incompleteCode: INCOMPLETE_CODE,
  failed: "Maaf, aku lagi error. Coba lagi sebentar lagi, atau tanya pengurus lewat Instagram @gdgoc.ipb.",
  /** Instead of an answer that looks like it holds a flag or a code. */
  withheld: WITHHELD,
};

/** The same lines in English, for a message written in English (#126). */
export const CHAT_TEXT_EN: typeof CHAT_TEXT = {
  slowDown: "Easy there, I can only answer a few messages a minute. Try again in a bit.",
  busy: "It's busy right now, I'm answering others first. Try again in a bit.",
  resting: (name: string) => `${name} is taking a break, try again later.`,
  restingToday: (name: string) => `${name} has chatted a lot today and is taking a break. Try again tomorrow!`,
  enoughToday: (name: string) => `You've chatted with ${name} a lot today, let's continue tomorrow!`,
  here: "Yep, I'm here. What's up?",
  noted: "Okay, noted.",
  forgot: "Okay, forgotten.",
  notedFirst: "(I saved that in my memory note. See it with /memori lihat, turn it off with /memori mati. If you're under 18, ask a parent first.)",
  overloaded: "Sorry, I'm swamped right now. Try again in a bit.",
  blocked: "Sorry, I can't help with that one.",
  incompleteCode: "The full code didn't fit. Try asking for one part at a time.",
  failed: "Sorry, something went wrong on my end. Try again in a bit, or ask the organizers on Instagram @gdgoc.ipb.",
  withheld: "Sorry, I can't share that one.",
};

/** The fixed lines in the message's language. */
const linesFor = (text: string): typeof CHAT_TEXT => (isEnglish(text) ? CHAT_TEXT_EN : CHAT_TEXT);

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
  /** MEMBER_COMMANDS_PUBLIC: while off, only those who may run /memori (Manage Server) get notes (#100). */
  notesOpen?: boolean;
  /** Fetches images for the model (#110); replaced in tests and the eval. */
  fetchImage?: typeof fetch;
  /** `STAFF_ROLE_IDS`, for what the chat does differently for staff (#119, #127). */
  staffRoleIds?: readonly string[];
  /** `MEMBER_ROLE_ID`: who gets the knowledge's member-only sections in full (#150), and web search (#157); unset, nobody does. */
  memberRoleId?: string;
  /** `CREATOR_DISCORD_ID`: who made Gogo, the one person a message of its own may tag without being in the conversation (#155); unset, nobody. */
  creatorId?: string;
  /** Where and how the chat reads (#129): the website's channel settings once staff saved them, else `CHAT_CHANNEL_IDS`. */
  policy?: ChannelPolicy;
  /** The server's public channels as they are now (#128); unset, none are named. */
  channels?: () => readonly PublicChannel[];
  /** Told of each change the chat makes to the community memory, for the memory log channel (#118). */
  factChanged?: (change: NonNullable<Applied["changed"]>) => void;
  /** The website's DM inbox (gdgoc-web#929): told of Gogo's answers in DMs, and says where staff answer instead. */
  inbox?: Pick<Inbox, "answered" | "takenOver">;
  /** How the chat waits while it paces its messages (#155); replaced in tests and the eval. */
  wait?: (ms: number, signal: AbortSignal) => Promise<boolean>;
}

type Where = "channel" | "thread" | "dm";

/** A local continuation limit, not a provider quota error: don't put other people on cooldown. */
class RoundLimit extends Error {}

/** Where a turn posts once it started a thread on the message it answers (#156); unset, the message's own channel. */
interface Place {
  thread?: { channel: AnyThreadChannel; name: string };
}

/**
 * The messages one writer sent the bot in a row in one place, answered together: a new one
 * before the answer is posted cancels the draft, and the answer covers all of them (#92).
 */
interface Burst {
  questions: string[];
  ids: string[];
  /** Their images, stickers, GIFs and videos, for the answer request only (#110). */
  media: Media[];
  /** One of them mentions the bot, replies to it or is a DM. */
  addressed: boolean;
  /** Triage let the bot join a conversation not for it (#119): words, an emoji or silence. */
  chime: boolean;
  /** The taught rule whose keyword brought the bot in, without triage (#127). */
  keywordRule?: number;
  controller: AbortController;
  /** A later message took over. */
  superseded: boolean;
  /** Past waiting, it is being posted: a later message waits for it, then starts its own. */
  posting: boolean;
  /** Ends a wait for the writer early, when a later message takes over. */
  wake?: () => void;
  /** Resolves once it's handled, posted or dropped, its exchange kept. */
  done: Promise<void>;
}

/**
 * Answers a message that mentions the bot or replies to it in an allowed channel, or a DM
 * when DMs are allowed. Reading its channels, it also decides on every other message there
 * that isn't plainly for someone else: a triage request lets the model reply, react or stay
 * silent (#92). The model sees the message's text and the conversation's last messages, each
 * with the display name of who wrote it, never their username or id.
 */
export function createChat(options: ChatOptions) {
  const { config, guildId, siteUrl, siteApi, store, model, knowledge, reads = false, log, now = Date.now, notesOpen = true, fetchImage = fetch, staffRoleIds = [], memberRoleId, creatorId, factChanged, wait = sleep, inbox } = options;
  const limits = createLimits();
  /** One turn at a time posts in a channel, thread or DM (#155). */
  const locks = createChannelLocks();
  /** When each person was last tagged in each channel, thread or DM, so asking again and again can't (#155, #298). In memory. */
  const taggedAt = new Map<string, number>();
  // The bot counts ExosAI and OpenRouter requests in UTC, and Hermes's with ExosAI's, its fallback; Gemini uses Pacific time.
  const zone: QuotaZone = config.provider === "gemini" ? PACIFIC : config.provider === "openrouter" || exosaiShaped(config.provider) ? "UTC" : WIB;
  const budget = createBudget(store, config.dailyLimit, zone);
  const buffer = createBuffer();
  const follows = createFollowBudget(config.dailyLimit, limits, zone);
  const perPerson = createPersonDaily(config.userDailyLimit, zone);
  const triages = createTriageBudget(config.triageDailyLimit, zone);
  const policy = options.policy ?? channelPolicy(config.channelIds);
  /** The channel a thread is in, from the messages seen there, so its settings and counts are its channel's (#129). */
  const parents = new Map<string, string>();
  const homeOf = (conversation: string) => parents.get(conversation) ?? conversation;
  // Lively channels may be joined again after half the cooldown (#129).
  const chime = createChime(config.chimeDailyLimit ?? 0, zone, store, (channelId) => (policy.liveliness(homeOf(channelId), now()) === "lively" ? CHIME_COOLDOWN_MS / 2 : CHIME_COOLDOWN_MS));
  /** Images through Hermes (#251, ADR 0033): only with a daily cap for the server, which config allows only with Hermes. */
  const imageDailyLimit = config.provider === "hermes" ? (config.hermes?.imageDailyLimit ?? 0) : 0;
  const imageCaps = imageDailyLimit > 0 ? createImageCaps(store, imageDailyLimit) : undefined;
  /** Web searches through Hermes (#269, ADR 0034): only with a daily cap for the server, and only Hermes searches. */
  const searchCaps = config.provider === "hermes" && config.webSearch ? createSearchCaps(store, config.webSearch.dailyLimit) : undefined;

  /**
   * Adds to the day's counts for the website (#129), per channel (a thread's are its channel's,
   * every DM's are `dm`), only while the sync runs. Never who, or what was said.
   */
  function count(conversation: string, counts: Partial<ActivityCounts>): void {
    if (!store.sync.syncing()) return;
    try {
      store.sync.countActivity(quotaDay(now(), WIB), homeOf(conversation), counts);
    } catch (error) {
      log.error("could not count the chat's activity", { error });
    }
  }
  /** Where a message counts: its channel, or `dm`. */
  const countedAt = (message: Message) => (message.inGuild() ? message.channelId : "dm");
  /** The requests an answer took and what they cost, Anthropic's only: the ChatGPT plan has no price per token (#211). */
  const spent = (answer: ModelAnswer): Partial<ActivityCounts> => ({ requests: answer.requests ?? 1, costMicroUsd: config.provider === "anthropic" ? costMicroUsd(answer) : 0 });
  /** For /status: the model that last answered, since the start, and with Hermes why ExosAI did. */
  let lastModel: string | undefined;
  let lastFallback: FallbackReason | undefined;
  /** Channels and threads whose last messages were read from Discord since the start, or are being read. */
  const refilled = new Map<string, Promise<void>>();
  /** When each writer last started typing in each place, from Discord's typing events; in memory only, never sent. */
  const typed = new Map<string, number>();
  /** The burst being answered per place and writer. */
  const bursts = new Map<string, Burst>();
  /** Per place and writer, the message being decided on: the next waits for it, so their messages are taken in order. */
  const inLine = new Map<string, Promise<void>>();
  /** Edits and deletions that came while a channel's last messages were being read after a start, applied once they're in. */
  const changedDuringRefill = new Map<string, { deleted: Set<string>; edited: Map<string, string> }>();
  /** Aborts every request when the chat stops. */
  const stopping = new AbortController();
  /** Resolves each burst's `done`. */
  const finish = new Map<Burst, () => void>();
  /** When each member last changed their memory with /memori: a note written by a request from before it is dropped (#100). */
  const notesChangedAt = new Map<string, number>();
  /** Notes are kept only where the provider has tools, whose note tool writes them. */
  const keepsNotes = usesTools(config.provider);

  /** The community memory is kept only where the provider has tools, whose memory tool changes it (#118). */
  const keepsFacts = usesTools(config.provider);
  /** Staff: Manage Server or a role in `STAFF_ROLE_IDS`, as the staff commands check. */
  const isStaff = (message: Message) =>
    message.member?.permissions.has(PermissionFlagsBits.ManageGuild) === true || staffRoleIds.some((id) => message.member?.roles.cache.has(id) === true);
  /** Whether a digest is running: one at a time. Its count and how far it read each channel are in the store, to outlast a restart. */
  let digesting = false;
  /**
   * Applies a change the model asked for to the community memory, at once (#118), as a member's
   * fact: a fact may come from anyone in the conversation. Staff asking, the creator among them,
   * keep it as staff's (#197), as /ingatan does. Within `FACT_SAVES_PER_DAY` per asker a WIB day, kept in the
   * store; never for a draft a later message took over.
   */
  function remember(edit: MemoryEdit, by: Omit<EditBy, "now"> & { names: readonly string[]; asker?: string; at?: string }, burst?: Burst): string {
    if (burst?.superseded) return "Tidak diubah: pesan ini sudah digantikan pesan berikutnya.";
    try {
      const at = now();
      const key = by.asker && `facts:${by.asker}:${quotaDay(at, WIB)}`;
      if (key && (store.mark(key, at) ?? 0) >= FACT_SAVES_PER_DAY) {
        log.info("community memory change refused", { action: edit.action, why: "daily" });
        return "Tidak diubah: orang ini sudah cukup banyak menambah ingatan hari ini. Jangan bilang sudah diingat.";
      }
      const applied = applyEdit(store, edit, { botId: by.botId, names: by.names, teacher: by.teacher, now: at });
      if (applied.changed) {
        if (key) store.addMark(key, 1, nextQuotaDay(at, WIB), at);
        log.info("community memory changed", { action: applied.changed.action, factId: applied.changed.fact.id });
        factChanged?.(applied.changed);
        if (applied.changed.action === "save" && by.at) count(by.at, { learned: 1 });
      } else log.info("community memory change refused", { action: edit.action, kind: edit.kind ?? "fact", why: applied.refused });
      return applied.result;
    } catch (error) {
      log.error("could not change the community memory", { error });
      return "Tidak diubah: ingatan sedang tidak bisa diubah. Jangan bilang sudah diingat.";
    }
  }

  /**
   * Who may teach Gogo rules (#127): staff, or a member an administrator allowed; never in a DM.
   * Staff, and the creator as staff, also teach facts, kept as staff's (#197).
   */
  function teacherOf(message: Message, where: Where): EditBy["teacher"] {
    if (where === "dm" || !keepsFacts) return undefined;
    if (isStaff(message) || (creatorId !== undefined && message.author.id === creatorId)) return { id: message.author.id, as: "staff" };
    try {
      return store.isTeacher(message.author.id) ? { id: message.author.id, as: "trusted" } : undefined;
    } catch (error) {
      log.error("could not read the memory's teachers", { error });
      return undefined;
    }
  }

  /**
   * Whether a taught rule was already used on this person today; marks it used when it wasn't.
   * Once a day per person and rule, whether a keyword brought the bot in or they asked it, kept
   * in the store so a restart doesn't hand out the jab again (#127 review).
   */
  function ruleUsed(ruleId: number, userId: string, at: number): boolean {
    const key = `rule:${ruleId}:${userId}:${quotaDay(at, WIB)}`;
    if (store.mark(key, at) !== undefined) return true;
    store.setMark(key, 1, nextQuotaDay(at, WIB));
    return false;
  }

  /** Whether this person asked Gogo not to tease them. */
  const noRoast = (userId: string, at: number) => keepsFacts && store.mark(`roast-off:${userId}`, at) !== undefined;

  /**
   * The taught rule whose keyword a message holds, when it may bring the bot in now: a chime-in
   * is allowed in the channel, the message isn't a staff announcement, the writer didn't ask not
   * to be teased, and the rule wasn't used on them today. Taken once found.
   */
  function keywordRule(message: Message, startedAt: number, question: string): number | undefined {
    if (!keepsFacts || (config.chimeDailyLimit ?? 0) === 0 || noRoast(message.author.id, startedAt)) return undefined;
    const facts = readFacts();
    const rule = facts && ruleFor(facts, question);
    if (!rule) return undefined;
    if (!chime.allowed(message.channelId, startedAt) || !policy.chimes(homeOf(message.channelId), startedAt) || (question.length > ANNOUNCEMENT_LENGTH && isStaff(message))) return undefined;
    if (ruleUsed(rule.id, message.author.id, startedAt)) return undefined;
    log.info("chat heard a rule's keyword", { channelId: message.channelId, factId: rule.id });
    return rule.id;
  }

  /** The Member role read from the server for a DM, per person, and when (#150). */
  const memberships = new Map<string, { member: boolean; at: number }>();
  /**
   * Whether the writer has the Member role, which the site gives linked members (#150): from the
   * message in the server, which carries their roles; for a DM, read from the server, for
   * `MEMBERSHIP_MS`. Unknown, as without `MEMBER_ROLE_ID` or when Discord fails, they aren't.
   */
  async function isMember(message: Message): Promise<boolean> {
    if (!memberRoleId) return false;
    if (message.inGuild()) return message.member?.roles.cache.has(memberRoleId) === true;
    const at = now();
    const known = memberships.get(message.author.id);
    if (known && at - known.at < MEMBERSHIP_MS) return known.member;
    const guild = message.client.guilds.cache.get(guildId);
    if (!guild) return false;
    let member: boolean;
    try {
      // Forced: without the Server Members intent, a cached member's roles may be old.
      member = (await guild.members.fetch({ user: message.author.id, force: true })).roles.cache.has(memberRoleId);
    } catch (error) {
      // Not in the server is an answer; any other failure is asked again next time.
      if (!(error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMember)) {
        log.warn("chat could not read a member's roles", { error });
        return false;
      }
      member = false;
    }
    for (const [id, each] of memberships) if (at - each.at >= MEMBERSHIP_MS) memberships.delete(id);
    memberships.set(message.author.id, { member, at });
    return member;
  }

  /** Whether this member gets a note: only those who may also see it and delete it with /memori. */
  const mayHaveNote = (message: Message) => keepsNotes && (notesOpen || message.member?.permissions.has(PermissionFlagsBits.ManageGuild) === true);
  const keyOf = (channelId: string, userId: string) => `${channelId}:${userId}`;

  /** The display names, nicknames and usernames of the members Discord has cached for the server. */
  function memberNames(message: Message): string[] {
    const members = message.guild?.members.cache;
    if (!members) return [];
    return [...members.values()].flatMap((member) => [member.nickname, member.user.globalName, member.user.username].filter((name): name is string => Boolean(name)));
  }

  /** The community facts, or none when the store fails: the answer goes out without them. */
  function readFacts() {
    try {
      return store.facts();
    } catch (error) {
      log.error("could not read the community memory", { error });
      return undefined;
    }
  }

  /** Keeps a message from a chat channel or thread, the bot's own included, to follow the conversation. */
  function observe(message: Message, where: Where | undefined): boolean {
    if (!reads || !where || where === "dm" || message.system || message.webhookId) return false;
    const self = message.author.id === message.client.user.id;
    if (message.author.bot && !self) return false;
    // What it remembers of a message's media is its placeholder, never the image (#110). Its own message, already
    // kept as it was posted, stays so: Discord sends it back with ids for the names it tagged (#298).
    const text = (self ? buffer.text(message.channelId, message.id) : undefined) ?? withPlaceholders(textOf(message), mediaOf(message));
    if (!text) return false;
    buffer.add(message.channelId, {
      id: message.id,
      author: message.author.id,
      self,
      at: message.createdTimestamp,
      replyTo: message.reference?.messageId ?? undefined,
      text,
    });
    return true;
  }

  /**
   * The first message in a channel or thread since the start fills its memory with the
   * messages before it, from Discord, once (#92): a restart otherwise forgets what was just
   * said. Kept as the chat keeps what it reads, masked and in memory only (ADR 0007).
   */
  async function refill(message: Message, where: Where | undefined): Promise<void> {
    if (!reads || !where || where === "dm") return;
    let reading = refilled.get(message.channelId);
    if (!reading) {
      reading = readEarlier(message, where);
      refilled.set(message.channelId, reading);
    }
    await reading;
  }

  async function readEarlier(message: Message, where: Where): Promise<void> {
    if (!("messages" in message.channel)) return;
    const changed = { deleted: new Set<string>(), edited: new Map<string, string>() };
    changedDuringRefill.set(message.channelId, changed);
    try {
      const earlier = await message.channel.messages.fetch({ limit: REFILL_LIMIT, before: message.id });
      const since = now() - MEMORY_MS;
      let kept = 0;
      for (const old of earlier.values()) if (old.createdTimestamp >= since && !changed.deleted.has(old.id) && observe(old, where)) kept++;
      // What was edited meanwhile keeps its new text; what was deleted never came in.
      for (const [id, text] of changed.edited) buffer.edit(message.channelId, id, text);
      log.info("chat read the channel's last messages", { where, kept });
    } catch (error) {
      // It goes on with what it sees from now on.
      log.warn("could not read the channel's last messages", { where, error });
    } finally {
      changedDuringRefill.delete(message.channelId);
    }
  }

  /** Where the message is, when the chat may answer it there; undefined otherwise. */
  function placeOf(message: Message): Where | undefined {
    if (!message.inGuild()) return message.channel.type === ChannelType.DM && config.dms ? "dm" : undefined;
    if (message.guildId !== guildId) return undefined;
    const at = now();
    if (policy.reads(message.channelId, at)) return "channel";
    const { channel } = message;
    if (!channel.isThread() || !channel.parentId || !policy.reads(channel.parentId, at)) return undefined;
    parents.set(message.channelId, channel.parentId);
    return "thread";
  }

  /** The message as the model may see it, without the bot's own role: mentioning it is mentioning the bot. */
  function textOf(message: Message, botId = message.client.user.id): string {
    const roles = [...message.mentions.roles.values()].filter((role) => role.tags?.botId === botId);
    const content = roles.reduce((text, role) => text.replaceAll(`<@&${role.id}>`, " "), message.content);
    return cleanQuestion(content, botId);
  }

  /** Whether the message mentions the bot's own managed role, which Discord offers when someone types its name. */
  function mentionsBotRole(message: Message): boolean {
    const botId = message.client.user.id;
    return [...message.mentions.roles.values()].some((role) => role.tags?.botId === botId);
  }

  function isForBot(message: Message, where: Where): boolean {
    const botId = message.client.user.id;
    // In a DM every message is for the bot; elsewhere only a mention or a reply to it, its own role counting as a mention.
    return where === "dm" || message.mentions.users.has(botId) || message.mentions.repliedUser?.id === botId || mentionsBotRole(message);
  }

  /** Whether staff answer this DM instead of Gogo, for now. */
  const heldByStaff = (message: Message) => !message.inGuild() && inbox?.takenOver(message.author.id) === true;

  /** Posts a line of code's own as a reply, such as a limit or a failure. */
  async function reply(message: Message, content: string): Promise<void> {
    if (heldByStaff(message)) return;
    const posted: unknown = await message.reply({ content, ...pinging([]), failIfNotExists: false });
    keepOwn(message, idOf(posted), content, message.id);
    if (!message.inGuild()) inbox?.answered(message, idOf(posted), content, message.id);
  }

  /**
   * In a channel it reads, the bot's own message joins what it remembers at once, rather than when
   * Discord sends it back: in the message's channel, or the thread it started on it (#156).
   */
  function keepOwn(message: Message, id: string | undefined, content: string, replyTo: string | undefined, conversation = message.channelId): void {
    if (!reads || !id || message.channel.type === ChannelType.DM) return;
    const text = cleanQuestion(content, message.client.user.id);
    if (text) buffer.add(conversation, { id, author: message.client.user.id, self: true, at: now(), replyTo, text });
  }

  /**
   * Reads the turn's own channel or thread for the model (#156): the messages before the one it
   * answers, its burst's left out, from Discord, when the asker and the bot may both see them
   * there. Masked as the conversation is, by display name, and kept nowhere: they live in this
   * turn's request only. Never throws: what went wrong is the tool's result.
   */
  async function readRecent(message: Message, where: Where, burst: Burst, roster: Roster | undefined, { limit }: ReadInput, signal: AbortSignal): Promise<ToolResult> {
    const superseded: ToolResult = { content: DELIVERY_TEXT.superseded, error: true, end: true };
    if (burst.superseded) return superseded;
    if (!message.inGuild()) return { content: READ_TEXT.failed, error: true };
    const { channel } = message;
    const botId = message.client.user.id;
    let said: Said[];
    try {
      const need = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory;
      const blocked = channel.permissionsFor(message.client.user)?.has(need) !== true ? "bot" : channel.permissionsFor(message.member ?? message.author.id)?.has(need) !== true ? "asker" : undefined;
      if (blocked) {
        log.info("chat could not read the channel", { where, why: blocked });
        return { content: READ_TEXT[blocked], error: true };
      }
      const reading = channel.messages.fetch({ limit: Math.min(READ_LIMIT, limit) + burst.ids.length, before: message.id });
      const stopped = new Promise<undefined>((resolve) => (signal.aborted ? resolve(undefined) : signal.addEventListener("abort", () => resolve(undefined), { once: true })));
      const read = await Promise.race([reading, stopped]);
      if (!read) return burst.superseded ? superseded : { content: READ_TEXT.timedOut, error: true };
      const kept = [...read.values()]
        .filter((old) => !old.system && !burst.ids.includes(old.id))
        .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
        .slice(-limit);
      const other = (old: Message) => old.author.id !== botId && (old.author.bot || old.webhookId !== null);
      const named = await nameSpeakers(message, kept.filter((old) => old.author.id !== botId && !other(old)).map((old) => old.author.id));
      const who = (old: Message) => (old.author.id === botId ? undefined : other(old) ? "bot lain" : named(old.author.id));
      // Named apart from the conversation, someone here may share a name with someone there: then it tags neither (#298).
      for (const old of kept) if (old.author.id !== botId) roster?.also(attribute(who(old) ?? ""), other(old) ? undefined : old.author.id);
      said = kept.flatMap((old) => {
        const text = withPlaceholders(textOf(old, botId), mediaOf(old));
        if (!text) return [];
        const replied = old.reference?.messageId ? kept.find((each) => each.id === old.reference?.messageId) : undefined;
        return [{ speaker: who(old), text, at: old.createdTimestamp, ...(replied ? { replyTo: who(replied) ?? "kamu" } : {}) }];
      });
    } catch (error) {
      log.warn("could not read the channel for the model", { where, error });
      return { content: READ_TEXT.failed, error: true };
    }
    log.info("chat read the channel for the model", { where, asked: limit, read: said.length });
    return { content: readResult(said, where === "thread") };
  }


  /**
   * Starts a public thread on the message being answered, archived after a day of quiet, for long
   * help (#156): the turn's messages go there from then on. Once a turn, in a text channel, never
   * when joining in unasked, and only when the bot may start threads and post in them, and the
   * asker may post in them. The channel keeps a line of the bot's own that points there. Never
   * throws: what went wrong is the tool's result.
   */
  async function startThread(message: Message, where: Where, burst: Burst, deciding: Deciding | undefined, place: Place, { name }: ThreadInput, signal: AbortSignal): Promise<ToolResult> {
    const refused = (content: string, why: string): ToolResult => {
      log.info("chat did not start a thread", { where, why });
      return { content, error: true };
    };
    if (burst.superseded) return { content: DELIVERY_TEXT.superseded, error: true, end: true };
    if (place.thread) return { content: THREAD_TEXT.again };
    if (deciding === "chime") return refused(THREAD_TEXT.chime, "chime");
    if (where === "thread") return refused(THREAD_TEXT.inThread, "thread");
    if (!message.inGuild() || message.channel.type !== ChannelType.GuildText) return refused(THREAD_TEXT.notHere, "channel");
    if (message.hasThread) return refused(THREAD_TEXT.hasThread, "taken");
    const title = cleanQuestion(name.replace(/\s+/g, " "), message.client.user.id).replace(/@(?:everyone|here)/gi, "").slice(0, THREAD_NAME_LIMIT).trim();
    if (!title || /disamarkan\]|@seseorang|@role/.test(title)) return refused(THREAD_TEXT.name, "name");
    const { channel } = message;
    try {
      const bot = channel.permissionsFor(message.client.user);
      const mayStart = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory | PermissionFlagsBits.CreatePublicThreads | PermissionFlagsBits.SendMessagesInThreads;
      if (bot?.has(mayStart) !== true) return refused(THREAD_TEXT.bot, "bot");
      if (channel.permissionsFor(message.member ?? message.author.id)?.has(PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessagesInThreads) !== true) return refused(THREAD_TEXT.asker, "asker");
      const starting = message.startThread({ name: title, autoArchiveDuration: ThreadAutoArchiveDuration.OneDay });
      const stopped = new Promise<undefined>((resolve) => (signal.aborted ? resolve(undefined) : signal.addEventListener("abort", () => resolve(undefined), { once: true })));
      const thread = await Promise.race([starting, stopped]);
      if (!thread) return refused(THREAD_TEXT.failed, "timeout");
      place.thread = { channel: thread, name: title };
      // Its follow-ups count as the channel's, and there's nothing in it from before to read but the
      // question, which it starts with, so a follow-up there sees it before the answer.
      parents.set(thread.id, message.channelId);
      refilled.set(thread.id, Promise.resolve());
      if (reads) buffer.add(thread.id, { id: message.id, author: message.author.id, self: false, at: message.createdTimestamp, replyTo: undefined, text: burst.questions.join("\n") });
      // Its id is the message's own, so the line takes one of its own.
      keepOwn(message, `${thread.id}:thread`, `[thread: ${title}]`, message.id);
      log.info("chat started a thread", { where });
      return { content: THREAD_TEXT.started };
    } catch (error) {
      log.warn("could not start a thread", { where, error });
      return { content: THREAD_TEXT.failed, error: true };
    }
  }

  /**
   * Where a turn posts (#155): the message's own channel, thread or DM and nowhere else, pinging
   * nobody. A quote-reply to the message being answered is a reply to it; to another, a reference.
   * Once the turn started a thread on the message (#156), its messages go there, without a quote:
   * Discord quotes only within a channel. Reactions stay on the channel's messages.
   */
  function outletOf(message: Message, place: Place): Outlet {
    const { channel } = message;
    /** Posts a message or an image (#251) where the turn is, pinging nobody but `pings`, and keeps it as the bot's own line: `kept`. */
    const post = async (body: { content: string } | { files: { attachment: Buffer; name: string }[] }, pings: readonly string[], kept: string, replyTo: string | undefined) => {
      const payload = { ...body, ...pinging(pings) };
      let posted: unknown;
      if (place.thread) {
        posted = await place.thread.channel.send(payload);
        const id = idOf(posted);
        keepOwn(message, id, kept, undefined, place.thread.channel.id);
        return id;
      }
      if (replyTo === message.id) posted = await message.reply({ ...payload, failIfNotExists: false });
      else if ("send" in channel) posted = await channel.send({ ...payload, ...(replyTo ? { reply: { messageReference: replyTo, failIfNotExists: false } } : {}) });
      else throw new Error("the channel takes no messages");
      const id = idOf(posted);
      keepOwn(message, id, kept, replyTo);
      if (!message.inGuild()) {
        if ("content" in body) inbox?.answered(message, id, body.content, replyTo);
        else inbox?.answered(message, id, "", replyTo, body.files.map(({ name }) => ({ name, type: `image/${name.split(".").at(-1) ?? "png"}` })));
      }
      return id;
    };
    return {
      send: (content, replyTo, pings = [], plain = content) => post({ content }, pings, plain, replyTo),
      // From memory: the image is never written anywhere, and nothing keeps it once posted.
      attach: ({ data, name }, replyTo) => post({ files: [{ attachment: data, name }] }, [], IMAGE_MARK, replyTo),
      async react(messageId, emoji) {
        if (messageId === message.id) await message.react(emoji);
        else await channel.messages.react(messageId, emoji);
      },
    };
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
   * Tech League's guide, and a category's guidebook when one is asked for (#207), each undefined when it can't be read:
   * a site released before gdgoc-web#674 answers 404. The client keeps them for the site's five minutes.
   */
  async function readLeague(category: LeagueTrack | undefined): Promise<LeagueRead> {
    const failed = (what: string) => (error: unknown) => {
      log.warn("chat could not read Tech League's guide", { what, kind: error instanceof SiteApiError ? error.kind : undefined, error });
      return undefined;
    };
    const [guide, read] = await Promise.all([
      siteApi?.league().then((answer) => answer.league, failed("guide")),
      category ? siteApi?.leagueCategory(LEAGUE_SLUGS[category]).then((answer) => answer.category, failed("category")) : undefined,
    ]);
    return { ...(guide ? { guide } : {}), ...(category ? { category: { track: category, ...(read ? { read } : {}) } } : {}) };
  }

  /** The member oprec (#158), apart from the lists, so one failing leaves the other. */
  async function readOprec(): Promise<SiteMemberOprec | undefined> {
    if (!siteApi) return undefined;
    try {
      return (await siteApi.memberOprec()).memberOprec;
    } catch (error) {
      log.warn("chat could not read the member oprec", { kind: error instanceof SiteApiError ? error.kind : undefined, error });
      return undefined;
    }
  }

  /**
   * The message they replied to: the bot's, unless it's already among the exchanges the
   * model sees, or their own, which they point at (#92). Masked like a question: it may be an
   * announcement or a /umumkan post, with mentions and whatever staff wrote.
   */
  async function repliedText(message: Message, answers: readonly string[]): Promise<{ text: string; own: boolean; media: Media[] } | undefined> {
    const to = message.mentions.repliedUser?.id;
    const own = to === message.author.id;
    if (!message.reference?.messageId || (to !== message.client.user.id && !own)) return undefined;
    try {
      const replied = await message.fetchReference();
      const text = replied.content.trim();
      const media = mediaOf(replied);
      if ((!text && media.length === 0) || (!own && answers.includes(text) && media.length === 0)) return undefined;
      const cleaned = withPlaceholders(cleanQuestion(text, message.client.user.id), media);
      return cleaned ? { text: cleaned, own, media } : undefined;
    } catch {
      return undefined;
    }
  }

  /** Whether a message without a mention is plainly for someone else, before any request. */
  function forOthers(message: Message): boolean {
    return elsewhere({
      authorId: message.author.id,
      botId: message.client.user.id,
      mentioned: [...message.mentions.users.keys()],
      repliedTo: message.mentions.repliedUser?.id,
      everyone: message.mentions.everyone,
      roles: message.mentions.roles.size - (mentionsBotRole(message) ? 1 : 0),
    });
  }

  /**
   * Asks the model whether a message without a mention is for the bot (#92), quietly: nobody
   * asked, so nobody hears of a limit or a failure. Never while the bot rests, and only while
   * the person and the day could still pay for an answer, unless a draft of theirs, already
   * paid for, could take it. Only `reply` goes on to a full answer.
   */
  async function triage(message: Message, where: Where, startedAt: number, question: string, joinable: boolean): Promise<Triaged | undefined> {
    const pass = (why: string): undefined => {
      log.info("chat let a message pass", { where, why });
      // A message a limit kept from being weighed counts as limited; resting doesn't.
      if (why !== "resting") count(message.channelId, { limited: 1 });
      return undefined;
    };
    if (budget.status(startedAt).restingUntil !== undefined) return pass("resting");
    if (!joinable && !perPerson.allows(message.author.id, startedAt)) return pass("person");
    if (!joinable && !follows.room(startedAt, budget.status(startedAt).requests)) return pass("budget");
    if (!triages.take(message.author.id, message.channelId, startedAt)) return pass("triage");
    const seen = buffer.recent(message.channelId, startedAt - MEMORY_MS).filter((other) => other.id !== message.id).slice(-TRIAGE_CONTEXT);
    const [named, replied] = await Promise.all([nameSpeakers(message, [message.author.id, ...seen.filter((other) => !other.self).map((other) => other.author)]), repliedText(message, [])]);
    const replyTo = message.reference?.messageId ? seen.find((other) => other.id === message.reference?.messageId) : undefined;
    // Joining in is offered only where code allows it now, never on what reads as a staff announcement,
    // and never between two people taking turns (#119).
    const mayChime =
      chime.allowed(message.channelId, startedAt) &&
      policy.chimes(homeOf(message.channelId), startedAt) &&
      !(question.length > ANNOUNCEMENT_LENGTH && isStaff(message)) &&
      !twoTalking([...seen.map((other) => ({ author: other.self ? undefined : other.author, at: other.at })), { author: message.author.id, at: startedAt }], startedAt);
    const request = buildTriage({
      chime: mayChime,
      name: message.client.user.displayName,
      context: seen.map((other) => sayIt(other, seen, named)),
      asker: named(message.author.id),
      question,
      at: startedAt,
      replyTo: replyTo && (replyTo.self ? "kamu" : replyTo.author === message.author.id ? OWN_MESSAGE : named(replyTo.author)),
      // Already among the messages it sees, it needn't come twice.
      ...(replied && !replyTo ? { repliedTo: replied.text, repliedFrom: replied.own ? OWN_MESSAGE : undefined } : {}),
    });
    let result: ModelAnswer;
    try {
      result = await model.answer(request, { signal: stopping.signal });
      count(message.channelId, spent(result));
    } catch (error) {
      if (stopping.signal.aborted) return undefined;
      if (!(error instanceof ModelError)) throw error;
      log.warn("the model did not triage", { where, kind: error.kind, status: error.status, error });
      if (error.kind === "quota") budget.rest(error, now());
      return undefined;
    }
    const decision = triaged(result.text, mayChime);
    // From here, no other attempt in the channel until this one ends, and a little after.
    if (decision.kind === "chime") chime.attempt(message.channelId, startedAt);
    // A message for the bot: someone is talking to it again, so it may chime in later.
    if (decision.kind === "reply") chime.heard(message.channelId);
    log.info("chat triaged", { where, decision: decision.kind, chime: mayChime || undefined, ms: now() - startedAt, promptTokens: result.promptTokens, answerTokens: result.answerTokens, model: result.model });
    return decision;
  }

  /**
   * Charges a new burst's limits, once (#92): for a message for the bot, saying so when one
   * is reached; for one triage judged is for it, quietly. False when refused.
   */
  async function pay(message: Message, where: Where, addressed: boolean, startedAt: number, question: string, chiming = false): Promise<boolean> {
    const paid = await charge(message, where, addressed, startedAt, question, chiming);
    if (!paid) count(countedAt(message), { limited: 1 });
    return paid;
  }

  async function charge(message: Message, where: Where, addressed: boolean, startedAt: number, question: string, chiming: boolean): Promise<boolean> {
    const name = message.client.user.displayName;
    if (!addressed) {
      // Quietly: nobody asked, so nobody is told to slow down or that the bot rests.
      // Joining in is the bot's choice, so it doesn't spend the writer's day (#119).
      if (!chiming && !perPerson.allows(message.author.id, startedAt)) {
        log.info("chat let a message pass", { where, why: "person" });
        return false;
      }
      if (!follows.take(message.author.id, message.channelId, startedAt, budget.status(startedAt).requests)) {
        log.info("chat let a message pass", { where, why: "budget" });
        return false;
      }
      const spend = budget.spend(startedAt);
      if (!spend.ok) {
        log.info("chat let a message pass", { where, why: spend.reason });
        return false;
      }
      if (!chiming) perPerson.count(message.author.id, startedAt);
      return true;
    }

    // A mention alone asks for nothing new: over a limit it stays quiet rather than say so.
    const bare = question === BARE_MENTION;
    const say = linesFor(question);
    const allowance = limits.take(message.author.id, message.channelId, startedAt);
    if (!allowance.ok) {
      log.info("chat limited", { where, scope: allowance.scope, notified: allowance.notify && !bare });
      if (allowance.notify && !bare) await reply(message, allowance.scope === "person" ? say.slowDown : say.busy);
      return false;
    }
    if (!perPerson.allows(message.author.id, startedAt)) {
      const notify = perPerson.tell(message.author.id, startedAt);
      log.info("chat limited", { where, scope: "day", notified: notify });
      if (notify) await reply(message, say.enoughToday(name));
      return false;
    }
    const spend = budget.spend(startedAt);
    if (!spend.ok) {
      log.info("chat resting", { where, reason: spend.reason, until: new Date(spend.until).toISOString() });
      await reply(message, spend.reason === "daily" ? say.restingToday(name) : say.resting(name));
      return false;
    }
    perPerson.count(message.author.id, startedAt);
    return true;
  }

  /**
   * The writer's burst that a new message may join. One being posted, or full at
   * `BURST_LIMIT`, is waited for first, so the next starts only once it has answered and its
   * exchange is kept.
   */
  async function joinable(key: string): Promise<Burst | undefined> {
    for (;;) {
      const burst = bursts.get(key);
      if (!burst || burst.superseded) return undefined;
      if (!burst.posting && burst.questions.length < BURST_LIMIT) return burst;
      await burst.done;
    }
  }

  /** Sets a draft aside: its request is aborted and its wait ends. */
  function supersede(burst: Burst): void {
    burst.superseded = true;
    burst.controller.abort();
    burst.wake?.();
  }

  /**
   * Drops the turn answering any of these messages, once edited or deleted (#155), even while it
   * posts: what it already said stays, and nothing more goes out.
   */
  function drop(ids: readonly string[], why: "edited" | "deleted"): void {
    for (const burst of bursts.values()) {
      if (burst.superseded || !burst.ids.some((id) => ids.includes(id))) continue;
      supersede(burst);
      log.info("chat dropped a draft", { why });
    }
  }

  /**
   * The bot's typing indicator while it composes words it will post, sent again every
   * `TYPING_REPEAT_MS` until stopped. Never while it only decides.
   */
  function typingIn(message: Message, place: Place): Typing {
    let timer: NodeJS.Timeout | undefined;
    const send = () => {
      const channel: TextBasedChannel = place.thread?.channel ?? message.channel;
      void ("sendTyping" in channel ? channel.sendTyping().catch(() => undefined) : undefined);
    };
    return {
      start() {
        if (timer) return;
        send();
        timer = setInterval(send, TYPING_REPEAT_MS);
        timer.unref();
      },
      stop() {
        clearInterval(timer);
        timer = undefined;
      },
    };
  }

  /**
   * Waits while the writer is still typing after their message: until `TYPING_STALE_MS`
   * after their last typing event, at most `HOLD_CAP_MS` after the message. False when a later
   * message of theirs took over, so this draft is dropped, or `signal` ended the wait.
   */
  async function settle(message: Message, burst: Burst, startedAt: number, signal?: AbortSignal): Promise<boolean> {
    for (;;) {
      if (burst.superseded || signal?.aborted) return false;
      const last = typed.get(keyOf(message.channelId, message.author.id));
      const at = now();
      if (last === undefined || last <= message.createdTimestamp || at - last >= TYPING_STALE_MS || at - startedAt >= HOLD_CAP_MS) break;
      const until = Math.min(last + TYPING_STALE_MS, startedAt + HOLD_CAP_MS);
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", wake);
          resolve();
        };
        const timer = setTimeout(wake, until - at);
        timer.unref();
        burst.wake = wake;
        signal?.addEventListener("abort", wake, { once: true });
      });
    }
    burst.posting = true;
    return true;
  }

  /**
   * Keeps the note the model wrote, cleaned and with its DM lines handled in code, or forgets
   * it when nothing is left. Not when /memori changed their memory since `startedAt`. True
   * when a note was saved: for someone with no row, their "ingat …" turned memory on, as `manual`.
   */
  function keepNote(message: Message, where: Where, written: string | undefined, previous: string | undefined, hadRow: boolean, startedAt: number, forgetAll: boolean): boolean {
    if (written === undefined) return false;
    if ((notesChangedAt.get(message.author.id) ?? -Infinity) >= startedAt) {
      log.info("member note dropped", { where, why: "changed meanwhile" });
      return false;
    }
    const at = now();
    try {
      const note = cleanNote(mergeNote(written, previous, where === "dm", forgetAll), message.client.user.id);
      if (!note) {
        if (hadRow) store.clearNote(message.author.id);
        log.info("member note cleared", { where });
        return false;
      }
      store.saveNote(message.author.id, note, at);
      log.info("member note saved", { where, length: note.length, first: !hadRow });
      return true;
    } catch (error) {
      log.error("could not keep the member's note", { error });
      return false;
    }
  }

  /** An emoji or silence, as the model chose; a reply is posted by `ask`. */
  async function act(message: Message, where: Where, decision: Exclude<Decision, { kind: "reply" }>, logged: Record<string, unknown>): Promise<void> {
    if (decision.kind === "silent") {
      log.info("chat stayed silent", { where, why: decision.why, ...logged });
      return;
    }
    await message.react(decision.emoji).catch((error: unknown) => log.warn("could not react", { where, error }));
    count(countedAt(message), { reactions: 1 });
    log.info("chat reacted", { where, emoji: decision.emoji, ...logged });
  }

  /**
   * Composes the answer. The bot shows itself typing only once it knows it will post words
   * (#108): at once for a message for it, which nearly always gets words; for one triage judged
   * is for it, once a message is on its way (#155).
   */
  async function ask(message: Message, where: Where, startedAt: number, question: string, deciding: Deciding | undefined, burst: Burst): Promise<void> {
    const place: Place = {};
    const typing = typingIn(message, place);
    if (!deciding) typing.start();
    const cleanup: (() => void)[] = [];
    try {
      await compose(message, where, startedAt, question, deciding, burst, typing, cleanup, place);
    } finally {
      for (const done of cleanup) done();
      typing.stop();
    }
  }

  async function compose(message: Message, where: Where, startedAt: number, question: string, deciding: Deciding | undefined, burst: Burst, typing: Typing, cleanup: (() => void)[], place: Place): Promise<void> {
    const followed = deciding === "unprompted" ? true : undefined;
    const name = message.client.user.displayName;
    const say = linesFor(question);
    const conversation = message.channelId;
    // Only the asker's own note, and only where the note tool is available (#100). In a
    // public channel without its DM lines; the tool only when their mode and message allow it.
    const notes = mayHaveNote(message);
    const kept = notes ? store.memberNote(message.author.id) : undefined;
    const mode: NoteMode = kept?.mode ?? "mati";
    const instruction = noteInstruction(question, name.split(/\s+/)[0]);
    const writable = notes && mayWrite(mode, instruction);
    // What the channel said lately, when the bot reads it, but the burst it answers; the stored exchanges from before that.
    const seen = buffer.recent(conversation, startedAt - MEMORY_MS).filter((other) => !burst.ids.includes(other.id));
    const turns = store.chatTurns(conversation, startedAt - MEMORY_MS, HISTORY_TURNS).filter((turn) => turn.askedAt < (seen[0]?.at ?? Infinity));
    const said = [...turns.map((turn) => turn.answer), ...seen.filter((other) => other.self).map((other) => other.text)];
    const [read, oprec, repliedTo, named, member] = await Promise.all([
      readSite(),
      readOprec(),
      repliedText(message, said),
      nameSpeakers(message, [...turns.map((turn) => turn.speaker), ...seen.filter((other) => !other.self).map((other) => other.author)]),
      isMember(message),
    ]);
    // The burst's images and the replied-to message's, fetched small for this request only, where the provider has tools (#110).
    const images = usesTools(config.provider) ? await fetchImages([...burst.media, ...(repliedTo?.media ?? [])], fetchImage) : [];
    const facts = keepsFacts ? readFacts() : undefined;
    const teacher = teacherOf(message, where);
    // A taught rule this message calls up: once a day per person, never for someone who asked not to be teased (#127 review).
    const optedOut = noRoast(message.author.id, startedAt);
    const called = facts && where !== "dm" ? ruleFor(facts, question) : undefined;
    const usedRule = called && called.id !== burst.keywordRule && (optedOut || ruleUsed(called.id, message.author.id, startedAt)) ? called.id : undefined;
    // The creator's own messages are marked, so the model knows when they're in the conversation (#155).
    const byCreator = (id: string) => creatorId !== undefined && id === creatorId;
    const history = turns.map((turn) => ({ speaker: named(turn.speaker), question: turn.question, answer: turn.answer, ...(byCreator(turn.speaker) ? { creator: true } : {}) }));
    // Short ids the model quote-replies and reacts by (#155): never Discord's.
    const targets = new Map<string, string>();
    const refOf = (id: string) => {
      if (!usesTools(config.provider)) return {};
      const ref = `m${targets.size + 1}`;
      targets.set(ref, id);
      return { ref };
    };
    const context = seen.map((other) => ({ ...sayIt(other, seen, named), ...(other.self ? {} : refOf(other.id)), ...(!other.self && byCreator(other.author) ? { creator: true } : {}) }));
    const channels = options.channels?.();
    // A quiet channel gets short answers, and no emoji in place of an answer nobody asked for; a lively
    // one, joining in, an emoji rather than silence (#129).
    const liveliness = where === "dm" ? "normal" : policy.liveliness(homeOf(message.channelId), startedAt);
    const quiet = liveliness === "quiet";
    // Only for someone who asked: never when joining in unasked (#251).
    const drawing = imageCaps !== undefined && deciding !== "chime";
    // The same for web search (#269), for everyone unless CHAT_SEARCH_MEMBERS_ONLY leaves out who has no Member role.
    const searching = searchCaps !== undefined && deciding !== "chime";
    const searchAllowed = config.webSearch?.membersOnly !== true || member;
    const request = buildRequest({
      short: quiet,
      lively: liveliness === "lively",
      name,
      siteUrl,
      knowledge,
      channels,
      site: read,
      oprec,
      now: startedAt,
      history,
      context,
      reads,
      triages: config.triageDailyLimit > 0,
      provider: config.provider,
      limits: { perPerson: config.userDailyLimit, daily: config.dailyLimit },
      dmInbox: inbox !== undefined,
      decides: deciding,
      asker: named(message.author.id),
      member,
      // Off for everyone once the provider refused web search for good (#211).
      web: model.searchesWeb?.() === false ? false : config.web,
      question,
      ...refOf(message.id),
      askerIsCreator: byCreator(message.author.id),
      creatorId,
      english: isEnglish(question),
      images,
      drawing,
      ...(searching ? { searching: searchAllowed ? "on" : "members" } : {}),
      repliedTo: repliedTo?.text,
      repliedFrom: repliedTo?.own ? named(message.author.id) : undefined,
      memory: notes ? { mode, note: where === "dm" ? kept?.note : publicNote(kept?.note), dm: where === "dm", tool: writable } : undefined,
      // Learned only from the channels, never from a DM (#118).
      // With the site to search, the prompt carries part of the memory and search_memory the rest (#159).
      community: facts && { facts, tool: where !== "dm", teacher: teacher !== undefined, staff: teacher?.as === "staff", search: siteApi !== undefined },
      keywordRule: deciding === "chime" && !optedOut ? burst.keywordRule : undefined,
      noRoast: optedOut,
      ruleUsed: usedRule,
    });
    // A teacher may teach rules; their facts are a member's like anyone's (#127 review).
    // Names a fact may not hold: everyone the chat sees here, and the members Discord has cached.
    const speakers = [...turns.map((turn) => turn.speaker), ...seen.filter((other) => !other.self).map((other) => other.author)];
    const names = [...new Set([...speakers.map(named), ...memberNames(message)])];
    // The creator's mention survives cleaning; only a message of the model's own may tag them (#155).
    // The pages the web brought back this turn may be cited too, as they arrive (#157).
    const cited = new Set<string>();
    const allowed = allowedLinks(siteUrl, knowledge, read, channels);
    // It grows if `read_site` reads the site again (#158).
    const given = new Set(allowed.links);
    const links = { ...allowed, links: given, cited, ...(creatorId ? { users: new Set([creatorId]) } : {}) };
    const cite = (found: readonly string[]) => found.forEach((link) => cited.add(citedKey(link)));
    // Whom a message of the model's own may tag by name (#298): the asker and the speakers above, never
    // when joining in unasked, and not in a DM, where there's no one else.
    const creatorMember = creatorId === undefined ? undefined : message.guild?.members.cache.get(creatorId);
    const roster =
      where === "dm" || deciding === "chime"
        ? undefined
        : createRoster({
            people: [...new Set([...speakers, message.author.id])].map((id) => ({ id, name: attribute(named(id)) })),
            creatorId,
            reserved: [name, name.split(/\s+/)[0] ?? name, CREATOR.name, ...(creatorMember ? [displayName(creatorMember, creatorMember.user) ?? CREATOR.name] : [])],
            others: names,
            clean: (text) => cleanAnswer(text, allowed),
          });
    /**
     * `read_site` (#158): what the turn read of the site, its links already allowed; read again if that
     * failed, and what comes back allowed then. Never throws.
     */
    let site = read;
    const readSiteFor = async ({ topic, category }: SiteInput): Promise<ToolResult> => {
      // Tech League's guide, its guidebooks and templates, only when the question is about Tech League (#207).
      const reading = topic === "tech_league" ? readLeague(category) : undefined;
      if (!site) {
        site = await readSite();
        if (site) for (const link of allowedLinks(siteUrl, knowledge, site).links) given.add(link);
      }
      const league = await reading;
      log.info("chat read the site for the model", { where, topic, ...(category ? { category } : {}), read: site !== undefined, ...(league ? { guide: league.guide !== undefined, guidebook: league.category?.read !== undefined } : {}) });
      const result = siteResult(topic, site, now(), siteUrl, league);
      // Its links, the guidebooks and templates among them, may be given for the rest of the turn.
      if (league) for (const link of linksIn(result.content)) given.add(normalize(link));
      return result;
    };
    /**
     * `search_memory` (#159): the site's matches, each with the store's number for it. A query that
     * names someone here is refused; a site or Voyage that fails is a plain result. Never throws.
     */
    const searchMemoryFor = async ({ query }: SearchInput): Promise<ToolResult> => {
      if (namesIn(query, names)) return { content: "Tidak dicari: tulis yang dicari tanpa nama orang.", error: true };
      let found: SiteMemorySearch | undefined;
      try {
        found = await siteApi?.searchMemory(query);
      } catch (error) {
        log.warn("chat could not search the memory", { where, kind: error instanceof SiteApiError ? error.kind : undefined, error });
      }
      // Counts only: never the query or what it found.
      log.info("chat searched the memory for the model", { where, found: found?.matches.length, meaning: found?.meaning });
      return memoryResult(found, (siteId) => {
        try {
          return store.factBySiteId(siteId)?.id;
        } catch {
          return undefined;
        }
      });
    };
    const search = facts && siteApi ? { search: searchMemoryFor } : {};

    // A chime-in takes its slot before it shows typing or reacts, and only if none came first in the
    // channel meanwhile; a turn that then shows nothing gives the slot back (#119).
    let giveBack: (() => void) | undefined;
    let claimed: boolean | undefined;
    const claim = () => {
      if (claimed !== undefined) return claimed;
      giveBack = deciding === "chime" ? chime.claim(message.channelId, now()) : () => undefined;
      claimed = giveBack !== undefined;
      if (!claimed) log.info("chat dropped a draft", { where, chime: true, why: "chimed" });
      return claimed;
    };
    const signal = burst.controller.signal;
    const delivery = createDelivery({
      outlet: outletOf(message, place),
      targets,
      answering: message.id,
      heardAt: startedAt,
      current: () => !burst.superseded && !stopping.signal.aborted && !heldByStaff(message),
      links,
      compactCode: exosaiShaped(config.provider),
      fetches: config.provider === "anthropic",
      lock: (waiting) => locks.acquire(conversation, waiting),
      ready: (waiting) => settle(message, burst, startedAt, waiting),
      claim,
      noReactions: quiet && deciding ? QUIET_NO_REACTIONS : undefined,
      creator: creatorId ? { id: creatorId, name: CREATOR.name } : undefined,
      roster,
      // Never when joining in unasked, and not again soon where it just did (#155, #298).
      mayTag: (id) => deciding !== "chime" && (taggedAt.get(keyOf(conversation, id)) ?? -Infinity) <= now() - TAG_COOLDOWN_MS,
      tagged: (id) => taggedAt.set(keyOf(conversation, id), now()),
      typing,
      now,
      wait,
    });
    // Once the turn is over, whatever happened: a chime-in that showed nothing gives its slot back, and the channel is let go.
    cleanup.push(() => {
      if (!delivery.acted()) giveBack?.();
      delivery.close();
    });
    // The burst paid for the first request. Reserve each extra one before it goes out, even
    // when the next response fails. A chime never spends the writer's personal allowance.
    const spendRound = () => {
      const at = now();
      const personal = deciding !== "chime";
      if (personal && !perPerson.allows(message.author.id, at)) throw new RoundLimit(say.enoughToday(name));
      const spend = budget.spend(at);
      if (!spend.ok) throw new RoundLimit(spend.reason === "daily" ? say.restingToday(name) : say.resting(name));
      if (personal) perPerson.count(message.author.id, at);
      limits.note(at);
    };
    const answering = {
      signal,
      ...(exosaiShaped(config.provider) ? { spendRound } : {}),
      scope: { asker: message.author.id, channel: message.channelId },
      remember: (edit: MemoryEdit) => remember(edit, { botId: message.client.user.id, names, asker: message.author.id, teacher, at: countedAt(message) }, burst),
      actions: {
        ...delivery.actions,
        site: readSiteFor,
        ...search,
        // Only a channel or a thread has messages to read (#156); in a DM the exchanges are all there already.
        ...(where === "dm"
          ? {}
          : {
              read: (input: ReadInput, waits: AbortSignal) => readRecent(message, where, burst, roster, input, waits),
              thread: (input: ThreadInput, waits: AbortSignal) => startThread(message, where, burst, deciding, place, input, waits),
            }),
        ...(imageCaps && drawing
          ? {
              image: createImageActions({
                caps: imageCaps,
                asker: message.author.id,
                member,
                // The asker's own picture in this message, the only one an edit may start from: never someone else's.
                reference: async () => {
                  const [own] = await fetchImages(burst.media.filter((media) => media.kind === "image").slice(0, 1), fetchImage);
                  return own && `data:${own.mediaType};base64,${own.data}`;
                },
                post: (image, waits) => delivery.image(image, waits),
                log,
                now,
              }),
            }
          : {}),
        ...(searchCaps && searching ? { web: createSearchActions({ caps: searchCaps, asker: message.author.id, allowed: searchAllowed, names, cite, log, now }) } : {}),
      },
      cite,
    };

    /**
     * Keeps what the turn delivered, and only that (#155): its messages as the exchange the next
     * question sees, the note once something was said, and the counts. A turn that said nothing
     * keeps nothing; its messages join the writer's next burst, as a draft's always did.
     */
    const commit = async (result: ModelAnswer | undefined, logged: Record<string, unknown>) => {
      const { messages, reactions } = delivery.delivered();
      if (reactions.length > 0) {
        count(countedAt(message), { reactions: reactions.length });
        log.info("chat reacted", { where, emoji: reactions.map((each) => each.emoji).join(""), followed, chime: deciding === "chime" || undefined, ...logged });
      }
      if (messages.length === 0) return;
      const answer = messages.map((each) => each.text).join("\n\n");
      count(countedAt(message), deciding === "chime" ? { chimeIns: 1 } : { answers: 1 });
      const pinged = messages.flatMap((each) => each.pinged ?? []);
      const tagged = pinged.filter((id) => id !== creatorId).length;
      if (tagged < pinged.length) log.info("chat tagged its creator", { where });
      if (tagged > 0) log.info("chat tagged people", { where, tagged });
      try {
        // An answer in a thread it started is that thread's exchange (#156).
        store.addChatTurn({ conversation: place.thread?.channel.id ?? conversation, speaker: message.author.id, askedAt: startedAt, question, answer }, HISTORY_TURNS);
        // The facts the answer drew on start their 90 days again (#118).
        if (facts) store.touchFacts(usedFacts(facts, `${question}\n${answer}`), startedAt);
      } catch (error) {
        // Answered all the same; the next question just won't see this one.
        log.error("could not keep the chat's exchange", { error });
      }
      const noted = writable && result ? keepNote(message, where, result.note, kept?.note, kept !== undefined, startedAt, instruction === "forget-all") : false;
      // Someone whose memory was off asked to be remembered: it's on now, and they're told how to see it (#100).
      if (noted && !kept) await delivery.say(say.notedFirst, undefined, signal);
      const web = webLogged(result, [...names, named(message.author.id)]);
      if (web.named) log.warn("a web query held a name or a Discord id", { where });
      log.info("chat answered", {
        where,
        followed,
        chime: deciding === "chime" || undefined,
        images: images.length || undefined,
        channelId: where === "dm" ? undefined : message.channelId,
        ms: now() - startedAt,
        messages: messages.length,
        replies: messages.filter((each) => each.replyTo !== undefined && each.replyTo !== message.id).length || undefined,
        finishReason: result?.finishReason,
        promptTokens: result?.promptTokens,
        cacheReadTokens: result?.cacheReadTokens,
        answerTokens: result?.answerTokens,
        model: result?.model,
        fallback: result?.fallback,
        thoughtTokens: result?.thoughtTokens,
        searches: web.searches,
        reads: web.reads,
        webErrors: web.errors,
        ...logged,
      });
    };

    const limited = async (error: RoundLimit) => {
      if (delivery.acted()) await commit(undefined, { stopped: true });
      else if (!deciding && !burst.superseded) await reply(message, error.message);
    };
    let result: ModelAnswer;
    try {
      result = await model.answer(request, answering);
      count(countedAt(message), spent(result));
      lastModel = result.model ?? config.models[0];
      lastFallback = result.fallback;
    } catch (error) {
      if (error instanceof RoundLimit) return limited(error);
      // What went out before it failed stays said, and kept, with no failure line after it (#155).
      if (delivery.acted()) {
        if (error instanceof ModelError && error.kind === "quota") budget.rest(error, now());
        if (error instanceof ModelError) log.warn("the model stopped after acting", { where, followed, kind: error.kind, error });
        else log.error("chat failed after acting", { where, followed, error });
        await commit(undefined, { stopped: true });
        return;
      }
      // A later message of theirs took over: its answer covers this one.
      if (burst.superseded) return;
      if (!(error instanceof ModelError)) throw error;
      log.warn("the model did not answer", { where, followed, kind: error.kind, status: error.status, error });
      if (error.kind === "quota") {
        const until = budget.rest(error, now());
        log.warn("chat resting after a quota error", { until: new Date(until).toISOString(), daily: error.daily });
        // Only someone who asked hears of it: never a message without a mention, joined in or not.
        if (!deciding) await reply(message, error.daily ? say.restingToday(name) : say.resting(name));
      } else if (!deciding) {
        // Overload and slowness pass in a minute or two; say so rather than that something broke.
        const text = error.kind === "blocked" ? say.blocked : error.kind === "unavailable" || error.kind === "timeout" ? say.overloaded : say.failed;
        await reply(message, text);
      }
      return;
    }
    // Tool errors already go back to the model. A plain reply gets at most one paid rewrite.
    const canRetry = !deciding && !delivery.acted() && result.note === undefined && !burst.superseded;
    const retryCode = canRetry && exosaiShaped(config.provider) && result.text.includes("```") && cleanAnswer(result.text, links) === INCOMPLETE_CODE;
    if (canRetry && (retryCode || (!result.finished && decide(result.text).kind !== "reply"))) {
      const last = request.turns.at(-1) ?? { role: "user" as const, text: "" };
      const hint = retryCode ? DELIVERY_TEXT.incompleteCode : "Pesan ini untukmu: balas dengan kata-kata, jangan diam dan jangan hanya emoji.";
      const again = { ...request, turns: [...request.turns.slice(0, -1), { ...last, text: `${last.text}\n(${hint})` }] };
      log.info(retryCode ? "chat asked for compact code" : "chat asked again for words", { where });
      try {
        if (answering.spendRound) answering.spendRound();
        else budget.note(startedAt);
        const retried = await model.answer(again, answering);
        count(countedAt(message), spent(retried));
        result = { ...retried, requests: (retried.requests ?? 1) + (result.requests ?? 1) - 1 };
      } catch (error) {
        if (burst.superseded && !delivery.acted()) return;
        if (error instanceof RoundLimit) return limited(error);
        if (!(error instanceof ModelError)) throw error;
        if (error.kind === "quota") budget.rest(error, now());
        log.warn("the model did not answer", { where, kind: error.kind, status: error.status, error });
      }
    }
    // Providers without advance reservations report their extra requests with the answer.
    if (!answering.spendRound) {
      for (let extra = (result.requests ?? 1) - 1; extra > 0; extra--) budget.note(startedAt);
    }
    const usage = { model: result.model, ms: now() - startedAt, promptTokens: result.promptTokens, thoughtTokens: result.thoughtTokens };
    // The model's own messages are the answer; text after them, or after finish_turn, is not for anyone (#155).
    const logged = delivery.delivered().messages.length > 0 || burst.superseded ? { finished: result.finished } : await speak(result, usage);
    await commit(result, logged ?? {});

    /**
     * The model's plain text when it sent no message, as one message, or the fixed line: in a
     * channel the model decided first, a reply, an emoji, or silence, which is never posted.
     * Undefined when nothing was said.
     */
    async function speak(result: ModelAnswer, usage: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
      // Only the model's words, or a line that says what was done with the note.
      const forgetting = instruction === "forget" || instruction === "forget-all" || result.note === "";
      const noteLine = result.note !== undefined && writable ? (forgetting ? say.forgot : say.noted) : "";
      // The model's words even after finish_turn, when it sent no message (#155): one that writes its answer and then
      // finishes still answers. Joining in unasked, words beside finish_turn are its own aside, never posted.
      const spoken = (result.finished && deciding === "chime" ? "" : result.text) || noteLine;
      const read = decide(spoken);
      // Words for a message for the bot, the fixed line if none came; for one triage judged is for it, words or an emoji, never silence.
      // Joining in, silence is a choice too (#119). Once the model reacted or finished, it chose already.
      const wave: Decision = quiet ? { kind: "silent", why: "empty" } : { kind: "react", emoji: "👋" };
      const chose = delivery.acted() || result.finished === true;
      const chosen: Decision = chose
        ? read.kind === "reply"
          ? read
          : { kind: "silent", why: "chosen" }
        : deciding === "chime"
          ? read
          : deciding
            ? read.kind === "silent"
              ? wave
              : read
            : read.kind === "reply"
              ? read
              : { kind: "reply", text: say.here };
      const decision: Decision = quiet && deciding && chosen.kind === "react" ? { kind: "silent", why: "quiet" } : chosen;
      if (burst.superseded) return undefined;
      if (decision.kind === "silent") {
        if (!delivery.acted()) await act(message, where, decision, { followed, chime: deciding === "chime" || undefined, finished: result.finished, ...usage });
        return undefined;
      }
      // An emoji goes at once; words wait until the writer has finished.
      if (decision.kind === "react") {
        const emoji = REACTIONS.find((each) => each === decision.emoji);
        if (emoji) await delivery.actions.react({ emoji }, signal);
        return { ...usage };
      }
      // An answer cut by the token limit says so, rather than stop mid-sentence without a sign.
      const raw = result.finishReason === "MAX_TOKENS" ? `${decision.text}…` : decision.text;
      const cleaned = cleanAnswer(raw, links);
      // Nothing left after cleaning: an emoji for a message without a mention, the short refusal otherwise.
      if (!cleaned && deciding === "chime") {
        await act(message, where, { kind: "silent", why: "empty" }, { chime: true, ...usage });
        return undefined;
      }
      if (!cleaned && followed) {
        if (wave.kind === "react" && !delivery.acted()) await delivery.actions.react({ emoji: "👋" }, signal);
        else await act(message, where, { kind: "silent", why: "empty" }, { followed, why: "empty", ...usage });
        return { why: "empty", ...usage };
      }
      const text = cleaned === WITHHELD ? say.withheld : cleaned === INCOMPLETE_CODE ? say.incompleteCode : (cleaned ?? say.blocked);
      if (!(await delivery.say(text, message.id, signal))) {
        if (claimed !== false) log.info("chat dropped a draft", { where, followed, why: "next message" });
        return undefined;
      }
      return { changed: text !== decision.text, untagged: "untagged" in decision ? decision.untagged : undefined };
    }
  }

  /**
   * Whether the message gets words, and the burst they cover: a message for the bot, or one
   * triage judged is for it, joins the writer's draft not yet posted, which already paid its
   * limits; otherwise it pays for a burst of its own. A message refused leaves the draft as it
   * was. An emoji or silence from triage ends it there.
   */
  async function admit(message: Message, where: Where, key: string, forBot: boolean): Promise<Burst | undefined> {
    const startedAt = now();
    // A mention alone still asks something: what they wrote before, or just hello.
    const media = mediaOf(message);
    const question = withPlaceholders(textOf(message), media) || BARE_MENTION;
    let chiming = false;
    // A taught rule's keyword brings the bot in without triage, as a chime-in (#127).
    const rule = forBot ? undefined : keywordRule(message, startedAt, question);
    if (rule !== undefined) chiming = true;
    else if (!forBot) {
      const decision = await triage(message, where, startedAt, question, (await joinable(key)) !== undefined);
      if (!decision) return undefined;
      chiming = decision.kind === "chime";
      if (decision.kind !== "reply" && decision.kind !== "chime") {
        await act(message, where, decision, { triage: true });
        return undefined;
      }
    }
    /** An attempt to join in that ends here, without a burst. */
    const drop = () => {
      if (chiming) chime.ended(message.channelId);
      return undefined;
    };
    if (stopping.signal.aborted) return drop();
    // Any exchange with the bot keeps their note another 90 days, posted or not.
    if (mayHaveNote(message)) store.touchNote(message.author.id, startedAt);
    const before = await joinable(key);
    const addressed = forBot || (before?.addressed ?? false);
    if (!before && !(await pay(message, where, addressed, startedAt, question, chiming))) return drop();
    // A redraft is a new request: it counts in the day's, and none while resting or at the day's cap, where the draft stands.
    if (before && !budget.spend(startedAt).ok) {
      log.info("chat let a message pass", { where, why: "redraft" });
      return drop();
    }
    // It also counts in the minute's requests for everyone, though the person's limits were paid once.
    if (before) limits.note(startedAt);
    if (before) supersede(before);
    let done = () => {};
    const burst: Burst = {
      questions: [...(before?.questions ?? []), question],
      ids: [...(before?.ids ?? []), message.id],
      media: [...(before?.media ?? []), ...media],
      addressed,
      // Still joining in only while every message of the burst was a chime-in.
      chime: !addressed && chiming && (before?.chime ?? true),
      keywordRule: rule ?? before?.keywordRule,
      controller: new AbortController(),
      superseded: false,
      posting: false,
      done: new Promise<void>((resolve) => (done = resolve)),
    };
    bursts.set(key, burst);
    finish.set(burst, done);
    return burst;
  }

  /** Answers the burst, replying to its last message. */
  async function run(message: Message, where: Where, key: string, burst: Burst): Promise<void> {
    const startedAt = now();
    // In a DM every message is for the bot and gets words; in a channel the model's first line decides.
    const deciding: Deciding | undefined = burst.addressed ? undefined : burst.chime ? "chime" : "unprompted";
    try {
      await ask(message, where, startedAt, burst.questions.join("\n"), deciding, burst);
    } catch (error) {
      log.error("chat failed", { where, followed: burst.addressed ? undefined : true, error });
      // Nobody asked a message without a mention, so nobody hears of its failure.
      if (burst.addressed && !burst.superseded) await reply(message, linesFor(burst.questions.join("\n")).failed).catch(() => undefined);
    } finally {
      if (burst.chime) chime.ended(message.channelId);
      if (bursts.get(key) === burst) bursts.delete(key);
      finish.get(burst)?.();
      finish.delete(burst);
    }
  }

  return {
    async handle(message: Message): Promise<void> {
      const where = placeOf(message);
      await refill(message, where);
      observe(message, where);
      if (message.author.bot || message.system || message.webhookId) return;
      // Without the message content intent, a message that isn't for the bot arrives without text.
      // A message with only an image, a sticker or a GIF is a message too (#110).
      if (!where || (!message.content && mediaOf(message).length === 0)) return;
      if (heldByStaff(message)) {
        log.info("chat left a DM to staff");
        return;
      }
      const forBot = isForBot(message, where);
      // "Jangan ledek aku": no teasing for them, kept in the store, until they take it back (#127 review).
      const wish = keepsFacts ? roastWish(message.content) : undefined;
      if (wish === "off") store.setMark(`roast-off:${message.author.id}`, 1, now() + ROAST_OPT_OUT_MS);
      if (wish === "on") store.deleteMark(`roast-off:${message.author.id}`);
      if (wish) log.info("chat noted a teasing wish", { where, wish });
      if (forBot && where !== "dm") chime.heard(message.channelId);
      // Reading its channels, the chat decides on every other message there, unless it's plainly for someone else.
      if (!forBot && (!reads || where === "dm" || config.triageDailyLimit === 0)) return;
      if (!forBot && forOthers(message)) {
        log.debug("chat let a message pass", { where, why: "elsewhere" });
        return;
      }
      // "Gogo diam dulu": no chime-ins in that channel for an hour, said with an emoji (#119).
      // With a mention, "@Gogo diam dulu" reads as its name and the rest.
      const said = forBot ? `${message.client.user.displayName} ${message.content.replace(/<@[!&]?\d+>/g, " ")}` : message.content;
      if (where !== "dm" && (config.chimeDailyLimit ?? 0) > 0 && asksForQuiet(said, message.client.user.displayName)) {
        chime.pause(message.channelId, now());
        await message.react("👌").catch((error: unknown) => log.warn("could not react", { where, error }));
        log.info("chat paused its chime-ins", { where, channelId: message.channelId });
        return;
      }


      // One message per place and writer is decided at a time, in the order they came.
      const key = keyOf(message.channelId, message.author.id);
      const earlier = inLine.get(key);
      let decided = () => {};
      const mine = new Promise<void>((resolve) => (decided = resolve));
      inLine.set(key, mine);
      let burst: Burst | undefined;
      try {
        await earlier;
        burst = await admit(message, where, key, forBot);
      } catch (error) {
        log.error("chat failed", { where, followed: forBot ? undefined : true, error });
        if (forBot) await reply(message, linesFor(message.content).failed).catch(() => undefined);
      } finally {
        if (inLine.get(key) === mine) inLine.delete(key);
        decided();
      }
      if (burst) await run(message, where, key, burst);
    },

    /** Someone started typing, as Discord tells it: kept per place and writer, in memory only, for `settle`, and forgotten within `TYPING_KEPT_MS`. */
    typing(channelId: string, userId: string, at: number): void {
      const key = keyOf(channelId, userId);
      typed.set(key, at);
      setTimeout(() => {
        if (typed.get(key) === at) typed.delete(key);
      }, TYPING_KEPT_MS).unref();
    },

    /**
     * An edited message, as Discord sends it: one being answered drops its turn (#155), and in a
     * chat channel what the chat remembers of it changes. `before` tells a changed text from an
     * embed Discord added, which is no edit.
     */
    edit(message: Message, before?: { partial: boolean; content: string | null }): void {
      const changed = typeof message.editedTimestamp === "number" && (before === undefined || before.partial || before.content !== message.content);
      if (changed) drop([message.id], "edited");
      if (!reads) return;
      const text = cleanQuestion(message.content, message.client.user.id);
      changedDuringRefill.get(message.channelId)?.edited.set(message.id, text);
      buffer.edit(message.channelId, message.id, text);
    },

    /** Messages deleted in a channel leave what the chat remembers of it at once, and a turn answering one is dropped (#155). */
    forget(channelId: string, ids: readonly string[]): void {
      drop(ids, "deleted");
      const changed = changedDuringRefill.get(channelId);
      for (const id of ids) changed?.deleted.add(id);
      buffer.forget(channelId, ids);
    },

    /** Drops every draft and aborts every request, when the chat stops. */
    stop(): void {
      stopping.abort();
      for (const burst of bursts.values()) supersede(burst);
    },

    /** Deletes exchanges and messages older than a day, and forgets old rate-limit entries. Never throws: it runs on a timer. */
    purge(): void {
      const at = now();
      limits.sweep(at);
      follows.sweep(at);
      triages.sweep(at);
      chime.sweep(at);
      for (const [key, typedAt] of typed) if (typedAt < at - TYPING_KEPT_MS) typed.delete(key);
      for (const [key, last] of taggedAt) if (last <= at - TAG_COOLDOWN_MS) taggedAt.delete(key);
      buffer.purge(at - MEMORY_MS);
      try {
        const deleted = store.purgeChatTurns(at - MEMORY_MS);
        if (deleted > 0) log.debug("chat memory purged", { deleted });
        const notes = store.purgeNotes(at - NOTE_RETENTION_MS);
        if (notes > 0) log.info("member notes purged", { notes });
        const facts = store.purgeFacts(at - FACT_RETENTION_MS);
        if (facts > 0) log.info("community facts purged", { facts });
        store.purgeMarks(at);
      } catch (error) {
        // Tried again on the next tick; meanwhile expired exchanges are still never sent.
        log.error("could not purge the chat's memory", { error });
      }
    },

    /**
     * Reads each chat channel and thread whose last messages haven't been digested, when
     * enough came or they're getting old, and lets the model keep lasting community facts
     * from them as a member's (#118). Within `CHAT_DIGEST_DAILY_LIMIT` a WIB day, never while
     * resting. Runs on the purge's timer; never throws.
     */
    async digest(bot: { id: string; name: string; names?: readonly string[] } | undefined): Promise<number> {
      const limit = config.digestDailyLimit ?? 0;
      if (!keepsFacts || !reads || limit === 0 || digesting || !bot) return 0;
      digesting = true;
      let done = 0;
      try {
        for (const conversation of buffer.conversations()) {
          // Only where Gogo reads now: a paused channel learns nothing (#129).
          if (!policy.reads(homeOf(conversation), now())) continue;
          const at = now();
          if (budget.status(at).restingUntil !== undefined || stopping.signal.aborted) break;
          // How far it read each channel, and the day's count, are kept in the store: a restart doesn't read old messages again.
          const watermark = `digest:to:${conversation}`;
          const counted = `digest:count:${quotaDay(at, WIB)}`;
          const since = store.mark(watermark, at) ?? 0;
          const fresh = buffer.recent(conversation, since + 1);
          const people = fresh.filter((seen) => !seen.self);
          const oldest = people[0]?.at ?? at;
          if (people.length < DIGEST_MIN || (people.length < DIGEST_BATCH && oldest > at - DIGEST_AGE_MS)) continue;
          if ((store.mark(counted, at) ?? 0) >= limit) break;
          store.addMark(counted, 1, nextQuotaDay(at, WIB), at);
          // Kept as long as the buffer keeps messages.
          store.setMark(watermark, fresh.at(-1)?.at ?? at, at + MEMORY_MS);
          const facts = readFacts();
          if (!facts) break;
          const request = buildDigest({
            // The bot's name as answers have it, so the instructions are read from the same cache.
            name: bot.name,
            siteUrl,
            knowledge,
            channels: options.channels?.(),
            site: undefined,
            now: at,
            reads,
            triages: config.triageDailyLimit > 0,
            provider: config.provider,
            limits: { perPerson: config.userDailyLimit, daily: config.dailyLimit },
            dmInbox: inbox !== undefined,
            creatorId,
            ...(keepsNotes && notesOpen ? { memory: { mode: "mati" as const, note: undefined, dm: false, tool: false } } : {}),
            facts,
            search: siteApi !== undefined,
            messages: fresh.map((seen) => ({ speaker: seen.self ? undefined : "", text: seen.text, at: seen.at })),
          });
          try {
            const result = await model.answer(request, { signal: stopping.signal, remember: (edit) => remember(edit, { botId: bot.id, names: bot.names ?? [], at: conversation }) });
            count(conversation, spent(result));
            done++;
            log.info("chat digested a channel", { channelId: conversation, messages: fresh.length, promptTokens: result.promptTokens, cacheReadTokens: result.cacheReadTokens, answerTokens: result.answerTokens });
          } catch (error) {
            if (!(error instanceof ModelError)) throw error;
            log.warn("the model did not digest a channel", { channelId: conversation, kind: error.kind, status: error.status, error });
            if (error.kind === "quota") budget.rest(error, now());
            break;
          }
        }
      } catch (error) {
        log.error("could not digest the chat channels", { error });
      } finally {
        digesting = false;
      }
      return done;
    },

    status: (): ChatReport => ({ ...budget.status(now()), lastModel, ...(config.provider === "hermes" ? { lastFallback } : {}), ...(imageCaps ? { images: imageCaps.status(now()) } : {}), ...(searchCaps ? { searches: searchCaps.status(now()) } : {}) }),

    /** Today's use of each daily limit, for the website's activity page (#129). */
    limitsToday(): Record<string, { used: number; cap: number }> {
      const at = now();
      return {
        answers: { used: budget.status(at).requests, cap: config.dailyLimit },
        chimeIns: { used: chime.count(at), cap: config.chimeDailyLimit ?? 0 },
        digests: { used: store.mark(`digest:count:${quotaDay(at, WIB)}`, at) ?? 0, cap: config.digestDailyLimit ?? 0 },
        triage: { used: triages.used(at), cap: config.triageDailyLimit },
      };
    },

    /** The community facts, for /ingatan (#118). */
    facts: store as CommunityFacts,

    /** The notes for /memori: a change there drops any note a request already in flight would write. */
    notes: {
      memberNote: (userId) => store.memberNote(userId),
      setNoteMode: (userId, mode, at) => {
        notesChangedAt.set(userId, at);
        store.setNoteMode(userId, mode, at);
      },
      clearNote: (userId) => {
        notesChangedAt.set(userId, now());
        return store.clearNote(userId);
      },
    } satisfies MemberNotes,
  };
}

export type Chat = ReturnType<typeof createChat>;

/**
 * No pings (#155): Discord sends a message notifying nobody but `users`, the people delivery let
 * it tag (#298); and shows links without embeds.
 */
function pinging(users: readonly string[]) {
  return { allowedMentions: { parse: [], users: [...users], repliedUser: false }, flags: MessageFlags.SuppressEmbeds } as const;
}

/** The id of a message discord.js says it posted. */
function idOf(posted: unknown): string | undefined {
  return typeof posted === "object" && posted !== null && "id" in posted && typeof posted.id === "string" ? posted.id : undefined;
}

/** A seen message as the model may see it: by display name, with the time and whom it answers. */
function sayIt(seen: Seen, all: readonly Seen[], named: (id: string) => string): Said {
  const replied = seen.replyTo === undefined ? undefined : all.find((other) => other.id === seen.replyTo);
  const to = replied && (replied.self ? "kamu" : named(replied.author));
  return { speaker: seen.self ? undefined : named(seen.author), text: seen.text, at: seen.at, replyTo: to };
}

/**
 * What the log keeps of a turn's web use (#157): how many searches and page reads, and the error
 * codes, never a query or an address; and whether a query or address held a name from the
 * conversation or a Discord id, which the instructions forbid and only the log can tell after.
 */
function webLogged(result: ModelAnswer | undefined, names: readonly string[]): { searches?: number; reads?: number; errors?: string; named: boolean } {
  const web = result?.web;
  if (!web) return { named: false };
  const named = [...web.searches, ...web.reads].some((sent) => namesIn(sent, names) || /\d{17,20}/.test(sent));
  return { searches: web.searches.length, reads: web.reads.length, ...(web.errors.length > 0 ? { errors: web.errors.join(",") } : {}), named };
}
