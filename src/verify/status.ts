import { MessageFlags, type ButtonInteraction } from "discord.js";
import { hasRole } from "../commands/member.ts";
import type { ComponentHandler, ComponentInteraction } from "../commands/types.ts";
import { REFERENCES } from "../posts/references.ts";
import { SiteApiError, type SiteApi, type SiteDiscordStatus } from "../site/api.ts";

/** The custom id of the post's "Cek status" button, as `{action:cek-status}` in `src/posts/references.ts`. */
export const VERIFY_STATUS_ID = "verifikasi:status";

/** Where members and Tech League participants link Discord on the site. */
export const LINK_PAGES = {
  member: "https://www.gdgocipb.com/dashboard/profil",
  participant: "https://league.gdgocipb.com/peserta",
} as const;

/** The roles the site gives (gdgoc-web#630), the same ids the post mentions. */
export const SITE_ROLES = {
  verified: REFERENCES.role.verified ?? "",
  league: REFERENCES.role["tech-league"] ?? "",
  software: REFERENCES.role["tl-software-development"] ?? "",
  uiux: REFERENCES.role["tl-ui-ux"] ?? "",
  business: REFERENCES.role["tl-business-plan"] ?? "",
} as const;

/** Found by name, since the server's channel names carry decorations such as 「🎫」. */
const TICKET_CHANNEL = "ticket-support";

export const VERIFY_TEXT = {
  unavailable: "Status akunmu belum bisa dicek sekarang, coba lagi nanti ya 🙏",
  howToLink: [
    "Cara menghubungkan Discord, masuk dengan akun Google yang kamu pakai di situs:",
    `- Member GDGoC IPB: [Profil](<${LINK_PAGES.member}>), lalu **Hubungkan Discord**`,
    `- Peserta Tech League: [Dashboard Peserta](<${LINK_PAGES.participant}>), lalu **Hubungkan Discord**`,
  ].join("\n"),
  unlinked: "Discord-mu belum terhubung ke akun mana pun di situs GDGoC IPB.",
  linked: "✅ Discord-mu sudah terhubung ke akun di situs GDGoC IPB.",
  roles: "Role yang seharusnya kamu punya:",
  has: "sudah ada",
  missing: "belum muncul",
  noRoles: [
    "Untuk saat ini situs belum memberimu role: kamu belum tercatat sebagai member yang menyelesaikan perkenalan pertama, dan belum tergabung di tim Tech League musim ini.",
    `- Member: selesaikan perkenalan pertama di [Dashboard](<https://www.gdgocipb.com/dashboard>)`,
    `- Peserta: pastikan kamu sudah tergabung di tim lewat [Dashboard Peserta](<${LINK_PAGES.participant}>)`,
  ].join("\n"),
  retry: (ticket: string) =>
    `Situs akan mencoba memberikan role yang belum muncul lagi secara otomatis. Kalau setelah beberapa menit masih belum ada, buka tiket di ${ticket} ya.`,
  allSet: "Semua role-mu sudah lengkap. Selamat bergabung! 🎉",
};

export interface VerifyButtonOptions {
  /** The site's bot API; unset, the status can't be checked. */
  siteApi: SiteApi | undefined;
}

/**
 * "Cek status" under the #verifikasi post (#203): answers only whoever pressed it, from the
 * site's look-up of their own Discord id, never anyone else's. It says whether they are
 * linked and which roles they should have, compared with the roles Discord sent with the press.
 */
export function createVerifyButton({ siteApi }: VerifyButtonOptions): ComponentHandler {
  return {
    name: VERIFY_STATUS_ID.split(":", 1)[0] ?? "",

    async handleComponent(interaction, { log }) {
      if (!siteApi || !interaction.isButton()) {
        await interaction.reply({ content: `${VERIFY_TEXT.unavailable}\n\n${VERIFY_TEXT.howToLink}`, flags: MessageFlags.Ephemeral });
        return;
      }
      // The site may take longer than the 3 seconds Discord waits for an answer.
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      let status: SiteDiscordStatus;
      try {
        ({ status } = await siteApi.discordStatus(interaction.user.id));
      } catch (error) {
        if (!(error instanceof SiteApiError)) throw error;
        // A site without the route answers 404; the presser only hears to try later.
        log.warn("could not look up the discord status", { kind: error.kind, status: error.status });
        await reply(interaction, `${VERIFY_TEXT.unavailable}\n\n${VERIFY_TEXT.howToLink}`);
        return;
      }
      await reply(interaction, statusText(status, (roleId) => hasRole(interaction, roleId), ticketMention(interaction)));
    },
  };
}

/** The roles the site gives for this status: Verified for a member, Tech League and the category for a team. */
export function expectedRoles(status: SiteDiscordStatus): string[] {
  if (!status.linked) return [];
  return [...(status.member ? [SITE_ROLES.verified] : []), ...(status.league ? [SITE_ROLES.league, SITE_ROLES[status.league.category]] : [])];
}

/** What the presser reads, given whether they hold a role and how to mention the ticket channel. */
export function statusText(status: SiteDiscordStatus, holds: (roleId: string) => boolean, ticket: string): string {
  if (!status.linked) return `${VERIFY_TEXT.unlinked}\n\n${VERIFY_TEXT.howToLink}`;
  const roles = expectedRoles(status);
  if (roles.length === 0) return `${VERIFY_TEXT.linked}\n\n${VERIFY_TEXT.noRoles}`;
  const lines = roles.map((roleId) => `- <@&${roleId}>: ${holds(roleId) ? `✅ ${VERIFY_TEXT.has}` : `⏳ ${VERIFY_TEXT.missing}`}`);
  const missing = roles.some((roleId) => !holds(roleId));
  return [VERIFY_TEXT.linked, "", VERIFY_TEXT.roles, ...lines, "", missing ? VERIFY_TEXT.retry(ticket) : VERIFY_TEXT.allSet].join("\n");
}

/** The ticket channel as a mention when the bot can see it, else its name. */
function ticketMention(interaction: Pick<ButtonInteraction, "guild">): string {
  const channel = interaction.guild?.channels.cache.find((candidate) => candidate.name.includes(TICKET_CHANNEL));
  return channel ? `<#${channel.id}>` : `#${TICKET_CHANNEL}`;
}

/** Role mentions render as names and never ping. */
async function reply(interaction: ComponentInteraction, content: string): Promise<void> {
  await interaction.editReply({ content, allowedMentions: { parse: [] } });
}
