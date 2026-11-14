import type { Config } from "../config.ts";
import { createSiteApi, type SiteApi } from "../site/api.ts";
import { createEvent } from "./event.ts";
import { ping } from "./ping.ts";
import { createProfil } from "./profil.ts";
import { createStaffLog } from "./staff.ts";
import { createTugas } from "./tugas.ts";
import type { Command } from "./types.ts";
import { createUmumkan } from "./umumkan.ts";

export type CommandsConfig = Pick<Config, "staffLogChannelId" | "staffRoleIds" | "siteUrl" | "siteApi" | "memberCommandsPublic" | "memberRoleId">;

/**
 * Every slash command. The bot registers exactly this list on the chapter server at start,
 * so the commands that read the site are left out while its API isn't configured.
 */
export function createCommands(
  config: CommandsConfig,
  siteApi: SiteApi | undefined = config.siteApi && createSiteApi(config.siteApi),
): readonly Command[] {
  const member = { siteUrl: config.siteUrl, isPublic: config.memberCommandsPublic };
  const staff = { staffLog: createStaffLog(config.staffLogChannelId), staffRoleIds: config.staffRoleIds };
  return [
    ping,
    createUmumkan(staff),
    createProfil({ ...member, memberRoleId: config.memberRoleId }),
    ...(siteApi ? [createEvent({ ...member, siteApi }), createTugas({ ...member, siteApi })] : []),
  ];
}
