import { readFile, readdir } from "node:fs/promises";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

/** The repository's root, two levels up from both src/chat/ and dist/chat/. */
const ROOT = new URL("../../", import.meta.url);
const KNOWLEDGE_DIR = new URL("content/knowledge/", ROOT);

/**
 * Providers other than ExosAI get all of it, so it stays short: about 5,000 tokens. Raised from 10,000
 * for the website's how-to (#150), which covers every flow on the site; it sits in the cached
 * part of the instructions, read at a tenth of the price after the first request.
 */
export const KNOWLEDGE_LIMIT = 18_000;

/** A section of `content/knowledge/*.md`: what one public page says, and that page. */
export interface KnowledgeSection {
  title: string;
  /** The page it comes from, which answers link to. */
  source: string;
  text: string;
  /**
   * Set on a section about a flow only members can use (`Khusus member: …`): all that someone
   * without the Member role gets of it, so the detail never reaches their request (#150).
   */
  summary?: string;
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
  const knowledge = { sections, links: [...new Set(sections.flatMap((section) => [section.source, ...linksIn(section.text), ...linksIn(section.summary ?? "")]))] };
  // A member's request carries the most of it.
  const size = formatKnowledge(knowledge, true).length;
  if (size > KNOWLEDGE_LIMIT) throw new KnowledgeError(`the knowledge is ${size} characters, more than ${KNOWLEDGE_LIMIT}`);
  return knowledge;
}

const COMMENT = /<!--[^]*?-->/g;
const SOURCE = /^Sumber: (\S+)(?:\n|$)/;
const MEMBERS_ONLY = /^Khusus member:(.*)(?:\n|$)/;

/**
 * Splits a file into its `## ` sections. Each starts with a `Sumber: <https URL>` line
 * naming its page, then, on a section only members get in full, a `Khusus member: <summary>`
 * line; HTML comments are notes for maintainers and are dropped.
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
    const rest = body.slice(source[0].length);
    const members = MEMBERS_ONLY.exec(rest);
    const summary = members?.[1]?.trim();
    if (members && !summary) throw new KnowledgeError(`"${title}" has a "Khusus member:" line without a summary`);
    const text = (members ? rest.slice(members[0].length) : rest).trim();
    if (!text) throw new KnowledgeError(`"${title}" has nothing after its ${members ? "summary" : "source"}`);
    if (![...linksIn(text), ...linksIn(summary ?? "")].every(isHttps)) throw new KnowledgeError(`"${title}" has a link that isn't an https URL`);
    return { title, source: source[1], text, ...(summary ? { summary } : {}) };
  });
}

/** What marks a member-only section's title, for the model and for anyone reading the request. */
export const MEMBERS_MARK = "(khusus member)";

/** Filter before matching, so a guest can't even select a section by a members-only detail. */
export function visibleText(section: KnowledgeSection, member: boolean): string {
  return section.summary && !member ? section.summary : section.text;
}

/**
 * The knowledge as the model reads it: each section's title, source and text. For someone
 * without the Member role, a member-only section is its title, source and summary (#150).
 */
export function formatKnowledge(knowledge: Knowledge, member: boolean): string {
  return knowledge.sections
    .map((section) => `### ${section.title}${section.summary ? ` ${MEMBERS_MARK}` : ""}\nSumber: ${section.source}\n${visibleText(section, member)}`)
    .join("\n\n");
}

/** Whether any section is for members only. */
export const hasMemberSections = (knowledge: Knowledge): boolean => knowledge.sections.some((section) => section.summary !== undefined);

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
