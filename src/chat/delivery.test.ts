import { describe, expect, it, vi } from "vitest";
import { DELIVERY_TEXT, IMAGE_MARK, READING_MS, REACTIONS_PER_TURN, SENDS_PER_TURN, TYPING_MS, createDelivery, sleep, stripMarkers, type DeliveryOptions, type Outlet } from "./delivery.ts";
import { createChannelLocks } from "./locks.ts";
import { ANSWER_LIMIT, allowedLinks, citedKey, cleanAnswer } from "./reply.ts";
import { createRoster } from "./tags.ts";
import { KNOWLEDGE } from "./test-chat.ts";

const LINKS = allowedLinks("https://www.example.com", KNOWLEDGE, undefined);
const HEARD = 10_000;
const open = () => new AbortController().signal;

/** A delivery on a fake channel whose clock moves only when it waits; typing runs at 30 characters a second. */
function setup(overrides: Partial<DeliveryOptions> = {}) {
  const sent: { content: string; replyTo: string | undefined }[] = [];
  /** Whom each message may ping, in order. */
  const pinged: (readonly string[])[] = [];
  const reacted: { messageId: string; emoji: string }[] = [];
  const attached: { name: string; size: number; replyTo: string | undefined }[] = [];
  const waits: number[] = [];
  let clock = HEARD;
  let standing = true;
  const outlet: Outlet = {
    send: vi.fn(async (content: string, replyTo: string | undefined, pings: readonly string[] = []) => {
      sent.push({ content, replyTo });
      pinged.push(pings);
      return `90000000000000000${sent.length}`;
    }),
    attach: vi.fn(async ({ data, name }: { data: Buffer; name: string }, replyTo: string | undefined) => {
      attached.push({ name, size: data.length, replyTo });
      return "900000000000000099";
    }),
    react: vi.fn(async (messageId: string, emoji: string) => {
      reacted.push({ messageId, emoji });
    }),
  };
  const typing = { start: vi.fn(), stop: vi.fn() };
  const delivery = createDelivery({
    outlet,
    targets: new Map([
      ["m1", "800000000000000001"],
      ["m2", "800000000000000002"],
    ]),
    answering: "800000000000000002",
    heardAt: HEARD,
    current: () => standing,
    links: LINKS,
    lock: async () => () => undefined,
    typing,
    now: () => clock,
    wait: async (ms) => {
      waits.push(ms);
      clock += ms;
      return true;
    },
    random: () => 0,
    ...overrides,
  });
  return { delivery, actions: delivery.actions, outlet, sent, pinged, reacted, attached, waits, typing, supersede: () => (standing = false), later: (ms: number) => (clock += ms) };
}

