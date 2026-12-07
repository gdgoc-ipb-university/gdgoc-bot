import { Collection, MessageFlags } from "discord.js";
import { describe, expect, it } from "vitest";
import { fakeInteraction } from "../commands/test-interaction.ts";
import { createInteractionHandler } from "../interactions.ts";
import { createLogger } from "../log.ts";
import { REFERENCES } from "../posts/references.ts";
import { SiteApiError, type SiteDiscordStatus } from "../site/api.ts";
import { fakeSiteApi } from "../site/test-examples.ts";
import { LINK_PAGES, SITE_ROLES, VERIFY_STATUS_ID, VERIFY_TEXT, createVerifyButton, expectedRoles, statusText } from "./status.ts";

const PRESSER = "689108865857355930";
const TICKET = "1570000000000000099";
const MEMBER: SiteDiscordStatus = { linked: true, member: true, league: null };
const PARTICIPANT: SiteDiscordStatus = { linked: true, member: false, league: { category: "uiux", categoryName: "UI/UX Design" } };
const UNLINKED: SiteDiscordStatus = { linked: false, member: false, league: null };

/** A press of "Cek status" by someone holding `roles`, in a server with a ticket channel unless `ticket` is false. */
function press(roles: string[] = [], ticket = true) {
  return fakeInteraction({
    customId: VERIFY_STATUS_ID,
    isChatInputCommand: () => false,
    isButton: () => true,
    isModalSubmit: () => false,
    user: { id: PRESSER },
    member: { roles: { cache: new Map(roles.map((id) => [id, {}])) } },
    guild: { channels: { cache: new Collection(ticket ? [[TICKET, { id: TICKET, name: "「🎫」ticket-support" }]] : []) } },
  });
}

function setup(site: Parameters<typeof fakeSiteApi>[0] | "none" = {}) {
  const lines: string[] = [];
  const siteApi = site === "none" ? undefined : fakeSiteApi(site);
  const handle = createInteractionHandler([], createLogger({ write: (line) => lines.push(line) }), [createVerifyButton({ siteApi })]);
  const entries = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { siteApi, handle, entries };
}

/** What the presser read, after the reply was deferred as only theirs. */
function answer(interaction: ReturnType<typeof press>): string {
  expect(interaction.deferReply).toHaveBeenCalledExactlyOnceWith({ flags: MessageFlags.Ephemeral });
  expect(interaction.editReply).toHaveBeenCalledOnce();
  const [options] = interaction.editReply.mock.calls[0] as [{ content: string; allowedMentions: unknown }];
  expect(options.allowedMentions).toEqual({ parse: [] });
  return options.content;
}

describe("the Cek status button", () => {
  it("is the button the post's {action:cek-status} names, and knows the post's roles", () => {
    expect(REFERENCES.action?.["cek-status"]).toBe(VERIFY_STATUS_ID);
    expect(SITE_ROLES).toEqual({
      verified: "1579309925639913643",
      league: "1570610827721973821",
      software: "1579310192120692766",
      uiux: "1579310297800507442",
      business: "1579310354121359553",
    });
  });

  it("looks up only the presser's own Discord id", async () => {
    const { siteApi, handle, entries } = setup({ discordStatus: MEMBER });
    await handle(press([SITE_ROLES.verified]));
    expect(siteApi?.discordStatus).toHaveBeenCalledExactlyOnceWith(PRESSER);
    expect(entries()).toMatchObject([{ msg: "command answered", command: "verifikasi", component: "button" }]);
    expect(JSON.stringify(entries())).not.toContain(PRESSER);
  });

  it("tells an unlinked presser how to link on both pages", async () => {
    const { handle } = setup({ discordStatus: UNLINKED });
    const interaction = press();
    await handle(interaction);
    const text = answer(interaction);
    expect(text).toBe(`${VERIFY_TEXT.unlinked}\n\n${VERIFY_TEXT.howToLink}`);
    expect(text).toContain(LINK_PAGES.member);
    expect(text).toContain(LINK_PAGES.participant);
  });

  it("tells a member with Verified that all is set", async () => {
    const { handle } = setup({ discordStatus: MEMBER });
    const interaction = press([SITE_ROLES.verified]);
    await handle(interaction);
    expect(answer(interaction)).toBe(
      [VERIFY_TEXT.linked, "", VERIFY_TEXT.roles, `- <@&${SITE_ROLES.verified}>: ✅ sudah ada`, "", VERIFY_TEXT.allSet].join("\n"),
    );
  });

  it("tells a participant who isn't a member which roles are missing, that the site retries, and where to ask", async () => {
    const { handle } = setup({ discordStatus: PARTICIPANT });
    const interaction = press([SITE_ROLES.league]);
    await handle(interaction);
    const text = answer(interaction);
    expect(text).toContain(`- <@&${SITE_ROLES.league}>: ✅ sudah ada`);
    expect(text).toContain(`- <@&${SITE_ROLES.uiux}>: ⏳ belum muncul`);
    expect(text).not.toContain(SITE_ROLES.verified);
    expect(text).toContain(VERIFY_TEXT.retry(`<#${TICKET}>`));
  });

  it("names the ticket channel when the bot can't see it", async () => {
    const { handle } = setup({ discordStatus: MEMBER });
    const interaction = press([], false);
    await handle(interaction);
    expect(answer(interaction)).toContain("buka tiket di #ticket-support");
    expect(statusText(MEMBER, () => true, "#ticket-support")).not.toContain("ticket");
  });

  it("tells a linked presser with no role from the site why, without a ticket", async () => {
    const { handle } = setup({ discordStatus: { linked: true, member: false, league: null } });
    const interaction = press();
    await handle(interaction);
    expect(answer(interaction)).toBe(`${VERIFY_TEXT.linked}\n\n${VERIFY_TEXT.noRoles}`);
  });

  it("expects Verified for a member and Tech League with the category for a team, both for both", () => {
    expect(expectedRoles(UNLINKED)).toEqual([]);
    expect(expectedRoles({ linked: true, member: true, league: { category: "business", categoryName: "Business Plan" } })).toEqual([
      SITE_ROLES.verified,
      SITE_ROLES.league,
      SITE_ROLES.business,
    ]);
    expect(expectedRoles({ linked: true, member: false, league: { category: "software", categoryName: "Software Development" } })).toEqual([
      SITE_ROLES.league,
      SITE_ROLES.software,
    ]);
  });

  it.each([
    ["the site doesn't have the look-up yet", new SiteApiError("request", "/bot/v1/discord/status", "answered 404", { status: 404 })],
    ["the site is down", new SiteApiError("timeout", "/bot/v1/discord/status", "did not answer within 5000 ms")],
  ])("says to try again later when %s", async (_, error) => {
    const { handle, entries } = setup({ error });
    const interaction = press();
    await handle(interaction);
    expect(answer(interaction)).toBe(`${VERIFY_TEXT.unavailable}\n\n${VERIFY_TEXT.howToLink}`);
    expect(entries()[0]).toMatchObject({ level: "warn", msg: "could not look up the discord status", kind: error.kind });
  });

  it("says the status can't be checked without the site's API", async () => {
    const { handle } = setup("none");
    const interaction = press();
    await handle(interaction);
    expect(interaction.deferReply).not.toHaveBeenCalled();
    expect(interaction.reply).toHaveBeenCalledExactlyOnceWith({
      content: `${VERIFY_TEXT.unavailable}\n\n${VERIFY_TEXT.howToLink}`,
      flags: MessageFlags.Ephemeral,
    });
  });
});
