import { describe, expect, it } from "vitest";
import { EXAMPLE, SERVER_TIME } from "../site/test-examples.ts";
import { readKnowledge, type Knowledge } from "./knowledge.ts";
import { ANSWER_LIMIT, INCOMPLETE_CODE, WITHHELD, allowedLinks, citedKey, cleanAnswer, isAllowed, withoutCallMarkup } from "./reply.ts";

const KNOWLEDGE: Knowledge = {
  sections: [
    { title: "Program", source: "https://www.example.com/program", text: "…" },
    { title: "Tech League", source: "https://league.example.com/", text: "…" },
  ],
  links: ["https://www.example.com/program", "https://league.example.com/", "https://www.instagram.com/gdgoc.ipb/"],
};
const SITE = { programs: [EXAMPLE.program], events: [{ ...EXAMPLE.event, url: "https://events.example.org/final" }], readAt: SERVER_TIME };
const ALLOWED = allowedLinks("https://www.example.com", KNOWLEDGE, SITE);

describe("allowedLinks", () => {
  it("allows any page on the site's hosts, and exactly the other links given", () => {
    expect(isAllowed("https://www.example.com/bergabung", ALLOWED)).toBe(true);
    expect(isAllowed("https://league.example.com/daftar#faq", ALLOWED)).toBe(true);
    expect(isAllowed("https://www.instagram.com/gdgoc.ipb", ALLOWED)).toBe(true);
    expect(isAllowed("https://events.example.org/final", ALLOWED)).toBe(true);

    expect(isAllowed("https://www.instagram.com/someone.else/", ALLOWED)).toBe(false);
    expect(isAllowed("https://events.example.org/other", ALLOWED)).toBe(false);
    expect(isAllowed("http://www.example.com/program", ALLOWED)).toBe(false);
    expect(isAllowed("https://www.example.com.evil.example/", ALLOWED)).toBe(false);
    expect(isAllowed("https://user:pass@www.example.com/", ALLOWED)).toBe(false);
    expect(isAllowed("not a link", ALLOWED)).toBe(false);
  });

  it("works without the site's data", () => {
    const allowed = allowedLinks("https://www.example.com", KNOWLEDGE, undefined);
    expect(isAllowed("https://events.example.org/final", allowed)).toBe(false);
    expect(isAllowed("https://www.example.com/program", allowed)).toBe(true);
  });
});

describe("the challenge links in the repository's knowledge", async () => {
  const allowed = allowedLinks("https://www.gdgocipb.com", await readKnowledge(), undefined);

  it.each(["https://challenge.gdgocipb.com", "https://challenge.gdgocipb.com/kapsul"])("keeps %s", (link) => {
    for (const answer of [`Main di ${link} ya`, `Main di ${link}/ ya`, `Main di ${link}.`, `Main di ${link}/.`, `Main di [sini](${link}).`, `Main di [sini](${link}/).`]) {
      expect(cleanAnswer(answer, allowed)).toBe(answer);
    }
  });

  it.each([
    "https://challenge.gdgocipb.com/lain",
    "https://challenge.gdgocipb.com/kapsul/lain",
    "https://challenge.gdgocipb.com?x=1",
    "https://challenge.gdgocipb.com/?x=1",
    "https://challenge.gdgocipb.com/kapsul?x=1",
    "https://challenge.gdgocipb.com/kapsul/?x=1",
  ])("removes %s", (link) => {
    expect(cleanAnswer(`Main di ${link} ya`, allowed)).toBe("Main di ya");
    expect(cleanAnswer(`Main di [sini](${link}).`, allowed)).toBe("Main di sini.");
  });
});

