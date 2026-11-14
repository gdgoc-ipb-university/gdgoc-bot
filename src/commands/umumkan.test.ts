import {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits as P,
  PermissionsBitField,
  type ActionRowBuilder,
  type ButtonBuilder,
  type ChatInputCommandInteraction,
  type ModalBuilder,
} from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { createLogger } from "../log.ts";
import { createStaffLog } from "./staff.ts";
import type { ComponentInteraction } from "./types.ts";
import { PREVIEW_TTL_MS, TEXT, createUmumkan } from "./umumkan.ts";

const GUILD = "100000000000000000";
const STAFF = "200000000000000001";
const MEMBER = "200000000000000002";
const CHANNEL = "300000000000000001";
const STAFF_LOG = "300000000000000002";
const ROLE = "400000000000000001";
const CORE_TEAM = "400000000000000002";
const URL = `https://discord.com/channels/${GUILD}/${CHANNEL}/500000000000000001`;
const EVERYTHING = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.MentionEveryone];
const IMAGE = { url: "https://cdn.example.com/poster.png?ex=1", name: "poster.png", contentType: "image/png" };

/** A text channel where the bot has `allow`, which tests change to take a permission away. */
function fakeChannel(id: string, allow: bigint[]) {
  const channel = {
    id,
    name: "pengumuman",
    type: ChannelType.GuildText,
    allow,
    permissionsFor: () => new PermissionsBitField(channel.allow),
    isTextBased: () => true,
    isSendable: () => true,
    send: vi.fn<(options: unknown) => Promise<{ url: string }>>(async () => ({ url: URL })),
  };
  return channel;
}

function setup(options: { allow?: bigint[]; staffLog?: boolean } = {}) {
  let time = 0;
  const lines: string[] = [];
  const log = createLogger({ write: (line) => lines.push(line) });
  const target = fakeChannel(CHANNEL, options.allow ?? EVERYTHING);
  const staffLog = fakeChannel(STAFF_LOG, EVERYTHING);
  const channels = new Map<string, unknown>([[CHANNEL, target], [STAFF_LOG, staffLog]]);
  const client = {
    user: { id: "600000000000000001" },
    channels: { fetch: vi.fn(async (id: string) => channels.get(id) ?? null) },
  };
  const staffLogChannelId = options.staffLog ? STAFF_LOG : undefined;
  const command = createUmumkan({ staffLog: createStaffLog(staffLogChannelId), staffRoleIds: [CORE_TEAM], now: () => time });
  const entries = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  const base = (user: string, permissions: bigint[], roles: string[] = []) => ({
    user: { id: user },
    guildId: GUILD,
    client,
    memberPermissions: new PermissionsBitField(permissions),
    member: { roles },
    reply: vi.fn(async () => {}),
  });

  /** Runs the slash command, returning the interaction and the form it opened, if any. */
  async function open(opts: { user?: string; permissions?: bigint[]; roles?: string[]; image?: object; role?: object } = {}) {
    const interaction = {
      ...base(opts.user ?? STAFF, opts.permissions ?? [P.ManageGuild], opts.roles),
      id: "700000000000000001",
      options: {
        getChannel: () => ({ id: CHANNEL }),
        getAttachment: () => opts.image ?? null,
        getRole: () => opts.role ?? null,
      },
      showModal: vi.fn<(modal: ModalBuilder) => Promise<void>>(async () => {}),
    };
    await command.execute(interaction as unknown as ChatInputCommandInteraction, { log });
    const form = interaction.showModal.mock.calls[0]?.[0].toJSON();
    return { interaction, form };
  }

  async function component(customId: string, opts: { text?: string; user?: string; permissions?: bigint[]; roles?: string[]; editFails?: Error } = {}) {
    const interaction = {
      ...base(opts.user ?? STAFF, opts.permissions ?? [P.ManageGuild], opts.roles),
      customId,
      isButton: () => opts.text === undefined,
      isModalSubmit: () => opts.text !== undefined,
      fields: { getTextInputValue: () => opts.text },
      deferReply: vi.fn(async () => {}),
      deferUpdate: vi.fn(async () => {}),
      editReply: vi.fn<(options: Record<string, unknown> & { components: ActionRowBuilder<ButtonBuilder>[] }) => Promise<void>>(
        async () => {},
      ),
      followUp: vi.fn(async () => {}),
      update: vi.fn(async () => {}),
    };
    if (opts.editFails) interaction.editReply.mockRejectedValueOnce(opts.editFails);
    await command.handleComponent?.(interaction as unknown as ComponentInteraction, { log });
    return interaction;
  }

  /** Opens the form and submits `text`, returning the preview and its buttons' ids. */
  async function preview(text: string, opts: Parameters<typeof open>[0] = {}) {
    const { form } = await open(opts);
    const submitted = await component(form!.custom_id, { text });
    const shown = submitted.editReply.mock.calls[0]![0];
    const buttons = shown.components[0]!.toJSON().components as { custom_id: string; label: string }[];
    return { submitted, shown, send: buttons[0]!.custom_id, cancel: buttons[1]!.custom_id, labels: buttons.map((b) => b.label) };
  }

  return { target, staffLog, client, entries, open, component, preview, wait: (ms: number) => (time += ms) };
}

