import { MessageFlags, type ChatInputCommandInteraction, type Interaction } from "discord.js";
import type { Command } from "./commands/types.ts";
import type { Logger } from "./log.ts";

export const UNKNOWN_COMMAND = "Perintah ini belum dikenal. Coba lagi sebentar lagi.";
export const COMMAND_FAILED = "Maaf, ada yang salah. Coba lagi sebentar lagi.";

/** Routes slash commands to their handlers. Logs the command name and outcome, never options or ids. */
export function createInteractionHandler(commands: readonly Command[], log: Logger) {
  const byName = new Map(commands.map((command) => [command.data.name, command]));

  return async (interaction: Interaction): Promise<void> => {
    if (!interaction.isChatInputCommand()) return;
    const name = interaction.commandName;
    const command = byName.get(name);
    if (!command) {
      // Discord can still show a command removed in a newer release for a moment.
      log.warn("unknown command", { command: name });
      await answer(interaction, UNKNOWN_COMMAND, log);
      return;
    }

    const startedAt = Date.now();
    try {
      await command.execute(interaction, { log: log.child({ command: name }) });
      log.info("command answered", { command: name, ms: Date.now() - startedAt });
    } catch (error) {
      log.error("command failed", { command: name, ms: Date.now() - startedAt, error });
      await answer(interaction, COMMAND_FAILED, log);
    }
  };
}

async function answer(interaction: ChatInputCommandInteraction, content: string, log: Logger): Promise<void> {
  try {
    if (interaction.replied || interaction.deferred) await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
    else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
  } catch (error) {
    // The interaction may have expired (3 seconds to answer); nothing more to do.
    log.warn("could not answer the interaction", { command: interaction.commandName, error });
  }
}
