import { describe, expect, it, vi } from "vitest";
import { openStore } from "../store/store.ts";
import { createLogger } from "../log.ts";
import { IMAGES_PER_MEMBER, IMAGE_TEXT, createImageActions, createImageCaps } from "./images.ts";
import type { ImageGrant } from "./tools.ts";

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

describe("createImageActions (#251)", () => {
  const log = createLogger({ level: "error", write: () => undefined });
  const REFERENCE = "data:image/png;base64,iVBORw0KGgo=";

  function setup(dailyLimit = 5, reference: () => Promise<string | undefined> = async () => REFERENCE, member = true) {
    const store = openStore(":memory:");
    const caps = createImageCaps(store, dailyLimit);
    const actions = createImageActions({ caps, asker: "member-1", member, reference, post: async () => ({ content: "Terkirim." }), log, now: () => LATE });
    return { store, caps, actions };
  }

  it("refuses anyone without the Member role before counting or reading their image (#247)", async () => {
    const reference = vi.fn(async () => REFERENCE);
    const { caps, actions, store } = setup(5, reference, false);
    expect(await actions.reserve({ prompt: "a cat", aspect: "square", useImage: true })).toEqual({ content: IMAGE_TEXT.notMember, error: true });
    expect(caps.status(LATE).made).toBe(0);
    expect(reference).not.toHaveBeenCalled();
    store.close();
  });

  it("reserves an image for the asker with the prompt, and the asker's own image for an edit", async () => {
    const { caps, actions, store } = setup();
    const grant = await actions.reserve({ prompt: "a cat", aspect: "square", useImage: true });
    expect(grant).toMatchObject({ prompt: "a cat", aspect: "square", reference: REFERENCE });
    expect((await actions.reserve({ prompt: "a dog", aspect: "portrait", useImage: false })) as ImageGrant).toMatchObject({ reference: undefined });
    expect(caps.status(LATE).made).toBe(2);
    store.close();
  });

  it("gives an image back only when its request never reached OpenAI", async () => {
    const { caps, actions, store } = setup();
    for (const outcome of ["image", "refused", "failed", "signin", "not_sent"] as const) {
      const grant = (await actions.reserve({ prompt: "a cat", aspect: "square", useImage: false })) as ImageGrant;
      grant.settle(outcome);
    }
    expect(caps.status(LATE).made).toBe(3);
    store.close();
  });

  it("refuses past a cap, or an edit without the asker's own image, without counting", async () => {
    const { actions, store } = setup(1);
    expect(await actions.reserve({ prompt: "a cat", aspect: "square", useImage: false })).toHaveProperty("settle");
    expect(await actions.reserve({ prompt: "a cat", aspect: "square", useImage: false })).toEqual({ content: IMAGE_TEXT.server, error: true });
    store.close();
    const member = setup(100);
    for (let i = 0; i < IMAGES_PER_MEMBER; i++) await member.actions.reserve({ prompt: "a cat", aspect: "square", useImage: false });
    expect(await member.actions.reserve({ prompt: "a cat", aspect: "square", useImage: false })).toEqual({ content: IMAGE_TEXT.member, error: true });
    member.store.close();
    const bare = setup(5, async () => undefined);
    expect(await bare.actions.reserve({ prompt: "make it blue", aspect: "square", useImage: true })).toEqual({ content: IMAGE_TEXT.noReference, error: true });
    expect(bare.caps.status(LATE).made).toBe(0);
    bare.store.close();
  });
});
