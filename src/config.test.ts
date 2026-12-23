import { describe, expect, it } from "vitest";
import {
  ConfigError,
  DEFAULT_ANNOUNCE_INTERVAL_MINUTES,
  DEFAULT_CHAT_DAILY_LIMIT,
  DEFAULT_CHAT_USER_DAILY_LIMIT,
  DEFAULT_ANTHROPIC_DAILY_LIMIT,
  DEFAULT_ANTHROPIC_THINKING_LEVEL,
  DEFAULT_ANTHROPIC_TRIAGE_DAILY_LIMIT,
  DEFAULT_ANTHROPIC_USER_DAILY_LIMIT,
  DEFAULT_CHIME_DAILY_LIMIT,
  DEFAULT_DIGEST_DAILY_LIMIT,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_CHATGPT_DAILY_LIMIT,
  DEFAULT_CHATGPT_TRIAGE_DAILY_LIMIT,
  DEFAULT_CHATGPT_USER_DAILY_LIMIT,
  DEFAULT_OPENROUTER_DAILY_LIMIT,
  DEFAULT_OPENROUTER_MODELS,
  isFreeModel,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GEMINI_THINKING_LEVEL,
  DEFAULT_HEALTH_PORT,
  loadConfig,
} from "./config.ts";

const valid = {
  DISCORD_BOT_TOKEN: "test-token-value",
  DISCORD_CLIENT_ID: "123456789012345678",
  DISCORD_GUILD_ID: "876543210987654321",
  SITE_URL: "https://www.example.com/",
};

function problemsOf(env: Record<string, string | undefined>): readonly string[] {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  throw new Error("expected a ConfigError");
}

