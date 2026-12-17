import { describe, expect, it } from "vitest";
import { openStore } from "../store/store.ts";
import { IMAGES_PER_MEMBER, createImageCaps } from "./images.ts";

/** Kamis, 17 Desember 2026, 23.00 WIB: an hour before the WIB day turns. */
const LATE = Date.UTC(2026, 11, 17, 16, 0);
const HOUR = 60 * 60_000;

describe("createImageCaps", () => {
  it("allows ten images a member a WIB day, then refuses that member only", () => {
    const store = openStore(":memory:");
    const caps = createImageCaps(store, 100);
    for (let i = 0; i < IMAGES_PER_MEMBER; i++) expect(caps.take("member-1", LATE).ok).toBe(true);
    expect(caps.take("member-1", LATE)).toEqual({ ok: false, cap: "member" });
    expect(caps.take("member-2", LATE).ok).toBe(true);
    // The next WIB day starts at midnight in Jakarta.
    expect(caps.take("member-1", LATE + HOUR).ok).toBe(true);
    expect(caps.status(LATE)).toEqual({ made: 11, limit: 100 });
    expect(caps.status(LATE + HOUR)).toEqual({ made: 1, limit: 100 });
    store.close();
  });

  it("refuses everyone once the server's daily total is reached", () => {
    const store = openStore(":memory:");
    const caps = createImageCaps(store, 2);
    expect(caps.take("member-1", LATE).ok).toBe(true);
    expect(caps.take("member-2", LATE).ok).toBe(true);
    expect(caps.take("member-3", LATE)).toEqual({ ok: false, cap: "server" });
    store.close();
  });

  it("gives an image back once, to the day it was taken on", () => {
    const store = openStore(":memory:");
    const caps = createImageCaps(store, 1);
    const taken = caps.take("member-1", LATE);
    if (!taken.ok) throw new Error("refused");
    expect(caps.take("member-2", LATE)).toEqual({ ok: false, cap: "server" });
    taken.giveBack();
    taken.giveBack();
    expect(caps.status(LATE).made).toBe(0);
    expect(caps.take("member-2", LATE).ok).toBe(true);
    expect(caps.status(LATE).made).toBe(1);
    store.close();
  });

  it("keeps the counts across a restart", () => {
    const store = openStore(":memory:");
    expect(createImageCaps(store, 1).take("member-1", LATE).ok).toBe(true);
    // A new set of caps reads the same store, as after the bot restarts.
    expect(createImageCaps(store, 1).take("member-2", LATE)).toEqual({ ok: false, cap: "server" });
    store.close();
  });
});
