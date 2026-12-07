import { MessageFlags, type Interaction } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { fakeInteraction } from "./commands/test-interaction.ts";
import type { Command } from "./commands/types.ts";
import { COMMAND_FAILED, UNKNOWN_COMMAND, createInteractionHandler } from "./interactions.ts";
import { createLogger } from "./log.ts";

function setup(execute: Command["execute"], handleComponent: Command["handleComponent"] = async () => {}) {
  const lines: string[] = [];
  const log = createLogger({ write: (line) => lines.push(line) });
  const command: Command = {
    data: { name: "ping", description: "test" },
    execute: vi.fn(execute),
    handleComponent: vi.fn(handleComponent),
  };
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

  it("ignores interactions that aren't slash commands, buttons or modals", async () => {
    const { command, handle } = setup(async () => {});
    const no = () => false;
    await handle({ isChatInputCommand: no, isButton: no, isModalSubmit: no } as unknown as Interaction);
    expect(command.execute).not.toHaveBeenCalled();
    expect(command.handleComponent).not.toHaveBeenCalled();
  });

  it("routes buttons and modals to the command named in their custom id", async () => {
    const { command, handle, entries } = setup(async () => {});
    const button = component("button", "ping:again:1");
    const modal = component("modal", "ping:form:1");
    await handle(button);
    await handle(modal);
    expect(command.handleComponent).toHaveBeenNthCalledWith(1, button, expect.anything());
    expect(command.handleComponent).toHaveBeenNthCalledWith(2, modal, expect.anything());
    expect(command.execute).not.toHaveBeenCalled();
    expect(entries()).toMatchObject([
      { msg: "command answered", command: "ping", component: "button" },
      { msg: "command answered", command: "ping", component: "modal" },
    ]);
  });

  it("tells the caller when a button's command is unknown or has no handler", async () => {
    const { handle, entries } = setup(async () => {});
    const unknown = component("button", "gone:send:1");
    await handle(unknown);
    expect(unknown.reply).toHaveBeenCalledWith({ content: UNKNOWN_COMMAND, flags: MessageFlags.Ephemeral });
    expect(entries()[0]).toMatchObject({ level: "warn", command: "gone", component: "button" });

    const withoutHandler: Command = { data: { name: "ping", description: "test" }, execute: async () => {} };
    const orphan = component("modal", "ping:form:1");
    await createInteractionHandler([withoutHandler], createLogger({ write: () => {} }))(orphan);
    expect(orphan.reply).toHaveBeenCalledWith({ content: UNKNOWN_COMMAND, flags: MessageFlags.Ephemeral });
  });

  it("routes a button no command sent to the component handler of its name, never a slash command to one", async () => {
    const { command } = setup(async () => {});
    const handler = { name: "verifikasi", handleComponent: vi.fn(async () => {}) };
    const lines: string[] = [];
    const handle = createInteractionHandler([command], createLogger({ write: (line) => lines.push(line) }), [handler]);
    const button = component("button", "verifikasi:status");
    await handle(button);
    expect(handler.handleComponent).toHaveBeenCalledExactlyOnceWith(button, expect.anything());
    const slash = fakeInteraction({ commandName: "verifikasi" });
    await handle(slash);
    expect(slash.reply).toHaveBeenCalledWith({ content: UNKNOWN_COMMAND, flags: MessageFlags.Ephemeral });
    await handle(component("button", "ping:again:1"));
    expect(command.handleComponent).toHaveBeenCalledOnce();
    expect(lines.map((line) => JSON.parse(line) as unknown)).toMatchObject([
      { msg: "command answered", command: "verifikasi", component: "button" },
      { level: "warn", msg: "unknown command", command: "verifikasi" },
      { msg: "command answered", command: "ping", component: "button" },
    ]);
  });

  it("apologises when a button's handler fails", async () => {
    const { handle, entries } = setup(async () => {}, () => Promise.reject(new Error("boom")));
    const button = component("button", "ping:again:1");
    await handle(button);
    expect(button.reply).toHaveBeenCalledWith({ content: COMMAND_FAILED, flags: MessageFlags.Ephemeral });
    expect(entries()[0]).toMatchObject({ level: "error", msg: "command failed", component: "button" });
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

  it("puts the apology in place of a deferred reply, so it doesn't stay thinking", async () => {
    const { handle } = setup(async (interaction) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      throw new Error("boom");
    });
    const interaction = fakeInteraction();
    await handle(interaction);
    expect(interaction.editReply).toHaveBeenCalledWith({ content: COMMAND_FAILED });
    expect(interaction.followUp).not.toHaveBeenCalled();
  });

  it("takes back a deferred public reply, and apologises only to the caller", async () => {
    const { handle } = setup(async (interaction) => {
      await interaction.deferReply();
      throw new Error("boom");
    });
    const interaction = fakeInteraction();
    await handle(interaction);
    expect(interaction.deleteReply).toHaveBeenCalledOnce();
    expect(interaction.followUp).toHaveBeenCalledWith({ content: COMMAND_FAILED, flags: MessageFlags.Ephemeral });
    expect(interaction.deleteReply.mock.invocationCallOrder[0]).toBeLessThan(interaction.followUp.mock.invocationCallOrder[0] ?? 0);
  });

  it("apologises with a follow-up after a deferred reply was answered", async () => {
    const { handle } = setup(async (interaction) => {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await interaction.editReply("Pong!");
      throw new Error("boom");
    });
    const interaction = fakeInteraction();
    await handle(interaction);
    expect(interaction.editReply).toHaveBeenCalledOnce();
    expect(interaction.followUp).toHaveBeenCalledWith({ content: COMMAND_FAILED, flags: MessageFlags.Ephemeral });
  });

  it("apologises with a follow-up after a deferred update, leaving the message as it was", async () => {
    const { handle } = setup(async () => {}, async (interaction) => {
      if (interaction.isButton()) await interaction.deferUpdate();
      throw new Error("boom");
    });
    const button = component("button", "ping:send:1");
    await handle(button);
    expect(button.editReply).not.toHaveBeenCalled();
    expect(button.deleteReply).not.toHaveBeenCalled();
    expect(button.followUp).toHaveBeenCalledWith({ content: COMMAND_FAILED, flags: MessageFlags.Ephemeral });
  });

  it("logs, and does not throw, when the apology itself fails", async () => {
    const { handle, entries } = setup(() => Promise.reject(new Error("boom")));
    const interaction = fakeInteraction({ reply: vi.fn(() => Promise.reject(new Error("Unknown interaction"))) });
    await expect(handle(interaction)).resolves.toBeUndefined();
    expect(entries().map((entry) => entry.msg)).toEqual(["command failed", "could not answer the interaction"]);
  });
});

function component(kind: "button" | "modal", customId: string) {
  return fakeInteraction({
    customId,
    isChatInputCommand: () => false,
    isButton: () => kind === "button",
    isModalSubmit: () => kind === "modal",
  });
}
