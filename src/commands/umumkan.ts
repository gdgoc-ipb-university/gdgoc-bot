import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  InteractionContextType,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  PermissionsBitField,
  RESTJSONErrorCodes,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ChatInputCommandInteraction,
  type Client,
  type NewsChannel,
  type PermissionsString,
  type TextChannel,
} from "discord.js";
import type { Logger } from "../log.ts";
import type { Command, ComponentInteraction } from "./types.ts";

const NAME = "umumkan";
const MAX_LENGTH = 2000;
/** Long enough to write the message in the form, then to look at the preview. */
export const FORM_TTL_MS = 60 * 60_000;
export const PREVIEW_TTL_MS = 15 * 60_000;

const NO_PINGS = { parse: [] };

/** As Discord names them in a channel's permission settings. */
const PERMISSION_NAMES: Partial<Record<PermissionsString, string>> = {
  ViewChannel: "View Channel",
  SendMessages: "Send Messages",
  EmbedLinks: "Embed Links",
  AttachFiles: "Attach Files",
  MentionEveryone: "Mention @everyone, @here, and All Roles",
};

export const TEXT = {
  notStaff: "Maaf, /umumkan hanya untuk yang punya izin Manage Server.",
  notImage: "Lampiran `gambar` harus berupa gambar, ya.",
  tooLarge: "Gambarnya terlalu besar untuk diunggah ulang oleh bot. Kecilkan dulu, lalu jalankan /umumkan lagi.",
  noChannel: "Aku tidak menemukan channel itu. Coba pilih channel lain, ya.",
  missing: (channelId: string, names: readonly string[]) =>
    `Aku belum bisa mengirim di <#${channelId}>. Izin yang kurang untuk role bot di channel itu: ${names.join(", ")}.`,
  formTitle: "Tulis pengumuman",
  formLabel: "Pesan",
  formHint: (max: number) => `Markdown dan baris baru bisa dipakai, maksimal ${max.toLocaleString("id-ID")} karakter.`,
  send: (channelName: string) => `Kirim ke #${channelName}`.slice(0, 80),
  cancel: "Batal",
  expired: "Pratinjau ini sudah tidak berlaku. Jalankan /umumkan lagi, ya.",
  notYours: "Hanya yang membuat pratinjau ini yang bisa mengirimnya.",
  cancelled: "Dibatalkan, tidak ada yang dikirim.",
  sent: (url: string) => `Terkirim! ${url}`,
  staffLog: (userId: string, channelId: string, ping: string | undefined, url: string) =>
    `<@${userId}> mengirim /umumkan di <#${channelId}>${ping ? ` dengan ping ${ping}` : ""}: ${url}`,
};

interface Ping {
  id: string;
  everyone: boolean;
  mentionable: boolean;
}

interface Draft {
  userId: string;
  channelId: string;
  channelName: string;
  ping: Ping | undefined;
  image: { url: string; name: string } | undefined;
  /** Set when the form is submitted. */
  text?: string;
  expiresAt: number;
}

export interface UmumkanOptions {
  /** Where each send is also logged, without pings. */
  staffLogChannelId?: string | undefined;
  now?: () => number;
}

/**
 * `/umumkan`: staff write a message in a form, look at a private preview and post it as
 * the bot. Drafts live in this process only, so a restart drops them.
 */
