import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Client } from "discord.js";
import { describe, expect, it, vi, type Mock } from "vitest";
import type { PostChannels } from "../config.ts";
import { createLogger } from "../log.ts";
import { readPost } from "./render.ts";
import { BLANK, defaultStateFile, syncPosts, type PostMessage, type PostPayload } from "./sync.ts";

const BOT = "100000000000000001";
const MEMBER = "100000000000000002";
const RULES = "200000000000000001";
const WELCOME = "200000000000000002";
const PERKENALAN = "200000000000000003";
const VERIFIKASI = "200000000000000004";
const BLUE = 0x4285f4;
const discordError = (message: string, code: number) => Object.assign(new Error(message), { code });
const sha256 = (data: string) => createHash("sha256").update(data).digest("hex");
const post = (...sections: string[]) => {
  const colors = sections.map(() => "blue").join(", ");
  return `---\nbanner: banner.png\ncolors: ${colors}\n---\n\n${sections.map((section) => `## ${section}`).join("\n\n")}\n`;
};
const cards = (...sections: [string, string?][]) => [
  { color: BLUE, image: { url: "attachment://banner.png" } },
  ...sections.map(([title, description]) => ({ title, ...(description && { description }), color: BLUE })),
];

interface Upload {
  id: string;
  name: string;
  data: string;
}
interface FakeMessage extends Omit<PostMessage, "embeds" | "attachments" | "edit"> {
  embeds: PostMessage["embeds"][number][];
  attachments: Map<string, Upload>;
  /** Every upload, including the ones an embed shows, which Discord leaves out of `attachments`. */
  uploads: Map<string, Upload>;
  edit: Mock<(options: PostPayload) => Promise<FakeMessage>>;
}

/** How Discord returns an upload an embed shows: a signed CDN link. */
const cdnLink = (channelId: string, upload: Upload) =>
  `https://cdn.discordapp.com/attachments/${channelId}/${upload.id}/${upload.name}?ex=6a1b2c3d&is=6a19dabd&hm=0f1e2d3c4b5a&`;

/**
 * A text channel holding messages oldest first, answering fetches newest first like
 * Discord. An edit keeps the uploads unless `attachments` lists which to keep, an embed
 * can only show an upload the message has, and `attachments` leaves out the uploads an
 * embed shows. Whether an edited embed goes on showing an upload kept from before is
 * `keptUploadsShow`, since that isn't known.
 */
