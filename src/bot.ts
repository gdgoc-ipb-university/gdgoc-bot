import { Events, REST, Status, type Client } from "discord.js";
import { createClient } from "./client.ts";
import { createCommands } from "./commands/index.ts";
import type { Command } from "./commands/types.ts";
import type { Config } from "./config.ts";
import { HEALTH_HOST, startHealthServer, type Health } from "./health.ts";
import { createInteractionHandler } from "./interactions.ts";
import type { Logger } from "./log.ts";
import { syncPosts } from "./posts/sync.ts";
import { registerCommands, type Registrar } from "./register.ts";

export interface BotOptions {
  config: Config;
  log: Logger;
  /** Replaced in tests; the real client and REST client otherwise. */
  client?: Client;
  rest?: Registrar;
  commands?: readonly Command[];
  postsStateFile?: string;
}

export interface RunningBot {
  stop(): Promise<void>;
}

/**
 * Starts the health endpoint, registers the slash commands and logs in. Once connected,
 * it brings the rules and the welcome post up to date.
 *
 * Only one copy may run: every copy that logs in receives every event, so two would
 * both answer each mention and race to answer each command. The health port is bound
 * first, so a second copy on the same host stops before it connects to Discord.
 */
export async function startBot(options: BotOptions): Promise<RunningBot> {
  const { config, log, client = createClient(), commands = createCommands(config) } = options;
  const rest = options.rest ?? new REST().setToken(config.discordBotToken);
  const startedAt = Date.now();

  const health = await startHealthServer(config.healthPort, () => readHealth(client, startedAt));
  log.info("health endpoint listening", { host: HEALTH_HOST, port: health.port });

  client.once(Events.ClientReady, (ready) => {
    log.info("connected to discord", { guilds: ready.guilds.cache.size });
    if (!ready.guilds.cache.has(config.discordGuildId)) {
      log.warn("the bot is not in the server named by DISCORD_GUILD_ID", { guildId: config.discordGuildId });
    }
    // In the background, so commands are answered meanwhile. It logs its own failures.
    void syncPosts({ client: ready, config, log, stateFile: options.postsStateFile });
  });
  client.on(Events.ShardDisconnect, (event, shardId) => log.warn("gateway disconnected", { shardId, code: event.code }));
  client.on(Events.ShardReconnecting, (shardId) => log.info("gateway reconnecting", { shardId }));
  client.on(Events.ShardResume, (shardId, replayed) => log.info("gateway resumed", { shardId, replayed }));
  client.on(Events.ShardError, (error, shardId) => log.error("gateway error", { shardId, error }));
  client.on(Events.Warn, (detail) => log.warn("discord.js warning", { detail }));
  client.on(Events.Error, (error) => log.error("discord.js error", { error }));

  if (!config.siteApi) log.info("site api not configured, so /event and /tugas are off");

  const handle = createInteractionHandler(commands, log);
  client.on(Events.InteractionCreate, (interaction) => void handle(interaction));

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
    throw error;
  }

  return {
    async stop() {
      await client.destroy();
      await health.close();
    },
  };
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
