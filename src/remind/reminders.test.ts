import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { createLogger } from "../log.ts";
import { COLORS } from "../posts/render.ts";
import { SiteApiError, type SiteTask } from "../site/api.ts";
import { EXAMPLE, SERVER_TIME, fakeSiteApi } from "../site/test-examples.ts";
import { EVERY_CHANNEL, openStore, type Store } from "../store/store.ts";
import { HOUR_MS as HOUR, sendDueReminders, syncReminders, timeLeft, type RemindTargets } from "./reminders.ts";

const TASKS = "300000000000000002";
const COHORT = "300000000000000003";
const ROLE = "400000000000000001";
/** Selasa, 1 Desember 2026, 23.59 WIB. */
const DUE = EXAMPLE.task.dueAt;
const NO_PINGS = { parse: [] };
const CATALYST = { id: EXAMPLE.cohort.id, name: "GDGoC Catalyst 2026/27", roles: [] };

const task = (overrides: Partial<SiteTask> = {}): SiteTask => ({ ...EXAMPLE.task, cohort: null, ...overrides });

function fakeChannel(id: string) {
  let sent = 0;
  return {
    isTextBased: () => true,
    isSendable: () => true,
    send: vi.fn<(options: unknown) => Promise<{ id: string; url: string }>>(async () => {
      sent++;
      return { id: `${id}-${sent}`, url: `https://discord.com/channels/1/${id}/${sent}` };
    }),
  };
}

function setup(options: { config?: Partial<RemindTargets>; store?: Store; tasks?: SiteTask[]; at?: number } = {}) {
  let time = options.at ?? DUE - 48 * HOUR;
  const lines: string[] = [];
  const log = createLogger({ level: "debug", write: (line) => lines.push(line) });
  const channels = new Map([TASKS, COHORT].map((id) => [id, fakeChannel(id)]));
  const client = { channels: { fetch: vi.fn(async (id: string) => channels.get(id) ?? null) } } as unknown as Client<true>;
  const siteApi = fakeSiteApi({ tasks: options.tasks ?? [task()] });
  const store = options.store ?? openStore(":memory:");
  const config: RemindTargets = { beforeHours: [24, 2], tasksChannelId: TASKS, pingRoleId: undefined, ...options.config };
  const remind = { client, siteApi, store, config, log, now: () => time };

  return {
    siteApi,
    store,
    channel: (id: string) => channels.get(id) ?? fakeChannel(id),
    /** What the bot does when it wakes: read the site, then send what is due. */
    tick: async () => {
      await syncReminders(remind);
      await sendDueReminders(remind);
    },
    at: (ms: number) => (time = ms),
    tasks: (tasks: SiteTask[]) => siteApi.tasks.mockResolvedValue({ tasks, serverTime: SERVER_TIME }),
    logged: (msg: string) => lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => entry.msg === msg),
  };
}

const sentCard = (call: unknown[] | undefined) => (call?.[0] as { embeds: { description: string; color: number }[] }).embeds[0];

