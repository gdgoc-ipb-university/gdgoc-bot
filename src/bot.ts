import { Events, Status, type Client } from "discord.js";
import { createClient } from "./client.ts";
import type { Config } from "./config.ts";
import { HEALTH_HOST, startHealthServer, type Health } from "./health.ts";
import type { Logger } from "./log.ts";

export interface BotOptions {
  config: Config;
  log: Logger;
  /** Replaced in tests; the real client otherwise. */
  client?: Client;
}

export interface RunningBot {
  stop(): Promise<void>;
}

/**
 * Starts the health endpoint and logs in.
 *
 * Only one copy may run: every copy that logs in receives every event, so two would
 * both answer each mention and race to answer each command. The health port is bound
 * first, so a second copy on the same host stops before it connects to Discord.
 */
export async function startBot(options: BotOptions): Promise<RunningBot> {
  const { config, log, client = createClient() } = options;
  const startedAt = Date.now();

  const health = await startHealthServer(config.healthPort, () => readHealth(client, startedAt));
  log.info("health endpoint listening", { host: HEALTH_HOST, port: health.port });

  client.once(Events.ClientReady, (ready) => {
    log.info("connected to discord", { guilds: ready.guilds.cache.size });
    if (!ready.guilds.cache.has(config.discordGuildId)) {
      log.warn("the bot is not in the server named by DISCORD_GUILD_ID", { guildId: config.discordGuildId });
    }
  });
  client.on(Events.ShardDisconnect, (event, shardId) => log.warn("gateway disconnected", { shardId, code: event.code }));
  client.on(Events.ShardReconnecting, (shardId) => log.info("gateway reconnecting", { shardId }));
  client.on(Events.ShardResume, (shardId, replayed) => log.info("gateway resumed", { shardId, replayed }));
  client.on(Events.ShardError, (error, shardId) => log.error("gateway error", { shardId, error }));
  client.on(Events.Warn, (detail) => log.warn("discord.js warning", { detail }));
  client.on(Events.Error, (error) => log.error("discord.js error", { error }));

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
