import { isAbsolute } from "node:path";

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
  /** The website sync of Gogo's memory, teachers and channel settings (#129); unset, the bot works as before. */
  siteSync?: SiteApiConfig | undefined;
  healthPort: number;
  logLevel: LogLevel;
  /**
   * The Discord webhook of the Core Team's private incident channel, the one the site posts
   * its alerts to; unset, the bot's alerts are only logged. A secret: never logged.
   */
  incidentWebhookUrl: string | undefined;
  /** Where the bot keeps each post; a post without a channel is skipped. */
  postChannels: PostChannels;
  /** Where /umumkan also logs each send; unset, it logs to stdout only. */
  staffLogChannelId: string | undefined;
  /** Roles whose members are staff, besides anyone with Manage Server; empty, only Manage Server is. */
  staffRoleIds: readonly string[];
  /**
   * Whether /event, /tugas and /profil are for everyone. Off, they are for Manage Server
   * only, so data from the site's staging deployment never reaches the whole server.
   */
  memberCommandsPublic: boolean;
  /** The Member role the site gives linked members; unset, /profil can't tell who has it. */
  memberRoleId: string | undefined;
  /** `CREATOR_DISCORD_ID`: whoever made and maintains Gogo, whom its chat may tag even outside the conversation (#155); unset, it only names them. */
  creatorId: string | undefined;
  announce: AnnounceConfig;
  remind: RemindConfig;
  /** Answers when mentioned, replied to or sent a DM (#6); unset, the chat is off. */
  chat?: ChatConfig;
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
  verifikasi: "VERIFY_CHANNEL_ID",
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

/**
 * The chat (#6), on Gemini's free tier (docs/decisions/0005-chat-on-gemini-free-tier.md). It answers only in the
 * listed channels, and in DMs when they're allowed.
 */
export interface ChatConfig {
  provider: ChatProvider;
  /** The selected provider's key; empty with ChatGPT, which signs in. */
  apiKey: string;
  /** `CHATGPT_AUTH_FILE` (#211), an absolute path; unset, `~/credentials/gdgoc-bot/chatgpt-auth.json`. Only with ChatGPT. */
  authFile?: string | undefined;
  /** One model, except for OpenRouter's ordered list of free fallbacks. */
  models: readonly string[];
  /** How much the model thinks before it answers (docs/decisions/0006-chat-thinks-at-a-low-level.md). */
  thinkingLevel: ThinkingLevel;
  /** Channels the chat answers in; threads in them count too. */
  channelIds: readonly string[];
  dms: boolean;
  /**
   * `CHAT_DM_INBOX` (gdgoc-web#929): sends DMs to the website's inbox, where moderators read and answer them, after
   * telling each person once. Off by default, and only while the site's /privasi says so.
   */
  dmInbox?: boolean;
  /**
   * Reads every message in the chat channels, when Discord allows it (ADR 0007), to follow
   * their conversations. Off, it reads only messages for the bot.
   */
  follow: boolean;
  /** Requests to the model per quota day: under a free tier's daily quota, or a cost cap with Anthropic. */
  dailyLimit: number;
  /** Requests one person may cause per quota day, with a mention or without, so no one spends the day's for everyone. */
  userDailyLimit: number;
  /**
   * Triage requests per quota day, deciding on messages without a mention (#92), apart from
   * `dailyLimit`. 0 answers only mentions, replies and DMs.
   */
  triageDailyLimit: number;
  /**
   * Digests per WIB day (#118): a request that reads a chat channel's last messages, with no
   * one to answer, to learn community facts before they age out. 0 learns only while answering.
   */
  digestDailyLimit?: number;
  /**
   * Chime-ins per quota day (#119): answers or emoji in a conversation nobody called the bot
   * into, apart from the triage cap and within `dailyLimit`. 0 joins only conversations with it.
   */
  chimeDailyLimit?: number;
  /** A staff-only channel where each change the chat makes to the community memory is posted (#118); unset, only logged. */
  memoryLogChannelId?: string | undefined;
  /** `CHAT_WEB` (#157): web search and page reading for members, with Anthropic or ChatGPT; unset, on. False turns it off for everyone. */
  web?: boolean;
  /** With `hermes` (#236, ADR 0032): Hermes's API server, the bot's endpoint for its plugin, and ExosAI's key for the fallback. */
  hermes?: HermesConfig | undefined;
  /**
   * `CHAT_SEARCH_DAILY_LIMIT` above 0 (#269, ADR 0034): web searches the whole server may make per
   * WIB day through Hermes's `gogo-search` plugin, and `CHAT_SEARCH_MEMBERS_ONLY`, whether only askers
   * with the Member role may. Only Hermes searches: with another provider the chat ignores it.
   */
  webSearch?: { dailyLimit: number; membersOnly: boolean } | undefined;
}