describe("createDelivery", () => {
  it("sends each message as typed: the first after the reading pause, each next after the last", async () => {
    const { actions, delivery, sent, waits, typing } = setup();
    const long = "x".repeat(300);
    expect(await actions.send({ content: "Halo!" }, open())).toEqual({ content: DELIVERY_TEXT.sent });
    expect(await actions.send({ content: long }, open())).toEqual({ content: DELIVERY_TEXT.sent });
    // 5 characters is under the shortest typing time; 300 at 30 a second is over the longest.
    expect(waits).toEqual([READING_MS + TYPING_MS.min, TYPING_MS.max]);
    expect(sent).toEqual([
      { content: "Halo!", replyTo: undefined },
      { content: long, replyTo: undefined },
    ]);
    expect(typing.start).toHaveBeenCalledTimes(2);
    expect(typing.stop).toHaveBeenCalledTimes(2);
    expect(delivery.delivered().messages.map((each) => each.id)).toEqual(["900000000000000001", "900000000000000002"]);
  });

  it("counts the time the model took toward the pause, and never waits less than nothing", async () => {
    const { actions, waits, later } = setup();
    later(5_000);
    await actions.send({ content: "Halo!" }, open());
    expect(waits).toEqual([0]);
  });

  it("quote-replies a message from the context by its short id, and refuses one it doesn't know", async () => {
    const { actions, sent } = setup();
    expect(await actions.send({ content: "Yang ini?", replyTo: "m1" }, open())).toEqual({ content: DELIVERY_TEXT.sent });
    expect(sent).toEqual([{ content: "Yang ini?", replyTo: "800000000000000001" }]);
    const unknown = await actions.send({ content: "Atau ini?", replyTo: "800000000000000009" }, open());
    expect(unknown).toEqual({ content: DELIVERY_TEXT.unknown("800000000000000009"), error: true });
    expect(sent).toHaveLength(1);
  });

  it("pings nobody and strips the decision tags and the prompt's own tags", async () => {
    const { actions, sent } = setup();
    await actions.send({ content: "[balas] Halo <@555555555555555555>, @everyone cek <pesan dari=\"x\">ya</pesan>" }, open());
    expect(sent[0]?.content).toBe("Halo, everyone cek ya");
    expect(stripMarkers("[reaksi] 👍")).toBe("👍");
  });

  it("refuses a message that holds a secret, is too long, or is left empty, and sends nothing", async () => {
    const { actions, sent } = setup();
    expect(await actions.send({ content: "Flagnya GDGoCIPB{rahasia}" }, open())).toEqual({ content: DELIVERY_TEXT.withheld, error: true });
    expect(await actions.send({ content: "x".repeat(2_001) }, open())).toEqual({ content: DELIVERY_TEXT.tooLong, error: true });
    expect(await actions.send({ content: "<@555555555555555555>" }, open())).toEqual({ content: DELIVERY_TEXT.empty, error: true });
    expect(sent).toEqual([]);
  });

  it("budgets code with the other messages and separators, but counts a repeated call only once", async () => {
    const { actions, sent } = setup({ compactCode: true });
    const intro = "Contoh:";
    const content = "```py\n#".padEnd(ANSWER_LIMIT - intro.length - 2 - 4, "x") + "\n```";
    await actions.send({ content: intro }, open());
    expect(await actions.send({ content: content.replace("#", "#x") }, open())).toEqual({ error: true, content: DELIVERY_TEXT.incompleteCode });
    const receipt = await actions.send({ content }, open());
    expect(await actions.send({ content }, open())).toBe(receipt);
    expect(await actions.send({ content: "Selesai." }, open())).toEqual({ error: true, content: DELIVERY_TEXT.codeSent });
    expect(sent.map((m) => m.content)).toEqual([intro, content]);
  });

  it("keeps the Discord limit for ordinary sends but never posts a dangling code fence", async () => {
    const { actions, sent } = setup();
    const content = "```py\n#".padEnd(1996, "x") + "\n```";
    expect(await actions.send({ content: "```py\nprint(" }, open())).toEqual({ error: true, content: DELIVERY_TEXT.incompleteCode });
    await actions.send({ content }, open());
    expect(sent.map((m) => m.content)).toEqual([content]);
  });

  it("after a search or a read, refuses a message with a link it didn't find rather than drop it mid-sentence (#157)", async () => {
    const page = "https://www.python.org/downloads/";
    const cited = new Set<string>();
    const { actions, sent } = setup({ links: { ...LINKS, cited }, fetches: true });
    // Before the web brought anything back, a link nobody gave is dropped as always.
    expect(await actions.send({ content: "Lihat https://evil.example/x ya" }, open())).toEqual({ content: DELIVERY_TEXT.sent });
    cited.add(citedKey(page));
    const release = "https://www.python.org/downloads/release/python-3152/";
    expect(await actions.send({ content: `Rilisnya di ${release} dan daftarnya di ${page}` }, open())).toEqual({ content: DELIVERY_TEXT.uncited([release], true), error: true });
    expect(DELIVERY_TEXT.uncited([release], true)).toContain("buka dulu halamannya dengan web_fetch");
    // Links the site gave, the pages found, and links in code stay fine.
    expect(await actions.send({ content: `Daftarnya di ${page}, info GDGoC di https://www.example.com/program\n\`\`\`\ncurl ${release}\n\`\`\`` }, open())).toEqual({ content: DELIVERY_TEXT.sent });
    expect(sent.map((each) => each.content)).toEqual(["Lihat ya", `Daftarnya di ${page}, info GDGoC di https://www.example.com/program\n\`\`\`\ncurl ${release}\n\`\`\``]);
  });

  it("without web_fetch, as with Hermes's search, doesn't tell the model to open the page (#269)", async () => {
    const page = "https://www.python.org/downloads/";
    const { actions } = setup({ links: { ...LINKS, cited: new Set([citedKey(page)]) } });
    const release = "https://www.python.org/downloads/release/python-3152/";
    const refused = await actions.send({ content: `Rilisnya di ${release}` }, open());
    expect(refused).toEqual({ content: DELIVERY_TEXT.uncited([release], false), error: true });
    expect(refused.content).not.toContain("web_fetch");
  });

  it("sends at most four messages and puts at most four reactions in a turn", async () => {
    const { actions, sent, reacted } = setup();
    for (let index = 0; index < SENDS_PER_TURN; index++) await actions.send({ content: `Pesan ${index}` }, open());
    expect(await actions.send({ content: "Satu lagi" }, open())).toEqual({ content: DELIVERY_TEXT.sendCap, error: true });
    for (const emoji of ["👍", "🙏", "😄", "🔥"] as const) await actions.react({ emoji }, open());
    expect(await actions.react({ emoji: "✨" }, open())).toEqual({ content: DELIVERY_TEXT.reactCap, error: true });
    expect(sent).toHaveLength(SENDS_PER_TURN);
    expect(reacted).toHaveLength(REACTIONS_PER_TURN);
  });

  it("answers the same action again with its first result, without acting twice", async () => {
    const { actions, sent, reacted, outlet } = setup();
    const first = await actions.send({ content: "Halo!" }, open());
    expect(await actions.send({ content: "Halo! " }, open())).toBe(first);
    // To another message it's another action.
    await actions.send({ content: "Halo!", replyTo: "m1" }, open());
    await actions.react({ emoji: "👍" }, open());
    await actions.react({ emoji: "👍", messageId: "m2" }, open());
    await actions.react({ emoji: "👍", messageId: "m1" }, open());
    expect(sent).toHaveLength(2);
    expect(reacted).toEqual([
      { messageId: "800000000000000002", emoji: "👍" },
      { messageId: "800000000000000001", emoji: "👍" },
    ]);
    // A failure is a result too: a retry doesn't post again.
    vi.mocked(outlet.send).mockRejectedValueOnce(new Error("Missing Permissions"));
    expect(await actions.send({ content: "Gagal?" }, open())).toEqual({ content: DELIVERY_TEXT.sendFailed, error: true });
    expect(await actions.send({ content: "Gagal?" }, open())).toEqual({ content: DELIVERY_TEXT.sendFailed, error: true });
    expect(outlet.send).toHaveBeenCalledTimes(3);
  });

  it("reacts to the message being answered by default, or says why it may not", async () => {
    const { actions, reacted } = setup();
    expect(await actions.react({ emoji: "🙏" }, open())).toEqual({ content: DELIVERY_TEXT.reacted });
    expect(reacted).toEqual([{ messageId: "800000000000000002", emoji: "🙏" }]);
    const quiet = setup({ noReactions: "Channel ini diatur tenang." });
    expect(await quiet.actions.react({ emoji: "🙏" }, open())).toEqual({ content: "Channel ini diatur tenang.", error: true });
    expect(quiet.reacted).toEqual([]);
  });

  it("ends a superseded turn before any action, also one superseded while it waited", async () => {
    const before = setup();
    before.supersede();
    expect(await before.actions.send({ content: "Halo!" }, open())).toEqual({ content: DELIVERY_TEXT.superseded, error: true, end: true });
    expect(await before.actions.react({ emoji: "👍" }, open())).toMatchObject({ content: DELIVERY_TEXT.superseded, end: true });
    expect(await before.delivery.say("Halo!", undefined, open())).toBe(false);

    const waiting = setup({
      wait: async () => {
        waiting.supersede();
        return true;
      },
    });
    expect(await waiting.actions.send({ content: "Halo!" }, open())).toMatchObject({ content: DELIVERY_TEXT.superseded, end: true });
    expect(waiting.sent).toEqual([]);

    const typing = setup({ ready: async () => false });
    typing.supersede();
    expect(await typing.actions.send({ content: "Halo!" }, open())).toMatchObject({ content: DELIVERY_TEXT.superseded, end: true });
  });

  it("reports a wait cut short by the turn's time as not sent, but never a send that went out", async () => {
    const cut = setup({ wait: async () => false });
    expect(await cut.actions.send({ content: "Halo!" }, open())).toEqual({ content: DELIVERY_TEXT.timedOut, error: true, end: true });
    expect(cut.sent).toEqual([]);

    // The send itself is never raced: the time running out while Discord takes it changes nothing.
    const controller = new AbortController();
    const slow = setup();
    vi.mocked(slow.outlet.send).mockImplementationOnce(async () => {
      controller.abort();
      return "900000000000000009";
    });
    expect(await slow.actions.send({ content: "Halo!" }, controller.signal)).toEqual({ content: DELIVERY_TEXT.sent });
    expect(slow.delivery.delivered().messages).toEqual([{ text: "Halo!", id: "900000000000000009", replyTo: undefined }]);
  });

  it("acts only once claimed, as a chime-in whose slot nobody took", async () => {
    const claim = vi.fn(() => false);
    const { actions, sent, reacted } = setup({ claim });
    expect(await actions.react({ emoji: "😂" }, open())).toMatchObject({ content: DELIVERY_TEXT.superseded, end: true });
    expect(await actions.send({ content: "wkwk" }, open())).toMatchObject({ content: DELIVERY_TEXT.superseded, end: true });
    expect(sent).toEqual([]);
    expect(reacted).toEqual([]);

    const allowed = setup({ claim: vi.fn(() => true) });
    await allowed.actions.react({ emoji: "😂" }, open());
    await allowed.actions.send({ content: "wkwk" }, open());
    expect(allowed.sent).toHaveLength(1);
  });

  it("waits for the writer before the first message only", async () => {
    const ready = vi.fn(async () => true);
    const { actions } = setup({ ready });
    await actions.send({ content: "Satu" }, open());
    await actions.send({ content: "Dua" }, open());
    expect(ready).toHaveBeenCalledOnce();
  });

  it("posts code's own line like a message, and finishes a turn", async () => {
    const { delivery, sent } = setup();
    expect(await delivery.say("Iya, aku di sini.", "800000000000000002", open())).toBe(true);
    expect(sent).toEqual([{ content: "Iya, aku di sini.", replyTo: "800000000000000002" }]);
    expect(delivery.actions.finish()).toEqual({ content: DELIVERY_TEXT.finished, end: true });
    expect(delivery.acted()).toBe(true);
  });

  it("posts a made image as a reply to the message being answered, without typing, and keeps it as an image (#251)", async () => {
    const { delivery, attached, waits } = setup();
    const data = Buffer.from("png bytes");
    expect(await delivery.image({ data, mediaType: "image/png" }, open())).toEqual({ content: DELIVERY_TEXT.imagePosted });
    expect(attached).toEqual([{ name: "gogo.png", size: data.length, replyTo: "800000000000000002" }]);
    expect(waits).toEqual([]);
    expect(delivery.delivered().messages).toEqual([{ text: IMAGE_MARK, id: "900000000000000099", replyTo: "800000000000000002" }]);
    expect(delivery.acted()).toBe(true);
  });

  it("posts no image for a superseded turn, and says when Discord refused one (#251)", async () => {
    const superseded = setup();
    superseded.supersede();
    expect(await superseded.delivery.image({ data: Buffer.from("x"), mediaType: "image/webp" }, open())).toEqual({ content: DELIVERY_TEXT.superseded, error: true, end: true });
    expect(superseded.attached).toEqual([]);
    const refused = setup();
    vi.mocked(refused.outlet.attach).mockRejectedValueOnce(new Error("Request entity too large"));
    expect(await refused.delivery.image({ data: Buffer.from("x"), mediaType: "image/jpeg" }, open())).toEqual({ content: DELIVERY_TEXT.imageFailed, error: true });
    expect(refused.delivery.acted()).toBe(false);
  });
});

