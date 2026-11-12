import { InteractionContextType, MessageFlags, PermissionFlagsBits as P } from "discord.js";
import { describe, expect, it } from "vitest";
import { createLogger } from "../log.ts";
import { STAFF_ONLY } from "./member.ts";
import { PROFIL_TEXT, createProfil } from "./profil.ts";
import { memberInteraction } from "./test-interaction.ts";

const SITE = "https://www.example.com";
const MEMBER_ROLE = "400000000000000002";
const OTHER_ROLE = "400000000000000003";
const LINK = `Profil-mu di situs GDGoC IPB: <${SITE}/dashboard/profil>`;
const log = createLogger({ write: () => {} });

async function run(options: { isPublic?: boolean; memberRoleId?: string | undefined }, caller = memberInteraction({ staff: true })) {
  const profil = createProfil({ siteUrl: SITE, isPublic: options.isPublic ?? false, memberRoleId: options.memberRoleId });
  await profil.execute(caller, { log });
  return caller.reply.mock.calls;
}

describe("/profil", () => {
  it("answers only the caller with the link, and how to connect Discord without the Member role", async () => {
    const calls = await run({ memberRoleId: MEMBER_ROLE }, memberInteraction({ staff: true, roles: [OTHER_ROLE] }));
    expect(calls).toEqual([[{ content: `${LINK}\n${PROFIL_TEXT.connect}`, flags: MessageFlags.Ephemeral }]]);
  });

  it.each([
    ["a role manager", false],
    ["a list of role ids", true],
  ])("gives a member only the link, with their roles as %s", async (_, rolesAsIds) => {
    const calls = await run({ memberRoleId: MEMBER_ROLE }, memberInteraction({ staff: true, roles: [MEMBER_ROLE], rolesAsIds }));
    expect(calls).toEqual([[{ content: LINK, flags: MessageFlags.Ephemeral }]]);
  });

  it("explains connecting Discord to everyone while MEMBER_ROLE_ID is unset", async () => {
    const calls = await run({ memberRoleId: undefined }, memberInteraction({ staff: true, roles: [MEMBER_ROLE] }));
    expect(calls).toEqual([[{ content: `${LINK}\n${PROFIL_TEXT.connect}`, flags: MessageFlags.Ephemeral }]]);
  });

  it("is a server command for Manage Server while the switch is off, and says so to anyone else", async () => {
    const { data } = createProfil({ siteUrl: SITE, isPublic: false, memberRoleId: MEMBER_ROLE });
    expect(data).toMatchObject({ name: "profil", default_member_permissions: String(P.ManageGuild) });
    expect(data.contexts).toEqual([InteractionContextType.Guild]);
    const calls = await run({ isPublic: false, memberRoleId: MEMBER_ROLE }, memberInteraction({ roles: [MEMBER_ROLE] }));
    expect(calls).toEqual([[{ content: STAFF_ONLY, flags: MessageFlags.Ephemeral }]]);
  });

  it("is for everyone with the switch on", async () => {
    const { data } = createProfil({ siteUrl: SITE, isPublic: true, memberRoleId: MEMBER_ROLE });
    expect(data.default_member_permissions ?? null).toBeNull();
    const calls = await run({ isPublic: true, memberRoleId: MEMBER_ROLE }, memberInteraction({ roles: [MEMBER_ROLE] }));
    expect(calls).toEqual([[{ content: LINK, flags: MessageFlags.Ephemeral }]]);
  });
});
