import { LINK, linksIn, trimLink, type Knowledge } from "./knowledge.ts";
import { DECISIONS, FLAG, INVITE_CODE, TEAM_CODE, type SiteData } from "./prompt.ts";

/** Under Discord's 2,000 characters, with room for a general answer's steps or code (#107). */
export const ANSWER_LIMIT = 1_500;

/** Sent instead of an answer that looks like it holds a flag or a Tech League code. */
export const WITHHELD = "Maaf, yang itu nggak bisa aku bagikan.";

/** Never publish half a program as if it were complete. */
export const INCOMPLETE_CODE = "Kodenya belum muat utuh. Coba minta satu bagian dulu ya.";

/**
 * Citation markup a model that has searched the web may write into its own words (#157), as
 * `<cite index="1-1">…</cite>`, sometimes with a parenthesis for the opening bracket: the words
 * stay, the markup goes.
 */
const CITE_MARKUP = /[<(]\/?cite\b[^<>()\n]*>/gi;

/** The tags of tool-call markup the model may write as text (#183), each with any namespace prefix. */
const MARKUP = "function_calls|invoke|parameter";
const opening = (names: string, attributes = "[^>]*") => `<(?:[\\w-]+:)?(?:${names})\\b${attributes}>`;
const closing = (names: string) => `<\\/(?:[\\w-]+:)?(?:${names})\\b[^>]*>`;
/** A written call, closed or cut off at the end: its opening tag's attributes, and its body. */
const WRITTEN_CALL = new RegExp(`${opening("invoke", "([^>]*)")}([\\s\\S]*?)(?:${closing("invoke")}|$)`, "gi");
/** Its `content` parameter, closed or cut off. */
const WRITTEN_CONTENT = new RegExp(`${opening("parameter", `[^>]*\\bname\\s*=\\s*["']content["'][^>]*`)}([\\s\\S]*?)(?:${closing("parameter")}|$)`, "i");
/** Any tag of that markup left over. */
const CALL_TAGS = new RegExp(`${opening(MARKUP)}|${closing(MARKUP)}`, "gi");

/**
 * The text without tool-call markup the model wrote instead of calling a tool (#183): a written
 * `send_message` keeps only its content, a written call to any other tool goes whole, its input
 * included, and any tag left over goes too.
 */
export function withoutCallMarkup(text: string): string {
  return text
    .replace(WRITTEN_CALL, (_, attributes: string, body: string) => {
      if (!/\bname\s*=\s*["']send_message["']/i.test(attributes)) return "";
      const content = WRITTEN_CONTENT.exec(body)?.[1]?.trim();
      return content ? `\n${content}\n` : "";
    })
    .replace(CALL_TAGS, "");
}

/** A triage decision tag the model put at the start of an answer, as `[balas]` (#171). */
const LEADING_DECISION = new RegExp(`^\\s*(?:${Object.values(DECISIONS).map((tag) => tag.replace(/[[\]]/g, "\\$&")).join("|")})\\s*`, "i");

/** Where answers may link: any page on the site's hosts, and exactly the other links the bot was given. */
export interface AllowedLinks {
  hosts: ReadonlySet<string>;
  links: ReadonlySet<string>;
  /** Public channels the answer may mention as `<#id>` (#128). */
  channels?: ReadonlySet<string>;
  /** People whose mention `<@id>` survives cleaning: only the creator (#155); anyone else is tagged by name (#298, `tags.ts`). */
  users?: ReadonlySet<string>;
  /**
   * The pages a web search or a page read brought back in this turn (#157), as `citedKey` gives
   * them: the links the answer may cite. One set per turn, which grows as results arrive.
   */
  cited?: ReadonlySet<string>;
}

/** A link as the turn's cited set holds it: without its fragment or a trailing slash, so the model may write it either way. */
export function citedKey(link: string): string {
  if (!URL.canParse(link)) return link;
  const url = new URL(link);
  url.hash = "";
  return normalize(url.href);
}

/** The site's own hosts are those of `SITE_URL` and of the knowledge's sources, such as Tech League's. */
export function allowedLinks(siteUrl: string, knowledge: Knowledge, site: SiteData | undefined, channels: readonly { id: string }[] = []): AllowedLinks {
  const hosts = new Set([new URL(siteUrl).host, ...knowledge.sections.map((section) => new URL(section.source).host)]);
  const given = [
    ...knowledge.links,
    ...(site?.programs.flatMap((program) => (program.url ? [program.url] : [])) ?? []),
    ...(site?.events.map((event) => event.url) ?? []),
  ];
  return { hosts, links: new Set(given.map(normalize)), channels: new Set(channels.map((channel) => channel.id)) };
}

export function normalize(link: string): string {
  return link.replace(/\/+$/, "");
}

/** The links outside code that cleaning would drop from an answer (#157), each once. */
export function droppedLinks(answer: string, allowed: AllowedLinks): string[] {
  const outside = answer.split(/```[\s\S]*?(?:```|$)/).join("\n");
  return [...new Set(linksIn(outside).filter((link) => !isAllowed(link, allowed)))];
}

export function isAllowed(link: string, allowed: AllowedLinks): boolean {
  if (!URL.canParse(link)) return false;
  const url = new URL(link);
  if (url.protocol !== "https:" || url.username || url.password) return false;
  return allowed.hosts.has(url.host) || allowed.links.has(normalize(link)) || allowed.cited?.has(citedKey(link)) === true;
}

/**
 * The model's answer as the bot may post it: no tool-call markup, no mentions or `@everyone`/`@here`, no link
 * the bot wasn't given, and no longer than `limit`, `ANSWER_LIMIT` for a whole answer. An
 * answer that looks like it holds a flag or a code is replaced as a whole. Undefined when
 * nothing is left.
 */
export function cleanAnswer(answer: string, allowed: AllowedLinks, limit = ANSWER_LIMIT): string | undefined {
  // Tool-call markup and a decision tag are never part of what members read (#171, #183).
  answer = withoutCallMarkup(answer).replace(LEADING_DECISION, "");
  // The same shapes the question is masked for; `search` ignores the patterns' `g` state.
  if ([FLAG, INVITE_CODE, TEAM_CODE].some((secret) => answer.search(secret) !== -1)) return WITHHELD;
  // Code blocks keep their spacing and characters; only the text around them is tidied (#107).
  const parts = answer.split(/(```[\s\S]*?(?:```|$))/);
  const lastBlock = parts.at(-2);
  if (lastBlock && (lastBlock.length < 6 || !lastBlock.endsWith("```"))) return INCOMPLETE_CODE;
  const text = parts
    .map((part, index) => (index % 2 === 1 ? stripMentions(part, () => "", () => false).replace(/@(everyone|here)\b/gi, "$1") : tidy(part, allowed)))
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    // A closing offer of help the instructions ask against, dropped when other words remain (#108).
    .replace(/(?<=\S[.!?)\]]?)\s*(?:(?:kalau|kalo|klo|jika) (?:masih |kamu |memang )?)?(?:Ada (?:lagi )?yang (?:bisa (?:aku|ku|saya|Gogo) ?bantu|mau (?:kamu )?(?:ditanya(?:kan)?|dibahas))|Ada pertanyaan lain)[^.!?\n]*[.!?]*\s*$/i, "")
    .trim();
  if (!text) return undefined;
  return text.length > limit ? cut(text, limit) : text;
}

/** Text outside code: no mentions or pings, no citation markup (#157), only allowed links, no em dashes, tidy spacing. */
function tidy(part: string, allowed: AllowedLinks): string {
  return stripMentions(part.replace(CITE_MARKUP, ""), (match, id) => (allowed.channels?.has(id) ? match : ""), (id) => allowed.users?.has(id) === true)
    // People and roles never; a channel only from the public list (#128).

    .replace(/@(everyone|here)\b/gi, "$1")
    // A masked link keeps its label, and its link only when allowed.
    .replace(/\[([^\]\n]+)\]\((\S+?)\)/g, (_, label: string, link: string) => (isAllowed(link, allowed) ? `[${label}](${link})` : label))
    .replace(LINK, (match) => {
      const link = trimLink(match);
      return (isAllowed(link, allowed) ? link : "") + match.slice(link.length);
    })
    .replace(/<\s*>|\(\s*\)/g, "")
    // The chapter's writing has no em dashes: one opening a line is a list mark, others a comma.
    .replace(/^[ \t]*—[ \t]*/gm, "- ")
    .replace(/,?[ \t]*—[ \t]*/g, ", ")
    .replace(/[ \t]+/g, " ")
    // A space before punctuation that ends a word, as after a removed link: never before a word that starts with a dot, as ".env" (#183).
    .replace(/ +([.,;:!?)])(?=$|[\s.,;:!?)\]*_~"'”’…])/g, "$1")
    .replace(/\( +/g, "(");
}

/** Drop surrounding prose before losing any code. Never manufacture an ending for a partial block. */
function cut(text: string, limit: number): string {
  const start = text.indexOf("```");
  if (start !== -1) {
    const end = text.lastIndexOf("```") + 3;
    if (end <= limit) return text.slice(0, end);
    return end - start <= limit ? text.slice(start, end) : INCOMPLETE_CODE;
  }
  const head = text.slice(0, limit - 1);
  const end = Math.max(head.lastIndexOf("\n"), head.lastIndexOf(". "));
  return `${(end > limit / 2 ? head.slice(0, end + 1) : head).trimEnd()}…`;
}

/**
 * Text without role mentions, with only the user mentions `person` allows (as `<@id>`) and the
 * channel mentions `keep` keeps, removed again until nothing changes: removing one can join
 * what's around it into another, as `<#<#222>999>` becomes `<#999>`, which the next pass removes too.
 */
function stripMentions(text: string, keep: (match: string, id: string) => string, person: (id: string) => boolean): string {
  let before: string;
  let after = text;
  do {
    before = after;
    after = before
      .replace(/<@&\d+>/g, "")
      .replace(/<@!?(\d+)>/g, (_, id: string) => (person(id) ? `<@${id}>` : ""))
      .replace(/<#(\d+)>/g, keep);
  } while (after !== before);
  return after;
}
