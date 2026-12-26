/**
 * Who a message of the model's own may tag (#298, ADR 0038): the people this turn shows it, by the
 * display name it sees. The model writes `@Name`; `mark` puts a stand-in there before the text is
 * cleaned, and delivery turns it into a mention, or back into the name, as the message goes out.
 * No Discord id of a member ever reaches the model.
 */

/** Different people one turn may tag, the creator among them; each once. */
export const TAGS_PER_TURN = 2;

/** Stand-ins, one character a person: Unicode keeps these for a program's own use, so no real text holds them. */
const FIRST_SLOT = 0xfdd0;
const SLOT_COUNT = 32;
export const SLOTS = "\uFDD0-\uFDEF";
const ANY_SLOT = new RegExp(`[${SLOTS}]`, "gu");

export interface Person {
  id: string;
  /** Their name as the prompt shows it in `dari="…"`. */
  name: string;
}

export interface RosterOptions {
  /** Everyone whose messages this turn shows, the asker included; never a bot. */
  people: readonly Person[];
  /** The one person who may go by a reserved name's creator. */
  creatorId?: string | undefined;
  /** Names only the bot and its creator go by: anyone else shown under one isn't tagged. */
  reserved: readonly string[];
  /** Names of people it doesn't show: `@Budi Santoso` isn't the Budi of this conversation. */
  others?: readonly string[];
  /** The text as cleaning leaves it: a name it changes, such as one with a link or `@everyone`, isn't tagged. */
  clean: (text: string) => string | undefined;
}

export interface Roster {
  /** Another name the turn came to show the model, as `read_recent_messages` does: it may be someone else's here too. */
  also(name: string, id: string | undefined): void;
  /** The model's text with a stand-in for each `@Name` of someone it may tag. */
  mark(text: string): string;
  /** Whom a stand-in stands for. */
  at(slot: string): Person | undefined;
}

/** Names that look alike compare equal: full-width letters, invisible characters and case. */
const fold = (name: string) => name.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "").toLowerCase().trim();

/** What the prompt itself writes for anyone: a masked mention, the bot, another bot. */
const PLACEHOLDERS = ["everyone", "here", "seseorang", "role", "channel", "kamu", "bot lain"];
/** Where a name is no tag, taken whole: code, a masked link, an address. */
const SKIPPED = ["```[\\s\\S]*?(?:```|$)", "(?<tick>`+)(?!`)[\\s\\S]*?(?<!`)\\k<tick>(?!`)", "\\[[^\\]\\n]*\\]\\([^)\\s]*\\)", "(?:[a-z][a-z\\d+.-]*:\\/\\/|www\\.)\\S+", "[\\w-]+(?:\\.[\\w-]+)+\\/\\S*"].join("|");
/** `@` starts a word, maybe in bold; so not in an email address or a path. */
const BEFORE = "(?<=(?:^|[\\s([{\"'“‘«,;])[*~|]*)";
/** The name ends its word: no letter, no `.ipb`, no ` (3)` of someone else after it. */
const AFTER = "(?![\\p{L}\\p{N}\\p{M}_\\u200D\\p{Emoji_Modifier}]|[.\\-@/:+&=#$%\\\\]+[\\p{L}\\p{N}_]|['’]\\p{L}{2}| \\(\\d+\\))";

export function createRoster({ people, creatorId, reserved, others = [], clean }: RosterOptions): Roster {
  const kept = new Set([...PLACEHOLDERS, ...reserved.map(fold)]);
  /** Every name shown, by how it compares; without an id, it's matched so no shorter name is, and never tagged. */
  const shown = new Map<string, { name: string; id: string | undefined }>();
  const slots: Person[] = [];

  const taggable = ({ id, name }: Person) => {
    const base = fold(name).replace(/ \(\d+\)$/, "");
    return !/^orang(?: \d+)?$/.test(base) && (id === creatorId || !kept.has(base)) && clean(`@${name}`) === `@${name}`;
  };
  const add = (name: string, id: string | undefined) => {
    const key = fold(name);
    if (!key) return;
    const known = shown.get(key);
    // One name for two people is nobody's.
    if (!known) shown.set(key, { name, id });
    else if (known.id !== id) known.id = undefined;
  };
  for (const person of people) add(person.name, taggable(person) ? person.id : undefined);

  function pattern(): RegExp {
    const keys = [...shown.keys()];
    const longer = others.filter((other) => {
      const key = fold(other);
      return !shown.has(key) && keys.some((name) => key.startsWith(name));
    });
    const names = [...[...shown.values()].map(({ name }) => name), ...longer].sort((a, b) => b.length - a.length).map((name) => name.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"));
    return new RegExp(`${SKIPPED}|${BEFORE}@(?<name>${names.join("|")})${AFTER}`, "giu");
  }

  return {
    also(name, id) {
      const known = shown.get(fold(name));
      add(name, known && known.id === id ? id : undefined);
    },

    mark(text) {
      const plain = text.replace(ANY_SLOT, "");
      if (!plain.includes("@") || shown.size === 0) return plain;
      return plain.replace(pattern(), (match: string, ...rest: unknown[]) => {
        const { name } = rest.at(-1) as { name?: string };
        const person = name === undefined ? undefined : shown.get(fold(name));
        if (!person?.id) return match;
        let slot = slots.findIndex(({ id }) => id === person.id);
        if (slot === -1 && slots.length < SLOT_COUNT) slot = slots.push({ id: person.id, name: person.name }) - 1;
        return slot === -1 ? match : String.fromCharCode(FIRST_SLOT + slot);
      });
    },

    at: (slot) => slots[slot.charCodeAt(0) - FIRST_SLOT],
  };
}
