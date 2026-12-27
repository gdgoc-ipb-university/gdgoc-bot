import { DiscordAPIError, Events, GatewayDispatchEvents, RESTJSONErrorCodes, type Client, type ClientEvents, type Message } from "discord.js";
import { openStore, type Store } from "../store/store.ts";
import type { MemberNotes } from "../commands/memori.ts";
import type { MemoryTeachers } from "../commands/ingatan.ts";
import type { CommunityFacts, MemoryChange } from "./facts.ts";
import { NO_PINGS, sendableChannel } from "../channels.ts";
import { createChat, type ChatOptions, type ChatReport } from "./chat.ts";
import { createInbox, type GatewayReaction } from "./inbox.ts";
import { DEFAULT_ANTHROPIC_MODEL, DEFAULT_GEMINI_MODEL, exosaiShaped, supportsWeb, usesTools, type ChatConfig, type SiteApiConfig } from "../config.ts";
import { createGogoSync, type GogoSync } from "../site/gogo.ts";
import { createSyncLoop, type SyncLoop } from "../site/sync.ts";
import { SiteApiError } from "../site/api.ts";
import type { Logger } from "../log.ts";
import { channelPolicy } from "./policy.ts";
import type { ActivityDay, ChannelReport } from "../site/gogo.ts";
import { WIB, quotaDay } from "./limits.ts";
import type { Guild } from "discord.js";
import { createAnthropic } from "./anthropic.ts";
import { createBridge, type Bridge } from "./bridge.ts";
import { createHermes } from "./hermes.ts";
import { createChatAlerts, type ChatWatch } from "./alerts.ts";
import { authPaths, createChatGptAuth } from "./chatgpt-auth.ts";
import { createChatGpt } from "./chatgpt.ts";
import { createIncidentPoster } from "../incident.ts";
import { createGemini, type ChatModel } from "./gemini.ts";
import { createExosAI, createOpenRouter } from "./openrouter.ts";
import { hasMemberSections, readKnowledge, type Knowledge } from "./knowledge.ts";
import { publicChannels, readChannelNotes, type PublicChannel } from "./channels.ts";

/** How often exchanges older than a day are deleted from the store. */
export const PURGE_INTERVAL_MS = 10 * 60_000;
/** How often the owners of member notes are checked to still be in the server (#100). */
export const MEMBER_SWEEP_MS = 24 * 60 * 60_000;

export interface StartChatOptions extends Omit<ChatOptions, "store" | "model" | "knowledge"> {
  /** The website sync (#129); unset, nothing is synced and the bot works as before. */
  siteSync?: SiteApiConfig | undefined;
  /** Replaced in tests. */
  syncSite?: GogoSync;
  client: Client;
  storeFile?: string;
  /** Replaced in tests; the configured provider's otherwise. */
  model?: ChatModel;
  /** Where Anthropic's or the ChatGPT plan's failures a person must fix are posted (#86, #211); unset, they're only logged. */
  incidentWebhookUrl?: string;
  /** Replaced in tests. */
  fetch?: typeof fetch;
}

export interface RunningChat {
  /** The day's requests, quota errors, limit and rest, and the last model, for staff's /status (#7). */
  status(): ChatReport;
  /** Members' notes, for /memori (#100), while the chat keeps notes or the store still holds some. */
  notes: MemberNotes | undefined;
  /** Whether the chat writes new notes with the note tool. */
  keepsNotes: boolean;
  /** The community facts, for staff's /ingatan (#118). */
  facts: CommunityFacts;
  /** Who may teach Gogo rules, for /ingatan izinkan, cabut and siapa (#127). */
  teachers: MemoryTeachers;
  /** Posts a change to the memory log channel, when `MEMORY_LOG_CHANNEL_ID` is set; /ingatan's say which staff member. */
  memoryLog: ((change: MemoryChange, staffId?: string) => void) | undefined;
  /** Stops listening at once, and closes the store once what is in flight has settled, and `others`, who use it too. */
  stop(others?: Promise<unknown>): Promise<void>;
}

/**
 * Reads the knowledge, opens its own handle on the store and listens for messages. When
 * either fails, the chat stays off with the reason logged, and the rest of the bot runs.
 */
