import { readFile, readdir } from "node:fs/promises";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

/** The repository's root, two levels up from both src/chat/ and dist/chat/. */
const ROOT = new URL("../../", import.meta.url);
const KNOWLEDGE_DIR = new URL("content/knowledge/", ROOT);

/** All of it goes into every request, so it stays short: about 2,500 tokens. */
export const KNOWLEDGE_LIMIT = 10_000;

/** A section of `content/knowledge/*.md`: what one public page says, and that page. */
export interface KnowledgeSection {
  title: string;
  /** The page it comes from, which answers link to. */
  source: string;
  text: string;
}

export interface Knowledge {
  sections: readonly KnowledgeSection[];
  /** Every link in it, the sources included: answers may link to these. */
  links: readonly string[];
}

/** A knowledge file breaks the format. Fixed in the file, not by retrying. */
export class KnowledgeError extends Error {
  override name = "KnowledgeError";
}

/** Reads every `.md` file in `content/knowledge/`, in name order. An error names the file. */
export async function readKnowledge(dir = KNOWLEDGE_DIR): Promise<Knowledge> {
  const names = (await readdir(dir)).filter((name) => name.endsWith(".md")).sort();
  const sections: KnowledgeSection[] = [];
  for (const name of names) {
    const file = new URL(name, dir);
    try {
      sections.push(...parseKnowledge(await readFile(file, "utf8")));
    } catch (error) {
      if (error instanceof KnowledgeError) error.message = `${relative(fileURLToPath(ROOT), fileURLToPath(file))}: ${error.message}`;
      throw error;
    }
  }
  if (sections.length === 0) throw new KnowledgeError("there is no knowledge: content/knowledge/ has no sections");
  const knowledge = { sections, links: [...new Set(sections.flatMap((section) => [section.source, ...linksIn(section.text)]))] };
  const size = formatKnowledge(knowledge).length;
  if (size > KNOWLEDGE_LIMIT) throw new KnowledgeError(`the knowledge is ${size} characters, more than ${KNOWLEDGE_LIMIT}`);
  return knowledge;
}

const COMMENT = /<!--[^]*?-->/g;
const SOURCE = /^Sumber: (\S+)(?:\n|$)/;

/**
 * Splits a file into its `## ` sections. Each starts with a `Sumber: <https URL>` line
 * naming its page; HTML comments are notes for maintainers and are dropped.
 */
export function parseKnowledge(markdown: string): KnowledgeSection[] {
  const [before = "", ...parts] = markdown.replace(/\r\n?/g, "\n").replace(COMMENT, "").split(/^## /m);
  if (before.trim()) throw new KnowledgeError("it has text before its first ## section");
  if (parts.length === 0) throw new KnowledgeError("it has no ## sections");
  return parts.map((part) => {
    const newline = part.indexOf("\n");
    const title = (newline === -1 ? part : part.slice(0, newline)).trim();
    const body = newline === -1 ? "" : part.slice(newline + 1).trim();
    const source = SOURCE.exec(body);
    if (!source?.[1]) throw new KnowledgeError(`"${title}" doesn't start with a "Sumber: <URL>" line`);
    if (!isHttps(source[1])) throw new KnowledgeError(`"${title}" has a source that isn't an https URL`);
    const text = body.slice(source[0].length).trim();
    if (!text) throw new KnowledgeError(`"${title}" has nothing after its source`);
    if (!linksIn(text).every(isHttps)) throw new KnowledgeError(`"${title}" has a link that isn't an https URL`);
    return { title, source: source[1], text };
  });
}

/** The knowledge as the model reads it: each section's title, source and text. */
export function formatKnowledge(knowledge: Knowledge): string {
  return knowledge.sections.map(({ title, source, text }) => `### ${title}\nSumber: ${source}\n${text}`).join("\n\n");
}

/** Anything that looks like a link. `trimLink` drops the punctuation that usually follows one in a sentence. */
export const LINK = /\bhttps?:\/\/[^\s<>()[\]{}"'`]+/gi;

export function trimLink(match: string): string {
  return match.replace(/[.,;:!?*_~]+$/, "");
}

export function linksIn(text: string): string[] {
  return [...text.matchAll(LINK)].map(([match]) => trimLink(match));
}

function isHttps(link: string): boolean {
  return URL.canParse(link) && new URL(link).protocol === "https:";
}
