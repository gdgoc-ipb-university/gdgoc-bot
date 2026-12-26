import { Events, REST, Status, type Client, type Interaction } from "discord.js";
import { startAnnouncements, type Announcements } from "./announce/schedule.ts";
import { startChat } from "./chat/start.ts";
import type { ChatModel } from "./chat/gemini.ts";
import { createClient, messageContentAllowed } from "./client.ts";
import { createCommands } from "./commands/index.ts";
import type { Command } from "./commands/types.ts";
import type { Config } from "./config.ts";
import { HEALTH_HOST, startHealthServer, type Health } from "./health.ts";
import { createInteractionHandler } from "./interactions.ts";
import { createErrorRing, keepingErrors, type Logger } from "./log.ts";
import { syncPosts } from "./posts/sync.ts";
import { registerCommands, type Registrar } from "./register.ts";
import { startReminders, type Reminders } from "./remind/schedule.ts";
import { createSiteApi, type SiteApi } from "./site/api.ts";
import { openStore, type Store } from "./store/store.ts";
import { createVerifyButton } from "./verify/status.ts";

export interface BotOptions {
  config: Config;
  log: Logger;
  /** Replaced in tests; the real client and REST client otherwise. */
  client?: Client;
  rest?: Registrar & Pick<REST, "get">;
  commands?: readonly Command[];
  siteApi?: SiteApi;
  postsStateFile?: string;
  storeFile?: string;
  chatModel?: ChatModel;
}

export interface RunningBot {
  /** Lets what is in flight settle, for at most `STOP_LIMIT_MS`, and closes the stores after it. */
  stop(): Promise<void>;
}

/** The longest a stop waits for work in flight, such as a message Discord is slow to take; the unit kills it after 20 seconds. */
export const STOP_LIMIT_MS = 10_000;

/**
 * Starts the health endpoint, registers the slash commands and logs in. Once connected,
 * it brings the rules and the welcome post up to date and starts the announcements and
 * the deadline reminders.
 *
 * Only one copy may run: every copy that logs in receives every event, so two would
 * both answer each mention and race to answer each command. The health port is bound
 * first, so a second copy on the same host stops before it connects to Discord.
 */
