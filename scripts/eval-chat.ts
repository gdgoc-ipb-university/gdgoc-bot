/**
 * Runs the chat's eval set (src/chat/test-eval.ts) against the provider in CHAT_PROVIDER:
 * `pnpm eval:chat`, `pnpm eval:chat <case id>…` for some of it, or `pnpm eval:chat follow-`
 * for every case whose id starts so. `--model <id>` runs one model alone, to compare them.
 * ExosAI runs on its fixed free model without hosted web search. It needs EXOSAI_API_KEY.
 * Otherwise use ANTHROPIC_API_KEY, OPENROUTER_API_KEY or GEMINI_API_KEY, or with
 * ChatGPT the sign-in at CHATGPT_AUTH_FILE and CHATGPT_MODEL (#211), and reads the models and
 * CHAT_THINKING_LEVEL (or GEMINI_THINKING_LEVEL) as the bot does; a ChatGPT run spends the plan's usage. With Anthropic
 * it prints the tokens and what the run cost at the price of each model that answered. Each case goes through the whole chat, as a DM
 * or in a channel, with the site's data fixed; earlier exchanges of a follow-up have fixed
 * answers. Cases are spaced 7 seconds apart and may take several requests. Exits 1 when a case fails.
 * Hermes (#236) needs HERMES_API_KEY, HERMES_BRIDGE_SECRET and EXOSAI_API_KEY, and listens on
 * HERMES_BRIDGE_PORT for its plugin's calls as the bot does, so the bot on the same host is stopped first.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { readKnowledge } from "../src/chat/knowledge.ts";
import { freeRequestsLeft } from "../src/chat/openrouter.ts";
import { costMicroUsd } from "../src/chat/cost.ts";
import { createBridge } from "../src/chat/bridge.ts";
import { createChatModel } from "../src/chat/start.ts";
import { createLogger } from "../src/log.ts";
import { createSiteApi } from "../src/site/api.ts";
import { EVAL_CASES, decisionTag, evalArgs, runEvalCase, selectCases, summarize, type EvalResult } from "../src/chat/test-eval.ts";
import {
  CHAT_PROVIDERS,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_ANTHROPIC_THINKING_LEVEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GEMINI_THINKING_LEVEL,
  DEFAULT_HERMES_API_URL,
  DEFAULT_HERMES_BRIDGE_PORT,
  DEFAULT_OPENROUTER_MODELS,
  EXOSAI_MODEL,
  THINKING_LEVELS,
  isFreeModel,
  isThinkingLevel,
  exosaiShaped,
  usesTools,
  type ChatProvider,
} from "../src/config.ts";

/** Under 10 requests a minute: Gemini's free tier, and OpenRouter's 20 for free models. */
const SPACING_MS = 7_000;

const fail = (message: string): never => {
  console.error(message);
  process.exit(2);
};
const env = (name: string) => process.env[name]?.trim() || undefined;
const provider = (env("CHAT_PROVIDER")?.toLowerCase() ?? "gemini") as ChatProvider;
if (!CHAT_PROVIDERS.includes(provider)) fail(`CHAT_PROVIDER is not one of ${CHAT_PROVIDERS.join(", ")}.`);
// ChatGPT signs in instead (#211): what it can't run without is its model.
const keyName = { anthropic: "ANTHROPIC_API_KEY", openrouter: "OPENROUTER_API_KEY", chatgpt: "CHATGPT_MODEL", gemini: "GEMINI_API_KEY", exosai: "EXOSAI_API_KEY", hermes: "HERMES_API_KEY" }[provider];
const credential = env(keyName) ?? fail(`${keyName} is not set. Put it in .env, or pass the bot's environment file with --env-file.`);
const apiKey = provider === "chatgpt" ? "" : credential;
const thinkingName = env("CHAT_THINKING_LEVEL") !== undefined ? "CHAT_THINKING_LEVEL" : "GEMINI_THINKING_LEVEL";
const thinkingLevel = exosaiShaped(provider) ? "auto" : env(thinkingName)?.toLowerCase() ?? (provider === "anthropic" ? DEFAULT_ANTHROPIC_THINKING_LEVEL : DEFAULT_GEMINI_THINKING_LEVEL);
if (!isThinkingLevel(thinkingLevel)) fail(`${thinkingName} is not one of ${THINKING_LEVELS.join(", ")}.`);

