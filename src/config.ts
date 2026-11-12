export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** Port 3104 on the VM is the website's staging server. */
export const DEFAULT_HEALTH_PORT = 3110;

export interface Config {
  discordBotToken: string;
  discordClientId: string;
  discordGuildId: string;
  /** The website's origin, without a trailing slash. */
  siteUrl: string;
  /** Read-only key for the site's bot endpoints (gdgoc-web#259); unset until they exist. */
  botReadKey: string | undefined;
  healthPort: number;
  logLevel: LogLevel;
  /** Where the bot keeps the rules and the welcome post; a post without a channel is skipped. */
  rulesChannelId: string | undefined;
  welcomeChannelId: string | undefined;
  /** Where /umumkan also logs each send; unset, it logs to stdout only. */
  staffLogChannelId: string | undefined;
}

/** Lists what is wrong with the environment by variable name, never by value. */
export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Invalid configuration: ${problems.join("; ")}`);
    this.name = "ConfigError";
    this.problems = problems;
  }
}

const SNOWFLAKE = /^\d{17,20}$/;

export function loadConfig(env: Readonly<Record<string, string | undefined>>): Config {
  const problems: string[] = [];

  // An empty value counts as unset, so .env.example can be copied as is.
  const optional = (name: string): string | undefined => env[name]?.trim() || undefined;
  const required = (name: string): string => {
    const value = optional(name);
    if (value === undefined) problems.push(`${name} is not set`);
    return value ?? "";
  };
  const snowflake = <T extends string | undefined>(name: string, value: T): T => {
    if (value && !SNOWFLAKE.test(value)) problems.push(`${name} is not a Discord id`);
    return value;
  };

  const discordBotToken = required("DISCORD_BOT_TOKEN");
  const discordClientId = snowflake("DISCORD_CLIENT_ID", required("DISCORD_CLIENT_ID"));
  const discordGuildId = snowflake("DISCORD_GUILD_ID", required("DISCORD_GUILD_ID"));

  let siteUrl = required("SITE_URL");
  if (siteUrl) {
    const url = URL.canParse(siteUrl) ? new URL(siteUrl) : undefined;
    if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) {
      problems.push("SITE_URL is not an http(s) URL");
    } else {
      siteUrl = url.origin;
    }
  }

  const port = optional("HEALTH_PORT");
  const healthPort = port === undefined ? DEFAULT_HEALTH_PORT : Number(port);
  if (!Number.isInteger(healthPort) || healthPort < 1 || healthPort > 65535) {
    problems.push("HEALTH_PORT is not a port number");
  }

  const level = optional("LOG_LEVEL") ?? "info";
  if (!LOG_LEVELS.includes(level as LogLevel)) {
    problems.push(`LOG_LEVEL is not one of ${LOG_LEVELS.join(", ")}`);
  }

  const rulesChannelId = snowflake("RULES_CHANNEL_ID", optional("RULES_CHANNEL_ID"));
  const welcomeChannelId = snowflake("WELCOME_CHANNEL_ID", optional("WELCOME_CHANNEL_ID"));
  const staffLogChannelId = snowflake("STAFF_LOG_CHANNEL_ID", optional("STAFF_LOG_CHANNEL_ID"));

  if (problems.length > 0) throw new ConfigError(problems);

  return {
    discordBotToken,
    discordClientId,
    discordGuildId,
    siteUrl,
    botReadKey: optional("BOT_READ_KEY"),
    healthPort,
    logLevel: level as LogLevel,
    rulesChannelId,
    welcomeChannelId,
    staffLogChannelId,
  };
}
