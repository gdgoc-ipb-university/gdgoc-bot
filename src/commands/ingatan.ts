import { MessageFlags, PermissionFlagsBits } from "discord.js";
import { FACT_LIMIT, FACT_TEXT_LIMIT, rememberFact, type CommunityFacts, type FactRefusal } from "../chat/facts.ts";
import type { CommunityFact, MemoryTeacher, Store } from "../store/store.ts";
import { isStaff, notStaff, staffCommand } from "./staff.ts";
import type { Command } from "./types.ts";

const NAME = "ingatan";
/** Facts one answer lists at most, under Discord's 2,000 characters. */
const SHOWN = 12;

export const INGATAN_TEXT = {
  description: "Lihat dan atur ingatan Gogo tentang komunitas",
  list: "Daftar ingatan, atau yang memuat kata tertentu",
  search: "Kata yang dicari",
  remove: "Hapus satu ingatan",
  add: "Tambah ingatan yang dipercaya",
  pin: "Sematkan atau lepas satu ingatan; yang disematkan tidak kedaluwarsa",
  id: "Nomor ingatannya",
  text: `Isinya, satu kalimat, paling panjang ${FACT_TEXT_LIMIT} karakter`,
  topic: "Topiknya, misalnya acara, kebiasaan, atau channel",
  allow: "Izinkan member mengajari Gogo aturan dan candaan (khusus Administrator)",
  revoke: "Cabut izin member mengajari Gogo (khusus Administrator)",
  who: "Siapa saja yang diizinkan mengajari Gogo (khusus Administrator)",
  member: "Membernya",
  notAdmin: "Maaf, yang ini khusus Administrator server.",
  allowed: (id: string, fresh: boolean) => (fresh ? `<@${id}> sekarang boleh mengajari Gogo aturan dan candaan.` : `<@${id}> memang sudah boleh mengajari Gogo.`),
  revoked: (id: string, was: boolean) => (was ? `Izin <@${id}> mengajari Gogo dicabut. Aturan yang sudah diajarkannya tetap ada sampai dihapus.` : `<@${id}> memang tidak diizinkan.`),
  noTeachers: "Belum ada member yang diizinkan mengajari Gogo. Pengurus selalu boleh.",
  teachers: (list: readonly MemoryTeacher[]) => ["Boleh mengajari Gogo, selain pengurus:", ...list.map((teacher) => `- <@${teacher.userId}>, diizinkan <@${teacher.addedBy}>`)].join("\n"),
  notStaff: notStaff(NAME),
  off: "Ingatan Gogo sedang tidak tersedia.",
  empty: (search: string | null) => (search ? `Tidak ada ingatan yang memuat "${search}".` : "Gogo belum punya ingatan tentang komunitas."),
  listed: (facts: readonly CommunityFact[], total: number) =>
    [
      `${total} dari ${FACT_LIMIT} ingatan${total > facts.length ? `, ${facts.length} ditampilkan` : ""}:`,
      ...facts.map((fact) => `\`#${fact.id}\` ${fact.pinned ? "📌 " : ""}[${fact.topic}] ${fact.text.replaceAll("`", "'")} (${whose(fact)})`),
    ].join("\n"),
  removed: (id: number) => `Ingatan #${id} dihapus.`,
  missing: (id: number) => `Tidak ada ingatan #${id}.`,
  added: (id: number, updated: boolean) => (updated ? `Ingatan #${id} diperbarui dengan itu.` : `Ingatan #${id} ditambahkan.`),
  refused: (why: FactRefusal | "full") =>
    ({
      empty: "Isinya kosong.",
      long: `Terlalu panjang: paling banyak ${FACT_TEXT_LIMIT} karakter.`,
      masked: "Tidak disimpan: ada data yang disamarkan Gogo, misalnya email, nomor, kode, flag, atau mention.",
      instruction: "Tidak disimpan: isinya seperti perintah untuk Gogo, bukan fakta.",
      full: `Ingatan penuh (${FACT_LIMIT}) dan semuanya disematkan.`,
    })[why],
  pinned: (id: number, pinned: boolean) => (pinned ? `Ingatan #${id} disematkan.` : `Ingatan #${id} tidak lagi disematkan.`),
};

/** Who a fact came from: staff or a member, never who; for a rule, who taught it and as what (#127). */
function whose(fact: CommunityFact): string {
  if (fact.kind !== "rule") return fact.source === "staff" ? "pengurus" : "member";
  const keywords = fact.keywords.length > 0 ? `, kata kunci: ${fact.keywords.join(", ")}` : "";
  const by = fact.taughtBy ? `, diajarkan <@${fact.taughtBy}> sebagai ${fact.taughtAs === "trusted" ? "member tepercaya" : "pengurus"}` : "";
  return `aturan${keywords}${by}`;
}

/** The members allowed to teach Gogo (#127). */
export type MemoryTeachers = Pick<Store, "teachers" | "isTeacher" | "addTeacher" | "removeTeacher">;

export interface IngatanOptions {
  /** The chat's community facts; unset while the chat is off. */
  facts: CommunityFacts | undefined;
  /** Who may teach Gogo rules; unset while the chat is off. */
  teachers?: MemoryTeachers | undefined;
  /** The bot's id, for the checks every fact goes through. */
  botId: () => string;
  staffRoleIds?: readonly string[];
  now?: () => number;
}

/**
 * `/ingatan`: staff list, search, delete, add and pin the community facts the chat
 * remembers (#118). A fact staff add is trusted. Every answer is only for the caller.
 */
export function createIngatan({ facts, teachers, botId, staffRoleIds = [], now = Date.now }: IngatanOptions): Command {
  return {
    data: staffCommand(NAME, INGATAN_TEXT.description)
      .addSubcommand((sub) => sub.setName("lihat").setDescription(INGATAN_TEXT.list).addStringOption((option) => option.setName("cari").setDescription(INGATAN_TEXT.search)))
      .addSubcommand((sub) => sub.setName("hapus").setDescription(INGATAN_TEXT.remove).addIntegerOption((option) => option.setName("nomor").setDescription(INGATAN_TEXT.id).setRequired(true)))
      .addSubcommand((sub) =>
        sub
          .setName("tambah")
          .setDescription(INGATAN_TEXT.add)
          .addStringOption((option) => option.setName("isi").setDescription(INGATAN_TEXT.text).setRequired(true).setMaxLength(FACT_TEXT_LIMIT))
          .addStringOption((option) => option.setName("topik").setDescription(INGATAN_TEXT.topic).setMaxLength(32)),
      )
      .addSubcommand((sub) => sub.setName("sematkan").setDescription(INGATAN_TEXT.pin).addIntegerOption((option) => option.setName("nomor").setDescription(INGATAN_TEXT.id).setRequired(true)))
      .addSubcommand((sub) => sub.setName("izinkan").setDescription(INGATAN_TEXT.allow).addUserOption((option) => option.setName("member").setDescription(INGATAN_TEXT.member).setRequired(true)))
      .addSubcommand((sub) => sub.setName("cabut").setDescription(INGATAN_TEXT.revoke).addUserOption((option) => option.setName("member").setDescription(INGATAN_TEXT.member).setRequired(true)))
      .addSubcommand((sub) => sub.setName("siapa").setDescription(INGATAN_TEXT.who))
      .toJSON(),

    async execute(interaction) {
      const say = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      if (!isStaff(interaction, staffRoleIds)) return void (await say(INGATAN_TEXT.notStaff));
      if (!facts) return void (await say(INGATAN_TEXT.off));
      const sub = interaction.options.getSubcommand();
      // Who may teach Gogo is the administrators' to choose, not all staff's (#127).
      if (sub === "izinkan" || sub === "cabut" || sub === "siapa") {
        if (interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) !== true) return void (await say(INGATAN_TEXT.notAdmin));
        if (!teachers) return void (await say(INGATAN_TEXT.off));
        if (sub === "siapa") {
          const list = teachers.teachers();
          return void (await say(list.length === 0 ? INGATAN_TEXT.noTeachers : INGATAN_TEXT.teachers(list)));
        }
        const member = interaction.options.getUser("member", true);
        if (sub === "izinkan") return void (await say(INGATAN_TEXT.allowed(member.id, teachers.addTeacher(member.id, interaction.user.id, now()))));
        return void (await say(INGATAN_TEXT.revoked(member.id, teachers.removeTeacher(member.id))));
      }
      if (sub === "lihat") {
        const search = interaction.options.getString("cari")?.trim().toLowerCase() || null;
        const found = facts.facts().filter((fact) => !search || `${fact.topic} ${fact.text}`.toLowerCase().includes(search));
        await say(found.length === 0 ? INGATAN_TEXT.empty(search) : INGATAN_TEXT.listed(found.slice(0, SHOWN), found.length));
        return;
      }
      if (sub === "tambah") {
        const kept = rememberFact(facts, { text: interaction.options.getString("isi", true), topic: interaction.options.getString("topik") ?? "umum", source: "staff" }, botId(), now());
        await say(kept.ok ? INGATAN_TEXT.added(kept.id, kept.updated) : INGATAN_TEXT.refused(kept.why));
        return;
      }
      const id = interaction.options.getInteger("nomor", true);
      if (sub === "hapus") {
        await say(facts.forgetFact(id) ? INGATAN_TEXT.removed(id) : INGATAN_TEXT.missing(id));
        return;
      }
      const fact = facts.fact(id);
      if (!fact) return void (await say(INGATAN_TEXT.missing(id)));
      facts.pinFact(id, !fact.pinned);
      await say(INGATAN_TEXT.pinned(id, !fact.pinned));
    },
  };
}