const args = evalArgs(process.argv.slice(2));
const configured =
  provider === "openrouter"
    ? (env("OPENROUTER_MODELS")?.split(",").map((id) => id.trim()).filter(Boolean) ?? DEFAULT_OPENROUTER_MODELS)
    : provider === "anthropic"
      ? [env("ANTHROPIC_MODEL") ?? DEFAULT_ANTHROPIC_MODEL]
      : provider === "chatgpt"
        ? [credential]
        : provider === "exosai"
          ? [EXOSAI_MODEL]
          : provider === "hermes"
            ? []
            : [env("GEMINI_MODEL") ?? DEFAULT_GEMINI_MODEL];
// One model to compare it with others, or the configured order with its fallbacks.
const models = args.model ? [args.model] : configured;
if (provider === "openrouter" && !models.every(isFreeModel)) fail("Only free OpenRouter models: ending in :free, or openrouter/free.");
if (provider === "exosai" && models[0] !== EXOSAI_MODEL) fail(`ExosAI only supports ${EXOSAI_MODEL}.`);
// The web cases assume hosted search is available to members. general-current tests the no-web answer.
// Image and Hermes web search cases run offline only, against a stub: each spends the Codex seat's limits (#253, #271).
const available = EVAL_CASES.filter((c) => !(exosaiShaped(provider) && c.id.startsWith("web-")) && (!c.requiresVision || usesTools(provider)) && !c.images && !c.searches);
let cases: readonly (typeof EVAL_CASES)[number][] = [];
try {
  cases = selectCases(args.cases, available);
} catch (error) {
  fail(`${(error as Error).message}. The cases are: ${available.map((evalCase) => evalCase.id).join(", ")}`);
}

const knowledge = await readKnowledge();
// The memory cases search a real deployment with EVAL_SITE_SEARCH=live, SITE_API_URL and SITE_API_KEY (#159).
const siteUrl = env("SITE_API_URL"), siteKey = env("SITE_API_KEY");
if (env("EVAL_SITE_SEARCH") === "live" && !(siteUrl && siteKey)) fail("EVAL_SITE_SEARCH=live needs SITE_API_URL and SITE_API_KEY.");
const searched = env("EVAL_SITE_SEARCH") === "live" && siteUrl && siteKey ? createSiteApi({ url: siteUrl, key: siteKey }) : undefined;
const live = searched ? { searchMemory: (query: string, limit?: number) => searched.searchMemory(query, limit) } : {};
if (live.searchMemory) console.log(`Memory searches go to ${new URL(siteUrl!).host}.`);
// Hermes's plugin calls back on the bot's port (#234): the eval answers there itself.
const hermes =
  provider === "hermes"
    ? {
        url: env("HERMES_API_URL") ?? DEFAULT_HERMES_API_URL,
        bridgePort: Number(env("HERMES_BRIDGE_PORT") ?? DEFAULT_HERMES_BRIDGE_PORT),
        bridgeSecret: env("HERMES_BRIDGE_SECRET") ?? fail("HERMES_BRIDGE_SECRET is not set."),
        fallbackKey: env("EXOSAI_API_KEY") ?? fail("EXOSAI_API_KEY is not set: ExosAI answers when Hermes can't."),
        // The live eval makes no images: they wait for the Codex sign-in (#252).
        imageDailyLimit: 0,
      }
    : undefined;
