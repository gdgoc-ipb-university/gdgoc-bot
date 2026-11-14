import { ChannelType, MessageFlags, PermissionFlagsBits as P, PermissionsBitField, type ChatInputCommandInteraction } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { createLogger } from "../log.ts";
import { EVERY_CHANNEL, openStore, type HeldPost } from "../store/store.ts";
import { JEDA_TEXT, createJeda } from "./jeda.ts";
import { createStaffLog } from "./staff.ts";

const STAFF = "200000000000000001";
const MEMBER = "200000000000000002";
const TASKS = "300000000000000001";
const EVENTS = "300000000000000002";
const STAFF_LOG = "300000000000000009";
const CORE_TEAM = "400000000000000001";
const NOW = 1_794_470_400_000;

function setup(options: { store?: boolean } = {}) {
  const lines: string[] = [];
  const log = createLogger({ write: (line) => lines.push(line) });
  const store = options.store === false ? undefined : openStore(":memory:");
  /** What reached Discord, in order. */
  const calls: string[] = [];
  const staffLog = {
    isTextBased: () => true,
    isSendable: () => true,
    send: vi.fn(async () => {
      calls.push("staff log");
      return {};
    }),
  };
  const client = { channels: { fetch: vi.fn(async (id: string) => (id === STAFF_LOG ? staffLog : null)) } };
  const wake = vi.fn();
  const command = createJeda({ store, wake, staffLog: createStaffLog(STAFF_LOG), staffRoleIds: [CORE_TEAM], now: () => NOW });

  /** Runs `/jeda <sub> [channel]`. `late` makes Discord refuse the deferral, as when 3 seconds have passed. */
  async function run(sub: "mulai" | "selesai", channelId?: string, caller: Caller = {}) {
    const record = (call: string) => async () => void calls.push(call);
    const interaction = {
      user: { id: caller.user ?? STAFF },
      client,
      memberPermissions: new PermissionsBitField(caller.permissions ?? []),
      member: { roles: caller.roles ?? [CORE_TEAM] },
      options: { getSubcommand: () => sub, getChannel: () => (channelId ? { id: channelId } : null) },
      reply: vi.fn(record("reply")),
      deferReply: vi.fn(caller.late ? () => Promise.reject(new Error("Unknown interaction")) : record("defer")),
      editReply: vi.fn(record("edit")),
    };
    await command.execute(interaction as unknown as ChatInputCommandInteraction, { log });
    return interaction;
  }

  /** Runs `/jeda <sub> [channel]` and returns what only the caller read. */
  async function jeda(sub: "mulai" | "selesai", channelId?: string, caller: Caller = {}) {
    const interaction = await run(sub, channelId, caller);
    if (interaction.reply.mock.calls.length > 0) {
      expect(interaction.deferReply).not.toHaveBeenCalled();
      const [answer] = interaction.reply.mock.calls[0] as unknown as [{ content: string; flags: number }];
      expect(answer).toMatchObject({ flags: MessageFlags.Ephemeral });
      return answer.content;
    }
    // Acknowledged at once, only for the caller; the answer replaces "… is thinking".
    expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(interaction.editReply).toHaveBeenCalledOnce();
    const [answer] = interaction.editReply.mock.calls[0] as unknown as [{ content: string; allowedMentions: object }];
    expect(answer).toMatchObject({ allowedMentions: { parse: [] } });
    return answer.content;
  }

  const entries = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { store, run, jeda, wake, staffLog, calls, entries };
}

interface Caller {
  user?: string;
  permissions?: bigint[];
  roles?: string[];
  late?: boolean;
}

const held = (channelId: string, itemId: string): HeldPost => ({
  kind: "task",
  itemId,
  channelId,
  updatedAt: 1,
  cardJson: "{}",
  pingRoleId: null,
  staleAt: null,
  heldAt: NOW,
});

