import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { COLORS, LIMITS, PostError, readPost, renderPost } from "./render.ts";

const references = {
  channel: { general: "111111111111111111" },
  role: { staff: "222222222222222222" },
  action: { check: "verifikasi:status" },
};
const post = (colors: string, body: string) => `---\nbanner: banner.png\ncolors: ${colors}\n---\n\n${body}`;
const sections = (count: number, length = 1) =>
  Array.from({ length: count }, (_, i) => `## Section ${String(i + 1)}\n${"x".repeat(length)}`).join("\n\n");
const colors = (count: number) => Array.from({ length: count }, () => "green").join(", ");

describe("renderPost", () => {
  it("turns the front matter and sections into a banner and one card per section", () => {
    const markdown = post("blue, red", "## 📰 Rules\r\nSee {channel:general}\r\n\r\n**Ask** {role:staff}\r\n\r\n## Short\r\n");
    expect(renderPost(markdown, references)).toEqual({
      banner: "banner.png",
      messages: [
        [
          { color: 0x4285f4, image: { url: "attachment://banner.png" } },
          { title: "📰 Rules", description: "See <#111111111111111111>\n\n**Ask** <@&222222222222222222>", color: 0x4285f4 },
          { title: "Short", color: 0xea4335 },
        ],
      ],
      buttons: [],
    });
  });

  it("turns each button line into a link or a button the bot answers, in order", () => {
    const markdown =
      "---\nbanner: banner.png\nbutton: Profil | https://www.example.com/dashboard/profil\ncolors: blue\nbutton: Cek status | {action:check}\n---\n\n## Hi\n";
    expect(renderPost(markdown, references).buttons).toEqual([
      { type: 2, style: 5, label: "Profil", url: "https://www.example.com/dashboard/profil" },
      { type: 2, style: 1, label: "Cek status", custom_id: "verifikasi:status" },
    ]);
  });

  const withButtons = (...lines: string[]) =>
    `---\nbanner: banner.png\ncolors: blue\n${lines.map((line) => `button: ${line}\n`).join("")}---\n\n## Hi\n`;

  it.each([
    ["a button without a target", withButtons("Profil"), 'its button "Profil" isn\'t "<label> | <link or {action:<key>}>"'],
    ["a button with two targets", withButtons("A | https://a.example | https://b.example"), "isn't \"<label> | "],
    ["a button without a label", withButtons(" | https://a.example"), "isn't \"<label> | "],
    ["a link that isn't https", withButtons("A | http://a.example"), 'the button "A" doesn\'t link to an https URL'],
    ["a link that isn't a URL", withButtons("A | /dashboard"), 'the button "A" doesn\'t link to an https URL'],
    ["an unknown action", withButtons("A | {action:nope}"), "unknown button action: {action:nope}"],
    ["a label over 80 characters", withButtons(`${"l".repeat(81)} | https://a.example`), "is over 80 characters"],
    ["six buttons", withButtons(...Array.from({ length: 6 }, () => "A | https://a.example")), "it has 6 buttons; a message holds 5"],
  ])("refuses %s", (_, markdown, message) => {
    const render = () => renderPost(markdown, references);
    expect(render).toThrow(PostError);
    expect(render).toThrow(message);
  });

  it("keeps a fenced code block whole in its card, even a ## line inside it", () => {
    const template = "Copy this:\n```\nName:\n\n## Not a heading\n```\nThen send it.";
    const nested = "~~~~md\n## Also code\n```\n~~~~";
    const [[, ...cards] = []] = renderPost(
      post("blue, red", `## Template\n${template}\n\n## Next\n${nested}\n`),
      references,
    ).messages;
    expect(cards).toEqual([
      { title: "Template", description: template, color: 0x4285f4 },
      { title: "Next", description: nested, color: 0xea4335 },
    ]);
  });

  it("knows the four Google accents", () => {
    const [[, ...cards] = []] = renderPost(post("blue, red, yellow, green", sections(4)), references).messages;
    expect(cards.map((card) => card.color)).toEqual([0x4285f4, 0xea4335, 0xfbbc05, 0x34a853]);
    expect(Object.keys(COLORS)).toEqual(["blue", "red", "yellow", "green"]);
  });

  it.each([
    ["an unknown color", post("blue, purple", sections(2)), "unknown colors: purple; the colors are blue, red, yellow, green"],
    ["a color short", post("blue", sections(2)), "its front matter lists 1 colors for 2 sections"],
    ["no front matter", sections(1), "it doesn't start with front matter"],
    ["an unknown field", `---\nbanner: banner.png\ncolor: blue\n---\n${sections(1)}`, 'front matter line "color: blue"'],
    ["an action outside a button", post("blue", "## Hi\n{action:check}"), "unknown placeholders: {action:check}"],
    ["a banner outside the folder", `---\nbanner: ../secret.png\ncolors: blue\n---\n${sections(1)}`, 'banner "../secret.png"'],
    ["text outside a section", post("blue", `Hi\n\n${sections(1)}`), "text before its first ## heading"],
    ["no sections", post("", "\n"), "it has no ## sections"],
    ["a section without a title", post("blue", "## \nHi"), "section 1 has no title"],
    ["a code block left open", post("blue, red", "## One\n```\nCode\n\n## Two\n"), "it has a ``` code block that isn't closed"],
    [
      "an unknown placeholder",
      post("blue", "## {channel:random}\n{role:staff} {chanel:general}"),
      "unknown placeholders: {channel:random}, {chanel:general}",
    ],
  ])("refuses %s", (_, markdown, message) => {
    const render = () => renderPost(markdown, references);
    expect(render).toThrow(PostError);
    expect(render).toThrow(message);
  });

  it("refuses a title over 256 characters and a description over 4,096", () => {
    expect(renderPost(post("blue", `## ${"t".repeat(LIMITS.title)}\n${"d".repeat(LIMITS.description)}`)).messages).toHaveLength(
      1,
    );
    expect(() => renderPost(post("blue", `## ${"t".repeat(257)}\nHi`))).toThrow("is over 256 characters");
    expect(() => renderPost(post("blue", `## Long\n${"d".repeat(4097)}`))).toThrow('the section "Long" is over 4096 characters');
  });

  it("splits a post over 10 embeds between sections, with the banner on the first message only", () => {
    const { messages } = renderPost(post(colors(12), sections(12)));
    expect(messages.map((embeds) => embeds.length)).toEqual([10, 3]);
    expect(messages[0]?.[0]?.image).toBeDefined();
    expect(messages[1]?.map((embed) => embed.title)).toEqual(["Section 10", "Section 11", "Section 12"]);
    expect(messages.flat().filter((embed) => embed.image)).toHaveLength(1);
  });

  it("splits a post over 6,000 characters between sections", () => {
    const { messages } = renderPost(post(colors(3), sections(3, 2500)));
    expect(messages.map((embeds) => embeds.map((embed) => embed.title ?? "banner"))).toEqual([
      ["banner", "Section 1", "Section 2"],
      ["Section 3"],
    ]);
  });
});