function fakeChannel(channelId: string) {
  let nextId = 300000000000000000n;
  const history: FakeMessage[] = [];
  const channel = { keptUploadsShow: true };
  const apply = (message: FakeMessage, options: PostPayload) => {
    if (options.attachments) message.uploads = new Map();
    for (const file of options.files ?? []) {
      const id = String(nextId++);
      message.uploads.set(id, { id, name: file.name, data: file.attachment.toString() });
    }
    message.content = options.content;
    // discord.js names a button's custom id `customId`.
    if (options.components) {
      message.components = options.components.map((row) => ({
        components: row.components.map((button) => ({
          style: button.style,
          label: button.label ?? null,
          url: "url" in button ? button.url : null,
          customId: "custom_id" in button ? button.custom_id : null,
        })),
      }));
    }
    message.embeds = options.embeds.map((embed) => {
      const name = embed.image?.url.replace("attachment://", "");
      const upload = [...message.uploads.values()].find((file) => file.name === name);
      if (name && !upload) throw new Error(`the embed shows ${name}, which isn't uploaded`);
      const shown = upload && (channel.keptUploadsShow || options.files?.some((file) => file.name === name));
      return {
        title: embed.title ?? null,
        description: embed.description ?? null,
        color: embed.color ?? null,
        image: shown ? { url: cdnLink(channelId, upload) } : null,
      };
    });
    const shown = new Set(message.embeds.map((embed) => embed.image?.url));
    message.attachments = new Map([...message.uploads].filter(([, file]) => !shown.has(cdnLink(channelId, file))));
  };
  const add = (authorId: string, content: string) => {
    const message: FakeMessage = {
      id: String(nextId++),
      author: { id: authorId },
      content,
      embeds: [],
      attachments: new Map(),
      components: [],
      uploads: new Map(),
      edit: vi.fn(async (options: PostPayload) => {
        apply(message, options);
        return message;
      }),
    };
    history.push(message);
    return message;
  };
  const fetch = vi.fn(async (options: string | { limit: number; before?: string }) => {
    if (typeof options === "string") {
      const message = history.find((candidate) => candidate.id === options);
      if (!message) throw discordError("Unknown Message", 10008);
      return message;
    }
    const older = history.filter((message) => !options.before || BigInt(message.id) < BigInt(options.before));
    return new Map(
      older
        .reverse()
        .slice(0, options.limit)
        .map((message) => [message.id, message]),
    );
  });
  return Object.assign(channel, {
    history,
    add,
    shown: () => history.map(({ content, embeds }) => (embeds.length > 0 ? embeds : content)),
    uploads: () => history.map((message) => [...message.uploads.values()].map((file) => `${file.id}:${file.data}`)),
    edits: () => history.flatMap((message) => message.edit.mock.calls.map(([options]) => options)),
    isTextBased: () => true,
    isSendable: () => true,
    messages: { fetch },
    send: vi.fn(async (options: PostPayload) => {
      const message = add(BOT, "");
      apply(message, options);
      return message;
    }),
  });
}

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "posts-"));
  const stateFile = join(dir, "state", "gdgoc-bot", "posts.json");
  const write = (name: string, text: string) => writeFile(join(dir, name), text);
  await write("rules.md", post("Rules\nBe kind"));
  await write("welcome.md", post("Welcome\nHi"));
  await write("perkenalan.md", post("Perkenalan\nHalo"));
  await write("verifikasi.md", post("Verifikasi\nHubungkan"));
  await write("banner.png", "banner 1");
  const channels = new Map([
    [RULES, fakeChannel(RULES)],
    [WELCOME, fakeChannel(WELCOME)],
    [PERKENALAN, fakeChannel(PERKENALAN)],
    [VERIFIKASI, fakeChannel(VERIFIKASI)],
  ]);
  const lines: string[] = [];
  const client = {
    user: { id: BOT },
    channels: {
      fetch: vi.fn(async (id: string) => {
        const channel = channels.get(id);
        if (!channel) throw discordError("Unknown Channel", 10003);
        return channel;
      }),
    },
  };
  const all = { rules: RULES, welcome: WELCOME, perkenalan: PERKENALAN, verifikasi: VERIFIKASI };
  const sync = (postChannels: PostChannels = all, scanLimit?: number) =>
    syncPosts({
      client: client as unknown as Client<true>,
      config: { postChannels },
      log: createLogger({ level: "debug", write: (line) => lines.push(line) }),
      stateFile,
      scanLimit,
      render: (name) => readPost(name, { channel: {}, role: {}, action: { check: "verifikasi:status" } }, pathToFileURL(`${dir}/`)),
    });
  const entries = () => lines.splice(0).map((line) => JSON.parse(line) as Record<string, unknown>);
  const state = async () => JSON.parse(await readFile(stateFile, "utf8")) as unknown;
  const saveState = async (value: unknown) => {
    await mkdir(dirname(stateFile), { recursive: true });
    await writeFile(stateFile, JSON.stringify(value));
  };
  return {
    write,
    stateFile,
    state,
    saveState,
    client,
    sync,
    entries,
    rules: channels.get(RULES)!,
    welcome: channels.get(WELCOME)!,
    perkenalan: channels.get(PERKENALAN)!,
    verifikasi: channels.get(VERIFIKASI)!,
  };
}

const LINK = { type: 2, style: 5, label: "Profil", url: "https://www.example.com/dashboard/profil" };
const CHECK = { type: 2, style: 1, label: "Cek status", custom_id: "verifikasi:status" };
const withButtons = (markdown: string, ...lines: string[]) =>
  markdown.replace("\n---\n", `\n${lines.map((line) => `button: ${line}\n`).join("")}---\n`);
const BUTTONS = ["Profil | https://www.example.com/dashboard/profil", "Cek status | {action:check}"];

