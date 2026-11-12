/**
 * Runs the chat's eval set (src/chat/test-eval.ts) against Gemini: `pnpm eval:chat`,
 * or `pnpm eval:chat <case id>…` for some of it. It needs GEMINI_API_KEY, and reads
 * GEMINI_MODEL and GEMINI_THINKING_LEVEL to try others. Each case goes through the whole
 * chat, as a DM or in a channel, with the site's data fixed; earlier exchanges of a
 * follow-up have fixed answers. About 30 requests, spaced to stay under the free tier's
 * per-minute quota, so it takes about four minutes. Exits 1 when a case fails.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { createGemini } from "../src/chat/gemini.ts";
import { readKnowledge } from "../src/chat/knowledge.ts";
import { EVAL_CASES, runEvalCase } from "../src/chat/test-eval.ts";
import { DEFAULT_GEMINI_MODEL, DEFAULT_GEMINI_THINKING_LEVEL, THINKING_LEVELS, isThinkingLevel } from "../src/config.ts";

/** Under 10 requests a minute. */
const SPACING_MS = 7_000;

const apiKey = process.env.GEMINI_API_KEY?.trim();
if (!apiKey) {
  console.error("GEMINI_API_KEY is not set. Put it in .env, or pass the bot's environment file with --env-file.");
  process.exit(2);
}
const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
const thinkingLevel = process.env.GEMINI_THINKING_LEVEL?.trim().toLowerCase() || DEFAULT_GEMINI_THINKING_LEVEL;
if (!isThinkingLevel(thinkingLevel)) {
  console.error(`GEMINI_THINKING_LEVEL is not one of ${THINKING_LEVELS.join(", ")}.`);
  process.exit(2);
}
const only = process.argv.slice(2);
const unknown = only.filter((id) => !EVAL_CASES.some((evalCase) => evalCase.id === id));
if (unknown.length > 0) {
  console.error(`No eval case ${unknown.join(", ")}. The cases are: ${EVAL_CASES.map((evalCase) => evalCase.id).join(", ")}`);
  process.exit(2);
}
const cases = only.length > 0 ? EVAL_CASES.filter((evalCase) => only.includes(evalCase.id)) : EVAL_CASES;

const knowledge = await readKnowledge();
const gemini = createGemini({ apiKey, model, thinkingLevel });
const oneLine = (text: string) => text.replaceAll("\n", " / ");
let passed = 0;
let ran = 0;

console.log(`Running ${cases.length} cases against ${model}, thinking at ${thinkingLevel}.\n`);
for (const [index, evalCase] of cases.entries()) {
  if (index > 0) await sleep(SPACING_MS);
  const result = await runEvalCase(evalCase, gemini, knowledge);
  ran++;
  if (result.problems.length === 0) passed++;
  console.log(`${result.problems.length === 0 ? "PASS" : "FAIL"} ${evalCase.id} (${evalCase.expect})`);
  for (const exchange of evalCase.before ?? []) console.log(`  ${exchange.byOther ? "Q by someone else" : "Q before"}: ${oneLine(exchange.question)}`);
  console.log(`  Q: ${oneLine(evalCase.question)}`);
  console.log(`  A: ${oneLine(result.answer ?? "(no reply)")}`);
  if (result.raw !== undefined && result.raw !== result.answer) console.log(`  (model: ${oneLine(result.raw)})`);
  for (const problem of result.problems) console.log(`  ! ${problem}`);
  if (result.problems.some((problem) => problem.endsWith(": quota"))) {
    console.log("\nGemini answered 429: the free tier's quota is spent for now. Stopping; try again later.");
    break;
  }
}

console.log(`\n${passed}/${ran} passed with ${model} at ${thinkingLevel}${ran < cases.length ? `, ${cases.length - ran} not run` : ""}.`);
process.exitCode = passed === cases.length ? 0 : 1;
