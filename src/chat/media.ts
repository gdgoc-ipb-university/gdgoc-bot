import { EmbedType, StickerFormatType, type Message } from "discord.js";

/**
 * What the chat makes of a message's images, stickers, GIFs and videos (#110). Images of the
 * message being answered go to the model; everywhere else, a short placeholder stands in.
 * Nothing here is ever stored.
 */

/** Images one answer sends at most. */
export const IMAGE_LIMIT = 4;
/** The longest side of an image as sent, through Discord's media proxy. */
export const IMAGE_SIDE = 1_024;
/** The largest image sent, under Anthropic's 5 MB once in base64. */
export const IMAGE_BYTES = 3_750_000;
/** How long fetching one image may take. */
export const IMAGE_TIMEOUT_MS = 5_000;

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export type MediaKind = "image" | "sticker" | "gif" | "video" | "lottie";

export interface Media {
  kind: MediaKind;
  /** Where to fetch it; none for a video or a Lottie sticker, which are never sent. */
  url?: string;
  width?: number;
  height?: number;
  /** A sticker's name. */
  name?: string;
}

/** An image as the model takes it. */
export interface ImageInput {
  mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  /** Base64. */
  data: string;
}

type WithMedia = Pick<Message, "attachments" | "stickers" | "embeds">;

/** The message's images, stickers, GIFs from the picker and videos, in order. */
export function mediaOf(message: Partial<WithMedia>): Media[] {
  const media: Media[] = [];
  for (const attachment of message.attachments?.values() ?? []) {
    const type = attachment.contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
    if (IMAGE_TYPES.has(type)) media.push({ kind: "image", url: attachment.proxyURL || attachment.url, width: attachment.width ?? undefined, height: attachment.height ?? undefined });
    else if (type.startsWith("video/")) media.push({ kind: "video" });
  }
  for (const sticker of message.stickers?.values() ?? []) {
    if (sticker.format === StickerFormatType.Lottie) media.push({ kind: "lottie", name: sticker.name });
    else media.push({ kind: "sticker", url: sticker.url, name: sticker.name, width: 320, height: 320 });
  }
  for (const embed of message.embeds ?? []) {
    const provider = embed.provider?.name?.toLowerCase() ?? "";
    const picked = embed.data.type === EmbedType.GIFV || provider === "tenor" || provider === "giphy";
    // The picker's still preview, never its video.
    const still = embed.thumbnail;
    // Only Discord's proxy of it: the embed's own URL is the linked site's to choose.
    if (picked && still?.proxyURL) media.push({ kind: "gif", url: still.proxyURL, width: still.width ?? undefined, height: still.height ?? undefined });
  }
  return media;
}

/** The short text that stands in for a medium where the model doesn't get it. */
export function placeholder(media: Media): string {
  if (media.kind === "sticker" || media.kind === "lottie") return `[stiker: ${(media.name ?? "").replace(/[[\]\n]/g, "").slice(0, 32)}]`;
  return { image: "[gambar]", gif: "[GIF]", video: "[video]" }[media.kind];
}

/** The text with its media's placeholders after it. */
export function withPlaceholders(text: string, media: readonly Media[]): string {
  return [text, ...media.map(placeholder)].filter(Boolean).join(" ");
}

/**
 * Whether the bot may fetch it: https from Discord's CDN or media proxy only, never another
 * host, a bare IP or localhost, so a message can't make the bot fetch an address of its choosing.
 */
export function fromDiscord(link: string): boolean {
  if (!URL.canParse(link)) return false;
  const url = new URL(link);
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  return url.hostname === "cdn.discordapp.com" || url.hostname === "media.discordapp.net" || /^images-ext-\d+\.discordapp\.net$/.test(url.hostname);
}

/** A smaller copy through Discord's media proxy: the longest side at most `IMAGE_SIDE`. */
export function sized(media: Media): string | undefined {
  if (!media.url || !URL.canParse(media.url)) return undefined;
  const url = new URL(media.url);
  if (url.hostname === "cdn.discordapp.com" && url.pathname.startsWith("/stickers/")) {
    url.searchParams.set("size", "320");
    return url.toString();
  }
  if (url.hostname.endsWith("discordapp.net") && media.width && media.height) {
    const scale = Math.min(1, IMAGE_SIDE / Math.max(media.width, media.height));
    url.searchParams.set("width", String(Math.max(1, Math.round(media.width * scale))));
    url.searchParams.set("height", String(Math.max(1, Math.round(media.height * scale))));
  }
  return url.toString();
}

/**
 * Fetches the first `IMAGE_LIMIT` images, stickers and GIFs, small, for one request. One
 * that fails, isn't an image Anthropic takes, or is too large is skipped; nothing is kept.
 */
export async function fetchImages(media: readonly Media[], fetcher: typeof fetch = fetch): Promise<ImageInput[]> {
  const wanted = media.filter((each) => each.kind === "image" || each.kind === "sticker" || each.kind === "gif").slice(0, IMAGE_LIMIT);
  const fetched = await Promise.all(
    wanted.map(async (each): Promise<ImageInput | undefined> => {
      const url = sized(each);
      if (!url || !fromDiscord(url)) return undefined;
      try {
        // No redirects: one could lead anywhere.
        const response = await fetcher(url, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS), redirect: "error" });
        const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
        if (!response.ok || !IMAGE_TYPES.has(type)) return undefined;
        if (Number(response.headers.get("content-length") ?? 0) > IMAGE_BYTES) return undefined;
        const bytes = await readCapped(response, IMAGE_BYTES);
        if (!bytes || bytes.byteLength === 0) return undefined;
        return { mediaType: type as ImageInput["mediaType"], data: Buffer.from(bytes).toString("base64") };
      } catch {
        return undefined;
      }
    }),
  );
  return fetched.filter((image): image is ImageInput => image !== undefined);
}

/** The body, read until it passes `limit` bytes, when it stops; undefined then. */
async function readCapped(response: Response, limit: number): Promise<Uint8Array | undefined> {
  const reader = (response.body as ReadableStream<Uint8Array> | null)?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = (await reader.read()) as { done: boolean; value?: Uint8Array };
    if (done || !value) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
