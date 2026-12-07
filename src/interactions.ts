import { MessageFlags, type Interaction, type RepliableInteraction } from "discord.js";
import type { Command, ComponentHandler } from "./commands/types.ts";
import type { Logger } from "./log.ts";

export const UNKNOWN_COMMAND = "Perintah ini belum dikenal. Coba lagi sebentar lagi.";
export const COMMAND_FAILED = "Maaf, ada yang salah. Coba lagi sebentar lagi.";

/**
 * Routes slash commands to their handlers, and buttons and modals to the command named
 * before the first `:` of their custom id, or to the component handler of that name, for
 * buttons on a message no command sent. Logs the command name and outcome, never options,
 * field values or ids.
 */
export function createInteractionHandler(commands: readonly Command[], log: Logger, components: readonly ComponentHandler[] = []) {
  const byName = new Map(commands.map((command) => [command.data.name, command]));
  const handlers = new Map(components.map((handler) => [handler.name, handler]));

  return async (interaction: Interaction): Promise<void> => {
    let name: string;
    let component: "button" | "modal" | undefined;
    if (interaction.isChatInputCommand()) name = interaction.commandName;
    else if (interaction.isButton() || interaction.isModalSubmit()) {
      name = interaction.customId.split(":", 1)[0] ?? "";
      component = interaction.isButton() ? "button" : "modal";
    } else return;

    const command: Partial<Command> | undefined = (component && handlers.get(name)) || byName.get(name);
    if (!command || (component ? !command.handleComponent : !command.execute)) {
      // Discord can still show a command removed in a newer release for a moment.
      log.warn("unknown command", { command: name, component });
      await answer(interaction, UNKNOWN_COMMAND, name, log);
      return;
    }

    const startedAt = Date.now();
    const context = { log: log.child({ command: name }) };
    try {
      if (interaction.isChatInputCommand()) await command.execute?.(interaction, context);
      else if (interaction.isButton() || interaction.isModalSubmit()) await command.handleComponent?.(interaction, context);
      log.info("command answered", { command: name, component, ms: Date.now() - startedAt });
    } catch (error) {
      log.error("command failed", { command: name, component, ms: Date.now() - startedAt, error });
      await answer(interaction, COMMAND_FAILED, name, log);
    }
  };
}

/**
 * Tells only the caller. A deferred reply shows "… is thinking" until it is edited, so the
 * text takes its place; a public one is taken back first. discord.js sets `ephemeral` only
 * for a reply, so a deferred update, which shows nothing, gets a follow-up instead.
 */
async function answer(interaction: RepliableInteraction, content: string, command: string, log: Logger): Promise<void> {
  try {
    if (!interaction.replied && !interaction.deferred) await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    else if (!interaction.replied && interaction.ephemeral) await interaction.editReply({ content });
    else {
      if (!interaction.replied && interaction.ephemeral === false) await interaction.deleteReply();
      await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
    }
  } catch (error) {
    // The interaction may have expired (3 seconds to answer); nothing more to do.
    log.warn("could not answer the interaction", { command, error });
  }
}