export async function startChat(options: StartChatOptions): Promise<RunningChat | undefined> {
  const { client, config, log } = options;
  let knowledge: Knowledge;
  let store: Store;
  try {
    knowledge = await readKnowledge();
  } catch (error) {
    log.error("could not read the chat's knowledge, so the chat is off", { error });
    return undefined;
  }
  if (hasMemberSections(knowledge) && !options.memberRoleId) log.info("the chat explains member-only flows in full to nobody: MEMBER_ROLE_ID isn't set");
  // Only Hermes searches the web (ADR 0034): a limit left set after a rollback to another provider is ignored, not fatal.
  if (config.webSearch && config.provider !== "hermes") log.warn("web search is off: CHAT_SEARCH_DAILY_LIMIT needs CHAT_PROVIDER=hermes", { provider: config.provider });
  if (config.provider === "hermes" && config.webSearch?.membersOnly && !options.memberRoleId) log.info("the chat searches the web for nobody: CHAT_SEARCH_MEMBERS_ONLY is on and MEMBER_ROLE_ID isn't set");
  try {
    store = openStore(options.storeFile);
  } catch (error) {
    log.error("could not open the store, so the chat is off", { error });
    return undefined;
  }

  const alerting = config.provider === "anthropic" || config.provider === "chatgpt" || config.provider === "hermes" ? config.provider : undefined;
  const watch = alerting ? createChatAlerts({ provider: alerting, post: createIncidentPoster(options.incidentWebhookUrl, log, options.fetch), log }) : undefined;
  if (alerting && !options.incidentWebhookUrl) log.info("the chat's incident alerts are off: INCIDENT_WEBHOOK_URL isn't set");
  // Hermes's plugin calls the bot back on loopback (#234): the chat stays off when the port is taken.
  let bridge: Bridge | undefined;
  if (config.provider === "hermes" && config.hermes && !options.model) {
    bridge = createBridge({ secret: config.hermes.bridgeSecret, log });
    try {
      await bridge.listen(config.hermes.bridgePort);
    } catch (error) {
      log.error("could not listen for hermes's tool calls, so the chat is off", { port: config.hermes.bridgePort, error });
      store.close();
      return undefined;
    }
  }
  const model = options.model ?? createChatModel(config, watch, bridge && { bridge, log });
  const factChanged = createMemoryLog(client, config.memoryLogChannelId, log);
  // The server's public channels (#128): read once connected, then kept current; never a channel @everyone can't view.
  const notes = await readChannelNotes().catch((error: unknown) => {
    log.warn("could not read the channel descriptions, so channels without a topic have none", { error });
    return {};
  });
  let channels: readonly PublicChannel[] = [];
  /** The ids @everyone can view now: the site's settings open no other channel, and no other channel's counts go to it (#129). */
  let publicIds = new Set<string>();
  const readChannels = () => {
    const guild = client.guilds.cache.get(options.guildId);
    if (!guild) return;
    channels = publicChannels(guild, notes);
    publicIds = new Set(channels.map((channel) => channel.id));
    reports?.channelsChanged();
    log.debug("chat read the public channels", { channels: channels.length });
  };
  const channelChanged = (channel: ClientEvents[Events.ChannelDelete][0]) => {
    if (channel.isDMBased() || channel.guildId !== options.guildId) return;
    readChannels();
  };
  const channelUpdated = (...[, channel]: ClientEvents[Events.ChannelUpdate]) => channelChanged(channel);
  // What @everyone may view changes with its role's permissions too.
  const roleUpdated = (...[, role]: ClientEvents[Events.GuildRoleUpdate]) => {
    if (role.guild.id === options.guildId && role.id === role.guild.roles.everyone.id) readChannels();
  };
  client.once(Events.ClientReady, readChannels);
  client.on(Events.ChannelCreate, channelChanged);
  client.on(Events.ChannelUpdate, channelUpdated);
  client.on(Events.ChannelDelete, channelChanged);
  client.on(Events.GuildRoleUpdate, roleUpdated);
  // The website sync (#129), only with SITE_SYNC_KEY: it keeps the store in step with the staff page.
  const stopping = new AbortController();
  const site = options.syncSite ?? (options.siteSync ? createGogoSync({ ...options.siteSync, stopping: stopping.signal }) : undefined);
  const reports =
    site &&
    createSiteReports({
      site,
      store,
      log,
      channels: () => {
        const guild = client.isReady() ? client.guilds.cache.get(options.guildId) : undefined;
        return guild && channelReport(guild, config.channelIds);
      },
      limitsToday: () => chat.limitsToday(),
      isPublic: (channelId) => publicIds.has(channelId),
    });
  const syncLoop: SyncLoop | undefined =
    site &&
    createSyncLoop({
      store,
      site,
      log,
      teacherName: (userId) => memberName(client, options.guildId, userId),
      channelsChanged: () => log.info("chat's channel settings changed on the site", { configured: syncLoop?.channels() !== undefined }),
      afterRound: () => reports?.send() ?? Promise.resolve(),
    });
  // Where and how the chat reads: the site's settings once staff saved them, only in public channels, else CHAT_CHANNEL_IDS;
  // a private channel the settings never set, like a staff test channel, stays with CHAT_CHANNEL_IDS (#143).
  const policy = channelPolicy(config.channelIds, () => syncLoop?.channels(), (channelId) => publicIds.has(channelId));
  // The website's DM inbox (gdgoc-web#929): only with its switch, DMs on, and the site to send them to.
  const inbox = site && config.dms && config.dmInbox ? createInbox({ store, site, log, siteUrl: options.siteUrl, open: (userId) => client.users.createDM(userId) }) : undefined;
  if (config.dmInbox && !config.dms) log.info("the dm inbox is off: CHAT_DMS isn't true");
  const chat = createChat({ ...options, store, model, knowledge, factChanged, channels: () => channels, policy, inbox });
  syncLoop?.start();
  if (syncLoop) log.info("site sync on");
  // Staff's replies need Discord, so the inbox starts once connected.
  const startInbox = () => inbox?.start();
  client.once(Events.ClientReady, startInbox);
  /** What still runs and may write to the store when it ends: messages, digests and the sweep for leavers. */
  const working = new Set<Promise<unknown>>();
  const track = (work: Promise<unknown>) => {
    const ended = work.finally(() => working.delete(ended));
    working.add(ended);
  };
  // Someone's first DM gets the inbox's notice before the answer.
  const listener = (message: Message) => track(inbox && !message.inGuild() ? inbox.received(message).then(() => chat.handle(message)) : chat.handle(message));
  client.on(Events.MessageCreate, listener);
  // Someone typing in a chat channel, its threads or a DM, so a reply waits until they've finished (#92).
  const typing = ({ channel, user, startedTimestamp }: ClientEvents[Events.TypingStart][0]) => {
    if (!user.bot && typingCounts(channel, { dms: config.dms, reads: (id) => policy.reads(id, Date.now()) })) chat.typing(channel.id, user.id, startedTimestamp);
  };
  client.on(Events.TypingStart, typing);
  // A turn answering a message that's edited or deleted is dropped (#155); reading its channels, the chat keeps edits and forgets what's deleted.
  const edited = (...[before, message]: ClientEvents[Events.MessageUpdate]) => {
    // With partial messages, Discord may tell of an update without the message's text.
    if (message.partial) return;
    chat.edit(message, before);
    inbox?.edited(message);
  };
  const deleted = (message: ClientEvents[Events.MessageDelete][0]) => {
    chat.forget(message.channelId, [message.id]);
    inbox?.deleted(message.channelId, message.id);
  };
  const purged = (...[messages, channel]: ClientEvents[Events.MessageBulkDelete]) => chat.forget(channel.id, [...messages.keys()]);
  client.on(Events.MessageUpdate, edited);
  client.on(Events.MessageDelete, deleted);
  client.on(Events.MessageBulkDelete, purged);
  // Straight from the gateway: discord.js drops a reaction by someone it hasn't cached, as after every restart, unless it
  // takes partial users, and those would change what the chat hears, such as typing.
  const reactions = inbox
    ? ([
        [GatewayDispatchEvents.MessageReactionAdd, "add"],
        [GatewayDispatchEvents.MessageReactionRemove, "remove"],
        [GatewayDispatchEvents.MessageReactionRemoveAll, "clear"],
        [GatewayDispatchEvents.MessageReactionRemoveEmoji, "clear"],
      ] as const).map(([event, change]) => [event, (reaction: GatewayReaction) => inbox.reacted(change, reaction)] as const)
    : [];
  for (const [event, listen] of reactions) client.ws.on(event, listen);
  chat.purge();
  // The digest rides the purge's timer, so channels are read before their messages age out (#118).
  const timer = setInterval(() => {
    chat.purge();
    // The members Discord has cached, whom a fact may not name.
    const members = client.guilds.cache.get(options.guildId)?.members.cache;
    const names = members ? [...members.values()].flatMap((member) => [member.nickname, member.user.globalName, member.user.username].filter((name): name is string => Boolean(name))) : [];
    track(chat.digest(client.user ? { id: client.user.id, name: client.user.displayName, names } : undefined));
  }, PURGE_INTERVAL_MS);
  timer.unref();
  // A member who leaves the server takes their note with them, within a day: checked once connected, then daily.
  // The privileged Server Members intent stays off, so Discord sends no leave event.
  const sweepNow = () => track(sweepLeavers(client, options.guildId, store, log, stopping.signal));
  client.once(Events.ClientReady, sweepNow);
  const sweep = setInterval(sweepNow, MEMBER_SWEEP_MS);
  sweep.unref();
  log.info("chat on", {
    provider: config.provider,
    models: config.models,
    ...(exosaiShaped(config.provider) ? {} : { thinkingLevel: config.thinkingLevel }),
    ...(config.hermes ? { hermes: config.hermes.url, bridgePort: config.hermes.bridgePort } : {}),
    channelIds: config.channelIds,
    reads: options.reads ?? false,
    dms: config.dms,
    dmInbox: inbox !== undefined,
    dailyLimit: config.dailyLimit,
    incidentAlerts: alerting !== undefined && options.incidentWebhookUrl !== undefined,
    communityMemory: usesTools(config.provider),
    digestDailyLimit: usesTools(config.provider) && options.reads ? config.digestDailyLimit : 0,
    memoryLog: config.memoryLogChannelId !== undefined,
    // Web search and page reading for members (#157): with tools, CHAT_WEB on, and a Member role to tell them by.
    web: supportsWeb(config.provider) && config.web !== false && options.memberRoleId !== undefined,
    // Through Hermes's gogo-search (#269): the server's daily cap, and whether only members may.
    ...(config.provider === "hermes" && config.webSearch ? { webSearch: config.webSearch } : {}),
  });

  return {
    status: () => chat.status(),
    notes: usesTools(config.provider) || store.noteOwners().length > 0 ? chat.notes : undefined,
    keepsNotes: usesTools(config.provider),
    facts: chat.facts,
    teachers: store,
    memoryLog: factChanged,
    async stop(others) {
      stopping.abort();
      chat.stop();
      clearInterval(timer);
      clearInterval(sweep);
      const rounds = [syncLoop?.stop(), inbox?.stop()];
      client.off(Events.ClientReady, startInbox);
      client.off(Events.ClientReady, sweepNow);
      client.off(Events.ClientReady, readChannels);
      client.off(Events.ChannelCreate, channelChanged);
      client.off(Events.ChannelUpdate, channelUpdated);
      client.off(Events.ChannelDelete, channelChanged);
      client.off(Events.GuildRoleUpdate, roleUpdated);
      client.off(Events.MessageCreate, listener);
      client.off(Events.TypingStart, typing);
      client.off(Events.MessageUpdate, edited);
      client.off(Events.MessageDelete, deleted);
      client.off(Events.MessageBulkDelete, purged);
      for (const [event, listen] of reactions) client.ws.off(event, listen);
      // A tool call Hermes is waiting on may still write, too.
      await Promise.all([...rounds, ...working, bridge?.close(), others]);
      store.close();
    },
  };
}