describe("the creator's one ping (#155)", () => {
  const CREATOR_ID = "689108865857355930";
  const creator = { id: CREATOR_ID, name: "Aldio" };
  const mayTag = () => true;

  it("tags the creator once a turn, keeps every other mention inert, and names them after", async () => {
    const { actions, sent, pinged } = setup({ creator, mayTag });
    expect(await actions.send({ content: "Lapor ke <@!689108865857355930> ya, bukan <@555555555555555555>." }, open())).toEqual({ content: DELIVERY_TEXT.sent });
    const again = await actions.send({ content: "Sekali lagi <@689108865857355930> <@689108865857355930>" }, open());
    expect(again).toEqual({ content: DELIVERY_TEXT.untagged("Aldio") });
    expect(sent.map((each) => each.content)).toEqual(["Lapor ke <@689108865857355930> ya, bukan.", "Sekali lagi Aldio Aldio"]);
    expect(pinged).toEqual([[CREATOR_ID], []]);
  });

  it("only names them where the turn may not tag, as joining in, and in code's own lines", async () => {
    const chime = setup({ creator, mayTag: () => false });
    await chime.actions.send({ content: "Coba tanya <@689108865857355930>." }, open());
    expect([chime.sent[0]?.content, chime.pinged[0]]).toEqual(["Coba tanya Aldio.", []]);
    const plain = setup({ creator, mayTag });
    await plain.delivery.say("Coba tanya <@689108865857355930>.", undefined, open());
    expect([plain.sent[0]?.content, plain.pinged[0]]).toEqual(["Coba tanya Aldio.", []]);
  });

  it("pings no one at all without a creator, their mention removed like any other", async () => {
    const { actions, sent, pinged } = setup();
    await actions.send({ content: "Coba tanya <@689108865857355930> ya." }, open());
    expect([sent[0]?.content, pinged[0]]).toEqual(["Coba tanya ya.", []]);
  });

  it("answers a repeat with its first result, tagged or not, and asks whether it may as each message goes out", async () => {
    let may = true;
    const tagged = vi.fn();
    const { actions, sent, pinged } = setup({ creator, mayTag: () => may, tagged });
    const first = await actions.send({ content: "Halo <@689108865857355930>" }, open());
    expect(await actions.send({ content: "Halo <@689108865857355930>" }, open())).toBe(first);
    expect(tagged).toHaveBeenCalledOnce();
    may = false;
    const quiet = setup({ creator, mayTag: () => may });
    await quiet.actions.send({ content: "Halo <@689108865857355930>" }, open());
    expect([sent, pinged, quiet.pinged]).toEqual([[{ content: "Halo <@689108865857355930>", replyTo: undefined }], [[CREATOR_ID]], [[]]]);
  });

  it("tags again only once a message that tagged went out", async () => {
    const { actions, outlet, pinged } = setup({ creator, mayTag });
    vi.mocked(outlet.send).mockRejectedValueOnce(new Error("Missing Permissions"));
    await actions.send({ content: "Halo <@689108865857355930>" }, open());
    await actions.send({ content: "Halo lagi <@689108865857355930>" }, open());
    expect(pinged.at(-1)).toEqual([CREATOR_ID]);
  });
});