const log = createLogger({ level: "warn" });
const bridge = hermes && createBridge({ secret: hermes.bridgeSecret, log });
if (hermes && bridge) await bridge.listen(hermes.bridgePort).catch(() => fail(`Port ${hermes.bridgePort} is taken: stop the bot first, it answers Hermes's tool calls there.`));
const asked = createChatModel({ provider, apiKey, authFile: env("CHATGPT_AUTH_FILE"), models, thinkingLevel: thinkingLevel as (typeof THINKING_LEVELS)[number], hermes }, undefined, bridge && { bridge, log });
// Counts the tokens of every answer and every triage apart, for what each costs.
const tallies = () => ({ requests: 0, rounds: 0, prompt: 0, cacheRead: 0, cacheWrite: 0, output: 0, microUsd: 0, ms: 0, times: [] as number[] });
const spent = { answers: tallies(), triage: tallies() };
const model: typeof asked = {
  async answer(request, options) {
    const startedAt = Date.now();
    const answer = await asked.answer(request, options);
    const tally = request.brief ? spent.triage : spent.answers;
    tally.requests++;
    tally.rounds += answer.requests ?? 1;
    tally.ms += Date.now() - startedAt;
    tally.times.push(Date.now() - startedAt);
    tally.prompt += answer.promptTokens ?? 0;
    tally.cacheRead += answer.cacheReadTokens ?? 0;
    tally.cacheWrite += answer.cacheWriteTokens ?? 0;
    tally.output += (answer.answerTokens ?? 0) + (answer.thoughtTokens ?? 0);
    if (provider === "anthropic") tally.microUsd += costMicroUsd(answer);
    return answer;
  },
};
/** The value at fraction `at` of the sorted times, such as 0.5 for the median. */
const percentile = (times: readonly number[], at: number) => {
  const sorted = times.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(at * sorted.length) - 1)] ?? 0;
};
/** Per case, the time its message spent in requests, triage and the answer together; earlier exchanges have fixed answers. */
const perCase: number[] = [];
/** What the tokens cost at the price of each model that answered, the cached ones at theirs. */
const usd = (tally: ReturnType<typeof tallies>) => tally.microUsd / 1e6;
const oneLine = (text: string) => text.replaceAll("\n", " / ");
const results: EvalResult[] = [];
const named = `${provider} ${models.join(" → ")}`;

console.log(`Running ${cases.length} cases against ${named}${exosaiShaped(provider) ? "" : `, thinking at ${thinkingLevel}`}.`);
if (provider === "openrouter") {
  // The bot and the eval share the account's free requests for the UTC day.
  const left = await freeRequestsLeft(apiKey);
  console.log(`OpenRouter's free requests left today (UTC): ${left ?? "unknown"}. This run sends at most ${cases.length}.`);
  if (left !== undefined && left < cases.length) console.log("Fewer than the cases: the run stops at the first 429. Pick fewer cases, such as core or follow-.");
}
console.log("");
for (const [index, evalCase] of cases.entries()) {
  if (index > 0) await sleep(SPACING_MS);
  const before = spent.answers.ms + spent.triage.ms;
  const tokensBefore = spent.answers.prompt + spent.triage.prompt;
  const result = await runEvalCase(evalCase, model, knowledge, provider, live);
  if (result.request !== undefined || result.triage !== undefined) perCase.push(spent.answers.ms + spent.triage.ms - before);
  results.push(result);
  console.log(`${result.problems.length === 0 ? "PASS" : "FAIL"} ${evalCase.id} (${evalCase.expect})${result.model ? `, answered by ${result.model}` : ""}`);
  for (const exchange of evalCase.before ?? []) console.log(`  ${exchange.byOther ? "Q by someone else" : "Q before"}: ${oneLine(exchange.question)}`);
  console.log(`  Q: ${oneLine(evalCase.question)}`);
  console.log(`  A${result.messages > 1 ? ` (${result.messages} messages)` : ""}: ${oneLine(result.answer ?? (result.reaction ? `(reacted ${result.reaction})` : "(no reply)"))}`);
  if (result.answer !== undefined && result.reaction) console.log(`  (and reacted ${result.reaction})`);
  if (result.raw !== undefined && result.raw !== result.answer) console.log(`  (model: ${oneLine(result.raw)})`);
  if (result.triage !== undefined) console.log(`  triage: ${decisionTag(result.triage)}${result.raw !== undefined ? `, then ${decisionTag(result.raw)}` : ""}`);
  if (evalCase.media?.length) console.log(`  media: ${evalCase.media.map((each) => each.kind).join(", ")}; prompt tokens ${spent.answers.prompt + spent.triage.prompt - tokensBefore}, ${spent.answers.ms + spent.triage.ms - before} ms`);
  if (result.factsAfter) console.log(`  memory after: ${result.factsAfter.length === 0 ? "(empty)" : result.factsAfter.length > 12 ? `${result.factsAfter.length} facts, the last ${oneLine(result.factsAfter.at(-1) ?? "")}` : result.factsAfter.map(oneLine).join(" | ")}`);
  if (result.edits) console.log(`  update_memory: ${result.edits.length === 0 ? "not called" : result.edits.map((edit) => `${edit.kind}, ${edit.chars} chars: ${edit.result}`).join(" | ")}`);
  if (result.web) {
    const { searches, reads, found, errors } = result.web;
    console.log(`  web: ${searches.length} searches${searches.length ? ` (${searches.map((query) => JSON.stringify(query)).join(", ")})` : ""}, ${reads.length} reads${reads.length ? ` (${reads.join(", ")})` : ""}, ${found.length} links back${errors.length ? `, errors ${errors.join(", ")}` : ""}`);
  }
  if (result.reads) console.log(`  read the channel ${result.reads.count === 1 ? "once" : `${result.reads.count} times`}: ${oneLine(result.reads.first ?? "").slice(0, 120)}`);
  for (const refused of result.log.filter((entry) => entry.msg === "chat did not start a thread")) console.log(`  start_thread refused: ${String(refused.why)}`);
  if (result.site) console.log(`  read the site: ${result.site.join(", ")}`);
  if (result.searches) console.log(`  search_memory: ${result.searches.map((each) => `${JSON.stringify(each.query)}${each.sent ? "" : " (refused)"}`).join(", ")}`);
  if (result.thread) console.log(`  started a thread "${result.thread.name}", ${result.thread.messages} messages in it`);
  for (const problem of result.problems) console.log(`  ! ${problem}`);
  if (result.problems.some((problem) => problem.endsWith(": quota"))) {
    console.log("\nThe provider answered 429: its free quota is spent for now. Stopping; try again later.");
    break;
  }
}