/** What a change to the community memory reads as in the memory log channel (#118): the chat's never says who caused it; staff's says which staff member. */
export function memoryLogLine({ action, fact }: MemoryChange, staffId?: string): string {
  const verb = { save: "menyimpan", update: "memperbarui", forget: "menghapus", trust: "memercayai", pin: "menyematkan", unpin: "melepas sematan" }[action];
  const from = fact.source === "staff" ? "pengurus" : "member";
  return `${staffId ? `<@${staffId}>` : "Gogo"} ${verb} ingatan #${fact.id} [${fact.topic}] (dari ${from}): ${fact.text.replaceAll("`", "'")}`;
}

/** Posts each change to `MEMORY_LOG_CHANNEL_ID`, pinging no one; unset, nothing. A failure is only logged. */
function createMemoryLog(client: Client, channelId: string | undefined, log: StartChatOptions["log"]) {
  if (!channelId) return undefined;
  return (change: MemoryChange, staffId?: string) => {
    void (async () => {
      try {
        if (!client.isReady()) return;
        const channel = await sendableChannel(client, channelId);
        await channel.send({ content: memoryLogLine(change, staffId), allowedMentions: NO_PINGS });
      } catch (error) {
        log.error("could not post to the memory log channel", { channelId, error });
      }
    })();
  };
}

