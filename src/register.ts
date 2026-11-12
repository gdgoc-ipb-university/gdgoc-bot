import { Routes } from "discord.js";
import type { Command } from "./commands/types.ts";

/** The part of discord.js's REST client that registration uses. */
export interface Registrar {
  put(route: `/${string}`, options: { body: unknown }): Promise<unknown>;
}

/**
 * Replaces the application's commands on one server with `commands`, in one request.
 *
 * Server commands change in Discord at once, unlike global ones. The bot calls this at
 * every start, so the commands members see always match the running code, and a command
 * removed from the code disappears. Unchanged commands are updated, not created, so a
 * restart doesn't count against Discord's daily limit on new commands.
 */
export async function registerCommands(options: {
  rest: Registrar;
  clientId: string;
  guildId: string;
  commands: readonly Command[];
}): Promise<string[]> {
  const body = options.commands.map((command) => command.data);
  await options.rest.put(Routes.applicationGuildCommands(options.clientId, options.guildId), { body });
  return body.map((command) => command.name);
}