describe("readPost", () => {
  const folder = async (files: Record<string, string>) => {
    const dir = await mkdtemp(join(tmpdir(), "posts-"));
    for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
    return pathToFileURL(`${dir}/`);
  };

  it("reads the banner and its sha256", async () => {
    const dir = await folder({ "a.md": post("blue", sections(1)), "banner.png": "pixels" });
    expect((await readPost("a", references, dir)).banner).toEqual({
      name: "banner.png",
      data: Buffer.from("pixels"),
      sha256: createHash("sha256").update("pixels").digest("hex"),
    });
  });

  it("names the file when the banner is missing or the text is wrong", async () => {
    const dir = await folder({ "a.md": post("blue", sections(1)), "b.md": post("pink", sections(1)) });
    await expect(readPost("a", references, dir)).rejects.toThrow(/a\.md: its banner banner\.png is missing$/);
    await expect(readPost("b", references, dir)).rejects.toThrow(/b\.md: unknown colors: pink/);
  });
});

describe("the post files", () => {
  it.each(["rules", "welcome", "perkenalan", "verifikasi"])("%s renders into one message, every card with its color", async (name) => {
    const { messages, banner } = await readPost(name);
    const [embeds = [], ...rest] = messages;
    expect(rest).toEqual([]);
    expect(embeds[0]).toEqual({ color: embeds[1]?.color, image: { url: "attachment://banner.png" } });
    expect(embeds.slice(1).every((embed) => embed.title && Object.values(COLORS).includes(embed.color ?? -1))).toBe(true);
    expect(JSON.stringify(embeds)).not.toMatch(/\{(channel|role):/);
    expect(banner.data).toEqual(await readFile(new URL("../../content/posts/banner.png", import.meta.url)));
  });

  it("starts with the titles the plain-text posts had as their first line", async () => {
    expect((await readPost("rules")).messages[0]?.[1]?.title).toBe("📰 Peraturan Server");
    expect((await readPost("welcome")).messages[0]?.[1]?.title).toBe("👋 Selamat datang di GDGoC IPB University!");
  });

  it("perkenalan starts with the title of the template already pinned, and keeps the template in one code block", async () => {
    const [, intro, template] = (await readPost("perkenalan")).messages[0] ?? [];
    expect(intro?.title).toBe("👋 Yuk, kenalan dulu!");
    const block = /^```\n([^`]*)\n```\n/.exec(template?.description ?? "")?.[1];
    expect(block).toMatch(/^Nama:\n[^]*\nFun fact tentang aku:$/);
    expect(block?.split("\n")).toHaveLength(9);
  });

  it("verifikasi links both pages, checks the status, and names every role the site gives", async () => {
    const { messages, buttons } = await readPost("verifikasi");
    expect(buttons).toEqual([
      { type: 2, style: 5, label: "Profil member", url: "https://www.gdgocipb.com/dashboard/profil" },
      { type: 2, style: 5, label: "Dashboard Peserta", url: "https://league.gdgocipb.com/peserta" },
      { type: 2, style: 1, label: "Cek status", custom_id: "verifikasi:status" },
    ]);
    const text = JSON.stringify(messages);
    for (const role of ["1579309925639913643", "1570610827721973821", "1579310192120692766", "1579310297800507442", "1579310354121359553"]) {
      expect(text).toContain(`<@&${role}>`);
    }
    expect(text).toContain("https://www.gdgocipb.com/privasi");
    expect(messages[0]?.[1]?.title).toBe("✅ Hubungkan Discord-mu, role-mu datang sendiri");
  });

  it("the other posts have no buttons", async () => {
    for (const name of ["rules", "welcome", "perkenalan"]) expect((await readPost(name)).buttons).toEqual([]);
  });

  it("welcome carries the Discord flag task's flag exactly, in a code span to copy", async () => {
    const descriptions = (await readPost("welcome")).messages.flat().map((embed) => embed.description);
    expect(descriptions.some((text) => text?.includes("`GDGoCIPB{welcome-to-our-discord-server}`"))).toBe(true);
  });
});
