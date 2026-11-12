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
  /** The site's read-only bot API (gdgoc-web#259); unset, the features that read it are off. */
  siteApi: SiteApiConfig | undefined;
  healthPort: number;
  logLevel: LogLevel;
  /** Where the bot keeps each post; a post without a channel is skipped. */
  postChannels: PostChannels;
  /** Where /umumkan also logs each send; unset, it logs to stdout only. */
  staffLogChannelId: string | undefined;
  /**
   * Whether /event, /tugas and /profil are for everyone. Off, they are for Manage Server
   * only, so data from the site's staging deployment never reaches the whole server.
   */
  memberCommandsPublic: boolean;
  /** The Member role the site gives linked members; unset, /profil can't tell who has it. */
  memberRoleId: string | undefined;
  announce: AnnounceConfig;
  remind: RemindConfig;
}

/** Posts for new events and tasks on the site (#4). A kind without a channel isn't posted. */
export interface AnnounceConfig {
  eventsChannelId: string | undefined;
  /** For tasks whose cohort has no channel of its own. */
  tasksChannelId: string | undefined;
  /** Pinged on new posts only; unset, posts ping no one. */
  eventsPingRoleId: string | undefined;
  tasksPingRoleId: string | undefined;
  intervalMinutes: number;
}

export const DEFAULT_ANNOUNCE_INTERVAL_MINUTES = 5;

/**
 * The posts the bot keeps in sync at every start, each from `content/posts/<name>.md`, by
 * the variable that names its channel. Another post is one more line here.
 */
export const POSTS = {
  rules: "RULES_CHANNEL_ID",
  welcome: "WELCOME_CHANNEL_ID",
  perkenalan: "PERKENALAN_CHANNEL_ID",
} as const;
export type PostName = keyof typeof POSTS;
export type PostChannels = Readonly<Partial<Record<PostName, string>>>;

/** Deadline reminders (#5), in the announcements' tasks channel or a cohort's own. */
export interface RemindConfig {
  /** Hours before each deadline, the longest first; only the last reminder pings. */
  beforeHours: number[];
  /** Pinged by the last reminder of a community task; unset, reminders ping no one. */
  pingRoleId: string | undefined;
}

export const DEFAULT_REMIND_BEFORE_HOURS = [24, 2];

export interface SiteApiConfig {
  /** The Convex deployment's `.convex.site` origin, without a trailing slash. */
  url: string;
  /** Sent as `Authorization: Bearer <key>`; the deployment's `BOT_READ_KEY`. */
  key: string;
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

  const origin = <T extends string | undefined>(name: string, value: T): T => {
    if (!value) return value;
    const url = URL.canParse(value) ? new URL(value) : undefined;
    if (url && (url.protocol === "https:" || url.protocol === "http:")) return url.origin as T;
    problems.push(`${name} is not an http(s) URL`);
    return value;
  };

  const siteUrl = origin("SITE_URL", required("SITE_URL"));

  const port = optional("HEALTH_PORT");
  const healthPort = port === undefined ? DEFAULT_HEALTH_PORT : Number(port);
  if (!Number.isInteger(healthPort) || healthPort < 1 || healthPort > 65535) {
    problems.push("HEALTH_PORT is not a port number");
  }

  const level = optional("LOG_LEVEL") ?? "info";
  if (!LOG_LEVELS.includes(level as LogLevel)) {
    problems.push(`LOG_LEVEL is not one of ${LOG_LEVELS.join(", ")}`);
  }

  const postChannels: PostChannels = Object.fromEntries(
    Object.entries(POSTS).map(([name, variable]) => [name, snowflake(variable, optional(variable))]),
  );
  const staffLogChannelId = snowflake("STAFF_LOG_CHANNEL_ID", optional("STAFF_LOG_CHANNEL_ID"));

  const memberRoleId = snowflake("MEMBER_ROLE_ID", optional("MEMBER_ROLE_ID"));
  const publicSwitch = optional("MEMBER_COMMANDS_PUBLIC")?.toLowerCase() ?? "false";
  if (publicSwitch !== "true" && publicSwitch !== "false") problems.push("MEMBER_COMMANDS_PUBLIC is not true or false");

  const interval = optional("ANNOUNCE_INTERVAL_MINUTES");
  const intervalMinutes = interval === undefined ? DEFAULT_ANNOUNCE_INTERVAL_MINUTES : Number(interval);
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 60) {
    problems.push("ANNOUNCE_INTERVAL_MINUTES is not a whole number of minutes from 1 to 60");
  }
  const announce = {
    eventsChannelId: snowflake("ANNOUNCE_EVENTS_CHANNEL_ID", optional("ANNOUNCE_EVENTS_CHANNEL_ID")),
    tasksChannelId: snowflake("ANNOUNCE_TASKS_CHANNEL_ID", optional("ANNOUNCE_TASKS_CHANNEL_ID")),
    eventsPingRoleId: snowflake("ANNOUNCE_EVENTS_PING_ROLE_ID", optional("ANNOUNCE_EVENTS_PING_ROLE_ID")),
    tasksPingRoleId: snowflake("ANNOUNCE_TASKS_PING_ROLE_ID", optional("ANNOUNCE_TASKS_PING_ROLE_ID")),
    intervalMinutes,
  };

  const hours = optional("REMIND_BEFORE_HOURS");
  const beforeHours = hours === undefined ? DEFAULT_REMIND_BEFORE_HOURS : hours.split(",").map((part) => part.trim());
  if (beforeHours.some((hour) => !/^\d+$/.test(String(hour)) || Number(hour) < 1 || Number(hour) > 168)) {
    problems.push("REMIND_BEFORE_HOURS is not a list of whole hours from 1 to 168, such as 24,2");
  }
  const remind = {
    beforeHours: [...new Set(beforeHours.map(Number))].sort((a, b) => b - a),
    pingRoleId: snowflake("REMIND_PING_ROLE_ID", optional("REMIND_PING_ROLE_ID")),
  };

  // One without the other is a typo, not a choice: say so rather than quietly leave the features off.
  const siteApiUrl = origin("SITE_API_URL", optional("SITE_API_URL"));
  const siteApiKey = optional("SITE_API_KEY");
  if (siteApiUrl && !siteApiKey) problems.push("SITE_API_URL is set without SITE_API_KEY");
  if (siteApiKey && !siteApiUrl) problems.push("SITE_API_KEY is set without SITE_API_URL");
  if (siteApiKey && /\s/.test(siteApiKey)) problems.push("SITE_API_KEY contains a space");

  if (problems.length > 0) throw new ConfigError(problems);

  return {
    discordBotToken,
    discordClientId,
    discordGuildId,
    siteUrl,
    siteApi: siteApiUrl && siteApiKey ? { url: siteApiUrl, key: siteApiKey } : undefined,
    healthPort,
    logLevel: level as LogLevel,
    postChannels,
    staffLogChannelId,
    memberCommandsPublic: publicSwitch === "true",
    memberRoleId,
    announce,
    remind,
  };
}
