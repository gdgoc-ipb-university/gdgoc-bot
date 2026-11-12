import type { Config } from "../config.ts";
import { ping } from "./ping.ts";
import { createProfil } from "./profil.ts";
import type { Command } from "./types.ts";
import { createUmumkan } from "./umumkan.ts";

export type CommandsConfig = Pick<Config, "staffLogChannelId" | "siteUrl" | "memberCommandsPublic" | "memberRoleId">;

/** Every slash command. The bot registers exactly this list on the chapter server at start. */
export function createCommands(config: CommandsConfig): readonly Command[] {
  const member = { siteUrl: config.siteUrl, isPublic: config.memberCommandsPublic };
  return [
    ping,
    createUmumkan({ staffLogChannelId: config.staffLogChannelId }),
    createProfil({ ...member, memberRoleId: config.memberRoleId }),
  ];
}
