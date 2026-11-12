import { describe, expect, it } from "vitest";
import { ConfigError, DEFAULT_HEALTH_PORT, loadConfig } from "./config.ts";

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
      botReadKey: undefined,
      healthPort: DEFAULT_HEALTH_PORT,
      logLevel: "info",
    });
  });

  it("reads the optional values", () => {
    const config = loadConfig({ ...valid, BOT_READ_KEY: "read-key", HEALTH_PORT: "3999", LOG_LEVEL: "debug" });
    expect(config).toMatchObject({ botReadKey: "read-key", healthPort: 3999, logLevel: "debug" });
  });

  it("treats empty values as unset, as in a copied .env.example", () => {
    const config = loadConfig({ ...valid, BOT_READ_KEY: "", HEALTH_PORT: " ", LOG_LEVEL: "" });
    expect(config).toMatchObject({ botReadKey: undefined, healthPort: DEFAULT_HEALTH_PORT, logLevel: "info" });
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
      HEALTH_PORT: "70000",
      LOG_LEVEL: "loud",
    };
    const problems = problemsOf(env);
    expect(problems).toEqual([
      "DISCORD_CLIENT_ID is not a Discord id",
      "DISCORD_GUILD_ID is not a Discord id",
      "SITE_URL is not an http(s) URL",
      "HEALTH_PORT is not a port number",
      "LOG_LEVEL is not one of debug, info, warn, error",
    ]);
    expect(problems.join(" ")).not.toMatch(/secret-looking|test-token-value/);
  });
});