export interface HermesConfig {
  /** `HERMES_API_URL`: Hermes's API server, http on loopback, as an origin. */
  url: string;
  /** `HERMES_BRIDGE_PORT`: where the bot listens on 127.0.0.1 for the `gogo-tools` plugin's calls. */
  bridgePort: number;
  /** `HERMES_BRIDGE_SECRET`: the plugin's `GOGO_BRIDGE_SECRET`, at least 32 characters. */
  bridgeSecret: string;
  /** `EXOSAI_API_KEY`: ExosAI answers when Hermes can't. */
  fallbackKey: string;
  /**
   * `CHAT_IMAGE_DAILY_LIMIT` (#251, ADR 0033): images the whole server may have made per WIB day
   * through Hermes's `gogo-image` plugin. 0, the default, keeps image generation off.
   */
  imageDailyLimit: number;
}

export const DEFAULT_HERMES_API_URL = "http://127.0.0.1:8642";
/** Beside the health endpoint's 3110; the plugin's default `GOGO_BRIDGE_URL` names it. */
export const DEFAULT_HERMES_BRIDGE_PORT = 3111;

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
/** Under Gemini's 500 requests a day for Flash-Lite on the free tier (ADR 0005). */
export const DEFAULT_CHAT_DAILY_LIMIT = 400;

export const EXOSAI_MODEL = "deepseek-v4.1-flash:free";
export const CHAT_PROVIDERS = ["gemini", "openrouter", "anthropic", "chatgpt", "exosai", "hermes"] as const;
export type ChatProvider = (typeof CHAT_PROVIDERS)[number];
/** Gogo's own tools, notes, community memory and images. Hosted web search is separate. */
export function usesTools(provider: ChatProvider | undefined): boolean {
  return provider === "anthropic" || provider === "chatgpt" || provider === "exosai" || provider === "hermes";
}

/**
 * ExosAI's compact prompt, paced rounds and UTC day (ADR 0030, 0031): ExosAI's, and Hermes's, whose
 * fallback is ExosAI and takes the same request unchanged (ADR 0032).
 */
export function exosaiShaped(provider: ChatProvider | undefined): boolean {
  return provider === "exosai" || provider === "hermes";
}

export function supportsWeb(provider: ChatProvider | undefined): boolean {
  return provider === "anthropic" || provider === "chatgpt";
}
/** Another provider requires an explicit CHAT_PROVIDER, not just its key. */
export const DEFAULT_CHAT_PROVIDER: ChatProvider = "gemini";
/**
 * Free models whose free endpoint doesn't train on prompts, in the order to try them (ADR 0008):
 * ERNIE answered the live eval, while Google AI Studio's shared free pool turned Gemma away.
 * NVIDIA's free endpoints train on prompts, and `openrouter/free` picks among models that may,
 * so neither is a default.
 */
export const DEFAULT_OPENROUTER_MODELS: readonly string[] = ["baidu/ernie-5.5-flash-preview:free", "google/gemma-4-31b-it:free", "google/gemma-4-26b-a4b-it:free"];
/**
 * Under OpenRouter's 50 free requests a day while the account has bought fewer than 10
 * credits, leaving 10 for the live eval and retries; about 950 after, under the 1,000.
 */
