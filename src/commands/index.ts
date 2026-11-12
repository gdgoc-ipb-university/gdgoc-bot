import { ping } from "./ping.ts";
import type { Command } from "./types.ts";

/** Every slash command. The bot registers exactly this list on the chapter server at start. */
export const commands: readonly Command[] = [ping];
