import type { ChatInputCommandInteraction } from "discord.js";
import { vi } from "vitest";

/** A slash command interaction with only what the handlers use, for tests. */
export function fakeInteraction(overrides: Record<string, unknown> = {}) {
  const fake = {
    commandName: "ping",
    createdTimestamp: 1_000_000,
    replied: false,
    deferred: false,
    client: { ws: { ping: 42 } },
    isChatInputCommand: () => true,
    isButton: () => false,
    isModalSubmit: () => false,
    reply: vi.fn(async () => {
      fake.replied = true;
      return { resource: { message: { createdTimestamp: 1_000_180 } } };
    }),
    editReply: vi.fn(async () => undefined),
    followUp: vi.fn(async () => undefined),
    ...overrides,
  };
  return fake as typeof fake & ChatInputCommandInteraction;
}
