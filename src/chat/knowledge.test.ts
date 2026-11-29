import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { KNOWLEDGE_LIMIT, KnowledgeError, formatKnowledge, hasMemberSections, linksIn, parseKnowledge, readKnowledge } from "./knowledge.ts";

async function dirWith(files: Record<string, string>): Promise<URL> {
  const dir = await mkdtemp(join(tmpdir(), "knowledge-"));
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  return pathToFileURL(`${dir}/`);
}

const SECTION = "## Program\nSumber: https://www.example.com/program\n\nStudy Jam terbuka untuk umum.\n";

describe("the repository's knowledge", () => {
  it("is short, public, and links each section to a page of the site", async () => {
    const knowledge = await readKnowledge();
    expect(knowledge.sections.length).toBeGreaterThan(5);
    expect(formatKnowledge(knowledge, true).length).toBeLessThanOrEqual(KNOWLEDGE_LIMIT);
    for (const { source } of knowledge.sections) {
      expect(["www.gdgocipb.com", "league.gdgocipb.com"]).toContain(new URL(source).hostname);
    }
    const text = formatKnowledge(knowledge, true);
    // Public only: no email addresses, phone numbers or Discord ids.
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
    expect(text).not.toMatch(/\d{8,}/);
    expect(text).not.toMatch(/(?:\+62|\b0)8\d[\d -]{6,}/);
  });

  it("keeps each program's fee with that program", async () => {
    const sections = new Map((await readKnowledge()).sections.map((section) => [section.title, section.text]));
    expect(sections.get("Pertanyaan umum soal bergabung")).toContain("Jawaban ini hanya untuk keanggotaan dan Catalyst, bukan untuk Tech League");
    expect(sections.get("Tech League")).toContain("Biaya pendaftaran Tech League belum dicantumkan");
    expect(sections.get("Tugas dan tugas flag")).toContain("https://www.gdgocipb.com/dashboard/tugas");
  });

  it("covers the programs, Tech League's timeline and the FAQ on /bergabung", async () => {
    const titles = (await readKnowledge()).sections.map((section) => section.title);
    expect(titles).toEqual(
      expect.arrayContaining(["Program GDGoC IPB", "Pertanyaan umum soal bergabung", "Tech League", "Jadwal Tech League 2026/27"]),
    );
  });
});

describe("the website's how-to (#150)", () => {
  it("covers every flow, the dashboard's member-only, each with its page", async () => {
    const sections = new Map((await readKnowledge()).sections.map((section) => [section.title, section]));
    const memberOnly = ["Profil dan kartu anggota", "Tugas dan tugas flag", "Apresiasi"];
    const everyone = ["Masuk dan kenalan", "Dashboard member", "Menghubungkan Discord", "Tim Tech League", "Bogor Run dan papan skornya", "Privasi dan syarat penggunaan", "Bantuan soal website"];
    for (const title of memberOnly) expect(sections.get(title)?.summary, title).toBeTruthy();
    for (const title of everyone) expect(sections.get(title)?.summary, title).toBeUndefined();
    // Only these are for members: the rest of the knowledge is public.
    expect([...sections.values()].filter((section) => section.summary).map((section) => section.title)).toEqual(memberOnly);
    expect(sections.get("Tim Tech League")?.text).toContain("7 Desember 2026 pukul 00.00 WIB sampai akhir 6 Januari 2027");
    expect(sections.get("Menghubungkan Discord")?.text).toContain("role Member");
    expect(sections.get("Privasi dan syarat penggunaan")?.text).toContain("https://www.gdgocipb.com/ketentuan");
  });

  it("keeps flags and a member-only flow's steps out of what a non-member's request carries", async () => {
    const text = formatKnowledge(await readKnowledge(), false);
    for (const detail of ["Kesempatan menebak 5 kali", "Simpan foto", "paling banyak 10 draft", "Ganti QR"]) expect(text).not.toContain(detail);
    expect(text).toContain("Tugas dan tugas flag (khusus member)");
  });
});

