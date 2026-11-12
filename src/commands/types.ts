import type { ChatInputCommandInteraction, RESTPostAPIChatInputApplicationCommandsJSONBody } from "discord.js";
import type { Logger } from "../log.ts";

export interface CommandContext {
  log: Logger;
}

export interface Command {
  /** What Discord shows: the name, description and options. */
  data: RESTPostAPIChatInputApplicationCommandsJSONBody;
  execute(interaction: ChatInputCommandInteraction, context: CommandContext): Promise<void>;
}