export function createUmumkan(options: UmumkanOptions = {}): Command {
  const { staffLogChannelId, now = Date.now } = options;
  const drafts = new Map<string, Draft>();
  const sweep = () => {
    for (const [key, draft] of drafts) if (draft.expiresAt <= now()) drafts.delete(key);
  };

  return {
    data: new SlashCommandBuilder()
      .setName(NAME)
      .setDescription("Kirim pesan sebagai bot ke channel pilihan, dengan pratinjau dulu")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .setContexts(InteractionContextType.Guild)
      .addChannelOption((option) =>
        option
          .setName("channel")
          .setDescription("Channel tujuan")
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
      )
      .addAttachmentOption((option) => option.setName("gambar").setDescription("Gambar yang ikut dikirim"))
      .addRoleOption((option) =>
        option.setName("ping").setDescription("Role atau @everyone yang di-ping. Kosongkan agar tidak ada yang di-ping"),
      )
      .toJSON(),

    async execute(interaction) {
      if (!isStaff(interaction)) return ephemeral(interaction, TEXT.notStaff);
      const image = interaction.options.getAttachment("gambar");
      if (image && !image.contentType?.startsWith("image/")) return ephemeral(interaction, TEXT.notImage);
      const role = interaction.options.getRole("ping");
      const ping = role
        ? { id: role.id, everyone: role.id === interaction.guildId, mentionable: role.mentionable }
        : undefined;
      const draft: Draft = {
        userId: interaction.user.id,
        channelId: interaction.options.getChannel("channel", true).id,
        channelName: "",
        ping,
        image: image ? { url: image.url, name: image.name } : undefined,
        expiresAt: now() + FORM_TTL_MS,
      };
      // Before the form, so nobody writes a long message for a channel the bot can't post in.
      const target = await resolveTarget(interaction.client, draft);
      if ("problem" in target) return ephemeral(interaction, target.problem);
      draft.channelName = target.channel.name;

      sweep();
      drafts.set(interaction.id, draft);
      const max = MAX_LENGTH - (ping ? mention(ping).length + 1 : 0);
      await interaction.showModal(
        new ModalBuilder()
          .setCustomId(`${NAME}:form:${interaction.id}`)
          .setTitle(TEXT.formTitle)
          .addLabelComponents(
            new LabelBuilder()
              .setLabel(TEXT.formLabel)
              .setDescription(TEXT.formHint(max))
              .setTextInputComponent(
                new TextInputBuilder().setCustomId("text").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(max),
              ),
          ),
      );
    },

    async handleComponent(interaction, { log }) {
      const [, action, key = ""] = interaction.customId.split(":");
      sweep();
      const draft = drafts.get(key);
      if (!draft) return ephemeral(interaction, TEXT.expired);
      if (draft.userId !== interaction.user.id) return ephemeral(interaction, TEXT.notYours);

      if (action === "form" && interaction.isModalSubmit()) {
        draft.text = interaction.fields.getTextInputValue("text");
        draft.expiresAt = now() + PREVIEW_TTL_MS;
        // Uploading the image again can take longer than the 3 seconds Discord waits for an answer.
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const button = (id: string, label: string, style: ButtonStyle) =>
          new ButtonBuilder().setCustomId(`${NAME}:${id}:${key}`).setLabel(label).setStyle(style);
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          button("send", TEXT.send(draft.channelName), ButtonStyle.Success),
          button("cancel", TEXT.cancel, ButtonStyle.Secondary),
        );
        try {
          await interaction.editReply({ ...message(draft, draft.text), allowedMentions: NO_PINGS, components: [row] });
        } catch (error) {
          // Over the server's upload limit for bots, which can be lower than the sender's.
          if ((error as { status?: unknown }).status !== 413) throw error;
          drafts.delete(key);
          await interaction.editReply({ content: TEXT.tooLarge, files: [] });
        }
        return;
      }

      if (action === "cancel" && interaction.isButton()) {
        drafts.delete(key);
        await interaction.update({ content: TEXT.cancelled, components: [], attachments: [], allowedMentions: NO_PINGS });
        return;
      }

      if (action !== "send" || !interaction.isButton() || draft.text === undefined) return ephemeral(interaction, TEXT.expired);
      if (!isStaff(interaction)) return ephemeral(interaction, TEXT.notStaff);
      // Taken out first, so a second press while this one sends finds nothing; put back on failure.
      drafts.delete(key);
      await interaction.deferUpdate();
      const target = await resolveTarget(interaction.client, draft);
      if ("problem" in target) {
        drafts.set(key, draft);
        await interaction.followUp({ content: target.problem, flags: MessageFlags.Ephemeral });
        return;
      }
      let url: string;
      try {
        url = (await target.channel.send(message(draft, draft.text))).url;
      } catch (error) {
        drafts.set(key, draft);
        throw error;
      }

      const ping = draft.ping && mention(draft.ping);
      log.info("announcement sent", {
        userId: draft.userId,
        channelId: draft.channelId,
        messageUrl: url,
        ping,
        image: draft.image !== undefined,
      });
      await interaction.editReply({ content: TEXT.sent(url), components: [], attachments: [], allowedMentions: NO_PINGS });
      if (staffLogChannelId) {
        const line = TEXT.staffLog(draft.userId, draft.channelId, ping, url);
        await postStaffLog(interaction.client, staffLogChannelId, line, log);
      }
    },
  };
}

function isStaff(interaction: ChatInputCommandInteraction | ComponentInteraction): boolean {
  // Administrator includes Manage Server.
  return interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) === true;
}

async function ephemeral(interaction: ChatInputCommandInteraction | ComponentInteraction, content: string) {
  await interaction.reply({ content, flags: MessageFlags.Ephemeral });
}

function mention(ping: Ping): string {
  return ping.everyone ? "@everyone" : `<@&${ping.id}>`;
}

/** The message as it is posted: the ping on its own first line, and only that ping allowed. */
function message(draft: Draft, text: string) {
  const ping = draft.ping;
  return {
    content: ping ? `${mention(ping)}\n${text}` : text,
    // From the attachment's URL, which expires; discord.js downloads it and uploads it again.
    files: draft.image ? [{ attachment: draft.image.url, name: draft.image.name }] : [],
    allowedMentions: !ping ? NO_PINGS : ping.everyone ? { parse: ["everyone" as const] } : { parse: [], roles: [ping.id] },
  };
}

/** The channel, if the bot can post the draft there, or what to tell the sender. */
async function resolveTarget(
  client: Client<true>,
  draft: Draft,
): Promise<{ channel: TextChannel | NewsChannel } | { problem: string }> {
  const channel = await client.channels.fetch(draft.channelId).catch((error: unknown) => {
    const code = (error as { code?: unknown }).code;
    if (code === RESTJSONErrorCodes.UnknownChannel || code === RESTJSONErrorCodes.MissingAccess) return null;
    throw error;
  });
  if (channel?.type !== ChannelType.GuildText && channel?.type !== ChannelType.GuildAnnouncement) {
    return { problem: TEXT.noChannel };
  }

  const needed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
  if (draft.image) needed.push(PermissionFlagsBits.AttachFiles);
  // A role that isn't mentionable only pings when the sender may mention everyone.
  if (draft.ping && (draft.ping.everyone || !draft.ping.mentionable)) needed.push(PermissionFlagsBits.MentionEveryone);
  const missing = channel.permissionsFor(client.user)?.missing(needed) ?? new PermissionsBitField(needed).toArray();
  if (missing.length > 0) return { problem: TEXT.missing(channel.id, missing.map((name) => PERMISSION_NAMES[name] ?? name)) };
  return { channel };
}

/** A failure here is only logged: the message is already posted. */
async function postStaffLog(client: Client<true>, channelId: string, content: string, log: Logger): Promise<void> {
  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel?.isSendable()) throw new Error("the bot can't post in the staff log channel");
    await channel.send({ content, allowedMentions: NO_PINGS });
  } catch (error) {
    log.error("could not post to the staff log channel", { channelId, error });
  }
}
