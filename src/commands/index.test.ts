import { PermissionFlagsBits } from "discord.js";
import { describe, expect, it } from "vitest";
import { fakeSiteApi } from "../site/test-examples.ts";
import { createCommands, type CommandsConfig } from "./index.ts";

const config: CommandsConfig = {
  staffLogChannelId: undefined,
  staffRoleIds: [],
  siteUrl: "https://www.example.com",
  siteApi: undefined,
  memberCommandsPublic: false,
  memberRoleId: undefined,
};
const MEMBER_COMMANDS = ["profil", "event", "tugas"];

describe("createCommands", () => {
  it("leaves out the commands that read the site while its API isn't configured", () => {
    expect(createCommands(config).map((command) => command.data.name)).toEqual(["ping", "umumkan", "profil"]);
  });

  it("adds them with the site API", () => {
    const names = createCommands({ ...config, siteApi: { url: "https://example-deployment.convex.site", key: "k" } }).map(
      (command) => command.data.name,
    );
    expect(names).toEqual(["ping", "umumkan", ...MEMBER_COMMANDS]);
  });

  it.each([
    [false, String(PermissionFlagsBits.ManageGuild)],
    [true, null],
  ])("with MEMBER_COMMANDS_PUBLIC %s, registers the member commands for %s", (memberCommandsPublic, permission) => {
    const commands = createCommands({ ...config, memberCommandsPublic }, fakeSiteApi());
    const members = commands.filter((command) => MEMBER_COMMANDS.includes(command.data.name));
    expect(members.map((command) => command.data.name)).toEqual(MEMBER_COMMANDS);
    for (const { data } of members) expect(data.default_member_permissions ?? null).toBe(permission);
    // The switch never changes who sees /umumkan: everyone, and the bot checks who is staff.
    expect(commands.find((command) => command.data.name === "umumkan")?.data.default_member_permissions ?? null).toBeNull();
  });
});