describe("reminders", () => {
  it("sends both reminders on time, the last one pinging the role", async () => {
    const { tick, at, channel } = setup({ config: { pingRoleId: ROLE } });
    await tick();
    at(DUE - 24 * HOUR - 1);
    await tick();
    expect(channel(TASKS).send).not.toHaveBeenCalled();

    at(DUE - 24 * HOUR);
    await tick();
    expect(channel(TASKS).send).toHaveBeenCalledWith({
      embeds: [
        {
          author: { name: "Pengingat tenggat" },
          title: "Wireframe halaman utama",
          url: EXAMPLE.task.url,
          color: COLORS.yellow,
          description: "Tenggat Selasa, 1 Desember 2026, 23.59 WIB\nTinggal 24 jam lagi.",
        },
      ],
      allowedMentions: NO_PINGS,
    });

    at(DUE - 2 * HOUR);
    await tick();
    expect(channel(TASKS).send).toHaveBeenCalledTimes(2);
    const lastCall = channel(TASKS).send.mock.calls[1];
    expect(lastCall?.[0]).toMatchObject({ content: `<@&${ROLE}>`, allowedMentions: { parse: [], roles: [ROLE] } });
    expect(sentCard(lastCall)).toMatchObject({ color: COLORS.red, description: "Tenggat Selasa, 1 Desember 2026, 23.59 WIB\nTinggal 2 jam lagi." });
  });

  it("reminds a cohort task in its cohort's channel, pinging no one while cohort roles are unknown", async () => {
    const { tick, at, channel, siteApi } = setup({ tasks: [task({ cohort: CATALYST })], config: { pingRoleId: ROLE } });
    siteApi.cohorts.mockResolvedValue({ cohorts: [{ ...EXAMPLE.cohort, discordChannelId: COHORT }], serverTime: SERVER_TIME });
    await tick();
    at(DUE - 2 * HOUR);
    await tick();
    expect(channel(TASKS).send).not.toHaveBeenCalled();
    // The 24-hour reminder was more than an hour late by then, so only the 2-hour one went.
    expect(channel(COHORT).send).toHaveBeenCalledTimes(1);
    expect(channel(COHORT).send.mock.calls[0]?.[0]).not.toHaveProperty("content");
    expect(sentCard(channel(COHORT).send.mock.calls[0])?.description).toMatch(/^GDGoC Catalyst 2026\/27 · Tenggat /);
  });

  it("follows a moved deadline", async () => {
    const { tick, at, channel, tasks, logged } = setup();
    await tick();
    const later = DUE + 24 * HOUR;
    tasks([task({ dueAt: later })]);
    await tick();
    expect(logged("reminder cancelled").map((entry) => entry.reason)).toEqual(["the deadline moved", "the deadline moved"]);

    at(DUE - 24 * HOUR);
    await tick();
    expect(channel(TASKS).send).not.toHaveBeenCalled();
    at(later - 24 * HOUR);
    await tick();
    expect(sentCard(channel(TASKS).send.mock.calls[0])?.description).toBe("Tenggat Rabu, 2 Desember 2026, 23.59 WIB\nTinggal 24 jam lagi.");
  });

  it("never sends a reminder twice, however often the site is read", async () => {
    const { tick, at, channel, tasks } = setup();
    await tick();
    at(DUE - 24 * HOUR);
    await tick();
    await tick();
    at(DUE - 24 * HOUR + 5 * 60_000);
    await tick();
    expect(channel(TASKS).send).toHaveBeenCalledTimes(1);

    // The deadline moves away and back: the reminder sent for it isn't sent again.
    tasks([task({ dueAt: DUE + HOUR })]);
    await tick();
    tasks([task()]);
    await tick();
    expect(channel(TASKS).send).toHaveBeenCalledTimes(1);
  });

  it("schedules nothing for a task without a deadline", async () => {
    const { tick, at, channel, store } = setup({ tasks: [task({ dueAt: null, dueAtIso: null })] });
    await tick();
    expect(store.pendingReminders()).toEqual([]);
    at(DUE - 2 * HOUR);
    await tick();
    expect(channel(TASKS).send).not.toHaveBeenCalled();
  });

  it("cancels the reminders of a deadline that is removed, and schedules again when one is set", async () => {
    const { tick, at, channel, tasks, store, logged } = setup();
    await tick();
    tasks([task({ dueAt: null, dueAtIso: null })]);
    await tick();
    expect(store.pendingReminders()).toEqual([]);
    expect(logged("reminder cancelled").map((entry) => entry.reason)).toEqual(["the deadline was removed", "the deadline was removed"]);
    at(DUE - 24 * HOUR);
    await tick();
    expect(channel(TASKS).send).not.toHaveBeenCalled();

    // Set again at the 24-hour mark: that reminder's time has come and gone, so only the last one is left.
    tasks([task()]);
    await tick();
    expect(store.pendingReminders().map((reminder) => reminder.hoursBefore)).toEqual([2]);
    at(DUE - 2 * HOUR);
    await tick();
    expect(channel(TASKS).send).toHaveBeenCalledTimes(1);
  });

  it("cancels the reminders of a task that closes early", async () => {
    const { tick, at, channel, tasks, store, logged } = setup();
    await tick();
    tasks([]);
    await tick();
    expect(store.pendingReminders()).toEqual([]);
    expect(logged("reminder cancelled").map((entry) => entry.reason)).toEqual(["the task is no longer open", "the task is no longer open"]);
    at(DUE - 2 * HOUR);
    await tick();
    expect(channel(TASKS).send).not.toHaveBeenCalled();
  });

  it("after a restart, sends a reminder missed by less than an hour and skips an older one", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "remind-")), "store.db");
    const before = setup({ store: openStore(file) });
    await before.tick();
    before.store.close();

    // Down at the 24-hour mark, back 30 minutes later.
    const soon = setup({ store: openStore(file), at: DUE - 24 * HOUR + 30 * 60_000 });
    await soon.tick();
    expect(sentCard(soon.channel(TASKS).send.mock.calls[0])?.description).toContain("Tinggal 23 jam 30 menit lagi.");
    soon.store.close();

    // Down at the 2-hour mark, back 61 minutes later.
    const late = setup({ store: openStore(file), at: DUE - 2 * HOUR + 61 * 60_000 });
    await late.tick();
    expect(late.channel(TASKS).send).not.toHaveBeenCalled();
    expect(late.logged("reminder skipped: its time passed more than an hour ago")).toHaveLength(1);
    expect(late.store.pendingReminders()).toEqual([]);
    late.store.close();
  });

  it("doesn't send a reminder whose time had passed when the task appeared", async () => {
    const { tick, at, channel, store } = setup({ at: DUE - 10 * HOUR });
    await tick();
    expect(store.pendingReminders().map((reminder) => reminder.hoursBefore)).toEqual([2]);
    at(DUE - 2 * HOUR);
    await tick();
    expect(channel(TASKS).send).toHaveBeenCalledTimes(1);
  });

  it("reminds nothing without a channel", async () => {
    const { tick, at, channel, store } = setup({ config: { tasksChannelId: undefined } });
    await tick();
    expect(store.pendingReminders()).toEqual([]);
    at(DUE - 2 * HOUR);
    await tick();
    expect(channel(TASKS).send).not.toHaveBeenCalled();
  });

  it("tries a failed send again within the hour", async () => {
    const { tick, at, channel, logged } = setup();
    await tick();
    channel(TASKS).send.mockRejectedValueOnce(Object.assign(new Error("Missing Permissions"), { code: 50013 }));
    at(DUE - 24 * HOUR);
    await tick();
    expect(logged("could not send a reminder")).toHaveLength(1);
    at(DUE - 24 * HOUR + 5 * 60_000);
    await tick();
    expect(channel(TASKS).send).toHaveBeenCalledTimes(2);
    expect(logged("reminder sent")).toHaveLength(1);
  });

  it("skips a reminder that comes due while its channel is paused, and sends the next once the pause ends", async () => {
    const { siteApi, tick, at, channel, store, logged } = setup({ tasks: [task(), task({ id: "task-2", cohort: CATALYST })] });
    siteApi.cohorts.mockResolvedValue({ cohorts: [{ ...EXAMPLE.cohort, discordChannelId: COHORT }], serverTime: SERVER_TIME });
    const pause = (scope: string) => store.pause({ scope, pausedBy: "200000000000000001", pausedAt: DUE - 25 * HOUR });
    await tick();
    pause(TASKS);
    at(DUE - 24 * HOUR);
    await tick();
    expect(channel(TASKS).send).not.toHaveBeenCalled();
    expect(channel(COHORT).send).toHaveBeenCalledOnce();
    expect(store.reminder(EXAMPLE.task.id, 24, DUE)?.state).toBe("skipped");
    expect(logged("reminder skipped: its channel is paused")).toEqual([expect.objectContaining({ taskId: EXAMPLE.task.id, hoursBefore: 24, channelId: TASKS })]);

    // Not sent late once the pause ends.
    store.endPauses(TASKS);
    await tick();
    expect(channel(TASKS).send).not.toHaveBeenCalled();
    at(DUE - 2 * HOUR);
    await tick();
    expect(channel(TASKS).send).toHaveBeenCalledOnce();
  });

  it("skips every channel's reminders while every channel is paused", async () => {
    const { siteApi, tick, at, channel, store } = setup({ tasks: [task(), task({ id: "task-2", cohort: CATALYST })] });
    siteApi.cohorts.mockResolvedValue({ cohorts: [{ ...EXAMPLE.cohort, discordChannelId: COHORT }], serverTime: SERVER_TIME });
    await tick();
    store.pause({ scope: EVERY_CHANNEL, pausedBy: "200000000000000001", pausedAt: DUE - 25 * HOUR });
    at(DUE - 24 * HOUR);
    await tick();
    expect(channel(TASKS).send).not.toHaveBeenCalled();
    expect(channel(COHORT).send).not.toHaveBeenCalled();
    expect(store.pendingReminders().map((reminder) => reminder.hoursBefore)).toEqual([2, 2]);
  });

  it("leaves the schedule as it was when the site fails", async () => {
    const { tick, siteApi, store } = setup();
    await tick();
    siteApi.tasks.mockRejectedValueOnce(new SiteApiError("unavailable", "/bot/v1/tasks", "answered 503", { status: 503 }));
    await expect(tick()).rejects.toThrow(SiteApiError);
    expect(store.pendingReminders()).toHaveLength(2);
  });
});

describe("timeLeft", () => {
  it.each([
    [24 * HOUR, "24 jam"],
    [90 * 60_000, "1 jam 30 menit"],
    [45 * 60_000 + 20_000, "45 menit"],
    [-1, "0 menit"],
  ])("writes %i ms as %j", (ms, text) => {
    expect(timeLeft(ms)).toBe(text);
  });
});