describe("parseKnowledge", () => {
  it("reads each section's title, source and text, and drops comments", () => {
    const markdown = `<!-- a note for maintainers -->\n\n${SECTION}\n## Tech League\nSumber: https://league.example.com/\nLihat https://league.example.com/daftar.\n<!-- later -->`;
    expect(parseKnowledge(markdown)).toEqual([
      { title: "Program", source: "https://www.example.com/program", text: "Study Jam terbuka untuk umum." },
      { title: "Tech League", source: "https://league.example.com/", text: "Lihat https://league.example.com/daftar." },
    ]);
  });

  it("reads a member-only section's summary, which may link", () => {
    const markdown = "## Apresiasi\nSumber: https://www.example.com/dashboard/apresiasi\nKhusus member: Member menceritakan prestasinya di https://www.example.com/dashboard/apresiasi.\n\nBuka Apresiasi, lalu buat draft.";
    expect(parseKnowledge(markdown)).toEqual([
      {
        title: "Apresiasi",
        source: "https://www.example.com/dashboard/apresiasi",
        summary: "Member menceritakan prestasinya di https://www.example.com/dashboard/apresiasi.",
        text: "Buka Apresiasi, lalu buat draft.",
      },
    ]);
  });

  it.each([
    ["text before the first section", `Halo\n${SECTION}`, "it has text before its first ## section"],
    ["no section", "<!-- only a note -->", "it has no ## sections"],
    ["no source", "## Program\nStudy Jam terbuka untuk umum.", `"Program" doesn't start with a "Sumber: <URL>" line`],
    ["an http source", "## Program\nSumber: http://www.example.com/\nTeks.", `"Program" has a source that isn't an https URL`],
    ["nothing after the source", "## Program\nSumber: https://www.example.com/\n", `"Program" has nothing after its source`],
    ["an http link", "## Program\nSumber: https://www.example.com/\nLihat http://www.example.com/x", `"Program" has a link that isn't an https URL`],
    ["a member-only line without a summary", "## Tugas\nSumber: https://www.example.com/\nKhusus member:  \nTeks.", `"Tugas" has a "Khusus member:" line without a summary`],
    ["nothing after the summary", "## Tugas\nSumber: https://www.example.com/\nKhusus member: Tugas member.\n", `"Tugas" has nothing after its summary`],
    ["an http link in the summary", "## Tugas\nSumber: https://www.example.com/\nKhusus member: Lihat http://www.example.com/x\nTeks.", `"Tugas" has a link that isn't an https URL`],
  ])("refuses %s", (_, markdown, message) => {
    expect(() => parseKnowledge(markdown)).toThrow(new KnowledgeError(message));
  });
});

