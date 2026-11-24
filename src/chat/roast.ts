/**
 * A member asking Gogo to stop teasing them, or to start again (#127 review). Kept per person
 * in the store for `ROAST_OPT_OUT_MS`, checked before a taught rule's keyword brings Gogo in,
 * and told to the model with every answer to them.
 */

/** How long "jangan ledek aku" lasts, unless they take it back. */
export const ROAST_OPT_OUT_MS = 90 * 24 * 60 * 60_000;

const ME = String.raw`(?:aku|gue|gw|saya|ku)`;
const TEASE = String.raw`(?:ledek|ngeledek|ejek|ngejek|katain|ngatain|roasting|roast|ngeroast|jailin)(?:in)?`;
const OFF = new RegExp(
  String.raw`\b(?:jangan|stop|berhenti|udah(?:an)?|gak usah|nggak usah)\s+(?:${TEASE})\s+${ME}\b|\b(?:stop|quit|no more|don'?t)\s+(?:roasting|teasing|making fun of|roast|tease)\s+me\b`,
  "iu",
);
const ON = new RegExp(String.raw`\b(?:boleh|silakan|gapapa)\s+(?:${TEASE})\s+${ME}\s+lagi\b|\b(?:you can|feel free to)\s+(?:roast|tease)\s+me\s+again\b`, "iu");

/** Whether a message asks Gogo to stop teasing its writer ("off"), to start again ("on"), or neither. */
export function roastWish(text: string): "off" | "on" | undefined {
  if (ON.test(text)) return "on";
  if (OFF.test(text)) return "off";
  return undefined;
}