describe("tagging people by name (#298)", () => {
  const [BUDI, RINA, SARI] = ["555555555555555551", "555555555555555552", "555555555555555553"] as const;
  const people = [
    { id: BUDI, name: "Budi" },
    { id: RINA, name: "Rina" },
    { id: SARI, name: "Sari" },
  ];
  const named = (overrides: Partial<DeliveryOptions> = {}) => setup({ roster: createRoster({ people, reserved: ["Gogo"], clean: (text) => cleanAnswer(text, LINKS) }), mayTag: () => true, ...overrides });

  it("tags at most two people a turn, each once, and names the rest in a message that still goes out", async () => {
    const { actions, delivery, sent, pinged, outlet } = named();
    expect(await actions.send({ content: "@Budi situsnya sudah jalan, @Budi" }, open())).toEqual({ content: DELIVERY_TEXT.untagged("@Budi") });
    expect(await actions.send({ content: "@Budi @Rina @Sari cek ya" }, open())).toEqual({ content: DELIVERY_TEXT.untagged("@Budi, @Sari") });
    expect(sent.map((each) => each.content)).toEqual([`<@${BUDI}> situsnya sudah jalan, @Budi`, `@Budi <@${RINA}> @Sari cek ya`]);
    expect(pinged).toEqual([[BUDI], [RINA]]);
    // What's remembered has names, never ids.
    expect(delivery.delivered().messages.map((each) => each.text)).toEqual(["@Budi situsnya sudah jalan, @Budi", "@Budi @Rina @Sari cek ya"]);
    expect(vi.mocked(outlet.send).mock.calls.map((call) => call[3])).toEqual(["@Budi situsnya sudah jalan, @Budi", "@Budi @Rina @Sari cek ya"]);
  });

  it("counts the creator among the two", async () => {
    const creator = { id: "689108865857355930", name: "Aldio" };
    const { actions, sent, pinged } = named({ creator });
    await actions.send({ content: `<@${creator.id}> @Budi @Rina` }, open());
    expect([sent[0]?.content, pinged[0]]).toEqual([`<@${creator.id}> <@${BUDI}> @Rina`, [creator.id, BUDI]]);
  });

  it("asks whether each person may be tagged, and tells once a message that tagged them went out", async () => {
    const tagged = vi.fn();
    const { actions, sent, outlet } = named({ mayTag: (id) => id !== BUDI, tagged });
    vi.mocked(outlet.send).mockRejectedValueOnce(new Error("Missing Permissions"));
    await actions.send({ content: "@Rina gagal" }, open());
    expect(tagged).not.toHaveBeenCalled();
    await actions.send({ content: "@Budi @Rina" }, open());
    expect(sent.map((each) => each.content)).toEqual([`@Budi <@${RINA}>`]);
    expect(tagged.mock.calls).toEqual([[RINA]]);
  });

  it("never tags in a line of code's own, by an id the model wrote, or a stand-in it wrote", async () => {
    const { actions, delivery, sent, pinged } = named();
    await delivery.say("@Budi, sudah bisa.", undefined, open());
    await actions.send({ content: `Halo <@${BUDI}> dan \uFDD0<@&${RINA}> @everyone` }, open());
    expect(sent.map((each) => each.content)).toEqual(["@Budi, sudah bisa.", "Halo dan everyone"]);
    expect(pinged).toEqual([[], []]);
  });

  it("answers a repeat with its first result, and goes out with names when the mention wouldn't fit", async () => {
    const { actions, sent, pinged } = named();
    const first = await actions.send({ content: "@Budi halo" }, open());
    expect(await actions.send({ content: "@Budi halo" }, open())).toBe(first);
    expect(sent).toHaveLength(1);
    const long = `@Rina ${"x".repeat(1_990)}`;
    await actions.send({ content: long }, open());
    expect([sent[1]?.content, pinged[1]]).toEqual([long, []]);
  });
});

