import type {
  ButtonInteraction,
  ChatInputCommandInteraction,
  ModalSubmitInteraction,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
} from "discord.js";
import type { Logger } from "../log.ts";

export interface CommandContext {
  log: Logger;
}

/** A button press or form submission from a message or modal a command opened. */
export type ComponentInteraction = ButtonInteraction | ModalSubmitInteraction;

export interface Command {
  /** What Discord shows: the name, description and options. */
  data: RESTPostAPIChatInputApplicationCommandsJSONBody;
  execute(interaction: ChatInputCommandInteraction, context: CommandContext): Promise<void>;
  /** Buttons and modals whose custom id starts with `<command name>:` come here. */
  handleComponent?(interaction: ComponentInteraction, context: CommandContext): Promise<void>;
}

/** Buttons and modals on a message no command sent, such as a synced post's, whose custom id starts with `<name>:`. */
export interface ComponentHandler {
  name: string;
  handleComponent(interaction: ComponentInteraction, context: CommandContext): Promise<void>;
}