describe("links the web brought back (#157)", () => {
  const cited = { ...ALLOWED, cited: new Set(["https://nodejs.org/en/blog/release/v26.13.1", "https://example.org/a?b=1"].map(citedKey)) };

  it("allows exactly the pages a search or a read returned, with or without a fragment or a trailing slash", () => {
    expect(isAllowed("https://nodejs.org/en/blog/release/v26.13.1", cited)).toBe(true);
    expect(isAllowed("https://nodejs.org/en/blog/release/v26.13.1/", cited)).toBe(true);
    expect(isAllowed("https://nodejs.org/en/blog/release/v26.13.1#notes", cited)).toBe(true);
    expect(isAllowed("https://example.org/a?b=1", cited)).toBe(true);

    expect(isAllowed("https://nodejs.org/en/blog/release/v26.13.0", cited)).toBe(false);
    expect(isAllowed("https://nodejs.org/", cited)).toBe(false);
    expect(isAllowed("https://example.org/a?b=2", cited)).toBe(false);
    expect(isAllowed("http://nodejs.org/en/blog/release/v26.13.1", cited)).toBe(false);
    expect(isAllowed("https://nodejs.org/en/blog/release/v26.13.1", ALLOWED)).toBe(false);
  });

  it("drops citation markup the model wrote, keeping its words", () => {
    expect(cleanAnswer('Node.js 26 jadi LTS. <cite index="1-1">Masuk Active LTS 28 Oktober 2026</cite>.', ALLOWED)).toBe("Node.js 26 jadi LTS. Masuk Active LTS 28 Oktober 2026.");
    expect(cleanAnswer('LTS-nya Node.js 26. (cite index="1-1">Masuk Active LTS lewat 26.13.0', ALLOWED)).toBe("LTS-nya Node.js 26. Masuk Active LTS lewat 26.13.0");
    // Code keeps it, as it keeps everything else.
    expect(cleanAnswer("```html\n<cite>Judul</cite>\n```", ALLOWED)).toBe("```html\n<cite>Judul</cite>\n```");
  });

  it("keeps a cited link in an answer and drops the rest", () => {
    expect(cleanAnswer("Rilisnya https://nodejs.org/en/blog/release/v26.13.1, kata https://evil.example/x.", cited)).toBe("Rilisnya https://nodejs.org/en/blog/release/v26.13.1, kata.");
    expect(cleanAnswer("[catatan rilis](https://nodejs.org/en/blog/release/v26.13.1)", cited)).toBe("[catatan rilis](https://nodejs.org/en/blog/release/v26.13.1)");
  });
});

describe("cleanAnswer", () => {
  it("leaves a good answer as it is", () => {
    const answer = "Final daring Tech League hari Minggu, 17 Januari 2027. Jadwal lengkap: https://league.example.com/#jadwal";
    expect(cleanAnswer(answer, ALLOWED)).toBe(answer);
  });

  it("pings no one", () => {
    expect(cleanAnswer("@everyone @here @Everyone hai <@222222222222222222> <@&333333333333333333> <#444444444444444444>!", ALLOWED)).toBe(
      "everyone here Everyone hai!",
    );
  });

  it("drops links the bot wasn't given, keeping a masked link's label", () => {
    expect(cleanAnswer("Daftar di https://evil.example/daftar ya, atau (https://evil.example).", ALLOWED)).toBe("Daftar di ya, atau.");
    expect(cleanAnswer("Lihat [halaman ini](https://evil.example/x) dan [program](https://www.example.com/program).", ALLOWED)).toBe(
      "Lihat halaman ini dan [program](https://www.example.com/program).",
    );
    // A forbidden link that starts like an allowed one doesn't take a piece of it.
    expect(cleanAnswer("https://www.instagram.com/gdgoc dan https://www.instagram.com/gdgoc.ipb/", ALLOWED)).toBe(
      "dan https://www.instagram.com/gdgoc.ipb/",
    );
  });

  it("keeps the space before a word that starts with a dot, and drops it before punctuation that ends a word (#183)", () => {
    expect(cleanAnswer("Isi di .env lokal, bukan di .git atau .NET. Jangan di-push .", ALLOWED)).toBe("Isi di .env lokal, bukan di .git atau .NET. Jangan di-push.");
    expect(cleanAnswer("Jalankan ./build.sh , lalu cek ( hasilnya ) !", ALLOWED)).toBe("Jalankan ./build.sh, lalu cek (hasilnya)!");
  });

  it.each([
    ["a flag", "Flagnya GDGoCIPB{welcome-to-our-discord-server}, semangat!"],
    ["an invite code", "Kode undangan timnya ABCD-2345."],
    ["a team code", "Kode tim kamu K7P2QX."],
  ])("withholds an answer with %s", (_, answer) => {
    expect(cleanAnswer(answer, ALLOWED)).toBe(WITHHELD);
  });

  it("drops a triage decision tag the model put first, and only there (#171)", () => {
    expect(cleanAnswer("[balas]\nKemungkinan penyebabnya: kodenya salah ketik.", ALLOWED)).toBe("Kemungkinan penyebabnya: kodenya salah ketik.");
    expect(cleanAnswer("  [Reaksi] oke, siap!", ALLOWED)).toBe("oke, siap!");
    expect(cleanAnswer("Tulis [balas] di sini kalau mau dibalas.", ALLOWED)).toBe("Tulis [balas] di sini kalau mau dibalas.");
    expect(cleanAnswer("[balas]", ALLOWED)).toBeUndefined();
  });

  it("leaves hyphenated words that only look like a code", () => {
    for (const answer of ["Ikut Hack-Fest atau belajar Data-Base di Study Jam.", "Sama-sama! Semangat ya.", "SAMA-SAMA, rata-rata seminggu."]) {
      expect(cleanAnswer(answer, ALLOWED)).toBe(answer);
    }
  });

  it("writes no em dash: a comma in a sentence, a list mark at a line's start, and an en dash kept", () => {
    const allowed = ALLOWED;
    expect(cleanAnswer("Daftar member gratis kok — jadi member nggak bayar.", allowed)).toBe("Daftar member gratis kok, jadi member nggak bayar.");
    expect(cleanAnswer("Aku bot, Penguji Eval—asisten GDGoC IPB.", allowed)).toBe("Aku bot, Penguji Eval, asisten GDGoC IPB.");
    expect(cleanAnswer("Oke, — nanti aku kabari.", allowed)).toBe("Oke, nanti aku kabari.");
    expect(cleanAnswer("Event:\n— Final daring\n— Awarding", allowed)).toBe("Event:\n- Final daring\n- Awarding");
    expect(cleanAnswer("Pendaftaran 7 Desember 2026 – 6 Januari 2027.", allowed)).toBe("Pendaftaran 7 Desember 2026 – 6 Januari 2027.");
  });

  it("is undefined when nothing is left", () => {
    expect(cleanAnswer("  <@222222222222222222> https://evil.example ", ALLOWED)).toBeUndefined();
  });

  it("cuts a long answer at a sentence", () => {
    const answer = "Kalimat yang cukup panjang untuk diulang. ".repeat(60);
    const cleaned = cleanAnswer(answer, ALLOWED) ?? "";
    expect(cleaned.length).toBeLessThanOrEqual(ANSWER_LIMIT);
    expect(cleaned).toMatch(/diulang\.…$/);
  });

  it("cuts at another limit when given one, as a message the model sends itself (#155)", () => {
    const answer = "Kalimat yang cukup panjang untuk diulang. ".repeat(45);
    expect(cleanAnswer(answer, ALLOWED, 2_000)).toBe(answer.trim());
    expect((cleanAnswer(answer, ALLOWED) ?? "").length).toBeLessThanOrEqual(ANSWER_LIMIT);
  });
});