describe("loadConfig", () => {
  it("reads the required values and fills in defaults", () => {
    expect(loadConfig(valid)).toEqual({
      discordBotToken: "test-token-value",
      discordClientId: "123456789012345678",
      discordGuildId: "876543210987654321",
      siteUrl: "https://www.example.com",
      siteApi: undefined,
      healthPort: DEFAULT_HEALTH_PORT,
      incidentWebhookUrl: undefined,
      logLevel: "info",
      postChannels: { rules: undefined, welcome: undefined, perkenalan: undefined, verifikasi: undefined },
      staffLogChannelId: undefined,
      staffRoleIds: [],
      memberCommandsPublic: false,
      memberRoleId: undefined,
      creatorId: undefined,
      announce: {
        eventsChannelId: undefined,
        tasksChannelId: undefined,
        eventsPingRoleId: undefined,
        tasksPingRoleId: undefined,
        intervalMinutes: DEFAULT_ANNOUNCE_INTERVAL_MINUTES,
      },
      remind: { beforeHours: [24, 2], pingRoleId: undefined },
      chat: undefined,
    });
  });

  it("reads the optional values", () => {
    const config = loadConfig({
      ...valid,
      SITE_API_URL: "https://example-deployment.convex.site/bot/v1/",
      SITE_API_KEY: "read-key",
      HEALTH_PORT: "3999",
      LOG_LEVEL: "debug",
      RULES_CHANNEL_ID: "333333333333333333",
      WELCOME_CHANNEL_ID: "444444444444444444",
      PERKENALAN_CHANNEL_ID: "888888888888888888",
      VERIFY_CHANNEL_ID: "888888888888888889",
      STAFF_LOG_CHANNEL_ID: "555555555555555555",
      STAFF_ROLE_IDS: "555555555555555551, 555555555555555552,",
      MEMBER_COMMANDS_PUBLIC: "TRUE",
      MEMBER_ROLE_ID: "666666666666666666",
      CREATOR_DISCORD_ID: "689108865857355930",
      ANNOUNCE_EVENTS_CHANNEL_ID: "777777777777777771",
      ANNOUNCE_TASKS_CHANNEL_ID: "777777777777777772",
      ANNOUNCE_EVENTS_PING_ROLE_ID: "777777777777777773",
      ANNOUNCE_TASKS_PING_ROLE_ID: "777777777777777774",
      ANNOUNCE_INTERVAL_MINUTES: "2",
      REMIND_BEFORE_HOURS: " 2, 48 ,24,2",
      REMIND_PING_ROLE_ID: "777777777777777775",
      GEMINI_API_KEY: "gemini-key",
      GEMINI_MODEL: "gemini-3.1-flash-lite",
      GEMINI_THINKING_LEVEL: "Medium",
      CHAT_CHANNEL_IDS: "888888888888888881, 888888888888888882,",
      CHAT_DMS: "True",
      CHAT_FOLLOW: "FALSE",
      CHAT_WEB: "False",
      CHAT_DAILY_LIMIT: "250",
      MEMORY_LOG_CHANNEL_ID: "999999999999999991",
    });
    expect(config).toMatchObject({
      siteApi: { url: "https://example-deployment.convex.site", key: "read-key" },
      healthPort: 3999,
      incidentWebhookUrl: undefined,
      logLevel: "debug",
      postChannels: { rules: "333333333333333333", welcome: "444444444444444444", perkenalan: "888888888888888888", verifikasi: "888888888888888889" },
      staffLogChannelId: "555555555555555555",
      staffRoleIds: ["555555555555555551", "555555555555555552"],
      memberCommandsPublic: true,
      memberRoleId: "666666666666666666",
      creatorId: "689108865857355930",
      announce: {
        eventsChannelId: "777777777777777771",
        tasksChannelId: "777777777777777772",
        eventsPingRoleId: "777777777777777773",
        tasksPingRoleId: "777777777777777774",
        intervalMinutes: 2,
      },
      remind: { beforeHours: [48, 24, 2], pingRoleId: "777777777777777775" },
      chat: {
        provider: "gemini",
        apiKey: "gemini-key",
        models: ["gemini-3.1-flash-lite"],
        thinkingLevel: "medium",
        channelIds: ["888888888888888881", "888888888888888882"],
        dms: true,
        follow: false,
        web: false,
        dailyLimit: 250,
        memoryLogChannelId: "999999999999999991",
      },
    });
  });

  it("treats empty values as unset, as in a copied .env.example", () => {
    const config = loadConfig({
      ...valid,
      SITE_API_URL: "",
      SITE_API_KEY: "",
      HEALTH_PORT: " ",
      LOG_LEVEL: "",
      RULES_CHANNEL_ID: "",
      PERKENALAN_CHANNEL_ID: "",
      MEMBER_COMMANDS_PUBLIC: "",
      STAFF_ROLE_IDS: " , ",
    });
    expect(config).toMatchObject({
      memberCommandsPublic: false,
      staffRoleIds: [],
      siteApi: undefined,
      healthPort: DEFAULT_HEALTH_PORT,
      incidentWebhookUrl: undefined,
      logLevel: "info",
      postChannels: { rules: undefined, perkenalan: undefined },
    });
  });

  it("names every missing variable at once", () => {
    expect(problemsOf({ DISCORD_BOT_TOKEN: "" })).toEqual([
      "DISCORD_BOT_TOKEN is not set",
      "DISCORD_CLIENT_ID is not set",
      "DISCORD_GUILD_ID is not set",
      "SITE_URL is not set",
    ]);
  });

  it("refuses malformed values without repeating them", () => {
    const env = {
      ...valid,
      DISCORD_CLIENT_ID: "secret-looking-1",
      DISCORD_GUILD_ID: "12",
      SITE_URL: "ftp://secret-looking-2",
      INCIDENT_WEBHOOK_URL: "https://secret-looking-14.example/api/webhooks/1/secret-looking-15",
      HEALTH_PORT: "70000",
      LOG_LEVEL: "loud",
      RULES_CHANNEL_ID: "#rules",
      WELCOME_CHANNEL_ID: "1234",
      PERKENALAN_CHANNEL_ID: "perkenalan",
      VERIFY_CHANNEL_ID: "#verifikasi",
      STAFF_LOG_CHANNEL_ID: "staff-log",
      STAFF_ROLE_IDS: "555555555555555551,@core-team",
      SITE_API_URL: "secret-looking-3",
      SITE_API_KEY: "secret looking 4",
      MEMBER_COMMANDS_PUBLIC: "yes",
      MEMBER_ROLE_ID: "member",
      CREATOR_DISCORD_ID: "aldio",
      ANNOUNCE_EVENTS_CHANNEL_ID: "#bot-testing",
      ANNOUNCE_TASKS_PING_ROLE_ID: "@kabar",
      ANNOUNCE_INTERVAL_MINUTES: "0.5",
      REMIND_BEFORE_HOURS: "24,0",
      REMIND_PING_ROLE_ID: "@cohort",
      GEMINI_API_KEY: "secret looking 5",
      GEMINI_MODEL: "models/secret-looking-6?",
      CHAT_PROVIDER: "secret-looking-9",
      OPENROUTER_API_KEY: "secret looking 10",
      OPENROUTER_MODELS: "google/gemma-4-31b-it:free, secret-looking/paid-11",
      ANTHROPIC_API_KEY: "secret looking 12",
      ANTHROPIC_MODEL: "secret-looking-13",
      GEMINI_THINKING_LEVEL: "secret-looking-7",
      CHAT_CHANNEL_IDS: "888888888888888881,#bot-testing",
      CHAT_DMS: "on",
      CHAT_DM_INBOX: "yes",
      CHAT_FOLLOW: "maybe",
      CHAT_WEB: "members",
      CHAT_DAILY_LIMIT: "0",
      CHAT_USER_DAILY_LIMIT: "lots",
      CHAT_TRIAGE_DAILY_LIMIT: "-1",
      MEMORY_LOG_CHANNEL_ID: "#gogo-ingatan",
      CHAT_DIGEST_DAILY_LIMIT: "many",
      CHAT_CHIME_DAILY_LIMIT: "1.5",
    };
    const problems = problemsOf(env);
    expect(problems).toEqual([
      "DISCORD_CLIENT_ID is not a Discord id",
      "DISCORD_GUILD_ID is not a Discord id",
      "SITE_URL is not an http(s) URL",
      "INCIDENT_WEBHOOK_URL is not a Discord webhook URL",
      "HEALTH_PORT is not a port number",
      "LOG_LEVEL is not one of debug, info, warn, error",
      "RULES_CHANNEL_ID is not a Discord id",
      "WELCOME_CHANNEL_ID is not a Discord id",
      "PERKENALAN_CHANNEL_ID is not a Discord id",
      "VERIFY_CHANNEL_ID is not a Discord id",
      "STAFF_LOG_CHANNEL_ID is not a Discord id",
      "STAFF_ROLE_IDS is not a comma-separated list of Discord ids",
      "MEMBER_ROLE_ID is not a Discord id",
      "CREATOR_DISCORD_ID is not a Discord id",
      "MEMBER_COMMANDS_PUBLIC is not true or false",
      "ANNOUNCE_INTERVAL_MINUTES is not a whole number of minutes from 1 to 60",
      "ANNOUNCE_EVENTS_CHANNEL_ID is not a Discord id",
      "ANNOUNCE_TASKS_PING_ROLE_ID is not a Discord id",
      "REMIND_BEFORE_HOURS is not a list of whole hours from 1 to 168, such as 24,2",
      "REMIND_PING_ROLE_ID is not a Discord id",
      "SITE_API_URL is not an http(s) URL",
      "SITE_API_KEY contains a space",
      "CHAT_PROVIDER is not one of gemini, openrouter, anthropic, chatgpt, exosai, hermes",
      "GEMINI_API_KEY contains a space",
      "OPENROUTER_API_KEY contains a space",
      "OPENROUTER_MODELS is not a comma-separated list of free models (ending in :free, or openrouter/free)",
      "ANTHROPIC_API_KEY contains a space",
      "ANTHROPIC_MODEL is not a model name such as claude-sonnet-5-5",
      "GEMINI_MODEL is not a model name such as gemini-3.5-flash-lite",
      "GEMINI_THINKING_LEVEL is not one of minimal, low, medium, high, auto",
      "CHAT_CHANNEL_IDS is not a comma-separated list of Discord ids",
      "CHAT_DMS is not true or false",
      "CHAT_DM_INBOX is not true or false",
      "CHAT_FOLLOW is not true or false",
      "CHAT_WEB is not true or false",
      "CHAT_DAILY_LIMIT is not a whole number from 1 to 10000",
      "CHAT_USER_DAILY_LIMIT is not a whole number from 1 to 1000",
      "CHAT_TRIAGE_DAILY_LIMIT is not a whole number from 0 to 10000",
      "CHAT_DIGEST_DAILY_LIMIT is not a whole number from 0 to 1000",
      "CHAT_CHIME_DAILY_LIMIT is not a whole number from 0 to 1000",
      "MEMORY_LOG_CHANNEL_ID is not a Discord id",
    ]);
    expect(problems.join(" ")).not.toMatch(/secret.looking|test-token-value/);
  });

  it("reads the site sync key, only with the site's URL, long enough and not the read key (#129)", () => {
    const site = { ...valid, SITE_API_URL: "https://example-deployment.convex.site", SITE_API_KEY: "read-key" };
    const key = "s".repeat(32);
    expect(loadConfig({ ...site, SITE_SYNC_KEY: key }).siteSync).toEqual({ url: "https://example-deployment.convex.site", key });
    expect(loadConfig(site).siteSync).toBeUndefined();
    expect(problemsOf({ ...valid, SITE_SYNC_KEY: key })).toEqual(["SITE_SYNC_KEY is set without SITE_API_URL"]);
    expect(problemsOf({ ...site, SITE_SYNC_KEY: "short" })).toEqual(["SITE_SYNC_KEY is shorter than 32 characters"]);
    expect(problemsOf({ ...site, SITE_SYNC_KEY: `${key} x` })).toEqual(["SITE_SYNC_KEY contains a space"]);
    expect(problemsOf({ ...site, SITE_API_KEY: key, SITE_SYNC_KEY: key })).toEqual(["SITE_SYNC_KEY is the same as SITE_API_KEY"]);
    // A problem names the variable, never its value.
    expect(problemsOf({ ...site, SITE_SYNC_KEY: "secret-looking-sync" }).join(" ")).not.toContain("secret-looking-sync");
  });

  it("keeps the DM inbox off unless asked for, which needs the site sync (gdgoc-web#929)", () => {
    const site = { ...valid, SITE_API_URL: "https://example-deployment.convex.site", SITE_API_KEY: "read-key", GEMINI_API_KEY: "gemini-key", CHAT_DMS: "true" };
    const sync = { SITE_SYNC_KEY: "s".repeat(32) };
    expect(loadConfig({ ...site, ...sync }).chat?.dmInbox).toBe(false);
    expect(loadConfig({ ...site, ...sync, CHAT_DM_INBOX: "True" }).chat?.dmInbox).toBe(true);
    expect(problemsOf({ ...site, CHAT_DM_INBOX: "true" })).toEqual(["CHAT_DM_INBOX is set without SITE_SYNC_KEY"]);
  });

  it("reads the incident webhook, a Discord webhook URL only", () => {
    const webhook = "https://discord.com/api/webhooks/123456789012345678/abc-DEF_123";
    expect(loadConfig({ ...valid, INCIDENT_WEBHOOK_URL: webhook }).incidentWebhookUrl).toBe(webhook);
    expect(loadConfig({ ...valid, INCIDENT_WEBHOOK_URL: " " }).incidentWebhookUrl).toBeUndefined();
    for (const wrong of ["http://discord.com/api/webhooks/1/abc", "https://discord.com/channels/1/2", "https://discord.com.example/api/webhooks/1/abc", "not a url"]) {
      expect(problemsOf({ ...valid, INCIDENT_WEBHOOK_URL: wrong })).toEqual(["INCIDENT_WEBHOOK_URL is not a Discord webhook URL"]);
    }
  });

  it("wants the site API's URL and key together", () => {
    expect(problemsOf({ ...valid, SITE_API_URL: "https://example-deployment.convex.site" })).toEqual([
      "SITE_API_URL is set without SITE_API_KEY",
    ]);
    expect(problemsOf({ ...valid, SITE_API_KEY: "read-key" })).toEqual(["SITE_API_KEY is set without SITE_API_URL"]);
  });

  describe("chat", () => {
    const channel = "888888888888888881";

    it("is off without a channel and without DMs, also with a key", () => {
      expect(loadConfig({ ...valid, GEMINI_API_KEY: "gemini-key" }).chat).toBeUndefined();
      expect(loadConfig({ ...valid, GEMINI_API_KEY: "gemini-key", CHAT_CHANNEL_IDS: " , ", CHAT_DMS: "false" }).chat).toBeUndefined();
    });

    it("answers in the listed channels, with DMs off and the defaults", () => {
      expect(loadConfig({ ...valid, GEMINI_API_KEY: "gemini-key", CHAT_CHANNEL_IDS: channel }).chat).toEqual({
        provider: "gemini",
        apiKey: "gemini-key",
        models: [DEFAULT_GEMINI_MODEL],
        thinkingLevel: DEFAULT_GEMINI_THINKING_LEVEL,
        channelIds: [channel],
        dms: false,
        dmInbox: false,
        follow: true,
        web: true,
        dailyLimit: DEFAULT_CHAT_DAILY_LIMIT,
        userDailyLimit: DEFAULT_CHAT_USER_DAILY_LIMIT,
        // Each triage would spend the free quota.
        triageDailyLimit: 0,
        digestDailyLimit: 0,
        chimeDailyLimit: 0,
      });
    });

    it("thinks at the low level with Gemini unless told otherwise", () => {
      expect(DEFAULT_GEMINI_THINKING_LEVEL).toBe("low");
      expect(loadConfig({ ...valid, GEMINI_API_KEY: "gemini-key", CHAT_CHANNEL_IDS: channel, GEMINI_THINKING_LEVEL: "" }).chat?.thinkingLevel).toBe("low");
      expect(loadConfig({ ...valid, GEMINI_API_KEY: "gemini-key", CHAT_CHANNEL_IDS: channel, GEMINI_THINKING_LEVEL: "minimal" }).chat?.thinkingLevel).toBe("minimal");
      expect(loadConfig({ ...valid, GEMINI_API_KEY: "gemini-key", CHAT_CHANNEL_IDS: channel, GEMINI_THINKING_LEVEL: "Auto" }).chat?.thinkingLevel).toBe("auto");
    });

    it("reads CHAT_THINKING_LEVEL before GEMINI_THINKING_LEVEL, its older name, and names the one that is wrong (#154)", () => {
      const env = { ...valid, GEMINI_API_KEY: "gemini-key", CHAT_CHANNEL_IDS: channel };
      expect(loadConfig({ ...env, CHAT_THINKING_LEVEL: "high", GEMINI_THINKING_LEVEL: "minimal" }).chat?.thinkingLevel).toBe("high");
      expect(loadConfig({ ...env, CHAT_THINKING_LEVEL: "", GEMINI_THINKING_LEVEL: "minimal" }).chat?.thinkingLevel).toBe("minimal");
      expect(problemsOf({ ...env, CHAT_THINKING_LEVEL: "max", GEMINI_THINKING_LEVEL: "low" })).toEqual(["CHAT_THINKING_LEVEL is not one of minimal, low, medium, high, auto"]);
    });

    it("answers through Claude Sonnet on Anthropic's API at auto, under its own daily caps (#154)", () => {
      const env = { ...valid, CHAT_PROVIDER: "Anthropic", ANTHROPIC_API_KEY: "sk-ant-test", CHAT_CHANNEL_IDS: channel };
      expect(loadConfig(env).chat).toMatchObject({ provider: "anthropic", apiKey: "sk-ant-test", models: [DEFAULT_ANTHROPIC_MODEL], thinkingLevel: DEFAULT_ANTHROPIC_THINKING_LEVEL, dailyLimit: DEFAULT_ANTHROPIC_DAILY_LIMIT });
      expect([DEFAULT_ANTHROPIC_MODEL, DEFAULT_ANTHROPIC_THINKING_LEVEL]).toEqual(["claude-sonnet-5-5", "auto"]);
      expect([DEFAULT_ANTHROPIC_DAILY_LIMIT, DEFAULT_ANTHROPIC_USER_DAILY_LIMIT, DEFAULT_ANTHROPIC_TRIAGE_DAILY_LIMIT, DEFAULT_DIGEST_DAILY_LIMIT, DEFAULT_CHIME_DAILY_LIMIT]).toEqual([1_000, 50, 2_000, 12, 30]);
      expect(loadConfig({ ...env, GEMINI_THINKING_LEVEL: "low" }).chat?.thinkingLevel).toBe("low");
      expect(loadConfig(env).chat?.userDailyLimit).toBe(DEFAULT_ANTHROPIC_USER_DAILY_LIMIT);
      expect(loadConfig({ ...env, CHAT_USER_DAILY_LIMIT: "5" }).chat?.userDailyLimit).toBe(5);
      expect(loadConfig(env).chat?.triageDailyLimit).toBe(DEFAULT_ANTHROPIC_TRIAGE_DAILY_LIMIT);
      expect(loadConfig({ ...env, CHAT_TRIAGE_DAILY_LIMIT: "0" }).chat?.triageDailyLimit).toBe(0);
      expect(loadConfig(env).chat?.digestDailyLimit).toBe(DEFAULT_DIGEST_DAILY_LIMIT);
      expect(loadConfig({ ...env, CHAT_DIGEST_DAILY_LIMIT: "0" }).chat?.digestDailyLimit).toBe(0);
      expect(loadConfig(env).chat?.chimeDailyLimit).toBe(DEFAULT_CHIME_DAILY_LIMIT);
      expect(loadConfig({ ...env, CHAT_CHIME_DAILY_LIMIT: "0" }).chat?.chimeDailyLimit).toBe(0);
      expect(loadConfig({ ...env, ANTHROPIC_MODEL: "claude-haiku-5-5", CHAT_DAILY_LIMIT: "100" }).chat).toMatchObject({ models: ["claude-haiku-5-5"], dailyLimit: 100 });
      // Another provider's key doesn't answer through Anthropic.
      expect(problemsOf({ ...valid, CHAT_PROVIDER: "anthropic", OPENROUTER_API_KEY: "or-key", CHAT_CHANNEL_IDS: channel })).toEqual([
        "CHAT_CHANNEL_IDS or CHAT_DMS is set without ANTHROPIC_API_KEY",
      ]);
    });

    it("answers on a ChatGPT plan with the model named, signed in from CHATGPT_AUTH_FILE, under caps sized for the plan (#211)", () => {
      const env = { ...valid, CHAT_PROVIDER: "ChatGPT", CHATGPT_MODEL: "gpt-test", CHAT_CHANNEL_IDS: channel };
      expect(loadConfig(env).chat).toMatchObject({
        provider: "chatgpt",
        apiKey: "",
        authFile: undefined,
        models: ["gpt-test"],
        thinkingLevel: DEFAULT_GEMINI_THINKING_LEVEL,
        dailyLimit: DEFAULT_CHATGPT_DAILY_LIMIT,
        userDailyLimit: DEFAULT_CHATGPT_USER_DAILY_LIMIT,
        triageDailyLimit: DEFAULT_CHATGPT_TRIAGE_DAILY_LIMIT,
        digestDailyLimit: DEFAULT_DIGEST_DAILY_LIMIT,
        chimeDailyLimit: DEFAULT_CHIME_DAILY_LIMIT,
      });
      expect([DEFAULT_CHATGPT_DAILY_LIMIT, DEFAULT_CHATGPT_USER_DAILY_LIMIT, DEFAULT_CHATGPT_TRIAGE_DAILY_LIMIT]).toEqual([300, 30, 300]);
      expect(loadConfig({ ...env, CHATGPT_AUTH_FILE: "/home/bot/credentials/gdgoc-bot/chatgpt-auth.json" }).chat?.authFile).toBe("/home/bot/credentials/gdgoc-bot/chatgpt-auth.json");
      // No model is guessed, and another provider's key doesn't stand in for the sign-in.
      expect(problemsOf({ ...valid, CHAT_PROVIDER: "chatgpt", ANTHROPIC_API_KEY: "sk-ant-test", CHAT_CHANNEL_IDS: channel })).toEqual(["CHAT_CHANNEL_IDS or CHAT_DMS is set without CHATGPT_MODEL"]);
      expect(problemsOf({ ...env, CHATGPT_MODEL: "gpt test", CHATGPT_AUTH_FILE: "chatgpt-auth.json" })).toEqual([
        "CHATGPT_MODEL is not a model name; pnpm chatgpt-auth models lists them",
        "CHATGPT_AUTH_FILE is not an absolute path",
      ]);
      expect(loadConfig({ ...valid, CHAT_PROVIDER: "chatgpt", CHATGPT_MODEL: "gpt-test" }).chat).toBeUndefined();
    });

    it("requires ExosAI's own key only for enabled chat and fixes the model and direct-call defaults", () => {
      const env = { ...valid, CHAT_PROVIDER: "ExosAI", GEMINI_API_KEY: "gemini-key", OPENROUTER_API_KEY: "or-key" };
      expect(loadConfig(env).chat).toBeUndefined();
      expect(problemsOf({ ...env, CHAT_DMS: "true", EXOSAI_API_KEY: " " })).toEqual(["CHAT_CHANNEL_IDS or CHAT_DMS is set without EXOSAI_API_KEY"]);
      expect(problemsOf({ ...env, CHAT_CHANNEL_IDS: channel, EXOSAI_API_KEY: "not valid" })).toEqual(["EXOSAI_API_KEY contains a space"]);
      expect(loadConfig({ ...env, EXOSAI_API_KEY: "test-exosai", CHAT_CHANNEL_IDS: channel, EXOSAI_MODEL: "paid", CHAT_THINKING_LEVEL: "high" }).chat).toMatchObject({
        provider: "exosai",
        apiKey: "test-exosai",
        models: ["deepseek-v4.1-flash:free"],
        dailyLimit: 400,
        userDailyLimit: 20,
        triageDailyLimit: 0,
        chimeDailyLimit: 0,
        digestDailyLimit: 0,
      });
    });

    it("answers through Hermes on loopback with its bridge and ExosAI's key for the fallback, at ExosAI's defaults (#236)", () => {
      const secret = "s".repeat(32);
      const env = { ...valid, CHAT_PROVIDER: "hermes", HERMES_API_KEY: "hermes-key", HERMES_BRIDGE_SECRET: secret, EXOSAI_API_KEY: "test-exosai", CHAT_CHANNEL_IDS: channel };
      expect(loadConfig(env).chat).toMatchObject({
        provider: "hermes",
        apiKey: "hermes-key",
        models: [],
        thinkingLevel: "auto",
        hermes: { url: "http://127.0.0.1:8642", bridgePort: 3111, bridgeSecret: secret, fallbackKey: "test-exosai", imageDailyLimit: 0 },
        dailyLimit: 400,
        userDailyLimit: 20,
        triageDailyLimit: 0,
        chimeDailyLimit: 0,
        digestDailyLimit: 0,
      });
      expect(loadConfig({ ...env, HERMES_API_URL: "http://localhost:18642/", HERMES_BRIDGE_PORT: "3200" }).chat?.hermes).toMatchObject({ url: "http://localhost:18642", bridgePort: 3200 });
      // Hermes and the endpoint stay on the host.
      for (const url of ["https://127.0.0.1:8642", "http://10.0.0.5:8642", "http://hermes.example:8642", "not a url"]) {
        expect(problemsOf({ ...env, HERMES_API_URL: url })).toEqual(["HERMES_API_URL is not an http URL on 127.0.0.1, localhost or [::1]"]);
      }
      expect(problemsOf({ ...env, HERMES_BRIDGE_PORT: "70000" })).toEqual(["HERMES_BRIDGE_PORT is not a port from 1 to 65535"]);
      expect(problemsOf({ ...env, HERMES_BRIDGE_PORT: "3110" })).toEqual(["HERMES_BRIDGE_PORT is the same as HEALTH_PORT"]);
      expect(problemsOf({ ...env, HERMES_BRIDGE_SECRET: "short" })).toEqual(["HERMES_BRIDGE_SECRET is not at least 32 characters without spaces"]);
      expect(problemsOf({ ...env, HERMES_API_KEY: "a key" })).toEqual(["HERMES_API_KEY contains a space"]);
      expect(problemsOf({ ...env, HERMES_API_KEY: "" })).toEqual(["CHAT_CHANNEL_IDS or CHAT_DMS is set without HERMES_API_KEY"]);
      expect(problemsOf({ ...env, HERMES_BRIDGE_SECRET: "", EXOSAI_API_KEY: "" })).toEqual([
        "CHAT_PROVIDER=hermes is set without HERMES_BRIDGE_SECRET",
        "CHAT_PROVIDER=hermes is set without EXOSAI_API_KEY, which answers when Hermes can't",
      ]);
      // Without a channel or DMs the chat stays off, whatever is missing.
      expect(loadConfig({ ...valid, CHAT_PROVIDER: "hermes" }).chat).toBeUndefined();
    });

    it("makes images through Hermes only with a daily cap for the server (#251)", () => {
      const env = { ...valid, CHAT_PROVIDER: "hermes", HERMES_API_KEY: "hermes-key", HERMES_BRIDGE_SECRET: "s".repeat(32), EXOSAI_API_KEY: "test-exosai", CHAT_CHANNEL_IDS: channel };
      expect(loadConfig({ ...env, CHAT_IMAGE_DAILY_LIMIT: "40" }).chat?.hermes?.imageDailyLimit).toBe(40);
      expect(loadConfig({ ...env, CHAT_IMAGE_DAILY_LIMIT: "0" }).chat?.hermes?.imageDailyLimit).toBe(0);
      for (const value of ["-1", "1001", "2.5", "many"]) {
        expect(problemsOf({ ...env, CHAT_IMAGE_DAILY_LIMIT: value })).toEqual(["CHAT_IMAGE_DAILY_LIMIT is not a whole number from 0 to 1000"]);
      }
      // Only Hermes makes them.
      expect(problemsOf({ ...valid, CHAT_IMAGE_DAILY_LIMIT: "40" })).toEqual(["CHAT_IMAGE_DAILY_LIMIT is set without CHAT_PROVIDER=hermes, which makes the images"]);
      expect(loadConfig({ ...valid, CHAT_IMAGE_DAILY_LIMIT: "0" }).chat).toBeUndefined();
    });

    it("searches the web with a daily cap for the server, for everyone unless only members may (#269)", () => {
      const env = { ...valid, CHAT_PROVIDER: "hermes", HERMES_API_KEY: "hermes-key", HERMES_BRIDGE_SECRET: "s".repeat(32), EXOSAI_API_KEY: "test-exosai", CHAT_CHANNEL_IDS: channel };
      expect(loadConfig(env).chat?.webSearch).toBeUndefined();
      expect(loadConfig({ ...env, CHAT_SEARCH_DAILY_LIMIT: "0", CHAT_SEARCH_MEMBERS_ONLY: "true" }).chat?.webSearch).toBeUndefined();
      expect(loadConfig({ ...env, CHAT_SEARCH_DAILY_LIMIT: "300" }).chat?.webSearch).toEqual({ dailyLimit: 300, membersOnly: false });
      expect(loadConfig({ ...env, CHAT_SEARCH_DAILY_LIMIT: "300", CHAT_SEARCH_MEMBERS_ONLY: "TRUE" }).chat?.webSearch).toEqual({ dailyLimit: 300, membersOnly: true });
      for (const value of ["-1", "1001", "2.5", "many"]) {
        expect(problemsOf({ ...env, CHAT_SEARCH_DAILY_LIMIT: value })).toEqual(["CHAT_SEARCH_DAILY_LIMIT is not a whole number from 0 to 1000"]);
      }
      expect(problemsOf({ ...env, CHAT_SEARCH_MEMBERS_ONLY: "yes" })).toEqual(["CHAT_SEARCH_MEMBERS_ONLY is not true or false"]);
      // Rolling back to another provider keeps the bot starting: the chat ignores the limit (ADR 0034).
      const exosai = { ...valid, CHAT_PROVIDER: "exosai", EXOSAI_API_KEY: "test-exosai", CHAT_CHANNEL_IDS: channel, CHAT_SEARCH_DAILY_LIMIT: "300" };
      expect(loadConfig(exosai).chat).toMatchObject({ provider: "exosai", webSearch: { dailyLimit: 300 } });
    });

    it("answers through OpenRouter's free models, in order, under its free daily limit", () => {
      const env = { ...valid, CHAT_PROVIDER: "OpenRouter", OPENROUTER_API_KEY: "or-key", CHAT_CHANNEL_IDS: channel };
      expect(loadConfig(env).chat).toMatchObject({ provider: "openrouter", apiKey: "or-key", models: DEFAULT_OPENROUTER_MODELS, dailyLimit: DEFAULT_OPENROUTER_DAILY_LIMIT });
      expect(DEFAULT_OPENROUTER_DAILY_LIMIT).toBeLessThan(50);
      expect(DEFAULT_OPENROUTER_MODELS.every(isFreeModel)).toBe(true);
      expect(loadConfig({ ...env, OPENROUTER_MODELS: " nvidia/nemotron-3.5-lightning:free ,openrouter/free,", CHAT_DAILY_LIMIT: "950" }).chat).toMatchObject({
        models: ["nvidia/nemotron-3.5-lightning:free", "openrouter/free"],
        dailyLimit: 950,
      });
      // Gemini's key alone doesn't answer through OpenRouter.
      expect(problemsOf({ ...valid, CHAT_PROVIDER: "openrouter", GEMINI_API_KEY: "gemini-key", CHAT_CHANNEL_IDS: channel })).toEqual([
        "CHAT_CHANNEL_IDS or CHAT_DMS is set without OPENROUTER_API_KEY",
      ]);
    });

    it("refuses a model that could cost money", () => {
      const env = { ...valid, CHAT_PROVIDER: "openrouter", OPENROUTER_API_KEY: "or-key", CHAT_CHANNEL_IDS: channel };
      for (const models of ["google/gemma-4-31b-it", "google/gemma-4-31b-it:free,anthropic/some-model", "openrouter/auto", " , "]) {
        expect(problemsOf({ ...env, OPENROUTER_MODELS: models })).toEqual([
          "OPENROUTER_MODELS is not a comma-separated list of free models (ending in :free, or openrouter/free)",
        ]);
      }
      expect(["google/gemma-4-31b-it:free", "openrouter/free", "liquid/lfm-3-1.7b:free"].every(isFreeModel)).toBe(true);
      expect(["gemma:free", "google/gemma-4-31b-it:free:extra", "openrouter/free:free/x"].some(isFreeModel)).toBe(false);
    });

    it("can answer DMs only", () => {
      expect(loadConfig({ ...valid, GEMINI_API_KEY: "gemini-key", CHAT_DMS: "true" }).chat).toMatchObject({ channelIds: [], dms: true });
    });

    it("wants the key once a channel or DMs are set", () => {
      expect(problemsOf({ ...valid, CHAT_CHANNEL_IDS: channel })).toEqual(["CHAT_CHANNEL_IDS or CHAT_DMS is set without GEMINI_API_KEY"]);
      expect(problemsOf({ ...valid, CHAT_DMS: "true" })).toEqual(["CHAT_CHANNEL_IDS or CHAT_DMS is set without GEMINI_API_KEY"]);
    });
  });
});
