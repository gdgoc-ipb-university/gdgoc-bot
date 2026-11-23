import { StickerFormatType } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { IMAGE_BYTES, IMAGE_LIMIT, fetchImages, mediaOf, placeholder, sized, withPlaceholders, type Media } from "./media.ts";

const attachment = (contentType: string, extra: Record<string, unknown> = {}) => ({
  contentType,
  url: "https://cdn.discordapp.com/attachments/1/2/a.png?ex=1",
  proxyURL: "https://media.discordapp.net/attachments/1/2/a.png?ex=1",
  width: 2048,
  height: 1024,
  ...extra,
});

/** Just the media parts of a message, as discord.js gives them. */
function message(parts: { attachments?: object[]; stickers?: object[]; embeds?: object[] }) {
  return {
    attachments: new Map((parts.attachments ?? []).map((each, index) => [String(index), each])),
    stickers: new Map((parts.stickers ?? []).map((each, index) => [String(index), each])),
    embeds: parts.embeds ?? [],
  } as never;
}

describe("mediaOf (#110)", () => {
  it("finds images, stickers, GIFs from the picker and videos; never a video's file", () => {
    const media = mediaOf(
      message({
        attachments: [attachment("image/png"), attachment("image/jpeg; charset=binary"), attachment("video/mp4"), attachment("application/pdf")],
        stickers: [
          { format: StickerFormatType.PNG, url: "https://cdn.discordapp.com/stickers/9.png", name: "Gogo senyum" },
          { format: StickerFormatType.Lottie, url: "https://cdn.discordapp.com/stickers/8.json", name: "Wumpus" },
        ],
        embeds: [
          { data: { type: "gifv" }, provider: { name: "Tenor" }, thumbnail: { url: "https://media.tenor.com/x.png", proxyURL: "https://images-ext-1.discordapp.net/external/x.png", width: 498, height: 280 } },
          { data: { type: "link" }, provider: { name: "YouTube" }, thumbnail: { url: "https://i.ytimg.com/x.jpg" } },
        ],
      }),
    );
    expect(media.map((each) => each.kind)).toEqual(["image", "image", "video", "sticker", "lottie", "gif"]);
    expect(media.find((each) => each.kind === "video")).toEqual({ kind: "video" });
    expect(media.at(-1)?.url).toBe("https://images-ext-1.discordapp.net/external/x.png");
  });

  it("stands in for each with a short placeholder", () => {
    const all: Media[] = [{ kind: "image" }, { kind: "sticker", name: "Gogo [senyum]" }, { kind: "lottie", name: "Wumpus" }, { kind: "gif" }, { kind: "video" }];
    expect(all.map(placeholder)).toEqual(["[gambar]", "[stiker: Gogo senyum]", "[stiker: Wumpus]", "[GIF]", "[video]"]);
    expect(withPlaceholders("lihat ini", [{ kind: "image" }])).toBe("lihat ini [gambar]");
    expect(withPlaceholders("", [{ kind: "gif" }])).toBe("[GIF]");
  });
});

describe("sized", () => {
  it("asks Discord's media proxy for a copy at most 1,024 pixels on its longest side", () => {
    expect(sized({ kind: "image", url: "https://media.discordapp.net/attachments/1/2/a.png?ex=1", width: 2048, height: 1024 })).toBe("https://media.discordapp.net/attachments/1/2/a.png?ex=1&width=1024&height=512");
    expect(sized({ kind: "image", url: "https://media.discordapp.net/a.png", width: 400, height: 300 })).toBe("https://media.discordapp.net/a.png?width=400&height=300");
    expect(sized({ kind: "sticker", url: "https://cdn.discordapp.com/stickers/9.png" })).toBe("https://cdn.discordapp.com/stickers/9.png?size=320");
    expect(sized({ kind: "video" })).toBeUndefined();
  });
});

describe("fetchImages", () => {
  const png = (bytes = 10) => new Response(new Uint8Array(bytes), { headers: { "content-type": "image/png" } });

  it("fetches at most IMAGE_LIMIT images as base64, skipping videos, failures, other types and oversized ones", async () => {
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      const link = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      if (link.includes("fail")) throw new Error("timeout");
      if (link.includes("html")) return new Response("<html>", { headers: { "content-type": "text/html" } });
      if (link.includes("huge")) return png(IMAGE_BYTES + 1);
      return png();
    });
    const media: Media[] = [
      { kind: "video" },
      { kind: "image", url: "https://media.discordapp.net/ok.png" },
      { kind: "image", url: "https://media.discordapp.net/fail.png" },
      { kind: "image", url: "https://media.discordapp.net/html.png" },
      { kind: "image", url: "https://media.discordapp.net/huge.png" },
      { kind: "gif", url: "https://media.discordapp.net/later.png" },
    ];
    const images = await fetchImages(media, fetcher);
    expect(images).toEqual([{ mediaType: "image/png", data: Buffer.from(new Uint8Array(10)).toString("base64") }]);
    expect(fetcher).toHaveBeenCalledTimes(IMAGE_LIMIT);
  });
});
