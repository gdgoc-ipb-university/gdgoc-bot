import { PermissionFlagsBits as P, PermissionsBitField, type Client } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { createLogger } from "../log.ts";
import { createStaffLog, isStaff, notStaff, staffCommand } from "./staff.ts";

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

describe("createStaffLog", () => {
  const STAFF_LOG = "300000000000000002";
  const action = {
    msg: "jeda started",
    fields: { userId: "200000000000000001", channelId: "300000000000000001" },
    line: "<@200000000000000001> menjeda pengumuman dan pengingat di <#300000000000000001>",
  };

  function setup(channel: object | null = { isTextBased: () => true, isSendable: () => true, send: vi.fn(async () => ({})) }) {
    const lines: string[] = [];
    const log = createLogger({ write: (line) => lines.push(line) });
    const client = { channels: { fetch: vi.fn(async () => channel) } } as unknown as Client<true>;
    const entries = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    return { log, client, channel: channel as { send: ReturnType<typeof vi.fn> }, entries };
  }

  it("logs the action, and without a channel nothing more", async () => {
    const { log, client, entries } = setup();
    await createStaffLog(undefined)(client, log, action);
    expect(entries()).toEqual([expect.objectContaining({ level: "info", msg: "jeda started", ...action.fields })]);
    expect(client.channels.fetch).not.toHaveBeenCalled();
  });

  it("posts who did what and where to the staff log channel, without pings", async () => {
    const { log, client, channel, entries } = setup();
    await createStaffLog(STAFF_LOG)(client, log, action);
    expect(client.channels.fetch).toHaveBeenCalledWith(STAFF_LOG);
    expect(channel.send).toHaveBeenCalledWith({ content: action.line, allowedMentions: { parse: [] } });
    expect(entries()).toHaveLength(1);
  });

  it("only logs a failure to post there", async () => {
    const failing = setup();
    failing.channel.send.mockRejectedValueOnce(new Error("Missing Permissions"));
    await createStaffLog(STAFF_LOG)(failing.client, failing.log, action);
    const gone = setup(null);
    await createStaffLog(STAFF_LOG)(gone.client, gone.log, action);
    for (const { entries } of [failing, gone]) {
      expect(entries().map((entry) => entry.msg)).toEqual(["jeda started", "could not post to the staff log channel"]);
      expect(entries()[1]).toMatchObject({ level: "error", channelId: STAFF_LOG });
    }
  });
});
