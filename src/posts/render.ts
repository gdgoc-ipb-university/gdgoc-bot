import { readFile } from "node:fs/promises";
import { REFERENCES, type References } from "./references.ts";

/**
 * Discord's limit on a message's text. String length counts UTF-16 units, which is never
 * less than what Discord counts, so a message that fits here fits there.
 */
export const MESSAGE_LIMIT = 2000;

/** The post files, at the repository's root, which is one level up from both src/ and dist/. */
const CONTENT = new URL("../../content/posts/", import.meta.url);

/** Anything shaped like a placeholder, so a typo in the kind fails too instead of showing braces. */
const PLACEHOLDER = /\{([a-z]+):([^{}\n]*)\}/g;
const HEADING = /^#{1,3} /gm;

/** The post's text can't be sent as it is. Fixed in the file, not by retrying. */
export class PostError extends Error {
  override name = "PostError";
}

/** Reads `content/posts/<name>.md` and renders it into the messages to send. */
export async function readPost(name: string, references = REFERENCES): Promise<string[]> {
  return renderPost(await readFile(new URL(`${name}.md`, CONTENT), "utf8"), references);
}

/** Resolves the placeholders and splits the text into messages. */
export function renderPost(markdown: string, references: References = REFERENCES): string[] {
  const unknown = new Set<string>();
  const text = markdown.replace(/\r\n?/g, "\n").replace(PLACEHOLDER, (match, kind: string, key: string) => {
    if (kind === "channel" && Object.hasOwn(references.channel, key)) return `<#${references.channel[key]}>`;
    if (kind === "role" && Object.hasOwn(references.role, key)) return `<@&${references.role[key]}>`;
    unknown.add(match);
    return match;
  });
  if (unknown.size > 0) throw new PostError(`unknown placeholders: ${[...unknown].join(", ")}`);
  return splitMessages(text);
}

/**
 * One message when the text fits. Otherwise it is cut before headings, with as many
 * whole sections in each message as fit, so the messages read in order as one post.
 */
export function splitMessages(text: string, limit = MESSAGE_LIMIT): string[] {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return [trimmed];

  const starts = [0, ...[...trimmed.matchAll(HEADING)].map((match) => match.index).filter((index) => index > 0)];
  const messages: string[] = [];
  let current = "";
  for (const [i, start] of starts.entries()) {
    const section = trimmed.slice(start, starts[i + 1]);
    if (current && (current + section).trim().length > limit) {
      messages.push(current.trim());
      current = "";
    }
    current += section;
  }
  messages.push(current.trim());

  const tooLong = messages.find((message) => message.length > limit);
  if (tooLong) {
    throw new PostError(`the section from "${tooLong.split("\n")[0]}" is over ${limit} characters; add a heading to split it`);
  }
  return messages;
}