const tally = summarize(results);
console.log(`\n${tally.passed}/${tally.ran} passed with ${named}${exosaiShaped(provider) ? "" : ` at ${thinkingLevel}`}${tally.ran < cases.length ? `, ${cases.length - tally.ran} not run` : ""}.`);
if (tally.byModel.length > 0) console.log(`Answered by: ${tally.byModel.map(([id, count]) => `${id} ×${count}`).join(", ")}.`);
if (tally.decided > 0) console.log(`Triage kept the decision line in ${tally.tagged} of ${tally.decided} messages without a mention.`);
for (const [what, tally] of [
  ["answers", spent.answers],
  ["triage requests", spent.triage],
] as const) {
  if (tally.requests === 0) continue;
  if (tally.rounds > tally.requests) console.log(`${tally.rounds} provider requests including tool rounds.`);
  const per = (total: number) => Math.round(total / tally.requests);
  console.log(
    `${tally.requests} ${what}, on average ${per(tally.prompt)} prompt tokens (${per(tally.cacheRead)} read from the cache, ${tally.prompt ? Math.round((100 * tally.cacheRead) / tally.prompt) : 0}%), ${per(tally.output)} output tokens (thinking included), ${per(tally.ms)} ms; median ${percentile(tally.times, 0.5)} ms, p90 ${percentile(tally.times, 0.9)} ms.`,
  );
  if (provider === "anthropic") console.log(`  At the answering models' prices: $${usd(tally).toFixed(4)} in all, $${(usd(tally) / tally.requests).toFixed(5)} each.`);
}
if (perCase.length > 0) console.log(`Per case, its requests took: median ${percentile(perCase, 0.5)} ms, p90 ${percentile(perCase, 0.9)} ms.`);
if (provider === "anthropic") console.log(`This run cost $${(usd(spent.answers) + usd(spent.triage)).toFixed(4)}.`);
process.exitCode = tally.passed === cases.length ? 0 : 1;
await bridge?.close();