const ephemeral = (content: string) => ({ content, flags: MessageFlags.Ephemeral });

describe("/umumkan", () => {
  it("is a server command for everyone, with a text or announcement channel, an image and a ping", () => {
    const { data } = createUmumkan();
    expect(data.default_member_permissions ?? null).toBeNull();
    expect(data).toMatchObject({
      name: "umumkan",
      contexts: [0],
      options: [
        { name: "channel", required: true, channel_types: [ChannelType.GuildText, ChannelType.GuildAnnouncement] },
        { name: "gambar", type: 11 },
        { name: "ping", type: 8 },
      ],
    });
  });

  it("refuses anyone who isn't staff, and lets in Manage Server, Administrator and the staff roles", async () => {
    const { open } = setup();
    const refused = await open({ user: MEMBER, permissions: [P.SendMessages], roles: [ROLE] });
    expect(refused.interaction.reply).toHaveBeenCalledWith(ephemeral(TEXT.notStaff));
    expect(TEXT.notStaff).toBe("Maaf, /umumkan khusus pengurus, ya.");
    expect(refused.form).toBeUndefined();
    expect((await open({ permissions: [P.Administrator] })).form).toBeDefined();
    expect((await open({ permissions: [], roles: [CORE_TEAM] })).form).toBeDefined();
  });

  it("checks again before sending, in case the staff role was taken away", async () => {
    const { target, component, preview } = setup();
    const { send } = await preview("Halo", { permissions: [], roles: [CORE_TEAM] });
    expect((await component(send, { permissions: [], roles: [] })).reply).toHaveBeenCalledWith(ephemeral(TEXT.notStaff));
    expect(target.send).not.toHaveBeenCalled();
    await component(send, { permissions: [], roles: [CORE_TEAM] });
    expect(target.send).toHaveBeenCalledOnce();
  });

  it("opens a form, previews the exact message, then posts it and links it", async () => {
    const { target, entries, component, preview } = setup();
    const text = "# Rapat\nBesok jam **19.00**";
    const { submitted, shown, send, labels } = await preview(text);
    expect(submitted.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(shown).toMatchObject({ content: text, files: [], allowedMentions: { parse: [] } });
    expect(labels).toEqual(["Kirim ke #pengumuman", "Batal"]);

    const pressed = await component(send);
    expect(pressed.deferUpdate).toHaveBeenCalled();
    expect(target.send).toHaveBeenCalledWith({ content: text, files: [], allowedMentions: { parse: [] } });
    expect(pressed.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: TEXT.sent(URL), components: [] }));
    expect(entries()).toEqual([
      expect.objectContaining({ msg: "announcement sent", userId: STAFF, channelId: CHANNEL, messageUrl: URL, image: false }),
    ]);
    expect(JSON.stringify(entries())).not.toContain("Rapat");

    // Sent once: pressing again finds no draft.
    expect((await component(send)).reply).toHaveBeenCalledWith(ephemeral(TEXT.expired));
    expect(target.send).toHaveBeenCalledOnce();
  });

  it("allows up to 2,000 characters, minus the ping's line", async () => {
    const { open } = setup();
    const maxLength = async (role?: object) => {
      const { form } = await open({ role });
      return (form?.components[0] as { component: { max_length?: number } } | undefined)?.component.max_length;
    };
    expect(await maxLength()).toBe(2000);
    expect(await maxLength({ id: ROLE, mentionable: true })).toBe(2000 - `<@&${ROLE}>\n`.length);
    expect(await maxLength({ id: GUILD, mentionable: false })).toBe(2000 - "@everyone\n".length);
  });

  it("posts the same line to the staff log channel without pings, and only logs a failure there", async () => {
    const { staffLog, entries, component, preview } = setup({ staffLog: true });
    await component((await preview("Halo", { role: { id: ROLE, mentionable: true } })).send);
    expect(staffLog.send).toHaveBeenCalledWith({
      content: `<@${STAFF}> mengirim /umumkan di <#${CHANNEL}> dengan ping <@&${ROLE}>: ${URL}`,
      allowedMentions: { parse: [] },
    });

    staffLog.send.mockRejectedValueOnce(new Error("Missing Permissions"));
    const pressed = await component((await preview("Halo lagi")).send);
    expect(pressed.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: TEXT.sent(URL) }));
    expect(entries().at(-1)).toMatchObject({ msg: "could not post to the staff log channel", channelId: STAFF_LOG });
  });

  it("cancels without posting", async () => {
    const { target, component, preview } = setup();
    const { send, cancel } = await preview("Halo");
    const pressed = await component(cancel);
    expect(pressed.update).toHaveBeenCalledWith(expect.objectContaining({ content: TEXT.cancelled, components: [] }));
    expect((await component(send)).reply).toHaveBeenCalledWith(ephemeral(TEXT.expired));
    expect(target.send).not.toHaveBeenCalled();
  });

  it("refuses an expired or unknown preview", async () => {
    const { target, component, preview, wait } = setup();
    const { send } = await preview("Halo");
    wait(PREVIEW_TTL_MS);
    expect((await component(send)).reply).toHaveBeenCalledWith(ephemeral(TEXT.expired));
    expect((await component("umumkan:send:999")).reply).toHaveBeenCalledWith(ephemeral(TEXT.expired));
    expect(target.send).not.toHaveBeenCalled();
  });

  it("lets only the person who opened the preview send it", async () => {
    const { target, component, preview } = setup();
    const { send } = await preview("Halo");
    expect((await component(send, { user: MEMBER })).reply).toHaveBeenCalledWith(ephemeral(TEXT.notYours));
    expect(target.send).not.toHaveBeenCalled();
    await component(send);
    expect(target.send).toHaveBeenCalledOnce();
  });

  it("pings only the chosen role or everyone, never what the text mentions", async () => {
    const typed = `Halo <@${MEMBER}> dan <@&400000000000000009>, juga @everyone @here`;
    for (const [role, ping, allowedMentions] of [
      [undefined, "", { parse: [] }],
      [{ id: ROLE, mentionable: true }, `<@&${ROLE}>\n`, { parse: [], roles: [ROLE] }],
      [{ id: GUILD, mentionable: false }, "@everyone\n", { parse: ["everyone"] }],
    ] as const) {
      const { target, component, preview } = setup();
      const { shown, send } = await preview(typed, { role });
      expect(shown).toMatchObject({ content: ping + typed, allowedMentions: { parse: [] } });
      await component(send);
      expect(target.send).toHaveBeenCalledWith({ content: ping + typed, files: [], allowedMentions });
    }
  });

  it("names the permissions the bot is missing, before the form and again before sending", async () => {
    const { target, open, component, preview } = setup({ allow: [P.ViewChannel] });
    const before = await open({ image: IMAGE, role: { id: GUILD, mentionable: false } });
    const names = ["Send Messages", "Embed Links", "Attach Files", "Mention @everyone, @here, and All Roles"];
    expect(before.interaction.reply).toHaveBeenCalledWith(ephemeral(TEXT.missing(CHANNEL, names)));
    expect(before.form).toBeUndefined();

    target.allow = EVERYTHING;
    const { send } = await preview("Halo", { role: { id: ROLE, mentionable: false } });
    target.allow = [P.ViewChannel, P.SendMessages, P.EmbedLinks];
    const pressed = await component(send);
    expect(pressed.followUp).toHaveBeenCalledWith(ephemeral(TEXT.missing(CHANNEL, ["Mention @everyone, @here, and All Roles"])));
    expect(target.send).not.toHaveBeenCalled();

    // Still there once the permission is fixed.
    target.allow = EVERYTHING;
    await component(send);
    expect(target.send).toHaveBeenCalledOnce();
  });

  it("uploads the image again with the message, and accepts only images", async () => {
    const { target, open, component, preview } = setup();
    const { shown, send } = await preview("Poster", { image: IMAGE });
    const files = [{ attachment: IMAGE.url, name: IMAGE.name }];
    expect(shown).toMatchObject({ content: "Poster", files });
    await component(send);
    expect(target.send).toHaveBeenCalledWith(expect.objectContaining({ files }));

    const pdf = await open({ image: { ...IMAGE, name: "poster.pdf", contentType: "application/pdf" } });
    expect(pdf.interaction.reply).toHaveBeenCalledWith(ephemeral(TEXT.notImage));
  });

  it("says when the image is too large for the bot to upload again", async () => {
    const { open, component } = setup();
    const { form } = await open({ image: IMAGE });
    const editFails = Object.assign(new Error("Request entity too large"), { status: 413 });
    const submitted = await component(form!.custom_id, { text: "Poster", editFails });
    expect(submitted.editReply).toHaveBeenLastCalledWith({ content: TEXT.tooLarge, files: [] });
  });
});
