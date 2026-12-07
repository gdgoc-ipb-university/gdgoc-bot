import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { ButtonStyle, ComponentType, type APIButtonComponentWithCustomId, type APIButtonComponentWithURL, type APIEmbed } from "discord.js";
import { REFERENCES, type References } from "./references.ts";

/**
 * Discord's limits on a message's embeds. String length counts UTF-16 units, which is
 * never less than what Discord counts, so a post that fits here fits there.
 */
export const LIMITS = { embeds: 10, characters: 6000, title: 256, description: 4096, buttons: 5, label: 80, url: 512 } as const;

/** The Google accents from the chapter's design guidelines, by the names the front matter uses. */
export const COLORS: Readonly<Record<string, number>> = { blue: 0x4285f4, red: 0xea4335, yellow: 0xfbbc05, green: 0x34a853 };

/** The repository's root, which is two levels up from both src/posts/ and dist/posts/. */
const ROOT = new URL("../../", import.meta.url);
const CONTENT = new URL("content/posts/", ROOT);

/** Anything shaped like a placeholder, so a typo in the kind fails too instead of showing braces. */
const PLACEHOLDER = /\{([a-z]+):([^{}\n]*)\}/g;
const FRONT_MATTER = /^---\n([^]*?)\n---\n/;
/** A line that opens or closes a fenced code block, as CommonMark reads one: three or more ` or ~. */
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** A plain file name next to the post, so the banner can't come from anywhere else. */
const IMAGE = /^[\w-]+\.(?:png|jpe?g|gif|webp)$/;

/** The post can't be sent as it is. Fixed in the file, not by retrying. */
export class PostError extends Error {
  override name = "PostError";
}

/** A link, or a button the bot answers, under the post's last message. */
export type PostButton = APIButtonComponentWithURL | APIButtonComponentWithCustomId;

/** A post as the bot sends it: one list of embeds per message, the banner to upload with the first, and the buttons under the last. */
export interface Post {
  messages: APIEmbed[][];
  banner: { name: string; data: Buffer; sha256: string };
  buttons: PostButton[];
}

/** Reads `content/posts/<name>.md` and its banner. An error names the file. */
export async function readPost(name: string, references = REFERENCES, dir = CONTENT): Promise<Post> {
  const file = new URL(`${name}.md`, dir);
  try {
    const { banner, messages, buttons } = renderPost(await readFile(file, "utf8"), references);
    const data = await readFile(new URL(banner, dir)).catch((error: unknown) => {
      throw (error as { code?: unknown }).code === "ENOENT" ? new PostError(`its banner ${banner} is missing`) : error;
    });
    return { messages, banner: { name: banner, data, sha256: createHash("sha256").update(data).digest("hex") }, buttons };
  } catch (error) {
    if (error instanceof PostError) error.message = `${relative(fileURLToPath(ROOT), fileURLToPath(file))}: ${error.message}`;
    throw error;
  }
}

/**
 * Turns the front matter and each `## ` section into embeds: the banner first, in the
 * first section's color, then one per section with its heading as the title. Each
 * `button:` line in the front matter becomes a button, in order.
 */
export function renderPost(
  markdown: string,
  references: References = REFERENCES,
): { banner: string; messages: APIEmbed[][]; buttons: PostButton[] } {
  const text = markdown.replace(/\r\n?/g, "\n");
  const frontMatter = FRONT_MATTER.exec(text);
  if (!frontMatter) throw new PostError("it doesn't start with front matter between --- lines");
  const { banner, colors, buttonLines } = parseFrontMatter(frontMatter[1] ?? "");
  const buttons = buttonLines.map((line) => parseButton(line, references));
  if (buttons.length > LIMITS.buttons) throw new PostError(`it has ${buttons.length} buttons; a message holds ${LIMITS.buttons}`);

  const [before = "", ...parts] = splitSections(resolvePlaceholders(text.slice(frontMatter[0].length), references));
  if (before.trim()) throw new PostError("it has text before its first ## heading, which no card would show");
  if (parts.length === 0) throw new PostError("it has no ## sections");
  if (colors.length !== parts.length) {
    throw new PostError(`its front matter lists ${colors.length} colors for ${parts.length} sections`);
  }

  const sections = parts.map((part, i): APIEmbed => {
    const [heading = "", ...body] = part.split("\n");
    const title = heading.trim();
    const description = body.join("\n").trim();
    if (!title) throw new PostError(`section ${i + 1} has no title`);
    if (title.length > LIMITS.title) throw new PostError(`the title "${title}" is over ${LIMITS.title} characters`);
    if (description.length > LIMITS.description) {
      throw new PostError(`the section "${title}" is over ${LIMITS.description} characters`);
    }
    return { title, ...(description && { description }), color: colors[i] };
  });
  const cover: APIEmbed = { color: colors[0], image: { url: `attachment://${banner}` } };
  return { banner, messages: splitMessages([cover, ...sections]), buttons };
}

