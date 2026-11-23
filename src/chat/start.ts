import { DiscordAPIError, Events, RESTJSONErrorCodes, type Client, type ClientEvents, type Message } from "discord.js";
import { openStore, type Store } from "../store/store.ts";
import type { MemberNotes } from "../commands/memori.ts";
import type { MemoryTeachers } from "../commands/ingatan.ts";
import type { Applied, CommunityFacts } from "./facts.ts";
import { NO_PINGS, sendableChannel } from "../channels.ts";
import { createChat, type ChatOptions, type ChatReport } from "./chat.ts";
import { DEFAULT_ANTHROPIC_MODEL, DEFAULT_GEMINI_MODEL, type ChatConfig } from "../config.ts";
import { createAnthropic, type AnthropicWatch } from "./anthropic.ts";
import { createAnthropicAlerts } from "./alerts.ts";
import { createIncidentPoster } from "../incident.ts";
import { createGemini, type ChatModel } from "./gemini.ts";
import { createOpenRouter } from "./openrouter.ts";
import { readKnowledge, type Knowledge } from "./knowledge.ts";
import { publicChannels, readChannelNotes, type PublicChannel } from "./channels.ts";

/** How often exchanges older than a day are deleted from the store. */
export const PURGE_INTERVAL_MS = 10 * 60_000;
/** How often the owners of member notes are checked to still be in the server (#100). */
export const MEMBER_SWEEP_MS = 24 * 60 * 60_000;

export interface StartChatOptions extends Omit<ChatOptions, "store" | "model" | "knowledge"> {
  client: Client;
  storeFile?: string;
  /** Replaced in tests; the configured provider's otherwise. */
  model?: ChatModel;
  /** Where Anthropic failures a person must fix are posted (#86); unset, they're only logged. */
  incidentWebhookUrl?: string;
  /** Replaced in tests. */
  fetch?: typeof fetch;
}

export interface RunningChat {
  /** The day's requests, quota errors, limit and rest, and the last model, for staff's /status (#7). */
  status(): ChatReport;
  /** Members' notes, for /memori (#100), while the chat keeps notes or the store still holds some. */
  notes: MemberNotes | undefined;
  /** Whether the chat writes new notes: only with Anthropic, whose tool writes them. */
  keepsNotes: boolean;
  /** The community facts, for staff's /ingatan (#118). */
  facts: CommunityFacts;
  /** Who may teach Gogo rules, for /ingatan izinkan, cabut and siapa (#127). */
  teachers: MemoryTeachers;
  stop(): void;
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
  try {
    store = openStore(options.storeFile);
  } catch (error) {
    log.error("could not open the store, so the chat is off", { error });
    return undefined;
  }

  const alerting = config.provider === "anthropic";
  const watch = alerting ? createAnthropicAlerts({ post: createIncidentPoster(options.incidentWebhookUrl, log, options.fetch), log }) : undefined;
  if (alerting && !options.incidentWebhookUrl) log.info("the chat's incident alerts are off: INCIDENT_WEBHOOK_URL isn't set");
  const model = options.model ?? createChatModel(config, watch);
  const factChanged = createMemoryLog(client, config.memoryLogChannelId, log);
  // The server's public channels (#128): read once connected, then kept current; never a channel @everyone can't view.
  const notes = await readChannelNotes().catch((error: unknown) => {
    log.warn("could not read the channel descriptions, so channels without a topic have none", { error });
    return {};
  });
  let channels: readonly PublicChannel[] = [];
  const readChannels = () => {
    const guild = client.guilds.cache.get(options.guildId);
    if (!guild) return;
    channels = publicChannels(guild, notes);
    log.debug("chat read the public channels", { channels: channels.length });
  };
  const channelChanged = (channel: ClientEvents[Events.ChannelDelete][0]) => {
    if (!channel.isDMBased() && channel.guildId === options.guildId) readChannels();
  };
  const channelUpdated = (...[, channel]: ClientEvents[Events.ChannelUpdate]) => channelChanged(channel);
  client.once(Events.ClientReady, readChannels);
  client.on(Events.ChannelCreate, channelChanged);
  client.on(Events.ChannelUpdate, channelUpdated);
  client.on(Events.ChannelDelete, channelChanged);
  const chat = createChat({ ...options, store, model, knowledge, factChanged, channels: () => channels });
  const listener = (message: Message) => void chat.handle(message);
  client.on(Events.MessageCreate, listener);
  // Someone typing in a chat channel, its threads or a DM, so a reply waits until they've finished (#92).
  const typing = ({ channel, user, startedTimestamp }: ClientEvents[Events.TypingStart][0]) => {
    if (!user.bot && typingCounts(channel, options.config)) chat.typing(channel.id, user.id, startedTimestamp);
  };
  client.on(Events.TypingStart, typing);
  // Reading its channels, the chat keeps edits and forgets what's deleted.
  const edited = (...[, message]: ClientEvents[Events.MessageUpdate]) => chat.edit(message);
  const deleted = (message: ClientEvents[Events.MessageDelete][0]) => chat.forget(message.channelId, [message.id]);
  const purged = (...[messages, channel]: ClientEvents[Events.MessageBulkDelete]) => chat.forget(channel.id, [...messages.keys()]);
  if (options.reads) {
    client.on(Events.MessageUpdate, edited);
    client.on(Events.MessageDelete, deleted);
    client.on(Events.MessageBulkDelete, purged);
  }
  chat.purge();
  // The digest rides the purge's timer, so channels are read before their messages age out (#118).
  const timer = setInterval(() => {
    chat.purge();
    void chat.digest(client.user ? { id: client.user.id, name: client.user.displayName } : undefined);
  }, PURGE_INTERVAL_MS);
  timer.unref();
  // A member who leaves the server takes their note with them, within a day: checked once connected, then daily.
  // The privileged Server Members intent stays off, so Discord sends no leave event.
  const sweepNow = () => void sweepLeavers(client, options.guildId, store, log);
  client.once(Events.ClientReady, sweepNow);
  const sweep = setInterval(sweepNow, MEMBER_SWEEP_MS);
  sweep.unref();
  log.info("chat on", {
    provider: config.provider,
    models: config.models,
    thinkingLevel: config.thinkingLevel,
    channelIds: config.channelIds,
    reads: options.reads ?? false,
    dms: config.dms,
    dailyLimit: config.dailyLimit,
    incidentAlerts: alerting && options.incidentWebhookUrl !== undefined,
    communityMemory: config.provider === "anthropic",
    digestDailyLimit: config.provider === "anthropic" && options.reads ? config.digestDailyLimit : 0,
    memoryLog: config.memoryLogChannelId !== undefined,
  });