/** A member's display name from Discord's cache, for the site only; null when it isn't cached. */
function memberName(client: Client, guildId: string, userId: string): string | null {
  const member = client.guilds.cache.get(guildId)?.members.cache.get(userId);
  return member?.displayName ?? null;
}

/** Whether someone typing there matters to the chat: its channels and their threads, and DMs only while they're on. */
export function typingCounts(channel: { id: string; parentId?: string | null; isDMBased(): boolean; isThread(): boolean }, where: { dms: boolean; reads: (channelId: string) => boolean }): boolean {
  if (channel.isDMBased()) return where.dms;
  return where.reads(channel.id) || (channel.isThread() && where.reads(channel.parentId ?? ""));
}

/** How often the channel list and the daily counts go to the site, at most (#129). */
export const REPORT_INTERVAL_MS = 10 * 60_000;

/** The server's public text channels for the site, in the order members see them, with whether `CHAT_CHANNEL_IDS` lists each. */
export function channelReport(guild: Pick<Guild, "channels" | "roles">, channelIds: readonly string[]): ChannelReport[] {
  return publicChannels(guild)
    .filter((channel) => channel.type === "text" || channel.type === "announcement" || channel.type === "forum")
    .slice(0, 500)
    .map((channel, position) => ({ id: channel.id, name: channel.name, category: channel.category ?? null, position, envChat: channelIds.includes(channel.id) }));
}

