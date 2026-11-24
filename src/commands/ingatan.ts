import { MessageFlags, PermissionFlagsBits } from "discord.js";
import { FACT_LIMIT, FACT_TEXT_LIMIT, rememberFact, type CommunityFacts, type FactRefusal } from "../chat/facts.ts";
import type { MemoryChange } from "../chat/facts.ts";
import type { CommunityFact, MemoryTeacher, Store } from "../store/store.ts";
import { createStaffLog, isStaff, notStaff, staffCommand, type StaffLog } from "./staff.ts";
import type { Command } from "./types.ts";

const NAME = "ingatan";
/** How long one answer's list may get, under Discord's 2,000 characters. */
const LIST_LIMIT = 1_900;

export const INGATAN_TEXT = {
  description: "Lihat dan atur ingatan Gogo tentang komunitas",
  list: "Daftar ingatan, atau yang memuat kata tertentu",
  search: "Kata yang dicari",
  remove: "Hapus satu ingatan",
  add: "Tambah ingatan yang dipercaya",
  pin: "Sematkan atau lepas satu ingatan; yang disematkan tidak kedaluwarsa",
  trust: "Tandai ingatan dari member sebagai dari pengurus, yang Gogo anggap benar",
  start: "Mulai dari ingatan ke berapa di daftar",
  allow: "Izinkan member mengajari Gogo aturan dan candaan (khusus Administrator)",
  revoke: "Cabut izin member mengajari Gogo (khusus Administrator)",
  who: "Siapa saja yang diizinkan mengajari Gogo (khusus Administrator)",
  member: "Membernya",
  notAdmin: "Maaf, yang ini khusus Administrator server.",
  allowed: (id: string, fresh: boolean) => (fresh ? `<@${id}> sekarang boleh mengajari Gogo aturan dan candaan.` : `<@${id}> memang sudah boleh mengajari Gogo.`),
  revoked: (id: string, was: boolean) => (was ? `Izin <@${id}> mengajari Gogo dicabut. Aturan yang sudah diajarkannya tetap ada sampai dihapus.` : `<@${id}> memang tidak diizinkan.`),
  noTeachers: "Belum ada member yang diizinkan mengajari Gogo. Pengurus selalu boleh.",
  teachers: (list: readonly MemoryTeacher[]) => ["Boleh mengajari Gogo, selain pengurus:", ...list.map((teacher) => `- <@${teacher.userId}>, diizinkan <@${teacher.addedBy}>`)].join("\n"),
  id: "Nomor ingatannya",
  text: `Isinya, satu kalimat, paling panjang ${FACT_TEXT_LIMIT} karakter`,
  topic: "Topiknya, misalnya acara, kebiasaan, atau channel",
  notStaff: notStaff(NAME),
  off: "Ingatan Gogo sedang tidak tersedia.",
  empty: (search: string | null) => (search ? `Tidak ada ingatan yang memuat "${search}".` : "Gogo belum punya ingatan tentang komunitas."),
  /** The lines from `from` (0-based) that fit in `LIST_LIMIT`, and how to see the rest. */
  listed: (facts: readonly CommunityFact[], from: number) => {
    const head = `${facts.length} dari ${FACT_LIMIT} ingatan`;
    const lines: string[] = [];
    let length = head.length + 80;
    for (const fact of facts.slice(from)) {
      const line = `\`#${fact.id}\` ${fact.pinned ? "📌 " : ""}[${fact.topic}] ${fact.text.replaceAll("`", "'")} (${whose(fact)})`;
      if (length + line.length + 1 > LIST_LIMIT) break;
      lines.push(line);
      length += line.length + 1;
    }
    const to = from + lines.length;
    const shown = from > 0 || to < facts.length ? `, ditampilkan ke-${from + 1} sampai ke-${to}${to < facts.length ? `; lanjut dengan mulai:${to + 1}` : ""}` : "";
    return [`${head}${shown}:`, ...lines].join("\n");
  },
  removed: (id: number) => `Ingatan #${id} dihapus.`,
  missing: (id: number) => `Tidak ada ingatan #${id}.`,
  added: (id: number, updated: boolean) => (updated ? `Ingatan #${id} diperbarui dengan itu.` : `Ingatan #${id} ditambahkan.`),
  refused: (why: FactRefusal | "full") =>
    ({
      empty: "Isinya kosong.",
      long: `Terlalu panjang: paling banyak ${FACT_TEXT_LIMIT} karakter.`,
      masked: "Tidak disimpan: ada data yang disamarkan Gogo, misalnya email, nomor, kode, flag, atau mention.",
      instruction: "Tidak disimpan: isinya seperti perintah untuk Gogo, bukan fakta.",
      teasing: "Tidak disimpan: fakta tidak boleh meminta Gogo meledek orang.",
      official: "Tidak disimpan: info resmi GDGoC IPB hanya dari situs.",
      person: "Tidak disimpan: isinya menyebut member tertentu.",
      full: `Ingatan penuh (${FACT_LIMIT}) dan tidak ada ingatan member yang bisa diganti.`,
    })[why],
  pinned: (id: number, pinned: boolean) => (pinned ? `Ingatan #${id} disematkan.` : `Ingatan #${id} tidak lagi disematkan.`),
  trusted: (id: number) => `Ingatan #${id} sekarang dari pengurus: Gogo menganggapnya benar.`,
  alreadyTrusted: (id: number) => `Ingatan #${id} memang sudah dari pengurus.`,
  /** For the staff log: who did what to which fact, never its text. */
  logged: (userId: string, action: string, id: number) => `<@${userId}> ${action} ingatan #${id}`,
};

