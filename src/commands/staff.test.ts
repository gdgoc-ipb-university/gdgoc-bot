import { PermissionFlagsBits as P, PermissionsBitField } from "discord.js";
import { describe, expect, it } from "vitest";
import { isStaff, notStaff, staffCommand } from "./staff.ts";

const CORE_TEAM = "400000000000000001";
const BOD = "400000000000000002";
const OTHER = "400000000000000003";

/** A caller with `permissions` and `roles`; discord.js gives cached members a role manager, others a list of ids. */
function caller(permissions: bigint[], roles: string[], asIds = false) {
  return {
    memberPermissions: new PermissionsBitField(permissions),
    member: { roles: asIds ? roles : { cache: new Map(roles.map((id) => [id, {}])) } },
  } as unknown as Parameters<typeof isStaff>[0];
}

describe("isStaff", () => {
  it("lets in Manage Server and Administrator, also without staff roles", () => {
    expect(isStaff(caller([P.ManageGuild], []), [])).toBe(true);
    expect(isStaff(caller([P.Administrator], []), [CORE_TEAM])).toBe(true);
  });

  it.each([false, true])("lets in anyone with a staff role (roles as ids: %s)", (asIds) => {
    expect(isStaff(caller([], [OTHER, BOD], asIds), [CORE_TEAM, BOD])).toBe(true);
    expect(isStaff(caller([], [OTHER], asIds), [CORE_TEAM, BOD])).toBe(false);
  });

  it("is Manage Server only without staff roles", () => {
    expect(isStaff(caller([P.SendMessages], [CORE_TEAM]), [])).toBe(false);
  });

  it("refuses a caller Discord sent without a member", () => {
    expect(isStaff({ memberPermissions: null, member: null }, [CORE_TEAM])).toBe(false);
  });
});

describe("staffCommand", () => {
  it("is a server command without default permissions, so everyone sees it", () => {
    const data = staffCommand("jeda", "Jeda").toJSON();
    expect(data).toMatchObject({ name: "jeda", contexts: [0] });
    expect(data.default_member_permissions ?? null).toBeNull();
  });
});

it("refuses in casual Indonesian, naming the command", () => {
  expect(notStaff("umumkan")).toBe("Maaf, /umumkan khusus pengurus, ya.");
});
