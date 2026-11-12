import { MessageFlags } from "discord.js";
import { STAFF_ONLY, hasRole, mayUse, memberCommand, type MemberCommandOptions } from "./member.ts";
import type { Command } from "./types.ts";

export const PROFIL_TEXT = {
  description: "Link ke Profil-mu di situs GDGoC IPB",
  link: (url: string) => `Profil-mu di situs GDGoC IPB: <${url}>`,
  connect: "Belum menghubungkan Discord? Masuk dengan Google, lalu pilih **Hubungkan Discord** di Profil.",
};

export interface ProfilOptions extends MemberCommandOptions {
  /** The Member role the site manages; unset, everyone gets the line on connecting Discord. */
  memberRoleId: string | undefined;
}

/** `/profil`: a link to Profil, only for the caller, with how to connect Discord there for non-members. */
export function createProfil({ siteUrl, isPublic, memberRoleId }: ProfilOptions): Command {
  return {
    data: memberCommand("profil", PROFIL_TEXT.description, isPublic).toJSON(),

    async execute(interaction) {
      if (!mayUse(interaction, isPublic)) {
        await interaction.reply({ content: STAFF_ONLY, flags: MessageFlags.Ephemeral });
        return;
      }
      const lines = [PROFIL_TEXT.link(`${siteUrl}/dashboard/profil`)];
      if (!memberRoleId || !hasRole(interaction, memberRoleId)) lines.push(PROFIL_TEXT.connect);
      await interaction.reply({ content: lines.join("\n"), flags: MessageFlags.Ephemeral });
    },
  };
}