export const DEFAULT_OPENROUTER_DAILY_LIMIT = 40;

/** Claude Sonnet 5.5, since Aldio's decision of 1 December 2026 (#154, ADR 0020); Claude Haiku 5.5 before (ADR 0010). */
export const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-5-5";
/**
 * A guard against runaway use rather than a cost cap, since budget is not a concern (ADR 0020):
 * several times the answers a day the chat gives, about 30 US dollars a day at most on Sonnet.
 */
export const DEFAULT_ANTHROPIC_DAILY_LIMIT = 1_000;
/** Above the 15 an hour a person gets anyway: a long conversation, but not the whole day's. */
export const DEFAULT_CHAT_USER_DAILY_LIMIT = 20;
/** With Anthropic (ADR 0020): a long day's conversations with Sonnet, still a twentieth of the day's answers. */
export const DEFAULT_ANTHROPIC_USER_DAILY_LIMIT = 50;
/**
 * Triage requests a day on Anthropic, about a thousand tokens each without thinking: at most
 * about 4 US dollars a day on Sonnet (#92, ADR 0020). On the free providers each would spend
 * the free quota, so none by default.
 */
export const DEFAULT_ANTHROPIC_TRIAGE_DAILY_LIMIT = 2_000;
/**
 * With a ChatGPT plan (#211, ADR 0028): OpenAI gives the plan's limits as usage windows, not
 * request counts, and the plan is also its owner's, so a busy day must not spend the window.
 * Under the 1,000 answers a day named to OpenAI.
 */
export const DEFAULT_CHATGPT_DAILY_LIMIT = 300;
export const DEFAULT_CHATGPT_USER_DAILY_LIMIT = 30;
export const DEFAULT_CHATGPT_TRIAGE_DAILY_LIMIT = 300;
/** Digests a WIB day with Anthropic or ChatGPT (#118): two an hour at most across the chat channels. */
export const DEFAULT_DIGEST_DAILY_LIMIT = 12;
/** Chime-ins a WIB day with Anthropic or ChatGPT (#119): how often Gogo joins in uncalled, not what it costs. */
export const DEFAULT_CHIME_DAILY_LIMIT = 30;

/**
 * Whether OpenRouter answers it free of charge: a `:free` model, or the router to them. A
 * request that falls back to a paid model is billed at its price, so nothing else may be listed.
 */
export function isFreeModel(id: string): boolean {
  return id === "openrouter/free" || /^[a-z0-9][\w.-]*\/[\w.-]+:free$/i.test(id);
}

/**
 * The thinking levels Google documents for gemini-3.5-flash-lite, whose own default is minimal,
 * and `auto` (#154): no level in the request, so the model decides how much to think.
 */
export const THINKING_LEVELS = ["minimal", "low", "medium", "high", "auto"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];
export const DEFAULT_GEMINI_THINKING_LEVEL: ThinkingLevel = "low";
/** Claude Sonnet 5.5 decides for itself how much to think (ADR 0020). */
export const DEFAULT_ANTHROPIC_THINKING_LEVEL: ThinkingLevel = "auto";

export function isThinkingLevel(value: string): value is ThinkingLevel {
  return (THINKING_LEVELS as readonly string[]).includes(value);
}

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

const DISCORD_HOSTS = new Set(["discord.com", "discordapp.com", "canary.discord.com", "ptb.discord.com"]);

