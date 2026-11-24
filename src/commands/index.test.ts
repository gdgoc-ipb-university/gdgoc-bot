import { PermissionFlagsBits, PermissionsBitField, type ChatInputCommandInteraction } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { createLogger } from "../log.ts";
import { fakeSiteApi } from "../site/test-examples.ts";
import { openStore } from "../store/store.ts";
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
    expect(createCommands(config).map((command) => command.data.name)).toEqual(["ping", "umumkan", "jeda", "profil"]);
  });

  it("adds them with the site API", () => {
    const names = createCommands({ ...config, siteApi: { url: "https://example-deployment.convex.site", key: "k" } }).map(
      (command) => command.data.name,
    );
    expect(names).toEqual(["ping", "umumkan", "jeda", ...MEMBER_COMMANDS]);
  });

  it.each([
    [false, String(PermissionFlagsBits.ManageGuild)],
    [true, null],
  ])("with MEMBER_COMMANDS_PUBLIC %s, registers the member commands for %s", (memberCommandsPublic, permission) => {
    const commands = createCommands({ ...config, memberCommandsPublic }, fakeSiteApi());
    const members = commands.filter((command) => MEMBER_COMMANDS.includes(command.data.name));
    expect(members.map((command) => command.data.name)).toEqual(MEMBER_COMMANDS);
    for (const { data } of members) expect(data.default_member_permissions ?? null).toBe(permission);
    // The switch never changes who sees the staff commands: everyone, and the bot checks who is staff.
    for (const name of ["umumkan", "jeda"]) {
      expect(commands.find((command) => command.data.name === name)?.data.default_member_permissions ?? null).toBeNull();
    }
  });

  it("adds /status, for everyone, once the bot gives it its status", () => {
    const status = () => ({ health: { uptimeSeconds: 0, gatewayPingMs: null }, chat: undefined, announcements: false, reminders: false, pauses: [], errors: [] });
    const commands = createCommands(config, undefined, { status });
    expect(commands.map((command) => command.data.name)).toEqual(["ping", "umumkan", "jeda", "status", "profil"]);
    expect(commands.find((command) => command.data.name === "status")?.data.default_member_permissions ?? null).toBeNull();
  });

  it("adds /memori, a member command, once the chat keeps notes", () => {
    const commands = createCommands(config, undefined, { notes: openStore(":memory:") });
    expect(commands.map((command) => command.data.name)).toEqual(["ping", "umumkan", "jeda", "profil", "memori"]);
    expect(commands.find((command) => command.data.name === "memori")?.data.default_member_permissions).toBe(String(PermissionFlagsBits.ManageGuild));
  });

  it("adds /ingatan, a staff command, while the chat is on (#118)", () => {
    const commands = createCommands(config, undefined, { facts: openStore(":memory:") });
    expect(commands.map((command) => command.data.name)).toEqual(["ping", "umumkan", "jeda", "ingatan", "profil"]);
    // Like the other staff commands, everyone sees it and the bot checks who is staff.
    expect(commands.find((command) => command.data.name === "ingatan")?.data.default_member_permissions ?? null).toBeNull();
  });

  it("gives /jeda the store, and the way to poll at once", async () => {
    const store = openStore(":memory:");
    const wakeAnnouncements = vi.fn();
    const jeda = createCommands(config, undefined, { store, wakeAnnouncements }).find((command) => command.data.name === "jeda");
    const run = (sub: string) =>
      jeda?.execute(
        {
          user: { id: "200000000000000001" },
          memberPermissions: new PermissionsBitField([PermissionFlagsBits.ManageGuild]),
          member: { roles: [] },
          options: { getSubcommand: () => sub, getChannel: () => null },
          deferReply: vi.fn(async () => {}),
          editReply: vi.fn(async () => {}),
        } as unknown as ChatInputCommandInteraction,
        { log: createLogger({ write: () => {} }) },
      );
    await run("mulai");
    expect(store.isPaused("300000000000000001")).toBe(true);
    store.holdPost({ kind: "task", itemId: "task-1", channelId: "300000000000000001", updatedAt: 1, cardJson: "{}", pingRoleId: null, staleAt: null, heldAt: 1 });
    await run("selesai");
    expect(wakeAnnouncements).toHaveBeenCalledOnce();
  });
});