/**
 * One message when the embeds fit. Otherwise as many whole sections in each message as
 * fit, in order. A section always fits on its own, since a title and a description
 * together stay under a message's characters.
 */
export function splitMessages(embeds: readonly APIEmbed[]): APIEmbed[][] {
  const messages: APIEmbed[][] = [];
  let characters = 0;
  for (const embed of embeds) {
    const length = (embed.title?.length ?? 0) + (embed.description?.length ?? 0);
    const current = messages.at(-1);
    if (current && current.length < LIMITS.embeds && characters + length <= LIMITS.characters) {
      current.push(embed);
      characters += length;
    } else {
      messages.push([embed]);
      characters = length;
    }
  }
  return messages;
}

/**
 * Splits the text before each `## ` heading, the text before the first heading first and
 * then each section starting with its title. A fenced code block stays whole: a line
 * inside one is code, whatever it starts with.
 */
function splitSections(text: string): string[] {
  let current: string[] = [];
  const parts = [current];
  let fence: string | undefined;
  for (const line of text.split("\n")) {
    if (fence === undefined && line.startsWith("## ")) {
      current = [line.slice(3)];
      parts.push(current);
      continue;
    }
    const marker = FENCE.exec(line)?.[1];
    if (fence === undefined) fence = marker;
    // Closed by a line of only the same character, at least as many of it.
    else if (line.trim() === marker && marker.startsWith(fence)) fence = undefined;
    current.push(line);
  }
  if (fence !== undefined) throw new PostError(`it has a ${fence} code block that isn't closed`);
  return parts.map((lines) => lines.join("\n"));
}

function parseFrontMatter(block: string) {
  const fields = new Map<string, string>();
  const buttonLines: string[] = [];
  for (const line of block.split("\n").filter((line) => line.trim())) {
    const field = /^(\w+):(.*)$/.exec(line);
    if (!field?.[1] || !["banner", "colors", "button"].includes(field[1])) {
      throw new PostError(
        `its front matter line "${line}" isn't "banner: <file>", "colors: <one per section>" or "button: <label> | <link or {action:<key>}>"`,
      );
    }
    if (field[1] === "button") buttonLines.push(field[2]?.trim() ?? "");
    else fields.set(field[1], field[2]?.trim() ?? "");
  }

  const banner = fields.get("banner") ?? "";
  if (!IMAGE.test(banner)) throw new PostError(`its banner "${banner}" isn't an image file name next to the post`);
  const names = (fields.get("colors") ?? "")
    .split(",")
    .map((color) => color.trim())
    .filter(Boolean);
  const unknown = names.filter((color) => !Object.hasOwn(COLORS, color));
  if (unknown.length > 0) {
    throw new PostError(`unknown colors: ${unknown.join(", ")}; the colors are ${Object.keys(COLORS).join(", ")}`);
  }
  return { banner, colors: names.map((color) => COLORS[color]), buttonLines };
}

/** `<label> | https://…` is a link; `<label> | {action:<key>}` a button the bot answers, by its custom id in the references. */
function parseButton(line: string, references: References): PostButton {
  const [label = "", target = "", ...rest] = line.split("|").map((part) => part.trim());
  if (!label || !target || rest.length > 0) throw new PostError(`its button "${line}" isn't "<label> | <link or {action:<key>}>"`);
  if (label.length > LIMITS.label) throw new PostError(`the button label "${label}" is over ${LIMITS.label} characters`);
  const action = /^\{action:([^{}]+)\}$/.exec(target)?.[1];
  if (action !== undefined) {
    const customId = Object.hasOwn(references.action ?? {}, action) ? references.action?.[action] : undefined;
    if (!customId) throw new PostError(`unknown button action: ${target}`);
    return { type: ComponentType.Button, style: ButtonStyle.Primary, label, custom_id: customId };
  }
  const url = URL.canParse(target) ? new URL(target) : undefined;
  if (url?.protocol !== "https:" || target.length > LIMITS.url) {
    throw new PostError(`the button "${label}" doesn't link to an https URL of at most ${LIMITS.url} characters`);
  }
  return { type: ComponentType.Button, style: ButtonStyle.Link, label, url: target };
}

function resolvePlaceholders(text: string, references: References): string {
  const unknown = new Set<string>();
  const resolved = text.replace(PLACEHOLDER, (match, kind: string, key: string) => {
    if (kind === "channel" && Object.hasOwn(references.channel, key)) return `<#${references.channel[key]}>`;
    if (kind === "role" && Object.hasOwn(references.role, key)) return `<@&${references.role[key]}>`;
    unknown.add(match);
    return match;
  });
  if (unknown.size > 0) throw new PostError(`unknown placeholders: ${[...unknown].join(", ")}`);
  return resolved;
}
