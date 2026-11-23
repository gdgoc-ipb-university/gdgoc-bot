/**
 * Whether a message is written in English rather than Indonesian (#126), for the lines the
 * bot says without asking the model. A plain count of common words: enough to choose a
 * fixed line, not to judge a language; the model follows the asker's language on its own.
 */

const ENGLISH = new Set(
  "the a an is are was were am be been what where when why how who which can could would should will do does did please thanks thank you your yours i i'm im my me we our it it's its this that these those there here for with to of and or but have has had any anyone anybody someone about hello hi hey yo sup guys bro lol ngl tbh just really know need want help get got not don't dont isn't doesn't".split(" "),
);
const INDONESIAN = new Set(
  "aku saya kamu kau lu lo gue gw apa apakah gimana bagaimana dong ya yg yang di ke dari nggak ngga gak ga tidak enggak bisa ini itu mau kapan kok sih nih ada dan untuk buat sama juga udah sudah belum mana siapa kenapa mengapa tolong makasih terima kasih halo hai wkwk deh lagi aja banget kalau kalo jadi tapi atau".split(" "),
);

export function isEnglish(text: string): boolean {
  const words = text.toLowerCase().replace(/<[@#][!&]?\d+>/g, " ").match(/[a-z']+/g) ?? [];
  let english = 0;
  let indonesian = 0;
  for (const word of words) {
    if (ENGLISH.has(word)) english++;
    if (INDONESIAN.has(word)) indonesian++;
  }
  return english > indonesian && (english >= 2 || indonesian === 0);
}
