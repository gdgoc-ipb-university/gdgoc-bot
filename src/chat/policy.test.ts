import { describe, expect, it } from "vitest";
import type { ChannelSetting } from "../site/sync.ts";
import { channelPolicy } from "./policy.ts";

const AT = Date.parse("2026-11-24T10:00:00Z");
const setting = (id: string, extra: Partial<ChannelSetting> = {}): ChannelSetting => ({ id, reads: true, chimes: true, liveliness: "normal", paused: false, pausedUntil: null, version: 1, ...extra });

describe("channelPolicy (#129)", () => {
  it("follows CHAT_CHANNEL_IDS and the defaults until staff configure the channels", () => {
    const policy = channelPolicy(["111"]);
    expect([policy.reads("111", AT), policy.reads("222", AT)]).toEqual([true, false]);
    expect([policy.chimes("111", AT), policy.liveliness("111", AT), policy.configured()]).toEqual([true, "normal", false]);
  });

  it("then follows the site's settings, CHAT_CHANNEL_IDS no more", () => {
    const settings = new Map([
      ["222", setting("222")],
      ["333", setting("333", { chimes: false })],
      ["444", setting("444", { liveliness: "quiet" })],
      ["555", setting("555", { liveliness: "lively" })],
      ["666", setting("666", { reads: false })],
    ]);
    const policy = channelPolicy(["111"], () => settings);
    expect(["111", "222", "333", "444", "555", "666"].map((id) => policy.reads(id, AT))).toEqual([false, true, true, true, true, false]);
    expect(["222", "333", "444", "555"].map((id) => policy.chimes(id, AT))).toEqual([true, false, false, true]);
    expect(["222", "444", "555", "666"].map((id) => policy.liveliness(id, AT))).toEqual(["normal", "quiet", "lively", "normal"]);
    expect(policy.configured()).toBe(true);
  });

  it("never reads a channel made private since staff turned it on", () => {
    const settings = new Map([["222", setting("222")]]);
    let visible = true;
    const policy = channelPolicy(["222"], () => settings, () => visible);
    expect([policy.reads("222", AT), policy.chimes("222", AT)]).toEqual([true, true]);
    visible = false;
    expect([policy.reads("222", AT), policy.chimes("222", AT), policy.liveliness("222", AT)]).toEqual([false, false, "normal"]);
    // CHAT_CHANNEL_IDS is the operator's choice, before the settings.
    expect(channelPolicy(["222"], () => undefined, () => false).reads("222", AT)).toBe(true);
  });

  it("keeps a paused channel silent until the pause ends, or for good without an end", () => {
    const settings = new Map([
      ["222", setting("222", { paused: true, pausedUntil: AT + 60_000 })],
      ["333", setting("333", { paused: true, pausedUntil: null })],
    ]);
    const policy = channelPolicy([], () => settings);
    expect([policy.reads("222", AT), policy.chimes("222", AT), policy.reads("222", AT + 60_000)]).toEqual([false, false, true]);
    expect(policy.reads("333", AT + 365 * 24 * 60 * 60_000)).toBe(false);
  });
});
