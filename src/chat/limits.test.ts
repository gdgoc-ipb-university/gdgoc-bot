import { describe, expect, it } from "vitest";
import { openStore } from "../store/store.ts";
import { ModelError } from "./gemini.ts";
import { DEFAULT_REST_MS, LIMITS, createBudget, createLimits, nextQuotaDay, quotaDay } from "./limits.ts";

const T = Date.parse("2026-11-12T03:00:00Z");
const MINUTE = 60_000;

describe("createLimits", () => {
  it("lets a person ask three times a minute, and says so once", () => {
    const limits = createLimits();
    for (let i = 0; i < 3; i++) expect(limits.take("ana", "c1", T + i)).toEqual({ ok: true });
    expect(limits.take("ana", "c1", T + 10)).toEqual({ ok: false, scope: "person", notify: true });
    expect(limits.take("ana", "c2", T + 20)).toEqual({ ok: false, scope: "person", notify: false });
    // Someone else in the same channel still may.
    expect(limits.take("budi", "c1", T + 30)).toEqual({ ok: true });
    // A minute after the first, one slot is free again.
    expect(limits.take("ana", "c1", T + MINUTE + 1)).toEqual({ ok: true });
  });

  it("lets a person ask fifteen times an hour", () => {
    const limits = createLimits();
    for (let i = 0; i < 15; i++) expect(limits.take("ana", `c${i}`, T + i * 3 * MINUTE)).toEqual({ ok: true });
    expect(limits.take("ana", "c99", T + 45 * MINUTE)).toMatchObject({ ok: false, scope: "person" });
    // An hour after the first, one slot is free again.
    expect(limits.take("ana", "c99", T + 60 * MINUTE + 1)).toEqual({ ok: true });
  });

  it("lets a channel have six answers a minute", () => {
    const limits = createLimits();
    for (let i = 0; i < 6; i++) expect(limits.take(`p${i}`, "c1", T + i)).toEqual({ ok: true });
    expect(limits.take("p9", "c1", T + 10)).toEqual({ ok: false, scope: "channel", notify: true });
    expect(limits.take("p8", "c1", T + 11)).toEqual({ ok: false, scope: "channel", notify: false });
    expect(limits.take("p9", "c2", T + 12)).toEqual({ ok: true });
  });

  it("keeps all channels together under eight a minute, telling each channel once", () => {
    const limits = createLimits();
    for (let i = 0; i < 8; i++) expect(limits.take(`p${i}`, `c${i % 2}`, T + i)).toEqual({ ok: true });
    expect(limits.take("p9", "c5", T + 10)).toEqual({ ok: false, scope: "all", notify: true });
    expect(limits.take("p10", "c5", T + 11)).toEqual({ ok: false, scope: "all", notify: false });
    expect(limits.take("p11", "c6", T + 12)).toEqual({ ok: false, scope: "all", notify: true });
  });

  it("doesn't count a message it refused", () => {
    const limits = createLimits({ person: [{ max: 1, windowMs: MINUTE }], channel: [], all: [] });
    expect(limits.take("ana", "c1", T)).toEqual({ ok: true });
    for (let i = 1; i < 5; i++) expect(limits.take("ana", "c1", T + i * 10_000).ok).toBe(false);
    expect(limits.take("ana", "c1", T + MINUTE + 1)).toEqual({ ok: true });
  });

  it("forgets old messages when swept", () => {
    const limits = createLimits();
    for (let i = 0; i < 3; i++) limits.take("ana", "c1", T);
    limits.sweep(T + 2 * 60 * MINUTE);
    expect(limits.take("ana", "c1", T + 2 * 60 * MINUTE)).toEqual({ ok: true });
    expect(LIMITS.person[1].windowMs).toBe(60 * MINUTE);
  });
});

describe("quota days", () => {
  it("count in Pacific time", () => {
    // 07:59 UTC is still 12 November in Los Angeles, which is on standard time (UTC−8).
    expect(quotaDay(Date.parse("2026-11-13T07:59:00Z"))).toBe("2026-11-12");
    expect(quotaDay(Date.parse("2026-11-13T08:00:00Z"))).toBe("2026-11-13");
    expect(nextQuotaDay(T)).toBe(Date.parse("2026-11-12T08:00:00Z"));
    expect(nextQuotaDay(Date.parse("2026-11-12T08:00:00Z"))).toBe(Date.parse("2026-11-13T08:00:00Z"));
  });

  it("start at Pacific midnight across daylight saving time", () => {
    // Daylight time starts on 14 March 2027: midnight is 08:00 UTC before, 07:00 UTC after.
    expect(nextQuotaDay(Date.parse("2027-03-14T12:00:00Z"))).toBe(Date.parse("2027-03-15T07:00:00Z"));
    expect(nextQuotaDay(Date.parse("2027-03-13T12:00:00Z"))).toBe(Date.parse("2027-03-14T08:00:00Z"));
  });
});

describe("createBudget", () => {
  const quota = (extra: ConstructorParameters<typeof ModelError>[2] = {}) => new ModelError("quota", "answered 429", { status: 429, ...extra });

  it("spends up to the daily limit per quota day, counted in the store", () => {
    const store = openStore(":memory:");
    const budget = createBudget(store, 2);
    expect(budget.spend(T)).toEqual({ ok: true });
    // A restart keeps the count.
    const again = createBudget(store, 2);
    expect(again.spend(T + 1)).toEqual({ ok: true });
    expect(again.spend(T + 2)).toEqual({ ok: false, reason: "daily", until: nextQuotaDay(T) });
    expect(again.status(T + 3)).toEqual({ day: "2026-11-11", requests: 2, quotaErrors: 0, limit: 2, restingUntil: undefined });
    expect(again.spend(nextQuotaDay(T))).toEqual({ ok: true });
    store.close();
  });

  it("rests as long as Google asked after a 429, and counts it", () => {
    const store = openStore(":memory:");
    const budget = createBudget(store, 10);
    expect(budget.rest(quota({ retryAfterMs: 30_000 }), T)).toBe(T + 30_000);
    expect(budget.spend(T + 29_999)).toEqual({ ok: false, reason: "resting", until: T + 30_000 });
    expect(budget.status(T + 1)).toMatchObject({ quotaErrors: 1, restingUntil: T + 30_000 });
    expect(budget.spend(T + 30_000)).toEqual({ ok: true });
    expect(budget.status(T + 30_000).restingUntil).toBeUndefined();
    store.close();
  });

  it("rests a minute without a delay, and until the next quota day when the day's quota is gone", () => {
    const store = openStore(":memory:");
    const budget = createBudget(store, 10);
    expect(budget.rest(quota(), T)).toBe(T + DEFAULT_REST_MS);
    expect(budget.rest(quota({ daily: true, retryAfterMs: 5_000 }), T)).toBe(nextQuotaDay(T));
    // A shorter rest doesn't cut a longer one, and the rest is still for the day.
    expect(budget.rest(quota({ retryAfterMs: 1_000 }), T)).toBe(nextQuotaDay(T));
    expect(budget.spend(T + 60 * MINUTE)).toEqual({ ok: false, reason: "daily", until: nextQuotaDay(T) });
    store.close();
  });
});
