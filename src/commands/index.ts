import type { Config } from "../config.ts";
import { ping } from "./ping.ts";
import type { Command } from "./types.ts";
import { createUmumkan } from "./umumkan.ts";

/** Every slash command. The bot registers exactly this list on the chapter server at start. */
export function createCommands(config: Pick<Config, "staffLogChannelId">): readonly Command[] {
  return [ping, createUmumkan({ staffLogChannelId: config.staffLogChannelId })];
}
