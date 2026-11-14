import type { Client } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../log.ts";
import { SiteApiError } from "../site/api.ts";
import { fakeSiteApi } from "../site/test-examples.ts";
import { openStore } from "../store/store.ts";
import { startAnnouncements } from "./schedule.ts";

const MINUTE = 60_000;

/** Starts polling; the first poll asks the site at once, so queue failures before. */
function start(siteApi = fakeSiteApi()) {
  const store = openStore(":memory:");
  const config = { eventsChannelId: "300000000000000001", tasksChannelId: undefined, eventsPingRoleId: undefined, tasksPingRoleId: undefined };
  const log = createLogger({ write: () => {} });
  const announcements = startAnnouncements({ client: {} as Client<true>, siteApi, store, config, log, intervalMs: 5 * MINUTE });
  return { siteApi, announcements };
}

describe("startAnnouncements", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("polls at once, then every interval", async () => {
    const { siteApi, announcements } = start();
    await vi.advanceTimersByTimeAsync(0);
    expect(siteApi.changes).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5 * MINUTE - 1);
    expect(siteApi.changes).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(siteApi.changes).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(siteApi.changes).toHaveBeenCalledTimes(4);
    await announcements.stop();
  });

  it("waits as long as the site asks when that is longer", async () => {
    const siteApi = fakeSiteApi();
    siteApi.changes.mockRejectedValueOnce(new SiteApiError("rate_limited", "/bot/v1/changes", "answered 429", { retryAfterMs: 12 * MINUTE }));
    const { announcements } = start(siteApi);
    await vi.advanceTimersByTimeAsync(11 * MINUTE);
    expect(siteApi.changes).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(siteApi.changes).toHaveBeenCalledTimes(2);
    await announcements.stop();
  });

  it("keeps polling after a failure", async () => {
    const siteApi = fakeSiteApi();
    siteApi.changes.mockRejectedValueOnce(new SiteApiError("unavailable", "/bot/v1/changes", "answered 503"));
    const { announcements } = start(siteApi);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(siteApi.changes).toHaveBeenCalledTimes(2);
    await announcements.stop();
  });

  it("polls at once when woken, then every interval from there", async () => {
    const { siteApi, announcements } = start();
    await vi.advanceTimersByTimeAsync(MINUTE);
    announcements.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(siteApi.changes).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5 * MINUTE - 1);
    expect(siteApi.changes).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(siteApi.changes).toHaveBeenCalledTimes(3);
    await announcements.stop();
  });

  it("polls again right after the poll under way when woken during it", async () => {
    const siteApi = fakeSiteApi();
    let answer: () => void = () => {};
    siteApi.changes.mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve({ since: 0, next: 0, events: [], tasks: [], serverTime: 0 }))),
    );
    const { announcements } = start(siteApi);
    announcements.wake();
    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(siteApi.changes).toHaveBeenCalledTimes(2);
    await announcements.stop();
  });

  it("isn't woken while the site asked to wait, or once stopped", async () => {
    const siteApi = fakeSiteApi();
    siteApi.changes.mockRejectedValueOnce(new SiteApiError("rate_limited", "/bot/v1/changes", "answered 429", { retryAfterMs: 12 * MINUTE }));
    const { announcements } = start(siteApi);
    await vi.advanceTimersByTimeAsync(MINUTE);
    announcements.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(siteApi.changes).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(11 * MINUTE);
    expect(siteApi.changes).toHaveBeenCalledTimes(2);
    await announcements.stop();
    announcements.wake();
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(siteApi.changes).toHaveBeenCalledTimes(2);
  });

  it("stops after the poll under way", async () => {
    const { siteApi, announcements } = start();
    await announcements.stop();
    expect(siteApi.changes).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(siteApi.changes).toHaveBeenCalledTimes(1);
  });
});