/** `https://discord.com/api/webhooks/<id>/<token>`, as Discord gives a webhook's URL. */
function isDiscordWebhook(value: string): boolean {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  return url !== undefined && url.protocol === "https:" && DISCORD_HOSTS.has(url.hostname) && /^\/api(\/v\d+)?\/webhooks\/\d+\/[\w-]+\/?$/.test(url.pathname);
}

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
  const idList = (name: string): string[] => {
    const ids = (optional(name) ?? "").split(",").map((id) => id.trim()).filter(Boolean);
    if (ids.some((id) => !SNOWFLAKE.test(id))) problems.push(`${name} is not a comma-separated list of Discord ids`);
    return ids;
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

  // Checked without ever echoing the value, which is a secret.
  const incidentWebhookUrl = optional("INCIDENT_WEBHOOK_URL");
  if (incidentWebhookUrl !== undefined && !isDiscordWebhook(incidentWebhookUrl)) problems.push("INCIDENT_WEBHOOK_URL is not a Discord webhook URL");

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
  const staffRoleIds = idList("STAFF_ROLE_IDS");

  const memberRoleId = snowflake("MEMBER_ROLE_ID", optional("MEMBER_ROLE_ID"));
  const creatorId = snowflake("CREATOR_DISCORD_ID", optional("CREATOR_DISCORD_ID"));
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
  // The site's BOT_SYNC_KEY: at least 32 characters and not the read key, or the site answers 503 (#129).
  const siteSyncKey = optional("SITE_SYNC_KEY");
  if (siteSyncKey && !siteApiUrl) problems.push("SITE_SYNC_KEY is set without SITE_API_URL");
  if (siteSyncKey && /\s/.test(siteSyncKey)) problems.push("SITE_SYNC_KEY contains a space");
  else if (siteSyncKey && siteSyncKey.length < 32) problems.push("SITE_SYNC_KEY is shorter than 32 characters");
  if (siteSyncKey && siteSyncKey === siteApiKey) problems.push("SITE_SYNC_KEY is the same as SITE_API_KEY");

  // Without a channel or DMs the chat is off, also with a key; the key alone serves `pnpm eval:chat`.
  const provider = optional("CHAT_PROVIDER")?.toLowerCase() ?? DEFAULT_CHAT_PROVIDER;
  if (!CHAT_PROVIDERS.includes(provider as ChatProvider)) problems.push(`CHAT_PROVIDER is not one of ${CHAT_PROVIDERS.join(", ")}`);
  const geminiApiKey = optional("GEMINI_API_KEY");
  if (geminiApiKey && /\s/.test(geminiApiKey)) problems.push("GEMINI_API_KEY contains a space");
  const exosaiApiKey = optional("EXOSAI_API_KEY");
  if (exosaiShaped(provider as ChatProvider) && exosaiApiKey && /\s/.test(exosaiApiKey)) problems.push("EXOSAI_API_KEY contains a space");
  // Hermes on the same host only (ADR 0032): its key and the bridge's secret never leave it.
  const hermesApiKey = optional("HERMES_API_KEY");
  if (provider === "hermes" && hermesApiKey && /\s/.test(hermesApiKey)) problems.push("HERMES_API_KEY contains a space");
  const hermesUrl = optional("HERMES_API_URL") ?? DEFAULT_HERMES_API_URL;
  const hermesOrigin = URL.canParse(hermesUrl) ? new URL(hermesUrl) : undefined;
  if (provider === "hermes" && !(hermesOrigin?.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(hermesOrigin.hostname))) {
    problems.push("HERMES_API_URL is not an http URL on 127.0.0.1, localhost or [::1]");
  }
  const bridgePortValue = optional("HERMES_BRIDGE_PORT");
  const bridgePort = bridgePortValue === undefined ? DEFAULT_HERMES_BRIDGE_PORT : Number(bridgePortValue);
  if (provider === "hermes" && (!Number.isInteger(bridgePort) || bridgePort < 1 || bridgePort > 65535)) problems.push("HERMES_BRIDGE_PORT is not a port from 1 to 65535");
  const bridgeSecret = optional("HERMES_BRIDGE_SECRET");
  if (provider === "hermes" && bridgeSecret && (/\s/.test(bridgeSecret) || bridgeSecret.length < 32)) problems.push("HERMES_BRIDGE_SECRET is not at least 32 characters without spaces");
  const openRouterApiKey = optional("OPENROUTER_API_KEY");
  if (openRouterApiKey && /\s/.test(openRouterApiKey)) problems.push("OPENROUTER_API_KEY contains a space");
  const listed = optional("OPENROUTER_MODELS");
  const openRouterModels = listed === undefined ? DEFAULT_OPENROUTER_MODELS : listed.split(",").map((id) => id.trim()).filter(Boolean);
  if (openRouterModels.length === 0 || !openRouterModels.every(isFreeModel)) {
    problems.push("OPENROUTER_MODELS is not a comma-separated list of free models (ending in :free, or openrouter/free)");
  }
  const anthropicApiKey = optional("ANTHROPIC_API_KEY");
  if (anthropicApiKey && /\s/.test(anthropicApiKey)) problems.push("ANTHROPIC_API_KEY contains a space");
  const anthropicModel = optional("ANTHROPIC_MODEL") ?? DEFAULT_ANTHROPIC_MODEL;
  if (!/^claude-[a-z0-9.-]+$/.test(anthropicModel)) problems.push("ANTHROPIC_MODEL is not a model name such as claude-sonnet-5-5");
  const geminiModel = optional("GEMINI_MODEL") ?? DEFAULT_GEMINI_MODEL;
  // It becomes part of the request's path.
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(geminiModel)) problems.push("GEMINI_MODEL is not a model name such as gemini-3.5-flash-lite");
  // Required with ChatGPT: the plan's models are the account's, so none is guessed (#211).
  const chatgptModel = optional("CHATGPT_MODEL");
  if (chatgptModel && !/^[a-z0-9][\w.:-]*$/i.test(chatgptModel)) problems.push("CHATGPT_MODEL is not a model name; pnpm chatgpt-auth models lists them");
  const authFile = optional("CHATGPT_AUTH_FILE");
  if (authFile && !isAbsolute(authFile)) problems.push("CHATGPT_AUTH_FILE is not an absolute path");
  // CHAT_THINKING_LEVEL names it for every provider (#154); GEMINI_THINKING_LEVEL, its older name, still counts when it is unset.
  const thinkingName = optional("CHAT_THINKING_LEVEL") !== undefined ? "CHAT_THINKING_LEVEL" : "GEMINI_THINKING_LEVEL";
  const thinkingLevel = exosaiShaped(provider as ChatProvider) ? "auto" : optional(thinkingName)?.toLowerCase() ?? (provider === "anthropic" ? DEFAULT_ANTHROPIC_THINKING_LEVEL : DEFAULT_GEMINI_THINKING_LEVEL);
  if (!isThinkingLevel(thinkingLevel)) problems.push(`${thinkingName} is not one of ${THINKING_LEVELS.join(", ")}`);
  const chatChannelIds = idList("CHAT_CHANNEL_IDS");
  const dmSwitch = optional("CHAT_DMS")?.toLowerCase() ?? "false";
  if (dmSwitch !== "true" && dmSwitch !== "false") problems.push("CHAT_DMS is not true or false");
  const inboxSwitch = optional("CHAT_DM_INBOX")?.toLowerCase() ?? "false";
  if (inboxSwitch !== "true" && inboxSwitch !== "false") problems.push("CHAT_DM_INBOX is not true or false");
  if (inboxSwitch === "true" && !siteSyncKey) problems.push("CHAT_DM_INBOX is set without SITE_SYNC_KEY");
  const followSwitch = optional("CHAT_FOLLOW")?.toLowerCase() ?? "true";
  if (followSwitch !== "true" && followSwitch !== "false") problems.push("CHAT_FOLLOW is not true or false");
  const webSwitch = optional("CHAT_WEB")?.toLowerCase() ?? "true";
  if (webSwitch !== "true" && webSwitch !== "false") problems.push("CHAT_WEB is not true or false");
  const limit = optional("CHAT_DAILY_LIMIT");
  const dailyLimit =
    limit !== undefined
      ? Number(limit)
      : provider === "openrouter"
        ? DEFAULT_OPENROUTER_DAILY_LIMIT
        : provider === "anthropic"
          ? DEFAULT_ANTHROPIC_DAILY_LIMIT
          : provider === "chatgpt"
            ? DEFAULT_CHATGPT_DAILY_LIMIT
            : DEFAULT_CHAT_DAILY_LIMIT;
  if (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 10_000) {
    problems.push("CHAT_DAILY_LIMIT is not a whole number from 1 to 10000");
  }
  const userLimit = optional("CHAT_USER_DAILY_LIMIT");
  const userDailyLimit =
    userLimit !== undefined ? Number(userLimit) : provider === "anthropic" ? DEFAULT_ANTHROPIC_USER_DAILY_LIMIT : provider === "chatgpt" ? DEFAULT_CHATGPT_USER_DAILY_LIMIT : DEFAULT_CHAT_USER_DAILY_LIMIT;
  if (!Number.isInteger(userDailyLimit) || userDailyLimit < 1 || userDailyLimit > 1_000) {
    problems.push("CHAT_USER_DAILY_LIMIT is not a whole number from 1 to 1000");
  }
  const triageLimit = optional("CHAT_TRIAGE_DAILY_LIMIT");
  const triageDailyLimit = triageLimit !== undefined ? Number(triageLimit) : provider === "anthropic" ? DEFAULT_ANTHROPIC_TRIAGE_DAILY_LIMIT : provider === "chatgpt" ? DEFAULT_CHATGPT_TRIAGE_DAILY_LIMIT : 0;
  if (!Number.isInteger(triageDailyLimit) || triageDailyLimit < 0 || triageDailyLimit > 10_000) {
    problems.push("CHAT_TRIAGE_DAILY_LIMIT is not a whole number from 0 to 10000");
  }
  const digestLimit = optional("CHAT_DIGEST_DAILY_LIMIT");
  // Free providers don't spend requests in the background by default.
  const background = provider === "anthropic" || provider === "chatgpt";
  const digestDailyLimit = digestLimit !== undefined ? Number(digestLimit) : background ? DEFAULT_DIGEST_DAILY_LIMIT : 0;
  if (!Number.isInteger(digestDailyLimit) || digestDailyLimit < 0 || digestDailyLimit > 1_000) {
    problems.push("CHAT_DIGEST_DAILY_LIMIT is not a whole number from 0 to 1000");
  }
  const chimeLimit = optional("CHAT_CHIME_DAILY_LIMIT");
  const chimeDailyLimit = chimeLimit !== undefined ? Number(chimeLimit) : background ? DEFAULT_CHIME_DAILY_LIMIT : 0;
  if (!Number.isInteger(chimeDailyLimit) || chimeDailyLimit < 0 || chimeDailyLimit > 1_000) {
    problems.push("CHAT_CHIME_DAILY_LIMIT is not a whole number from 0 to 1000");
  }
  const imageLimit = optional("CHAT_IMAGE_DAILY_LIMIT");
  const imageDailyLimit = imageLimit !== undefined ? Number(imageLimit) : 0;
  if (!Number.isInteger(imageDailyLimit) || imageDailyLimit < 0 || imageDailyLimit > 1_000) {
    problems.push("CHAT_IMAGE_DAILY_LIMIT is not a whole number from 0 to 1000");
  } else if (imageDailyLimit > 0 && provider !== "hermes") problems.push("CHAT_IMAGE_DAILY_LIMIT is set without CHAT_PROVIDER=hermes, which makes the images");
  // Not a problem with another provider, unlike images: rolling back from Hermes needs only CHAT_PROVIDER (ADR 0034).
  const searchLimit = optional("CHAT_SEARCH_DAILY_LIMIT");
  const searchDailyLimit = searchLimit !== undefined ? Number(searchLimit) : 0;
  if (!Number.isInteger(searchDailyLimit) || searchDailyLimit < 0 || searchDailyLimit > 1_000) {
    problems.push("CHAT_SEARCH_DAILY_LIMIT is not a whole number from 0 to 1000");
  }
  const searchMembersOnly = optional("CHAT_SEARCH_MEMBERS_ONLY")?.toLowerCase() ?? "false";
  if (searchMembersOnly !== "true" && searchMembersOnly !== "false") problems.push("CHAT_SEARCH_MEMBERS_ONLY is not true or false");
  const memoryLogChannelId = snowflake("MEMORY_LOG_CHANNEL_ID", optional("MEMORY_LOG_CHANNEL_ID"));
  const chatWanted = chatChannelIds.length > 0 || dmSwitch === "true";
  // ChatGPT has no key: it signs in, and its model is what it can't answer without.
  const { key: credential, name: keyName } = {
    exosai: { key: exosaiApiKey, name: "EXOSAI_API_KEY" },
    hermes: { key: hermesApiKey, name: "HERMES_API_KEY" },
    openrouter: { key: openRouterApiKey, name: "OPENROUTER_API_KEY" },
    anthropic: { key: anthropicApiKey, name: "ANTHROPIC_API_KEY" },
    chatgpt: { key: chatgptModel, name: "CHATGPT_MODEL" },
    gemini: { key: geminiApiKey, name: "GEMINI_API_KEY" },
  }[provider as ChatProvider] ?? { key: geminiApiKey, name: "GEMINI_API_KEY" };
  if (chatWanted && !credential) problems.push(`CHAT_CHANNEL_IDS or CHAT_DMS is set without ${keyName}`);
  if (chatWanted && provider === "hermes") {
    if (!bridgeSecret) problems.push("CHAT_PROVIDER=hermes is set without HERMES_BRIDGE_SECRET");
    if (!exosaiApiKey) problems.push("CHAT_PROVIDER=hermes is set without EXOSAI_API_KEY, which answers when Hermes can't");
    if (bridgePort === healthPort) problems.push("HERMES_BRIDGE_PORT is the same as HEALTH_PORT");
  }

  if (problems.length > 0) throw new ConfigError(problems);

  return {
    discordBotToken,
    discordClientId,
    discordGuildId,
    siteUrl,
    siteApi: siteApiUrl && siteApiKey ? { url: siteApiUrl, key: siteApiKey } : undefined,
    siteSync: siteApiUrl && siteSyncKey ? { url: siteApiUrl, key: siteSyncKey } : undefined,
    healthPort,
    logLevel: level as LogLevel,
    incidentWebhookUrl,
    postChannels,
    staffLogChannelId,
    staffRoleIds,
    memberCommandsPublic: publicSwitch === "true",
    memberRoleId,
    creatorId,
    announce,
    remind,
    chat:
      chatWanted && credential
        ? {
            provider: provider as ChatProvider,
            apiKey: provider === "chatgpt" ? "" : credential,
            ...(provider === "chatgpt" ? { authFile } : {}),
            // Hermes's model is its profile's: the answer names it.
            models: provider === "openrouter" ? openRouterModels : provider === "exosai" ? [EXOSAI_MODEL] : provider === "hermes" ? [] : provider === "anthropic" ? [anthropicModel] : provider === "chatgpt" ? [credential] : [geminiModel],
            thinkingLevel: thinkingLevel as ThinkingLevel,
            channelIds: chatChannelIds,
            dms: dmSwitch === "true",
            dmInbox: inboxSwitch === "true",
            follow: followSwitch === "true",
            web: webSwitch === "true",
            dailyLimit,
            userDailyLimit,
            triageDailyLimit,
            digestDailyLimit,
            chimeDailyLimit,
            memoryLogChannelId,
            ...(provider === "hermes" && hermesOrigin && bridgeSecret && exosaiApiKey
              ? { hermes: { url: hermesOrigin.origin, bridgePort, bridgeSecret, fallbackKey: exosaiApiKey, imageDailyLimit } }
              : {}),
            ...(searchDailyLimit > 0 ? { webSearch: { dailyLimit: searchDailyLimit, membersOnly: searchMembersOnly === "true" } } : {}),
          }
        : undefined,
  };
}
