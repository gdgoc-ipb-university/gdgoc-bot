import { MessageFlags, type Interaction } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { fakeInteraction } from "./commands/test-interaction.ts";
import type { Command } from "./commands/types.ts";
import { COMMAND_FAILED, UNKNOWN_COMMAND, createInteractionHandler } from "./interactions.ts";
import { createLogger } from "./log.ts";

function setup(execute: Command["execute"]) {
  const lines: string[] = [];
  const log = createLogger({ write: (line) => lines.push(line) });
  const command: Command = { data: { name: "ping", description: "test" }, execute: vi.fn(execute) };
  const handle = createInteractionHandler([command], log);
  const entries = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { command, handle, entries };
}

describe("createInteractionHandler", () => {
  it("runs the matching command and logs its name and duration", async () => {
    const { command, handle, entries } = setup(async () => {});
    const interaction = fakeInteraction();
    await handle(interaction);
    expect(command.execute).toHaveBeenCalledOnce();
    expect(entries()).toEqual([expect.objectContaining({ level: "info", msg: "command answered", command: "ping" })]);
  });

  it("ignores interactions that aren't slash commands", async () => {
    const { command, handle } = setup(async () => {});
    await handle({ isChatInputCommand: () => false } as unknown as Interaction);
    expect(command.execute).not.toHaveBeenCalled();
  });

  it("tells the caller when a command is unknown", async () => {
    const { handle, entries } = setup(async () => {});
    const interaction = fakeInteraction({ commandName: "gone" });
    await handle(interaction);
    expect(interaction.reply).toHaveBeenCalledWith({ content: UNKNOWN_COMMAND, flags: MessageFlags.Ephemeral });
    expect(entries()[0]).toMatchObject({ level: "warn", command: "gone" });
  });

  it("apologises with a reply when a command fails before answering", async () => {
    const { handle, entries } = setup(() => Promise.reject(new Error("boom")));
    const interaction = fakeInteraction();
    await handle(interaction);
    expect(interaction.reply).toHaveBeenCalledWith({ content: COMMAND_FAILED, flags: MessageFlags.Ephemeral });
    expect(entries()[0]).toMatchObject({ level: "error", msg: "command failed", error: { message: "boom" } });
  });

  it("apologises with a follow-up when a command fails after answering", async () => {
    const { handle } = setup(async (interaction) => {
      await interaction.reply("Pong!");
      throw new Error("boom");
    });
    const interaction = fakeInteraction();
    await handle(interaction);
    expect(interaction.followUp).toHaveBeenCalledWith({ content: COMMAND_FAILED, flags: MessageFlags.Ephemeral });
  });

  it("logs, and does not throw, when the apology itself fails", async () => {
    const { handle, entries } = setup(() => Promise.reject(new Error("boom")));
    const interaction = fakeInteraction({ reply: vi.fn(() => Promise.reject(new Error("Unknown interaction"))) });
    await expect(handle(interaction)).resolves.toBeUndefined();
    expect(entries().map((entry) => entry.msg)).toEqual(["command failed", "could not answer the interaction"]);
  });
});
