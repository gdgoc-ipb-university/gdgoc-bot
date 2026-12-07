import { MessageFlags } from "discord.js";
import type { ComponentHandler } from "../commands/types.ts";

/** The custom id of the post's "Cek status" button, as `{action:cek-status}` in `src/posts/references.ts`. */
export const VERIFY_STATUS_ID = "verifikasi:status";

/** Where members and Tech League participants link Discord on the site. */
export const LINK_PAGES = {
  member: "https://www.gdgocipb.com/dashboard/profil",
  participant: "https://league.gdgocipb.com/peserta",
} as const;

export const VERIFY_TEXT = {
  unavailable: "Status akunmu belum bisa dicek sekarang, coba lagi nanti ya 🙏",
  howToLink: [
    "Cara menghubungkan Discord, masuk dengan akun Google yang kamu pakai di situs:",
    `- Member GDGoC IPB: [Profil](<${LINK_PAGES.member}>), lalu **Hubungkan Discord**`,
    `- Peserta Tech League: [Dashboard Peserta](<${LINK_PAGES.participant}>), lalu **Hubungkan Discord**`,
  ].join("\n"),
};

/**
 * "Cek status" under the #verifikasi post (#203): answers only whoever pressed it. Until the
 * site's status look-up is there, it says the status can't be checked yet and how to link.
 */
export function createVerifyButton(): ComponentHandler {
  return {
    name: VERIFY_STATUS_ID.split(":", 1)[0] ?? "",

    async handleComponent(interaction) {
      await interaction.reply({ content: `${VERIFY_TEXT.unavailable}\n\n${VERIFY_TEXT.howToLink}`, flags: MessageFlags.Ephemeral });
    },
  };
}