describe("syncPosts", () => {
  it("posts each post once on the first start, as a banner and cards with no text and no pings", async () => {
    const { sync, entries, rules, welcome, state } = await setup();
    await sync();
    expect(rules.send).toHaveBeenCalledExactlyOnceWith({
      content: "",
      embeds: cards(["Rules", "Be kind"]),
      files: [{ attachment: Buffer.from("banner 1"), name: "banner.png" }],
      allowedMentions: { parse: [] },
    });
    expect(welcome.shown()).toMatchObject([
      [{ image: { url: expect.stringMatching(/\/banner\.png\?ex=/) as string } }, { title: "Welcome" }],
    ]);
    expect(entries()).toMatchObject([
      { msg: "post synced", post: "rules", posted: 1, edited: 0, unchanged: 0, bannerUploaded: true },
      { msg: "post synced", post: "welcome", posted: 1 },
      { msg: "post synced", post: "perkenalan", posted: 1 },
      { msg: "post synced", post: "verifikasi", posted: 1 },
    ]);
    expect(await state()).toEqual({
      rules: { channelId: RULES, messageIds: [rules.history[0]?.id], bannerSha256: sha256("banner 1") },
      welcome: { channelId: WELCOME, messageIds: [welcome.history[0]?.id], bannerSha256: sha256("banner 1") },
      perkenalan: { channelId: PERKENALAN, messageIds: [expect.any(String)], bannerSha256: sha256("banner 1") },
      verifikasi: { channelId: VERIFIKASI, messageIds: [expect.any(String)], bannerSha256: sha256("banner 1") },
    });
  });

  it("changes nothing on a restart with the same post", async () => {
    const { sync, entries, rules } = await setup();
    await sync();
    entries();
    await sync();
    expect(rules.send).toHaveBeenCalledOnce();
    expect(rules.edits()).toEqual([]);
    expect(entries()[0]).toMatchObject({ post: "rules", posted: 0, edited: 0, unchanged: 1, bannerUploaded: false });
  });

  it("edits the cards in place when the text changed, keeping the uploaded banner", async () => {
    const { sync, write, rules } = await setup();
    await sync();
    const uploads = rules.uploads();
    await write("rules.md", post("Rules\nBe kind, always", "More\nAnd patient"));
    await sync();
    expect(rules.send).toHaveBeenCalledOnce();
    expect(rules.edits()).toEqual([
      { content: "", embeds: cards(["Rules", "Be kind, always"], ["More", "And patient"]), allowedMentions: { parse: [] } },
    ]);
    expect(rules.uploads()).toEqual(uploads);
  });

  it("uploads the banner again when a text-only edit comes back without it", async () => {
    const { sync, write, entries, rules } = await setup();
    await sync();
    rules.keptUploadsShow = false;
    await write("rules.md", post("Rules\nBe kind, always"));
    entries();
    await sync();
    const embeds = cards(["Rules", "Be kind, always"]);
    expect(rules.edits()).toMatchObject([{ embeds }, { embeds, files: [{ name: "banner.png" }], attachments: [] }]);
    expect(rules.edits()[0]).not.toHaveProperty("files");
    expect(rules.shown()).toMatchObject([[{ image: { url: expect.stringMatching(/\/banner\.png\?/) as string } }, {}]]);
    expect(entries()[0]).toMatchObject({ post: "rules", edited: 1, bannerUploaded: true });
  });

  it("uploads the banner again when it changed, replacing the old one", async () => {
    const { sync, write, entries, rules, state } = await setup();
    await sync();
    await write("banner.png", "banner 2");
    entries();
    await sync();
    expect(rules.edits()).toMatchObject([{ files: [{ attachment: Buffer.from("banner 2") }], attachments: [] }]);
    expect(rules.uploads()).toEqual([[expect.stringMatching(/:banner 2$/)]]);
    expect(entries()[0]).toMatchObject({ post: "rules", edited: 1, bannerUploaded: true });
    expect(await state()).toMatchObject({ rules: { bannerSha256: sha256("banner 2") } });
  });

  it("turns the plain-text post the state file lists into cards in the same message", async () => {
    const { sync, saveState, rules, state } = await setup();
    const old = rules.add(BOT, "# Rules\nBe kind");
    await saveState({ rules: { channelId: RULES, messageIds: [old.id] } });
    await sync({ rules: RULES });
    expect(rules.send).not.toHaveBeenCalled();
    expect(old.edit).toHaveBeenCalledExactlyOnceWith({
      content: "",
      embeds: cards(["Rules", "Be kind"]),
      files: [{ attachment: Buffer.from("banner 1"), name: "banner.png" }],
      attachments: [],
      allowedMentions: { parse: [] },
    });
    expect(rules.shown()).toMatchObject([[{ image: {} }, { title: "Rules", description: "Be kind" }]]);
    expect(await state()).toEqual({ rules: { channelId: RULES, messageIds: [old.id], bannerSha256: sha256("banner 1") } });
  });

  it("finds the plain-text post by its first line without the state file, leaving other messages alone", async () => {
    const { sync, entries, rules, welcome } = await setup();
    rules.add(MEMBER, "# Rules\nBe kind");
    const old = rules.add(BOT, "# Rules\nBe kind");
    rules.add(BOT, "Another announcement");
    const oldWelcome = welcome.add(BOT, "# Welcome\nHi");
    await sync();
    expect(rules.send).not.toHaveBeenCalled();
    expect(welcome.send).not.toHaveBeenCalled();
    expect(rules.shown()).toEqual(["# Rules\nBe kind", expect.any(Array), "Another announcement"]);
    expect(rules.edits()).toHaveLength(1);
    expect(old.content).toBe("");
    expect(oldWelcome.content).toBe("");
    expect(entries()).toMatchObject([
      { post: "rules", edited: 1, bannerUploaded: true },
      { post: "welcome", edited: 1 },
      { post: "perkenalan", posted: 1 },
      { post: "verifikasi", posted: 1 },
    ]);
  });

  it("finds its cards by their first title when the state file is lost, and keeps the banner from then on", async () => {
    const { sync, write, entries, stateFile, state, welcome } = await setup();
    await sync();
    const [cardsMessage] = welcome.history;
    welcome.add(BOT, "Another announcement");
    welcome.add(MEMBER, "# Welcome\nHi");
    await rm(stateFile);
    await write("welcome.md", post("Welcome\nHi there"));
    entries();
    await sync();
    expect(welcome.send).toHaveBeenCalledOnce();
    expect(welcome.edits()).toMatchObject([{ embeds: [{}, { title: "Welcome", description: "Hi there" }], files: [{}] }]);
    expect(welcome.shown().slice(1)).toEqual(["Another announcement", "# Welcome\nHi"]);
    expect(entries().filter((entry) => entry.level !== "info")).toEqual([]);
    expect(await state()).toMatchObject({ welcome: { messageIds: [cardsMessage?.id], bannerSha256: sha256("banner 1") } });
    await sync();
    expect(welcome.edits()).toHaveLength(1);
  });

  it("blanks a second copy of the post that a half-done sync left, banner and all", async () => {
    const { sync, stateFile, rules } = await setup();
    await sync();
    const [payload] = rules.send.mock.calls[0]!;
    await rules.send(payload);
    rules.send.mockClear();
    await rm(stateFile);
    await sync();
    expect(rules.send).not.toHaveBeenCalled();
    expect(rules.shown()).toMatchObject([[{}, { title: "Rules" }], BLANK]);
    expect(rules.uploads()).toEqual([[expect.stringMatching(/:banner 1$/)], []]);
    // A blanked message that still holds an upload, as a sync before this one could leave it.
    const blanked = rules.history[1]!;
    blanked.uploads.set("1", { id: "1", name: "banner.png", data: "banner 1" });
    blanked.attachments = new Map(blanked.uploads);
    await sync();
    expect(blanked.edit).toHaveBeenLastCalledWith({
      content: BLANK,
      embeds: [],
      attachments: [],
      allowedMentions: { parse: [] },
    });
    expect(rules.uploads()[1]).toEqual([]);
  });

  it("uploads the banner again when the post names another file", async () => {
    const { sync, write, rules } = await setup();
    await sync();
    await write("cover.png", "banner 1");
    await write("rules.md", "---\nbanner: cover.png\ncolors: blue\n---\n\n## Rules\nBe kind\n");
    await sync();
    expect(rules.edits()).toMatchObject([{ files: [{ name: "cover.png" }], attachments: [] }]);
    expect(rules.shown()).toMatchObject([[{ image: { url: expect.stringMatching(/\/cover\.png\?/) as string } }, {}]]);
  });

  it("never edits a message it didn't write, even one the state file lists", async () => {
    const { sync, saveState, rules } = await setup();
    const other = rules.add(MEMBER, "# Rules\nBe kind");
    await saveState({ rules: { channelId: RULES, messageIds: [other.id] } });
    await sync({ rules: RULES });
    expect(other.edit).not.toHaveBeenCalled();
    expect(rules.send).toHaveBeenCalledOnce();
  });

  it("uploads the banner again when its card stopped showing it", async () => {
    const { sync, entries, rules } = await setup();
    await sync();
    const [message] = rules.history;
    message!.embeds[0]!.image = null;
    entries();
    await sync();
    expect(rules.edits()).toMatchObject([
      { embeds: cards(["Rules", "Be kind"]), files: [{ name: "banner.png" }], attachments: [] },
    ]);
    expect(rules.shown()).toMatchObject([[{ image: {} }, { title: "Rules" }]]);
    expect(entries()[0]).toMatchObject({ post: "rules", edited: 1, bannerUploaded: true });
  });

  it("leaves alone a post that Discord returns with the banner as a CDN link and no attachments", async () => {
    const { sync, write, saveState, entries, rules } = await setup();
    await write("rules.md", post("Rules\nBe kind", "Short"));
    const message = rules.add(BOT, "");
    message.embeds = [
      {
        title: null,
        description: null,
        color: BLUE,
        image: { url: cdnLink(RULES, { id: "300000000000000009", name: "banner.png", data: "" }) },
      },
      { title: "Rules", description: "Be kind \n", color: BLUE, image: null },
      { title: "Short", description: "", color: BLUE, image: null },
    ];
    await saveState({ rules: { channelId: RULES, messageIds: [message.id], bannerSha256: sha256("banner 1") } });
    await sync({ rules: RULES });
    expect(message.edit).not.toHaveBeenCalled();
    expect(entries().find((entry) => entry.post === "rules")).toMatchObject({
      posted: 0,
      edited: 0,
      unchanged: 1,
      bannerUploaded: false,
    });
  });

  it("adds a message when the post grows past one, blanks it when it shrinks, and reuses it", async () => {
    const { sync, write, rules } = await setup();
    const sections = (count: number) => Array.from({ length: count }, (_, i) => `Part ${String(i + 1)}`);
    await sync();
    await write("rules.md", post(...sections(11)));
    await sync();
    expect(rules.shown().map((embeds) => embeds.length)).toEqual([10, 2]);
    expect(rules.uploads().map((files) => files.length)).toEqual([1, 0]);
    await write("rules.md", post("Rules\nBe kind"));
    await sync();
    expect(rules.shown()).toEqual([expect.any(Array), BLANK]);
    await write("rules.md", post(...sections(10)));
    await sync();
    expect(rules.shown()).toMatchObject([{ length: 10 }, [{ title: "Part 10" }]]);
    expect(rules.send).toHaveBeenCalledTimes(2);
    expect(rules.uploads()).toEqual([[expect.stringMatching(/:banner 1$/)], []]);
  });

  it("posts nothing when the post may be further back than it looks", async () => {
    const { sync, entries, rules } = await setup();
    for (let i = 0; i < 4; i++) rules.add(MEMBER, `Message ${String(i)}`);
    // 100 per page, so a limit of 1 reads one full page and stops.
    for (let i = 0; i < 100; i++) rules.add(MEMBER, "Hi");
    await sync({ rules: RULES }, 1);
    expect(rules.send).not.toHaveBeenCalled();
    expect(entries()).toMatchObject([
      { msg: "post skipped: its channel isn't set", post: "welcome", variable: "WELCOME_CHANNEL_ID" },
      { msg: "post skipped: its channel isn't set", post: "perkenalan", variable: "PERKENALAN_CHANNEL_ID" },
      { msg: "post skipped: its channel isn't set", post: "verifikasi", variable: "VERIFY_CHANNEL_ID" },
      {
        level: "error",
        msg: "could not sync post",
        post: "rules",
        error: { message: "the post isn't in the channel's last 1 messages; not posting it, to avoid a duplicate" },
      },
    ]);
  });

  it("skips a post without a channel, without reading or writing the state file", async () => {
    const { sync, entries, client, stateFile } = await setup();
    await sync({});
    expect(client.channels.fetch).not.toHaveBeenCalled();
    expect(entries().map((entry) => entry.variable)).toEqual([
      "RULES_CHANNEL_ID",
      "WELCOME_CHANNEL_ID",
      "PERKENALAN_CHANNEL_ID",
      "VERIFY_CHANNEL_ID",
    ]);
    await expect(readFile(stateFile)).rejects.toThrow();
  });

  it("skips the introduction post when its channel isn't set, and syncs the other two", async () => {
    const { sync, entries, client, state } = await setup();
    await sync({ rules: RULES, welcome: WELCOME });
    expect(client.channels.fetch.mock.calls).toEqual([[RULES], [WELCOME]]);
    expect(entries()).toMatchObject([
      { msg: "post skipped: its channel isn't set", post: "perkenalan", variable: "PERKENALAN_CHANNEL_ID" },
      { msg: "post skipped: its channel isn't set", post: "verifikasi", variable: "VERIFY_CHANNEL_ID" },
      { msg: "post synced", post: "rules", posted: 1 },
      { msg: "post synced", post: "welcome", posted: 1 },
    ]);
    expect(Object.keys((await state()) as object)).toEqual(["rules", "welcome"]);
  });

  it("adopts the introduction template already pinned by its first title, and never unpins it", async () => {
    const { sync, write, entries, state, perkenalan } = await setup();
    await write("perkenalan.md", await readFile(new URL("../../content/posts/perkenalan.md", import.meta.url), "utf8"));
    const [embeds = []] = (await readPost("perkenalan")).messages;
    perkenalan.add(MEMBER, "Halo semua");
    // Posted as the bot by hand before this sync knew the post, then pinned; introductions follow it.
    const pinned = Object.assign(perkenalan.add(BOT, ""), { pinned: true, unpin: vi.fn() });
    const upload = { id: "300000000000000009", name: "banner.png", data: "banner 1" };
    pinned.embeds = embeds.map((embed) => ({
      title: embed.title ?? null,
      description: embed.description ?? null,
      color: embed.color ?? null,
      image: embed.image ? { url: cdnLink(PERKENALAN, upload) } : null,
    }));
    pinned.uploads.set(upload.id, upload);
    perkenalan.add(MEMBER, "Nama: Budi\nPanggilan: Budi");
    perkenalan.add(BOT, "Another message from the bot");
    await sync();
    expect(perkenalan.send).not.toHaveBeenCalled();
    // The state file doesn't know which banner it shows yet, so it goes up once more.
    expect(perkenalan.edits()).toEqual([
      {
        content: "",
        embeds,
        files: [{ attachment: Buffer.from("banner 1"), name: "banner.png" }],
        attachments: [],
        allowedMentions: { parse: [] },
      },
    ]);
    expect(pinned.unpin).not.toHaveBeenCalled();
    expect(pinned.pinned).toBe(true);
    expect(entries().find((entry) => entry.post === "perkenalan")).toMatchObject({ posted: 0, edited: 1, bannerUploaded: true });
    expect(await state()).toMatchObject({
      perkenalan: { channelId: PERKENALAN, messageIds: [pinned.id], bannerSha256: sha256("banner 1") },
    });
    await sync();
    expect(perkenalan.edits()).toHaveLength(1);
    expect(entries().find((entry) => entry.post === "perkenalan")).toMatchObject({ unchanged: 1, bannerUploaded: false });
  });

  it("posts the buttons under the post's last message, and changes nothing on a restart", async () => {
    const { sync, write, entries, verifikasi } = await setup();
    await write("verifikasi.md", withButtons(post("Verifikasi\nHubungkan"), ...BUTTONS));
    await sync({ verifikasi: VERIFIKASI });
    expect(verifikasi.send).toHaveBeenCalledExactlyOnceWith({
      content: "",
      embeds: cards(["Verifikasi", "Hubungkan"]),
      files: [{ attachment: Buffer.from("banner 1"), name: "banner.png" }],
      components: [{ type: 1, components: [LINK, CHECK] }],
      allowedMentions: { parse: [] },
    });
    expect(verifikasi.history[0]?.components).toEqual([
      {
        components: [
          { style: 5, label: "Profil", url: LINK.url, customId: null },
          { style: 1, label: "Cek status", url: null, customId: "verifikasi:status" },
        ],
      },
    ]);
    entries();
    await sync({ verifikasi: VERIFIKASI });
    expect(verifikasi.edits()).toEqual([]);
    expect(entries().find((entry) => entry.post === "verifikasi")).toMatchObject({ unchanged: 1 });
  });

  it("edits the buttons in place when one changes, keeping the banner, and takes them off when the post drops them", async () => {
    const { sync, write, verifikasi } = await setup();
    await write("verifikasi.md", withButtons(post("Verifikasi\nHubungkan"), ...BUTTONS));
    await sync({ verifikasi: VERIFIKASI });
    const uploads = verifikasi.uploads();
    await write("verifikasi.md", withButtons(post("Verifikasi\nHubungkan"), "Profil | https://www.example.com/profil", BUTTONS[1]!));
    await sync({ verifikasi: VERIFIKASI });
    expect(verifikasi.edits()).toEqual([
      {
        content: "",
        embeds: cards(["Verifikasi", "Hubungkan"]),
        components: [{ type: 1, components: [{ ...LINK, url: "https://www.example.com/profil" }, CHECK] }],
        allowedMentions: { parse: [] },
      },
    ]);
    expect(verifikasi.uploads()).toEqual(uploads);
    await write("verifikasi.md", post("Verifikasi\nHubungkan"));
    await sync({ verifikasi: VERIFIKASI });
    expect(verifikasi.edits().at(-1)).toMatchObject({ components: [] });
    expect(verifikasi.history[0]?.components).toEqual([]);
    await sync({ verifikasi: VERIFIKASI });
    expect(verifikasi.edits()).toHaveLength(2);
  });

  it("adds the buttons to the post it finds by its first title", async () => {
    const { sync, write, stateFile, verifikasi } = await setup();
    await sync({ verifikasi: VERIFIKASI });
    await write("verifikasi.md", withButtons(post("Verifikasi\nHubungkan"), ...BUTTONS));
    await rm(stateFile);
    await sync({ verifikasi: VERIFIKASI });
    expect(verifikasi.send).toHaveBeenCalledOnce();
    expect(verifikasi.edits()).toMatchObject([{ components: [{ type: 1, components: [LINK, CHECK] }] }]);
  });

  it("moves the buttons to the new last message when the post grows past one", async () => {
    const { sync, write, verifikasi } = await setup();
    const sections = (count: number) => Array.from({ length: count }, (_, i) => `Part ${String(i + 1)}`);
    await write("verifikasi.md", withButtons(post("Verifikasi\nHubungkan"), ...BUTTONS));
    await sync({ verifikasi: VERIFIKASI });
    await write("verifikasi.md", withButtons(post(...sections(11)), ...BUTTONS));
    await sync({ verifikasi: VERIFIKASI });
    expect(verifikasi.history.map((message) => message.components.flatMap((row) => row.components ?? []).length)).toEqual([0, 2]);
  });

  it("logs a post it can't send and still syncs the other", async () => {
    const { sync, write, entries, welcome } = await setup();
    await write("rules.md", post("Rules\nAsk {role:nobody}"));
    welcome.send.mockRejectedValueOnce(discordError("Missing Permissions", 50013));
    await sync({ rules: RULES, welcome: "200000000000000099" });
    await sync();
    expect(entries().filter((entry) => entry.level === "error")).toMatchObject([
      {
        level: "error",
        post: "rules",
        error: {
          name: "PostError",
          message: expect.stringMatching(/rules\.md: unknown placeholders: \{role:nobody\}$/) as string,
        },
      },
      { level: "error", post: "welcome", error: { message: "Unknown Channel", code: 10003 } },
      { level: "error", post: "rules" },
      { level: "error", post: "welcome", error: { code: 50013 } },
    ]);
  });
});

describe("defaultStateFile", () => {
  it("sits next to the updater's state", () => {
    expect(defaultStateFile({ XDG_STATE_HOME: "/state" })).toBe("/state/gdgoc-bot/posts.json");
    expect(defaultStateFile({})).toMatch(/\/\.local\/state\/gdgoc-bot\/posts\.json$/);
  });
});