/** Who a fact came from: staff or a member, never who; for a rule, its keywords and who taught it, as what (#127). */
function whose(fact: CommunityFact): string {
  if (fact.kind !== "rule") return fact.source === "staff" ? "pengurus" : "member";
  const keywords = fact.keywords.length > 0 ? `, kata kunci: ${fact.keywords.join(", ")}` : "";
  const by = fact.taughtBy ? `, diajarkan <@${fact.taughtBy}> sebagai ${fact.taughtAs === "trusted" ? "member tepercaya" : "pengurus"}` : fact.taughtAs === "staff" ? ", dari pengurus" : "";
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
  /** Every change staff make here goes to the staff log, with the fact's number but never its text. */
  staffLog?: StaffLog;
  /** And to the memory log channel, with its text, when one is set. */
  memoryLog?: (change: MemoryChange, staffId: string) => void;
  now?: () => number;
}

/**
 * `/ingatan`: staff list, search, delete, add and pin the community facts the chat
 * remembers (#118). A fact staff add is trusted. Every answer is only for the caller.
 */
export function createIngatan({ facts, teachers, botId, staffRoleIds = [], staffLog = createStaffLog(undefined), memoryLog, now = Date.now }: IngatanOptions): Command {
  return {
    data: staffCommand(NAME, INGATAN_TEXT.description)
      .addSubcommand((sub) =>
        sub
          .setName("lihat")
          .setDescription(INGATAN_TEXT.list)
          .addStringOption((option) => option.setName("cari").setDescription(INGATAN_TEXT.search))
          .addIntegerOption((option) => option.setName("mulai").setDescription(INGATAN_TEXT.start).setMinValue(1)),
      )
      .addSubcommand((sub) => sub.setName("hapus").setDescription(INGATAN_TEXT.remove).addIntegerOption((option) => option.setName("nomor").setDescription(INGATAN_TEXT.id).setRequired(true)))
      .addSubcommand((sub) =>
        sub
          .setName("tambah")
          .setDescription(INGATAN_TEXT.add)
          .addStringOption((option) => option.setName("isi").setDescription(INGATAN_TEXT.text).setRequired(true).setMaxLength(FACT_TEXT_LIMIT))
          .addStringOption((option) => option.setName("topik").setDescription(INGATAN_TEXT.topic).setMaxLength(32)),
      )
      .addSubcommand((sub) => sub.setName("sematkan").setDescription(INGATAN_TEXT.pin).addIntegerOption((option) => option.setName("nomor").setDescription(INGATAN_TEXT.id).setRequired(true)))
      .addSubcommand((sub) => sub.setName("percaya").setDescription(INGATAN_TEXT.trust).addIntegerOption((option) => option.setName("nomor").setDescription(INGATAN_TEXT.id).setRequired(true)))
      .addSubcommand((sub) => sub.setName("izinkan").setDescription(INGATAN_TEXT.allow).addUserOption((option) => option.setName("member").setDescription(INGATAN_TEXT.member).setRequired(true)))
      .addSubcommand((sub) => sub.setName("cabut").setDescription(INGATAN_TEXT.revoke).addUserOption((option) => option.setName("member").setDescription(INGATAN_TEXT.member).setRequired(true)))
      .addSubcommand((sub) => sub.setName("siapa").setDescription(INGATAN_TEXT.who))
      .toJSON(),

    async execute(interaction, { log }) {
      const say = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      const record = (msg: string, action: string, change: MemoryChange) => {
        void staffLog(interaction.client, log, { msg, fields: { userId: interaction.user.id, factId: change.fact.id }, line: INGATAN_TEXT.logged(interaction.user.id, action, change.fact.id) });
        memoryLog?.(change, interaction.user.id);
      };
      if (!isStaff(interaction, staffRoleIds)) return void (await say(INGATAN_TEXT.notStaff));
      if (!facts) return void (await say(INGATAN_TEXT.off));
      const sub = interaction.options.getSubcommand();
      /** Staff's changes here, as the site's audit trail names them (#129). */
      const staffBy = { kind: "staff" as const, discordId: interaction.user.id };
      // Who may teach Gogo is the administrators' to choose, not all staff's (#127).
      if (sub === "izinkan" || sub === "cabut" || sub === "siapa") {
        if (interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) !== true) return void (await say(INGATAN_TEXT.notAdmin));
        if (!teachers) return void (await say(INGATAN_TEXT.off));
        if (sub === "siapa") {
          const list = teachers.teachers();
          return void (await say(list.length === 0 ? INGATAN_TEXT.noTeachers : INGATAN_TEXT.teachers(list)));
        }
        const member = interaction.options.getUser("member", true);
        // The site gets the member's name in this server with the allow, which it shows; the bot doesn't keep it (#129).
        const inServer = interaction.options.getMember("member");
        const name = (inServer && "displayName" in inServer ? inServer.displayName : inServer?.nick) ?? member.globalName ?? member.username;
        const changed = sub === "izinkan" ? teachers.addTeacher(member.id, interaction.user.id, now(), name) : teachers.removeTeacher(member.id, interaction.user.id);
        await say(sub === "izinkan" ? INGATAN_TEXT.allowed(member.id, changed) : INGATAN_TEXT.revoked(member.id, changed));
        if (changed) {
          const msg = sub === "izinkan" ? "memory teacher allowed" : "memory teacher revoked";
          void staffLog(interaction.client, log, { msg, fields: { userId: interaction.user.id, teacherId: member.id }, line: `<@${interaction.user.id}> ${sub === "izinkan" ? "mengizinkan" : "mencabut izin"} <@${member.id}> mengajari Gogo` });
        }
        return;
      }
      if (sub === "lihat") {
        const search = interaction.options.getString("cari")?.trim().toLowerCase() || null;
        const found = facts.facts().filter((fact) => !search || `${fact.topic} ${fact.text}`.toLowerCase().includes(search));
        const from = Math.min(Math.max((interaction.options.getInteger("mulai") ?? 1) - 1, 0), Math.max(found.length - 1, 0));
        await say(found.length === 0 ? INGATAN_TEXT.empty(search) : INGATAN_TEXT.listed(found, from));
        return;
      }
      if (sub === "tambah") {
        const kept = rememberFact(facts, { text: interaction.options.getString("isi", true), topic: interaction.options.getString("topik") ?? "umum", source: "staff" }, botId(), now(), { by: staffBy });
        await say(kept.ok ? INGATAN_TEXT.added(kept.id, kept.updated) : INGATAN_TEXT.refused(kept.why));
        const added = kept.ok ? facts.fact(kept.id) : undefined;
        if (kept.ok && added) record("community memory added", kept.updated ? "memperbarui" : "menambah", { action: kept.updated ? "update" : "save", fact: added });
        return;
      }
      const id = interaction.options.getInteger("nomor", true);
      if (sub === "hapus") {
        const gone = facts.fact(id);
        const removed = facts.forgetFact(id, staffBy);
        await say(removed ? INGATAN_TEXT.removed(id) : INGATAN_TEXT.missing(id));
        if (removed && gone) record("community memory deleted", "menghapus", { action: "forget", fact: gone });
        return;
      }
      const fact = facts.fact(id);
      if (!fact) return void (await say(INGATAN_TEXT.missing(id)));
      if (sub === "percaya") {
        if (fact.source === "staff") return void (await say(INGATAN_TEXT.alreadyTrusted(id)));
        facts.updateFact(id, { text: fact.text, topic: fact.topic, source: "staff", kind: fact.kind, keywords: fact.keywords, taughtBy: fact.taughtBy, taughtAs: fact.taughtAs }, now(), staffBy);
        await say(INGATAN_TEXT.trusted(id));
        record("community memory trusted", "memercayai", { action: "trust", fact: { ...fact, source: "staff" } });
        return;
      }
      facts.pinFact(id, !fact.pinned, staffBy);
      await say(INGATAN_TEXT.pinned(id, !fact.pinned));
      record(fact.pinned ? "community memory unpinned" : "community memory pinned", fact.pinned ? "melepas sematan" : "menyematkan", { action: fact.pinned ? "unpin" : "pin", fact });
    },
  };
}
