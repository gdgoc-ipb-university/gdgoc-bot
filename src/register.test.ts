import { describe, expect, it, vi } from "vitest";
import { createCommands } from "./commands/index.ts";
import { registerCommands } from "./register.ts";

const commands = createCommands({
  staffLogChannelId: undefined,
  staffRoleIds: [],
  siteUrl: "https://www.example.com",
  siteApi: undefined,
  memberCommandsPublic: false,
  memberRoleId: undefined,
});

describe("registerCommands", () => {
  it("overwrites the server's commands with the full list in one request", async () => {
    const rest = { put: vi.fn(async () => []) };
    const names = await registerCommands({ rest, clientId: "111111111111111111", guildId: "222222222222222222", commands });
    expect(names).toEqual(["ping", "umumkan", "jeda", "profil"]);
    expect(rest.put).toHaveBeenCalledTimes(1);
    expect(rest.put).toHaveBeenCalledWith("/applications/111111111111111111/guilds/222222222222222222/commands", {
      body: commands.map((command) => command.data),
    });
  });

  it("passes on Discord's refusal", async () => {
    const rest = { put: vi.fn(async () => Promise.reject(new Error("Missing Access"))) };
    await expect(
      registerCommands({ rest, clientId: "111111111111111111", guildId: "222222222222222222", commands }),
    ).rejects.toThrow("Missing Access");
  });
});