export async function startBot(options: BotOptions): Promise<RunningBot> {
  const { config } = options;
  // Staff's /status shows the last error events.
  const errors = createErrorRing();
  const log = keepingErrors(options.log, errors);
  const rest = options.rest ?? new REST().setToken(config.discordBotToken);
  // Reading every message in the chat channels needs an intent that Discord refuses unless the Developer Portal allows it.
  const reads = config.chat?.follow && config.chat.channelIds.length > 0 ? await messageContentAllowed(rest, log) : false;
  // One client, so the commands, the announcements and the reminders share its cache.
  const client = options.client ?? createClient({ messageContent: reads, dmInbox: config.chat?.dms === true && config.chat.dmInbox === true });
  const siteApi = options.siteApi ?? (config.siteApi && createSiteApi(config.siteApi));
  const startedAt = Date.now();

  const health = await startHealthServer(config.healthPort, () => readHealth(client, startedAt));
  log.info("health endpoint listening", { host: HEALTH_HOST, port: health.port });

  if (!siteApi) log.info("site api not configured, so /event, /tugas, announcements and reminders are off");
  const store = siteApi ? announcementsStore(config, log, options.storeFile) : undefined;
  // Reminders go where task announcements go, so they need the tasks channel.
  const remindersOn = store !== undefined && config.announce.tasksChannelId !== undefined;
  if (store) {
    if (remindersOn) log.info("reminders on", { beforeHours: config.remind.beforeHours });
    else log.info("reminders are off: ANNOUNCE_TASKS_CHANNEL_ID isn't set");
  }
  let announcements: Announcements | undefined;
  let reminders: Reminders | undefined;
  // Before login, so no message is missed; Discord sends none before the connection is ready.
  const chat = config.chat
    ? await startChat({
        client,
        config: config.chat,
        guildId: config.discordGuildId,
        siteUrl: config.siteUrl,
        siteApi,
        reads,
        log,
        storeFile: options.storeFile,
        model: options.chatModel,
        incidentWebhookUrl: config.incidentWebhookUrl,
        notesOpen: config.memberCommandsPublic,
        staffRoleIds: config.staffRoleIds,
        memberRoleId: config.memberRoleId,
        creatorId: config.creatorId,
        siteSync: config.siteSync,
      })
    : undefined;
  if (!config.chat) log.info("the chat is off: neither CHAT_CHANNEL_IDS nor CHAT_DMS is set");
  const commands =
    options.commands ??
    createCommands(config, siteApi, {
      // /jeda keeps its pauses in the store, and ending one polls at once, once polling has started.
      store,
      wakeAnnouncements: () => announcements?.wake(),
      notes: chat?.notes,
      keepsNotes: chat?.keepsNotes,
      facts: chat?.facts,
      teachers: chat?.teachers,
      memoryLog: chat?.memoryLog,
      botId: () => client.user?.id ?? "",
      status: () => ({
        health: readHealth(client, startedAt),
        chat: chat && config.chat && { provider: config.chat.provider, ...chat.status() },
        announcements: store !== undefined,
        reminders: remindersOn,
        pauses: store?.pauses() ?? [],
        errors: errors.recent(),
      }),
    });

  client.once(Events.ClientReady, (ready) => {
    log.info("connected to discord", { guilds: ready.guilds.cache.size });
    if (!ready.guilds.cache.has(config.discordGuildId)) {
      log.warn("the bot is not in the server named by DISCORD_GUILD_ID", { guildId: config.discordGuildId });
    }
    // In the background, so commands are answered meanwhile. It logs its own failures.
    void syncPosts({ client: ready, config, log, stateFile: options.postsStateFile });
    if (siteApi && store) {
      const intervalMs = config.announce.intervalMinutes * 60_000;
      announcements = startAnnouncements({ client: ready, siteApi, store, config: config.announce, log, intervalMs });
      if (remindersOn) {
        const targets = { ...config.remind, tasksChannelId: config.announce.tasksChannelId };
        reminders = startReminders({ client: ready, siteApi, store, config: targets, log, syncIntervalMs: intervalMs });
      }
    }
  });
  client.on(Events.ShardDisconnect, (event, shardId) => log.warn("gateway disconnected", { shardId, code: event.code }));
  client.on(Events.ShardReconnecting, (shardId) => log.info("gateway reconnecting", { shardId }));
  client.on(Events.ShardResume, (shardId, replayed) => log.info("gateway resumed", { shardId, replayed }));
  client.on(Events.ShardError, (error, shardId) => log.error("gateway error", { shardId, error }));
  client.on(Events.Warn, (detail) => log.warn("discord.js warning", { detail }));
  client.on(Events.Error, (error) => log.error("discord.js error", { error }));

  // "Cek status" under the #verifikasi post, which no command sent.
  const handle = createInteractionHandler(commands, log, [createVerifyButton({ siteApi })]);
  /** Commands being answered: some read or write a store after they have asked Discord something. */
  const answering = new Set<Promise<void>>();
  const onInteraction = (interaction: Interaction) => {
    const ended = handle(interaction).finally(() => answering.delete(ended));
    answering.add(ended);
  };
  client.on(Events.InteractionCreate, onInteraction);

  try {
    const names = await registerCommands({ rest, clientId: config.discordClientId, guildId: config.discordGuildId, commands });
    log.info("registered slash commands", { guildId: config.discordGuildId, commands: names });
  } catch (error) {
    // The bot still runs; Discord keeps showing the commands it had before.
    log.error("could not register slash commands", { guildId: config.discordGuildId, error });
  }

  try {
    await client.login(config.discordBotToken);
  } catch (error) {
    await health.close();
    store?.close();
    await chat?.stop();
    throw error;
  }

  return {
    async stop() {
      client.off(Events.InteractionCreate, onInteraction);
      // Two handles on one file: this one, and the chat's own. The commands use both.
      const commands = Promise.all(answering);
      const work = Promise.all([chat?.stop(commands), Promise.all([announcements?.stop(), reminders?.stop(), commands]).then(() => store?.close())]);
      // Past the limit the stores stay open for the process to end, rather than close under what still runs.
      if (!(await within(STOP_LIMIT_MS, work))) log.warn("stopping before the work in flight has ended");
      await client.destroy();
      await health.close();
    },
  };
}

/** Whether `work` ended within `ms`; it goes on otherwise. */
async function within(ms: number, work: Promise<unknown>): Promise<boolean> {
  const { promise: late, resolve } = Promise.withResolvers<false>();
  const timer = setTimeout(resolve, ms, false);
  try {
    return await Promise.race([work.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The store, when announcements are on. Off, the log says why, and the rest of the bot runs. */
function announcementsStore(config: Config, log: Logger, file: string | undefined): Store | undefined {
  const { eventsChannelId, tasksChannelId, intervalMinutes } = config.announce;
  if (!eventsChannelId && !tasksChannelId) {
    log.info("announcements and reminders are off: neither ANNOUNCE_EVENTS_CHANNEL_ID nor ANNOUNCE_TASKS_CHANNEL_ID is set");
    return undefined;
  }
  try {
    const store = openStore(file);
    log.info("announcements on", { eventsChannelId, tasksChannelId, intervalMinutes });
    return store;
  } catch (error) {
    log.error("could not open the store, so announcements and reminders are off", { error });
    return undefined;
  }
}

export function readHealth(client: Client, startedAt: number, now = Date.now()): Health {
  const connected = client.isReady() && client.ws.shards.every((shard) => shard.status === Status.Ready);
  const ping = client.ws.ping;
  return {
    status: connected ? "ok" : client.readyAt ? "reconnecting" : "starting",
    gatewayPingMs: Number.isFinite(ping) && ping >= 0 ? Math.round(ping) : null,
    uptimeSeconds: Math.floor((now - startedAt) / 1000),
  };
}
