import { describe, expect, it } from "vitest";
import { typingCounts } from "./start.ts";

const CHANNEL = "333333333333333333";
const channel = (kind: "dm" | "channel" | "thread", id = CHANNEL, parentId: string | null = null) => ({ id, parentId, isDMBased: () => kind === "dm", isThread: () => kind === "thread" });

describe("typingCounts (#92)", () => {
  it("counts the chat's channels and their threads, never other places", () => {
    const config = { dms: false, reads: (id: string) => id === CHANNEL };
    expect(typingCounts(channel("channel"), config)).toBe(true);
    expect(typingCounts(channel("thread", "444444444444444444", CHANNEL), config)).toBe(true);
    expect(typingCounts(channel("channel", "555555555555555555"), config)).toBe(false);
    expect(typingCounts(channel("thread", "444444444444444444", "555555555555555555"), config)).toBe(false);
  });

  it("ignores DM typing while DMs are off", () => {
    expect(typingCounts(channel("dm", "666666666666666666"), { dms: false, reads: (id: string) => id === CHANNEL })).toBe(false);
    expect(typingCounts(channel("dm", "666666666666666666"), { dms: true, reads: (id: string) => id === CHANNEL })).toBe(true);
  });
});