describe("/jeda", () => {
  it("is a staff command for everyone, to start or end a pause in a channel or every channel", () => {
    const { data } = createJeda({ store: undefined });
    expect(data.default_member_permissions ?? null).toBeNull();
    const channel = { name: "channel", required: false, channel_types: [ChannelType.GuildText, ChannelType.GuildAnnouncement] };
    expect(data).toMatchObject({
      name: "jeda",
      contexts: [0],
      options: [
        { name: "mulai", options: [channel] },
        { name: "selesai", options: [channel] },
      ],
    });
  });

  it("refuses anyone who isn't staff, changing nothing", async () => {
    const { store, jeda, staffLog } = setup();
    expect(await jeda("mulai", TASKS, { user: MEMBER, roles: [] })).toBe(JEDA_TEXT.notStaff);
    expect(store?.pauses()).toEqual([]);
    expect(staffLog.send).not.toHaveBeenCalled();
    // Manage Server is staff too.
    await jeda("mulai", TASKS, { permissions: [P.ManageGuild], roles: [] });
    expect(store?.isPaused(TASKS)).toBe(true);
  });

  it("acknowledges before it posts to the staff log, which can take longer than Discord waits", async () => {
    const { jeda, calls } = setup();
    await jeda("mulai", TASKS);
    await jeda("selesai", TASKS);
    expect(calls).toEqual(["defer", "staff log", "edit", "defer", "staff log", "edit"]);
  });

  it("changes nothing when Discord refuses the deferral", async () => {
    const { store, run, staffLog } = setup();
    await expect(run("mulai", TASKS, { late: true })).rejects.toThrow("Unknown interaction");
    expect(store?.pauses()).toEqual([]);
    store?.pause({ scope: TASKS, pausedBy: STAFF, pausedAt: NOW });
    await expect(run("selesai", TASKS, { late: true })).rejects.toThrow("Unknown interaction");
    expect(store?.isPaused(TASKS)).toBe(true);
    expect(staffLog.send).not.toHaveBeenCalled();
  });

  it("says there is nothing to pause while announcements and reminders are off", async () => {
    const { jeda } = setup({ store: false });
    expect(await jeda("mulai")).toBe(JEDA_TEXT.off);
  });

  it("pauses a channel, logs who did it, and says what is paused", async () => {
    const { store, jeda, staffLog, entries } = setup();
    expect(await jeda("mulai", TASKS)).toBe(`${JEDA_TEXT.started(TASKS)}\nSekarang dijeda: <#${TASKS}>.`);
    expect(store?.pauses()).toEqual([{ scope: TASKS, pausedBy: STAFF, pausedAt: NOW }]);
    expect(staffLog.send).toHaveBeenCalledWith({
      content: `<@${STAFF}> menjeda pengumuman dan pengingat di <#${TASKS}>`,
      allowedMentions: { parse: [] },
    });
    expect(entries()).toEqual([expect.objectContaining({ msg: "announcements paused", userId: STAFF, scope: TASKS })]);

    expect(await jeda("mulai", TASKS)).toBe(`<#${TASKS}> sudah dijeda.\nSekarang dijeda: <#${TASKS}>.`);
    expect(staffLog.send).toHaveBeenCalledOnce();
  });

  it("pauses every channel without a channel", async () => {
    const { store, jeda, staffLog } = setup();
    await jeda("mulai", TASKS);
    expect(await jeda("mulai")).toBe(`${JEDA_TEXT.started(EVERY_CHANNEL)}\nSekarang dijeda: <#${TASKS}>, semua channel.`);
    expect(store?.isPaused(EVENTS)).toBe(true);
    expect(staffLog.send).toHaveBeenLastCalledWith(expect.objectContaining({ content: `<@${STAFF}> menjeda pengumuman dan pengingat di semua channel` }));
    expect(await jeda("mulai")).toBe(`Semua channel sudah dijeda.\nSekarang dijeda: <#${TASKS}>, semua channel.`);
  });

  it("ends a channel's pause, and polls at once when posts were held for it", async () => {
    const { store, jeda, wake, staffLog, entries } = setup();
    await jeda("mulai", TASKS);
    await jeda("mulai", EVENTS);
    store?.holdPost(held(TASKS, "task-1"));
    store?.holdPost(held(TASKS, "task-2"));
    store?.holdPost(held(EVENTS, "task-3"));

    expect(await jeda("selesai", TASKS)).toBe(
      `Jeda di <#${TASKS}> selesai. 2 pengumuman yang tertahan dikirim sebentar lagi.\nSekarang dijeda: <#${EVENTS}>.`,
    );
    expect(wake).toHaveBeenCalledOnce();
    expect(staffLog.send).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: `<@${STAFF}> mengakhiri jeda pengumuman dan pengingat di <#${TASKS}>` }),
    );
    expect(entries().at(-1)).toMatchObject({ msg: "announcements resumed", userId: STAFF, scope: TASKS, ended: 1, held: 2 });

    expect(await jeda("selesai", TASKS)).toBe(`<#${TASKS}> tidak sedang dijeda.\nSekarang dijeda: <#${EVENTS}>.`);
    expect(staffLog.send).toHaveBeenCalledTimes(3);
  });

  it("doesn't poll when nothing was held", async () => {
    const { jeda, wake } = setup();
    await jeda("mulai", TASKS);
    expect(await jeda("selesai", TASKS)).toBe(`Jeda di <#${TASKS}> selesai.\nSekarang tidak ada yang dijeda.`);
    expect(wake).not.toHaveBeenCalled();
  });

  it("ends every pause without a channel", async () => {
    const { store, jeda } = setup();
    await jeda("mulai", TASKS);
    await jeda("mulai");
    expect(await jeda("selesai")).toBe("Jeda di semua channel selesai.\nSekarang tidak ada yang dijeda.");
    expect(store?.pauses()).toEqual([]);
    expect(await jeda("selesai")).toBe("Tidak ada yang sedang dijeda.\nSekarang tidak ada yang dijeda.");
  });

  it("says a channel stays paused while every channel is", async () => {
    const { store, jeda, wake } = setup();
    await jeda("mulai");
    expect(await jeda("selesai", TASKS)).toBe(JEDA_TEXT.coveredByAll(TASKS));
    await jeda("mulai", TASKS);
    store?.holdPost(held(TASKS, "task-1"));
    expect(await jeda("selesai", TASKS)).toBe(`Jeda di <#${TASKS}> selesai.\n${JEDA_TEXT.stillPaused}`);
    expect(store?.isPaused(TASKS)).toBe(true);
    expect(wake).not.toHaveBeenCalled();
  });
});
