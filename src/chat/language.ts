/**
 * Whether a message is written in English rather than Indonesian (#126), for the lines the
 * bot says without asking the model and the last line that asks for an English answer. A
 * count of common words, made strict so Indonesian chat never reads as English: loanwords
 * Indonesians use every day ("bro", "guys", "thanks", "hi") carry no weight, code, inline code
 * and links are left out, and English needs two function words and no Indonesian one.
 */

/** English function words: what an English sentence is built of, and Indonesian chat isn't. */
export const ENGLISH_WORDS: ReadonlySet<string> = new Set(
  "the a an is are was were am be been what where when why how who which can could would should will do does did you your yours i i'm im my me we our it it's its this that these those there here for with to of and or but have has had any anyone anybody someone about not don't dont isn't doesn't know need want get got just really".split(" "),
);
/** Common Indonesian words, any one of which makes a message Indonesian. */
export const INDONESIAN_WORDS: ReadonlySet<string> = new Set(
  "aku saya kamu kau lu lo gue gw apa apakah gimana bagaimana dong ya yg yang di ke dari nggak ngga gak ga tidak enggak bisa ini itu mau kapan kok sih nih ada dan untuk buat sama juga udah sudah belum mana siapa kenapa mengapa tolong makasih terima kasih halo hai wkwk deh lagi aja banget kalau kalo jadi tapi atau kak bang mas mbak selamat pagi siang sore malam oke mantap gas yuk".split(" "),
);

export function isEnglish(text: string): boolean {
  const prose = text
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/<[@#][!&]?\d+>/g, " ")
    .toLowerCase();
  const words = prose.match(/[a-z']+/g) ?? [];
  if (words.some((word) => INDONESIAN_WORDS.has(word))) return false;
  return words.filter((word) => ENGLISH_WORDS.has(word)).length >= 2;
}