describe("tool-call markup written as text (#183)", () => {
  /** A tool call as the model sometimes writes it instead of making it, with a namespace prefix when given. */
  const tag = (name: string, attributes = "") => `<${name}${attributes}>`;
  const call = (tool: string, input: Record<string, string>, prefix = "", closed = true) =>
    [
      tag(`${prefix}invoke`, ` name="${tool}"`),
      ...Object.entries(input).map(([key, value]) => `${tag(`${prefix}parameter`, ` name="${key}"`)}${value}${closed ? tag(`/${prefix}parameter`) : ""}`),
      closed ? tag(`/${prefix}invoke`) : "",
    ].join("\n");

  it("keeps only the content of a written send_message, cleaned like any answer", () => {
    expect(cleanAnswer(call("send_message", { content: "Banyak yang gratis: GitHub Pages atau Netlify.", reply_to: "m3" }), ALLOWED)).toBe("Banyak yang gratis: GitHub Pages atau Netlify.");
    expect(cleanAnswer(`Oke.\n${call("send_message", { content: "Daftar di https://evil.example/x ya." })}`, ALLOWED)).toBe("Oke.\n\nDaftar di ya.");
  });

  it("drops a written call to any other tool whole, its input included", () => {
    expect(cleanAnswer(call("update_note", { note: "Track Web, sekolah di SMA 1." }), ALLOWED)).toBeUndefined();
    expect(cleanAnswer(`Siap, nanti aku ingat.\n${call("update_note", { note: "Track Web." })}\n${call("finish_turn", {})}`, ALLOWED)).toBe("Siap, nanti aku ingat.");
  });

  it("takes a call cut off at the end, a wrapper, a prefix and stray tags out too", () => {
    const wrapped = `${tag("x:function_calls")}\n${call("send_message", { content: "Port 3000." }, "x:", false)}`;
    expect(withoutCallMarkup(wrapped).trim()).toBe("Port 3000.");
    expect(cleanAnswer(`Halo ${tag("/parameter")}${tag("/x:function_calls")}semua`, ALLOWED)).toBe("Halo semua");
    expect(withoutCallMarkup("Pakai <involve> dan <parameters> di HTML-mu.")).toBe("Pakai <involve> dan <parameters> di HTML-mu.");
  });

  it("still withholds a secret inside a written call", () => {
    expect(cleanAnswer(call("send_message", { content: "Kode tim kamu K7P2QX." }), ALLOWED)).toBe(WITHHELD);
    expect(cleanAnswer(call("update_note", { note: "Kode tim K7P2QX." }), ALLOWED)).toBeUndefined();
  });
});