  return {
    status: () => chat.status(),
    notes: config.provider === "anthropic" || store.noteOwners().length > 0 ? chat.notes : undefined,
    keepsNotes: config.provider === "anthropic",
    facts: chat.facts,
    teachers: store,
    stop() {
      chat.stop();
      clearInterval(timer);
      clearInterval(sweep);
      client.off(Events.ClientReady, sweepNow);
      client.off(Events.ClientReady, readChannels);
      client.off(Events.ChannelCreate, channelChanged);
      client.off(Events.ChannelUpdate, channelUpdated);
      client.off(Events.ChannelDelete, channelChanged);
      client.off(Events.MessageCreate, listener);
      client.off(Events.TypingStart, typing);
      client.off(Events.MessageUpdate, edited);
      client.off(Events.MessageDelete, deleted);
      client.off(Events.MessageBulkDelete, purged);
      store.close();
    },
  };
}

/** What a change to the community memory reads as in the memory log channel (#118); never who caused it. */
export function memoryLogLine({ action, fact }: NonNullable<Applied["changed"]>): string {
  const verb = { save: "menyimpan", update: "memperbarui", forget: "melupakan" }[action];
  const from = fact.source === "staff" ? "pengurus" : "member";
  return `Gogo ${verb} ingatan #${fact.id} [${fact.topic}] (dari ${from}): ${fact.text.replaceAll("`", "'")}`;
}

/** Posts each change to `MEMORY_LOG_CHANNEL_ID`, pinging no one; unset, nothing. A failure is only logged. */
function createMemoryLog(client: Client, channelId: string | undefined, log: StartChatOptions["log"]) {
  if (!channelId) return undefined;
  return (change: NonNullable<Applied["changed"]>) => {
    void (async () => {
      try {
        if (!client.isReady()) return;
        const channel = await sendableChannel(client, channelId);
        await channel.send({ content: memoryLogLine(change), allowedMentions: NO_PINGS });
      } catch (error) {
        log.error("could not post to the memory log channel", { channelId, error });
      }
    })();
  };
}

/** Whether someone typing there matters to the chat: its channels and their threads, and DMs only while they're on. */
export function typingCounts(
  channel: { id: string; parentId?: string | null; isDMBased(): boolean; isThread(): boolean },
  config: Pick<ChatConfig, "dms" | "channelIds">,
): boolean {
  if (channel.isDMBased()) return config.dms;
  return config.channelIds.includes(channel.id) || (channel.isThread() && config.channelIds.includes(channel.parentId ?? ""));
}

/** The configured provider's client: Anthropic's one model, OpenRouter's free models in order, or Gemini's one model. */
export function createChatModel(config: Pick<ChatConfig, "provider" | "apiKey" | "models" | "thinkingLevel">, watch?: AnthropicWatch): ChatModel {
  const { apiKey, models, thinkingLevel } = config;
  if (config.provider === "anthropic") return createAnthropic({ apiKey, model: models[0] ?? DEFAULT_ANTHROPIC_MODEL, thinkingLevel, watch });
  return config.provider === "openrouter"
    ? createOpenRouter({ apiKey, models, thinkingLevel })
    : createGemini({ apiKey, model: models[0] ?? DEFAULT_GEMINI_MODEL, thinkingLevel });
}

/** Deletes the notes of members no longer in the server, asking Discord, not the cache; a failure to ask leaves the note for the next day. */
export async function sweepLeavers(client: Pick<Client, "guilds">, guildId: string, store: Pick<Store, "noteOwners" | "deleteMemberNote">, log: StartChatOptions["log"]): Promise<number> {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return 0;
  let deleted = 0;
  for (const userId of store.noteOwners()) {
    try {
      // Forced, so a member who left isn't found in the cache.
      await guild.members.fetch({ user: userId, force: true });
    } catch (error) {
      if (!(error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMember)) continue;
      store.deleteMemberNote(userId);
      deleted++;
    }
  }
  if (deleted > 0) log.info("member notes deleted for members who left", { deleted });
  return deleted;
}
