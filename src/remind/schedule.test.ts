import type { Client } from "discord.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../log.ts";
import { SiteApiError } from "../site/api.ts";
import { EXAMPLE, fakeSiteApi } from "../site/test-examples.ts";
import { openStore } from "../store/store.ts";
import { HOUR_MS as HOUR } from "./reminders.ts";
import { startReminders } from "./schedule.ts";

const TASKS = "300000000000000002";
const MINUTE = 60_000;
const DUE = EXAMPLE.task.dueAt;

/** Starts at `at` on a fake clock; the first round reads the site at once, so queue failures before. */
function start(at: number, siteApi = fakeSiteApi({ tasks: [{ ...EXAMPLE.task, cohort: null }] })) {
  vi.useFakeTimers({ now: at });
  const send = vi.fn(async () => ({ id: "500000000000000001", url: "https://discord.com/channels/1/2/3" }));
  const channel = { isTextBased: () => true, isSendable: () => true, send };
  const client = { channels: { fetch: async () => channel } } as unknown as Client<true>;
  const lines: string[] = [];
  const log = createLogger({ write: (line) => lines.push(line) });
  const config = { beforeHours: [24, 2], tasksChannelId: TASKS, pingRoleId: undefined };
  const reminders = startReminders({ client, siteApi, store: openStore(":memory:"), config, log, syncIntervalMs: 5 * MINUTE });
  const logged = () => lines.map((line) => (JSON.parse(line) as { msg: string }).msg);
  return { siteApi, send, reminders, logged };
}

describe("startReminders", () => {
  afterEach(() => vi.useRealTimers());

  it("sends a reminder at its time, between two reads of the site", async () => {
    // Reads at 7, 2 minutes before the 24-hour mark, then 3 minutes after: the reminder doesn't wait for one.
    const { siteApi, send, reminders } = start(DUE - 24 * HOUR - 7 * MINUTE);
    await vi.advanceTimersByTimeAsync(7 * MINUTE - 1);
    expect(send).not.toHaveBeenCalled();
    expect(siteApi.tasks).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(1);
    // It read the site again just before sending.
    expect(siteApi.tasks).toHaveBeenCalledTimes(3);
    await reminders.stop();
  });

  it("doesn't send a reminder for a task closed since the last read", async () => {
    const { siteApi, send, reminders } = start(DUE - 24 * HOUR - 2 * MINUTE);
    await vi.advanceTimersByTimeAsync(0);
    siteApi.tasks.mockResolvedValue({ tasks: [], serverTime: Date.now() });
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(send).not.toHaveBeenCalled();
    await reminders.stop();
  });

  it("sends from the schedule when the site doesn't answer, and keeps reading it", async () => {
    const { siteApi, send, reminders, logged } = start(DUE - 24 * HOUR - 2 * MINUTE);
    await vi.advanceTimersByTimeAsync(0);
    siteApi.tasks.mockRejectedValue(new SiteApiError("unavailable", "/bot/v1/tasks", "answered 503", { status: 503 }));
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(send).toHaveBeenCalledTimes(1);
    expect(logged()).toContain("could not read the site's tasks");
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(siteApi.tasks).toHaveBeenCalledTimes(3);
    await reminders.stop();
  });

  it("waits as long as the site asks when that is longer", async () => {
    const siteApi = fakeSiteApi();
    siteApi.tasks.mockRejectedValueOnce(new SiteApiError("rate_limited", "/bot/v1/tasks", "answered 429", { retryAfterMs: 12 * MINUTE }));
    const { reminders } = start(DUE - 48 * HOUR, siteApi);
    await vi.advanceTimersByTimeAsync(12 * MINUTE - 1);
    expect(siteApi.tasks).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(siteApi.tasks).toHaveBeenCalledTimes(2);
    await reminders.stop();
  });

  it("stops after the round under way", async () => {
    const { siteApi, reminders } = start(DUE - 48 * HOUR);
    await reminders.stop();
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(siteApi.tasks).toHaveBeenCalledTimes(1);
  });
});
