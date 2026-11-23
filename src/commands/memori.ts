import { MessageFlags } from "discord.js";
import type { MemberNote, NoteMode, Store } from "../store/store.ts";
import { STAFF_ONLY, mayUse, memberCommand, type MemberCommandOptions } from "./member.ts";
import type { Command } from "./types.ts";

/** What `/memori` uses of the chat's notes; unset while the chat can't keep them. */
export type MemberNotes = Pick<Store, "memberNote" | "setNoteMode" | "clearNote">;

const AFTER = "Lihat catatannya dengan /memori lihat, hapus dengan /memori hapus, atau matikan dengan /memori mati. Catatan dihapus 90 hari setelah kamu terakhir ngobrol dengan Gogo, atau paling lambat sehari setelah kamu keluar dari server.";
/** For the server's SMA and SMK students; Aldio to confirm the wording (#100). */
const MINORS = "Kalau kamu di bawah 18 tahun, minta izin orang tua dulu ya.";

export const MEMORI_TEXT = {
  description: "Atur apakah Gogo boleh mengingat catatan singkat tentangmu",
  off: "Matikan memori Gogo untukmu dan hapus catatanmu",
  manual: 'Gogo hanya mencatat kalau kamu minta, misalnya "gogo, ingat ya aku di track Web"',
  auto: "Gogo juga mencatat sendiri hal berguna yang kamu ceritakan",
  show: "Lihat catatan Gogo tentangmu, persis seperti yang disimpan",
  clear: "Hapus catatanmu; mode memorinya tetap",
  unavailable: "Memori Gogo sedang tidak tersedia.",
  turnedOff: (had: boolean) => `Memori Gogo untukmu mati.${had ? " Catatanmu sudah dihapus." : ""}`,
  turnedManual: `Oke, Gogo hanya mencatat kalau kamu minta, misalnya "gogo, ingat ya aku di track Web" atau "lupakan soal tim". ${AFTER} ${MINORS}`,
  turnedAuto: `Oke, Gogo juga akan mencatat sendiri hal yang berguna untuk menjawabmu, seperti track, proyek, atau tim Tech League-mu. Gogo tidak pernah mencatat kontak, nilai, jawaban tugas, hal pribadi seperti kesehatan atau agama, atau apa pun soal orang lain. ${AFTER} ${MINORS}`,
  none: "Memori Gogo untukmu mati, jadi tidak ada catatan. Nyalakan dengan /memori manual atau /memori otomatis.",
  empty: (mode: string) => `Mode memorimu ${mode}, dan belum ada catatan.`,
  shown: (mode: string, note: string) => `Mode memorimu ${mode}. Catatan Gogo tentangmu:\n\`\`\`\n${note.replaceAll("`", "'")}\n\`\`\``,
  cleared: (mode: string) => `Catatanmu sudah dihapus. Mode memorimu tetap ${mode}.`,
  nothingToClear: "Tidak ada catatan untuk dihapus.",
};

export interface MemoriOptions extends MemberCommandOptions {
  notes: MemberNotes | undefined;
  /** Whether the chat writes new notes; without it, a member can still see, delete or turn off theirs. */
  canKeep?: boolean;
  now?: () => number;
}

/**
 * `/memori`: a member chooses whether Gogo keeps a short note about them (#100), sees it
 * exactly as stored, and deletes it. Every answer is only for them, and no other command,
 * staff's included, reads a note.
 */
export function createMemori({ notes, isPublic, canKeep = true, now = Date.now }: MemoriOptions): Command {
  return {
    data: memberCommand("memori", MEMORI_TEXT.description, isPublic)
      .addSubcommand((sub) => sub.setName("mati").setDescription(MEMORI_TEXT.off))
      .addSubcommand((sub) => sub.setName("manual").setDescription(MEMORI_TEXT.manual))
      .addSubcommand((sub) => sub.setName("otomatis").setDescription(MEMORI_TEXT.auto))
      .addSubcommand((sub) => sub.setName("lihat").setDescription(MEMORI_TEXT.show))
      .addSubcommand((sub) => sub.setName("hapus").setDescription(MEMORI_TEXT.clear))
      .toJSON(),

    async execute(interaction) {
      const say = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
      if (!mayUse(interaction, isPublic)) return void (await say(STAFF_ONLY));
      if (!notes) return void (await say(MEMORI_TEXT.unavailable));
      const userId = interaction.user.id;
      const current: MemberNote | undefined = notes.memberNote(userId);
      const sub = interaction.options.getSubcommand();
      if (sub === "lihat") {
        await say(!current ? MEMORI_TEXT.none : current.note ? MEMORI_TEXT.shown(current.mode, current.note) : MEMORI_TEXT.empty(current.mode));
        return;
      }
      if (sub === "hapus") {
        await say(current?.note && notes.clearNote(userId) ? MEMORI_TEXT.cleared(current.mode) : MEMORI_TEXT.nothingToClear);
        return;
      }
      const mode = sub as NoteMode;
      if (mode !== "mati" && !canKeep) return void (await say(MEMORI_TEXT.unavailable));
      notes.setNoteMode(userId, mode, now());
      await say(mode === "mati" ? MEMORI_TEXT.turnedOff(Boolean(current?.note)) : mode === "manual" ? MEMORI_TEXT.turnedManual : MEMORI_TEXT.turnedAuto);
    },
  };
}