describe("a delivery's channel", () => {
  it("lets one turn post in a channel at a time, and another channel meanwhile", async () => {
    const locks = createChannelLocks();
    const order: string[] = [];
    const lock = (channel: string) => (signal: AbortSignal) => locks.acquire(channel, signal);
    const outlet = (name: string): Outlet => ({
      send: async () => {
        order.push(name);
        return undefined;
      },
      attach: async () => undefined,
      react: async () => {},
    });
    const base = { targets: new Map(), answering: "1", heardAt: 0, current: () => true, links: LINKS, wait: async () => true };
    const first = createDelivery({ ...base, outlet: outlet("first"), lock: lock("c1") });
    const second = createDelivery({ ...base, outlet: outlet("second"), lock: lock("c1") });
    const elsewhere = createDelivery({ ...base, outlet: outlet("elsewhere"), lock: lock("c2") });
    await first.actions.send({ content: "Satu" }, open());
    const waiting = second.actions.send({ content: "Dua" }, open());
    await elsewhere.actions.send({ content: "Lain" }, open());
    await first.actions.send({ content: "Tiga" }, open());
    expect(order).toEqual(["first", "elsewhere", "first"]);
    first.close();
    await waiting;
    expect(order).toEqual(["first", "elsewhere", "first", "second"]);
  });

  it("reports a turn that stopped waiting for the channel as not sent", async () => {
    const locks = createChannelLocks();
    const held = await locks.acquire("c1", open());
    const controller = new AbortController();
    const { actions, sent } = setup({ lock: (signal) => locks.acquire("c1", signal) });
    const waiting = actions.send({ content: "Halo!" }, controller.signal);
    controller.abort();
    expect(await waiting).toEqual({ content: DELIVERY_TEXT.timedOut, error: true, end: true });
    expect(sent).toEqual([]);
    held();
  });
});

describe("sleep", () => {
  it("resolves true once the time is up, false as soon as it's aborted", async () => {
    expect(await sleep(1, open())).toBe(true);
    const controller = new AbortController();
    const cut = sleep(60_000, controller.signal);
    controller.abort();
    expect(await cut).toBe(false);
  });
});
