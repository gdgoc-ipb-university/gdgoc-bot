import { MessageFlags } from "discord.js";
import { describe, expect, it } from "vitest";
import { createLogger } from "../log.ts";
import { formatPing, ping } from "./ping.ts";
import { fakeInteraction } from "./test-interaction.ts";

describe("/ping", () => {
  it("is a server command named ping with no options", () => {
    expect(ping.data).toMatchObject({ name: "ping", type: 1 });
    expect(ping.data.options ?? []).toEqual([]);
  });

  it("answers only the caller, then adds both latencies", async () => {
    const interaction = fakeInteraction();
    await ping.execute(interaction, { log: createLogger({ write: () => {} }) });
    expect(interaction.reply).toHaveBeenCalledWith({ content: "Pong!", flags: MessageFlags.Ephemeral, withResponse: true });
    expect(interaction.editReply).toHaveBeenCalledWith("Pong! Gateway 42 ms, bolak-balik 180 ms.");
  });
});

describe("formatPing", () => {
  it("rounds the latencies", () => {
    expect(formatPing({ gatewayMs: 41.6, roundTripMs: 120.2 })).toBe("Pong! Gateway 42 ms, bolak-balik 120 ms.");
  });

  it("says when a latency isn't measured yet", () => {
    // discord.js reports -1 until the first heartbeat, and NaN with no shard.
    expect(formatPing({ gatewayMs: -1, roundTripMs: undefined })).toBe(
      "Pong! Gateway belum terukur, bolak-balik belum terukur.",
    );
    expect(formatPing({ gatewayMs: Number.NaN, roundTripMs: 5 })).toBe("Pong! Gateway belum terukur, bolak-balik 5 ms.");
  });
});
