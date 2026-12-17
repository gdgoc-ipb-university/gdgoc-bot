import { describe, expect, it } from "vitest";
import { openStore } from "../store/store.ts";
import { createImageCaps } from "./images.ts";
import { SEARCHES_PER_PERSON, createSearchCaps } from "./searches.ts";

/** Kamis, 17 Desember 2026, 23.00 WIB: an hour before the WIB day turns. */
const LATE = Date.UTC(2026, 11, 17, 16, 0);
const HOUR = 60 * 60_000;

describe("createSearchCaps (#269)", () => {
  it("allows fifty searches a person a WIB day, then refuses that person only", () => {
    const store = openStore(":memory:");
    const caps = createSearchCaps(store, 300);
    for (let i = 0; i < SEARCHES_PER_PERSON; i++) expect(caps.take("person-1", LATE).ok).toBe(true);
    expect(caps.take("person-1", LATE)).toEqual({ ok: false, cap: "member" });
    expect(caps.take("person-2", LATE).ok).toBe(true);
    expect(caps.take("person-1", LATE + HOUR).ok).toBe(true);
    expect(caps.status(LATE)).toEqual({ made: 51, limit: 300 });
    store.close();
  });

  it("refuses everyone at the server's total, counted apart from images", () => {
    const store = openStore(":memory:");
    const images = createImageCaps(store, 1);
    expect(images.take("person-1", LATE).ok).toBe(true);
    const caps = createSearchCaps(store, 2);
    expect(caps.take("person-1", LATE).ok).toBe(true);
    expect(caps.take("person-2", LATE).ok).toBe(true);
    expect(caps.take("person-3", LATE)).toEqual({ ok: false, cap: "server" });
    expect(images.status(LATE)).toEqual({ made: 1, limit: 1 });
    // A restart reads the same store.
    expect(createSearchCaps(store, 2).status(LATE)).toEqual({ made: 2, limit: 2 });
    store.close();
  });
});