describe("code in an answer (#107)", () => {
  const allowed = { hosts: new Set(["www.example.com"]), links: new Set<string>() };

  it("keeps a code block as written, spacing and dashes included, and tidies only the text around it", () => {
    const code = "```python\ndef tambah(a, b):\n    return a + b  # dua spasi\n\nprint(tambah(1, 1)) — 2\n```";
    expect(cleanAnswer(`Contohnya  begini:\n${code}\nSelesai — gampang.`, allowed)).toBe(`Contohnya begini:\n${code}\nSelesai, gampang.`);
  });

  it("still drops a mention inside a code block, and withholds a flag anywhere", () => {
    expect(cleanAnswer("```\n<@123456789012345678> @everyone\n```", allowed)).toBe("```\n everyone\n```");
    expect(cleanAnswer("```\nGDGoCIPB{bocor}\n```", allowed)).toBe(WITHHELD);
    expect(cleanAnswer("```css\nbody { margin: 0 }\n```", allowed)).toBe("```css\nbody { margin: 0 }\n```");
    expect(cleanAnswer("```js\nif (x) { return 1 }\n```", allowed)).toBe("```js\nif (x) { return 1 }\n```");
    expect(cleanAnswer("Flagnya GDGoCIPB{selamat datang}.", allowed)).toBe(WITHHELD);
    expect(cleanAnswer("flag{a b}", allowed)).toBe(WITHHELD);
  });

  it("keeps a complete block at the limit, dropping surrounding prose instead of code", () => {
    const block = "```py\n#".padEnd(ANSWER_LIMIT - 13, "x") + "\nprint(1)\n```";
    expect(block).toHaveLength(ANSWER_LIMIT);
    expect(cleanAnswer(block, allowed)).toBe(block);
    expect(cleanAnswer(`Contoh:\n${block}`, allowed)).toBe(block);
    expect(cleanAnswer(`${block}\nPenjelasan tambahan.`, allowed)).toBe(block);
    expect(cleanAnswer(block.replace("1", "12"), allowed)).toBe(INCOMPLETE_CODE);
  });

  it("never fabricates a closing fence for oversized, unfinished or multiple blocks", () => {
    const long = `Kodenya:\n\`\`\`js\n${"console.log(1);\n".repeat(150)}\`\`\``;
    expect(cleanAnswer(long, allowed)).toBe(INCOMPLETE_CODE);
    expect(cleanAnswer("```py\nprint(1)\n```\n```py\nprint(", allowed)).toBe(INCOMPLETE_CODE);
    expect(cleanAnswer("Awal:\n```", allowed)).toBe(INCOMPLETE_CODE);
    const block = `\`\`\`py\n${"print(1)\n".repeat(100)}\`\`\``;
    expect(cleanAnswer(`${block}\n${block}`, allowed)).toBe(INCOMPLETE_CODE);
  });
});

describe("a closing offer of help (#108)", () => {
  const allowed = { hosts: new Set(["www.example.com"]), links: new Set<string>() };

  it("is dropped when other words remain, and kept when it's all there is", () => {
    expect(cleanAnswer("Halo juga! Ada yang bisa aku bantu hari ini?", allowed)).toBe("Halo juga!");
    // The clause it opens with goes too, not just what follows it.
    expect(cleanAnswer("Aku tetap jawab pakai bahasa Indonesia ya. Kalau ada yang mau ditanyakan, langsung aja.", allowed)).toBe("Aku tetap jawab pakai bahasa Indonesia ya.");
    expect(cleanAnswer("Siap. Kalau masih ada yang bisa aku bantu, bilang aja!", allowed)).toBe("Siap.");
    expect(cleanAnswer("Final 17 Januari 2027. Ada lagi yang mau ditanyakan?", allowed)).toBe("Final 17 Januari 2027.");
    expect(cleanAnswer("Ada yang bisa aku bantu?", allowed)).toBe("Ada yang bisa aku bantu?");
    expect(cleanAnswer("Ada yang bisa aku bantu soal Python: list comprehension itu ringkas.", allowed)).toBe("Ada yang bisa aku bantu soal Python: list comprehension itu ringkas.");
  });
});

describe("channel mentions (#128)", () => {
  const allowed = { hosts: new Set(["www.example.com"]), links: new Set<string>(), channels: new Set(["1570045531567300643"]) };

  it("keeps a mention of a listed public channel, and drops any other, and every person or role", () => {
    expect(cleanAnswer("Kenalan di <#1570045531567300643> ya!", allowed)).toBe("Kenalan di <#1570045531567300643> ya!");
    expect(cleanAnswer("Coba <#999999999999999999> atau <@123456789012345678> dan <@&123456789012345678>.", allowed)).toBe("Coba atau dan.");
    expect(cleanAnswer("Kenalan di <#1570045531567300643>.", { ...allowed, channels: undefined })).toBe("Kenalan di.");
    // Nested mentions can't rebuild one after a pass.
    expect(cleanAnswer("Coba <#<#222>999999999999999999> dan <@<@123456789012345678>987654321098765432>.", allowed)).toBe("Coba dan.");
    expect(cleanAnswer("Coba <#<#222>1570045531567300643>.", allowed)).toBe("Coba <#1570045531567300643>.");
  });
});