export interface SiteReportsOptions {
  site: Pick<GogoSync, "channels" | "activity">;
  store: Pick<Store, "sync">;
  log: Logger;
  /** The public text channels to report; undefined while Discord isn't ready. */
  channels: () => ChannelReport[] | undefined;
  limitsToday: () => ActivityDay["limits"];
  isPublic: (channelId: string) => boolean;
  now?: () => number;
}

/**
 * The reports after each sync round (#129): the public text channels when they changed, and each day's counts, each at
 * most every 10 minutes. A report that fails is logged and tried again next round, and holds back neither the other
 * report nor the sync.
 */
export function createSiteReports({ site, store, log, channels, limitsToday, isPublic, now = Date.now }: SiteReportsOptions) {
  let dirty = true;
  let channelsAt = Number.NEGATIVE_INFINITY;
  let activityAt = Number.NEGATIVE_INFINITY;
  const failed = (report: string, error: unknown) => {
    if (error instanceof SiteApiError && error.kind === "stopped") return;
    log.warn("could not report to the site", { report, ...(error instanceof SiteApiError ? { kind: error.kind, status: error.status, endpoint: error.endpoint } : { error }) });
  };
  return {
    channelsChanged: () => void (dirty = true),
    async send(): Promise<void> {
      const at = now();
      const list = dirty && at - channelsAt >= REPORT_INTERVAL_MS ? channels() : undefined;
      if (list) {
        try {
          await site.channels(list);
          dirty = false;
          channelsAt = at;
        } catch (error) {
          failed("channels", error);
        }
      }
      if (at - activityAt >= REPORT_INTERVAL_MS) {
        try {
          const days = activityDays(store, at, limitsToday(), isPublic);
          if (days.length > 0) await site.activity(days);
          activityAt = at;
        } catch (error) {
          failed("activity", error);
        }
      }
    },
  };
}