describe("readKnowledge", () => {
  it("reads the .md files in name order and lists every link once", async () => {
    const dir = await dirWith({
      "b.md": "## Kedua\nSumber: https://www.example.com/b\nLihat https://www.example.com/program.",
      "a.md": SECTION,
      "notes.txt": "not knowledge",
    });
    const knowledge = await readKnowledge(dir);
    expect(knowledge.sections.map((section) => section.title)).toEqual(["Program", "Kedua"]);
    expect(knowledge.links).toEqual(["https://www.example.com/program", "https://www.example.com/b"]);
    expect(formatKnowledge(knowledge, false)).toBe(
      "### Program\nSumber: https://www.example.com/program\nStudy Jam terbuka untuk umum.\n\n" +
        "### Kedua\nSumber: https://www.example.com/b\nLihat https://www.example.com/program.",
    );
  });

  it("lists a summary's links, and counts a member's knowledge, the longest, against the limit", async () => {
    const tugas = "## Tugas\nSumber: https://www.example.com/a\nKhusus member: Lihat https://www.example.com/dashboard.\n";
    expect((await readKnowledge(await dirWith({ "a.md": `${tugas}Teks.` }))).links).toEqual(["https://www.example.com/a", "https://www.example.com/dashboard"]);
    await expect(readKnowledge(await dirWith({ "a.md": `${tugas}${"a".repeat(KNOWLEDGE_LIMIT)}` }))).rejects.toThrow(KnowledgeError);
  });

  it("names the file that breaks the format", async () => {
    const dir = await dirWith({ "a.md": SECTION, "b.md": "## Tanpa sumber\nTeks." });
    await expect(readKnowledge(dir)).rejects.toThrow(/b\.md: "Tanpa sumber" doesn't start with a "Sumber: <URL>" line$/);
  });

  it("refuses no knowledge, and too much of it", async () => {
    await expect(readKnowledge(await dirWith({}))).rejects.toThrow(KnowledgeError);
    const long = `## Panjang\nSumber: https://www.example.com/\n${"a".repeat(KNOWLEDGE_LIMIT)}`;
    await expect(readKnowledge(await dirWith({ "a.md": long }))).rejects.toThrow(`more than ${KNOWLEDGE_LIMIT}`);
  });
});

describe("formatKnowledge", () => {
  const knowledge = {
    sections: [
      { title: "Program", source: "https://www.example.com/program", text: "Study Jam terbuka untuk umum." },
      { title: "Tugas", source: "https://www.example.com/dashboard/tugas", summary: "Member mengerjakan tugas di dashboard.", text: "Buka Tugas, pilih tugasnya, lalu kirim jawabanmu." },
    ],
    links: [],
  };

  it("gives a member every section in full, the member-only one marked", () => {
    expect(formatKnowledge(knowledge, true)).toBe(
      "### Program\nSumber: https://www.example.com/program\nStudy Jam terbuka untuk umum.\n\n" +
        "### Tugas (khusus member)\nSumber: https://www.example.com/dashboard/tugas\nBuka Tugas, pilih tugasnya, lalu kirim jawabanmu.",
    );
  });

  it("gives anyone else a member-only section's summary, never its text", () => {
    const text = formatKnowledge(knowledge, false);
    expect(text).toBe(
      "### Program\nSumber: https://www.example.com/program\nStudy Jam terbuka untuk umum.\n\n" +
        "### Tugas (khusus member)\nSumber: https://www.example.com/dashboard/tugas\nMember mengerjakan tugas di dashboard.",
    );
    expect(text).not.toContain("kirim jawabanmu");
    expect(hasMemberSections(knowledge)).toBe(true);
    expect(hasMemberSections({ sections: knowledge.sections.slice(0, 1), links: [] })).toBe(false);
  });
});

describe("formatKnowledge", () => {
  const knowledge = {
    sections: [
      { title: "Program", source: "https://www.example.com/program", text: "Study Jam terbuka untuk umum." },
      { title: "Tugas", source: "https://www.example.com/dashboard/tugas", summary: "Member mengerjakan tugas di dashboard.", text: "Buka Tugas, pilih tugasnya, lalu kirim jawabanmu." },
    ],
    links: [],
  };

  it("gives a member every section in full, the member-only one marked", () => {
    expect(formatKnowledge(knowledge, true)).toBe(
      "### Program\nSumber: https://www.example.com/program\nStudy Jam terbuka untuk umum.\n\n" +
        "### Tugas (khusus member)\nSumber: https://www.example.com/dashboard/tugas\nBuka Tugas, pilih tugasnya, lalu kirim jawabanmu.",
    );
  });

  it("gives anyone else a member-only section's summary, never its text", () => {
    const text = formatKnowledge(knowledge, false);
    expect(text).toBe(
      "### Program\nSumber: https://www.example.com/program\nStudy Jam terbuka untuk umum.\n\n" +
        "### Tugas (khusus member)\nSumber: https://www.example.com/dashboard/tugas\nMember mengerjakan tugas di dashboard.",
    );
    expect(text).not.toContain("kirim jawabanmu");
    expect(hasMemberSections(knowledge)).toBe(true);
    expect(hasMemberSections({ sections: knowledge.sections.slice(0, 1), links: [] })).toBe(false);
  });
});

describe("linksIn", () => {
  it("finds links without the punctuation after them", () => {
    expect(linksIn("Lihat https://www.example.com/program. Atau (https://league.example.com/#jadwal), ya!")).toEqual([
      "https://www.example.com/program",
      "https://league.example.com/#jadwal",
    ]);
    expect(linksIn("**https://www.example.com/a**, <https://www.example.com/b>")).toEqual([
      "https://www.example.com/a",
      "https://www.example.com/b",
    ]);
  });
});
