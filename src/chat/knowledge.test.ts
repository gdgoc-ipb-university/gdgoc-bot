import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { KNOWLEDGE_LIMIT, KnowledgeError, formatKnowledge, linksIn, parseKnowledge, readKnowledge } from "./knowledge.ts";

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
    expect(formatKnowledge(knowledge).length).toBeLessThanOrEqual(KNOWLEDGE_LIMIT);
    for (const { source } of knowledge.sections) {
      expect(["www.gdgocipb.com", "league.gdgocipb.com"]).toContain(new URL(source).hostname);
    }
    const text = formatKnowledge(knowledge);
    // Public only: no email addresses, phone numbers or Discord ids.
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
    expect(text).not.toMatch(/\d{8,}/);
    expect(text).not.toMatch(/(?:\+62|\b0)8\d[\d -]{6,}/);
  });

  it("keeps each program's fee with that program", async () => {
    const sections = new Map((await readKnowledge()).sections.map((section) => [section.title, section.text]));
    expect(sections.get("Pertanyaan umum soal bergabung")).toContain("Jawaban ini hanya untuk keanggotaan dan Catalyst, bukan untuk Tech League");
    expect(sections.get("Tech League")).toContain("Biaya pendaftaran Tech League belum dicantumkan");
    expect(sections.get("Tugas flag")).toContain("https://www.gdgocipb.com/dashboard/tugas");
  });

  it("covers the programs, Tech League's timeline and the FAQ on /bergabung", async () => {
    const titles = (await readKnowledge()).sections.map((section) => section.title);
    expect(titles).toEqual(
      expect.arrayContaining(["Program GDGoC IPB", "Pertanyaan umum soal bergabung", "Tech League", "Jadwal Tech League 2026/27"]),
    );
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

  it.each([
    ["text before the first section", `Halo\n${SECTION}`, "it has text before its first ## section"],
    ["no section", "<!-- only a note -->", "it has no ## sections"],
    ["no source", "## Program\nStudy Jam terbuka untuk umum.", `"Program" doesn't start with a "Sumber: <URL>" line`],
    ["an http source", "## Program\nSumber: http://www.example.com/\nTeks.", `"Program" has a source that isn't an https URL`],
    ["nothing after the source", "## Program\nSumber: https://www.example.com/\n", `"Program" has nothing after its source`],
    ["an http link", "## Program\nSumber: https://www.example.com/\nLihat http://www.example.com/x", `"Program" has a link that isn't an https URL`],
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
    expect(formatKnowledge(knowledge)).toBe(
      "### Program\nSumber: https://www.example.com/program\nStudy Jam terbuka untuk umum.\n\n" +
        "### Kedua\nSumber: https://www.example.com/b\nLihat https://www.example.com/program.",
    );
  });

  it("names the file that breaks the format", async () => {
    const dir = await dirWith({ "a.md": SECTION, "b.md": "## Tanpa sumber\nTeks." });
    await expect(readKnowledge(dir)).rejects.toThrow(/b\.md: "Tanpa sumber" doesn't start with a "Sumber: <URL>" line$/);
  });

  it("refuses no knowledge, and too much of it", async () => {
    await expect(readKnowledge(await dirWith({}))).rejects.toThrow(KnowledgeError);
    const long = `## Panjang\nSumber: https://www.example.com/\n${"a".repeat(KNOWLEDGE_LIMIT)}`;
    await expect(readKnowledge(await dirWith({ "a.md": long }))).rejects.toThrow(/more than 10000/);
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