/** Today's and the seven days before's counts, as the site takes them; today's with its limit use. A private channel's counts stay here. */
export function activityDays(store: Pick<Store, "sync">, now: number, limitsToday: ActivityDay["limits"], isPublic: (channelId: string) => boolean = () => true): ActivityDay[] {
  const today = quotaDay(now, WIB);
  const days = Array.from({ length: 8 }, (_, back) => quotaDay(now - back * 24 * 60 * 60_000, WIB));
  store.sync.purgeActivity(days.at(-1) ?? today);
  const rows = store.sync.activity(days);
  return days
    .map((day) => ({
      day,
      channels: rows
        .filter((row) => row.day === day && (row.channelId === "dm" || isPublic(row.channelId)))
        .slice(0, 200)
        .map(({ channelId, answers, chimeIns, reactions, requests, limited, learned, costMicroUsd }) => ({ channelId, answers, chimeIns, reactions, requests, limited, learned, costMicroUsd })),
      ...(day === today ? { limits: limitsToday } : {}),
    }))
    .filter((day) => day.channels.length > 0 || day.day === today);
}

/** The configured provider's client, shared with the live eval. */
export function createChatModel(
  config: Pick<ChatConfig, "provider" | "apiKey" | "authFile" | "models" | "thinkingLevel" | "hermes">,
  watch?: ChatWatch,
  hermes?: { bridge: Bridge; log: Logger },
): ChatModel {
  const { apiKey, models, thinkingLevel } = config;
  if (config.provider === "exosai") return createExosAI({ apiKey });
  if (config.provider === "hermes") {
    // Config refuses Hermes without them; the bridge comes from whoever listens for the plugin's calls.
    if (!config.hermes || !hermes) throw new Error("hermes needs its configuration and a listening bridge");
    return createHermes({ url: config.hermes.url, apiKey, bridge: hermes.bridge, fallback: createExosAI({ apiKey: config.hermes.fallbackKey }), log: hermes.log, watch });
  }
  if (config.provider === "anthropic") return createAnthropic({ apiKey, model: models[0] ?? DEFAULT_ANTHROPIC_MODEL, thinkingLevel, watch });
  if (config.provider === "chatgpt") {
    // The model is required with ChatGPT (#211), so config always names one.
    const auth = createChatGptAuth({ paths: authPaths({ CHATGPT_AUTH_FILE: config.authFile }) });
    return createChatGpt({ auth, model: models[0] ?? "", thinkingLevel, watch });
  }
  return config.provider === "openrouter"
    ? createOpenRouter({ apiKey, models, thinkingLevel })
    : createGemini({ apiKey, model: models[0] ?? DEFAULT_GEMINI_MODEL, thinkingLevel });
}

/** Deletes the notes of members no longer in the server, asking Discord, not the cache; a failure to ask leaves the note for the next day. */
export async function sweepLeavers(
  client: Pick<Client, "guilds">,
  guildId: string,
  store: Pick<Store, "noteOwners" | "deleteMemberNote" | "teachers" | "removeTeacher">,
  log: StartChatOptions["log"],
  stopping?: AbortSignal,
): Promise<number> {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return 0;
  /** Whether Discord says they left; a failure to ask leaves them for the next day. */
  const left = async (userId: string) => {
    try {
      // Forced, so a member who left isn't found in the cache.
      await guild.members.fetch({ user: userId, force: true });
      return false;
    } catch (error) {
      return error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMember;
    }
  };
  let deleted = 0;
  for (const userId of store.noteOwners()) {
    if (stopping?.aborted) break;
    if (!(await left(userId))) continue;
    store.deleteMemberNote(userId);
    deleted++;
  }
  // A teacher who left stops being one (#127); the rules they taught stay until staff delete them.
  let teachers = 0;
  for (const { userId } of store.teachers()) {
    if (stopping?.aborted) break;
    if (!(await left(userId))) continue;
    store.removeTeacher(userId, null, "left");
    teachers++;
  }
  if (deleted > 0) log.info("member notes deleted for members who left", { deleted });
  if (teachers > 0) log.info("memory teachers removed for members who left", { teachers });
  return deleted + teachers;
}
