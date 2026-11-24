import type { Config } from "../config.ts";
import { createSiteApi, type SiteApi } from "../site/api.ts";
import type { Store } from "../store/store.ts";
import { createEvent } from "./event.ts";
import type { CommunityFacts, MemoryChange } from "../chat/facts.ts";
import { createIngatan, type MemoryTeachers } from "./ingatan.ts";
import { createJeda } from "./jeda.ts";
import { createMemori, type MemberNotes } from "./memori.ts";
import { ping } from "./ping.ts";
import { createProfil } from "./profil.ts";
import { createStaffLog } from "./staff.ts";
import { createStatus, type BotStatus } from "./status.ts";
import { createTugas } from "./tugas.ts";
import type { Command } from "./types.ts";
import { createUmumkan } from "./umumkan.ts";

export type CommandsConfig = Pick<Config, "staffLogChannelId" | "staffRoleIds" | "siteUrl" | "siteApi" | "memberCommandsPublic" | "memberRoleId">;

/** What the staff commands use of the running bot. */
export interface StaffContext {
  /** The store, while announcements are on: /jeda keeps its pauses there. */
  store?: Store | undefined;
  /** Polls the site now, so posts held for a pause that ended go out. */
  wakeAnnouncements?: () => void;
  /** How the bot is doing, for /status; the bot always gives it. */
  status?: () => BotStatus;
  /** The chat's notes about members, for /memori, while the chat keeps them or the store still holds some (#100). */
  notes?: MemberNotes;
  /** Whether the chat writes new notes; without it /memori can only show, delete or turn off. */
  keepsNotes?: boolean;
  /** The chat's community facts, for /ingatan, while the chat is on (#118). */
  facts?: CommunityFacts;
  /** Who may teach Gogo rules, for /ingatan izinkan, cabut and siapa (#127). */
  teachers?: MemoryTeachers;
  /** Posts staff's /ingatan changes to the memory log channel, when one is set (#118). */
  memoryLog?: (change: MemoryChange, staffId: string) => void;
  /** The bot's id once connected, for the checks a fact staff add goes through. */
  botId?: () => string;
}

/**
 * Every slash command. The bot registers exactly this list on the chapter server at start,
 * so the commands that read the site are left out while its API isn't configured.
 */
export function createCommands(
  config: CommandsConfig,
  siteApi: SiteApi | undefined = config.siteApi && createSiteApi(config.siteApi),
  context: StaffContext = {},
): readonly Command[] {
  const member = { siteUrl: config.siteUrl, isPublic: config.memberCommandsPublic };
  const staff = { staffLog: createStaffLog(config.staffLogChannelId), staffRoleIds: config.staffRoleIds };
  return [
    ping,
    createUmumkan(staff),
    createJeda({ ...staff, store: context.store, wake: context.wakeAnnouncements }),
    ...(context.facts ? [createIngatan({ ...staff, facts: context.facts, teachers: context.teachers, memoryLog: context.memoryLog, botId: context.botId ?? (() => "") })] : []),
    ...(context.status ? [createStatus({ read: context.status, staffRoleIds: config.staffRoleIds })] : []),
    createProfil({ ...member, memberRoleId: config.memberRoleId }),
    ...(context.notes ? [createMemori({ ...member, notes: context.notes, canKeep: context.keepsNotes ?? true })] : []),
    ...(siteApi ? [createEvent({ ...member, siteApi }), createTugas({ ...member, siteApi })] : []),
  ];
}
