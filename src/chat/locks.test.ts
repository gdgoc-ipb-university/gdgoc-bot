import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCK_HOLD_MS, createChannelLocks } from "./locks.ts";

const open = () => new AbortController().signal;

describe("createChannelLocks", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("lets one turn hold a channel at a time, in the order they asked, and another channel meanwhile", async () => {
    const locks = createChannelLocks();
    const order: string[] = [];
    const first = await locks.acquire("c1", open());
    const second = locks.acquire("c1", open()).then((release) => (order.push("second"), release));
    const third = locks.acquire("c1", open()).then((release) => (order.push("third"), release));
    (await locks.acquire("c2", open()))();
    order.push("elsewhere");
    expect(order).toEqual(["elsewhere"]);
    first();
    (await second)();
    (await third)();
    expect(order).toEqual(["elsewhere", "second", "third"]);
  });

  it("gives up a place a turn stopped waiting for, and lets go of one held too long", async () => {
    vi.useFakeTimers();
    const locks = createChannelLocks();
    const held = await locks.acquire("c1", open());
    const controller = new AbortController();
    const given = locks.acquire("c1", controller.signal);
    controller.abort();
    await expect(given).rejects.toThrow();
    const stopped = new AbortController();
    stopped.abort();
    await expect(locks.acquire("c1", stopped.signal)).rejects.toThrow();
    const next = locks.acquire("c1", open());
    let got = false;
    void next.then(() => (got = true));
    await vi.advanceTimersByTimeAsync(LOCK_HOLD_MS - 1);
    expect(got).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(got).toBe(true);
    held();
    (await next)();
  });
});
