import { startBot } from "./bot.ts";
import { ConfigError, loadConfig, type Config } from "./config.ts";
import { createLogger } from "./log.ts";

/**
 * The unit's RestartPreventExitStatus: a missing variable or a refused token won't fix
 * itself, and restarting in a loop would only spend Discord's daily login allowance.
 */
const EXIT_CONFIG = 78;
const FATAL_DISCORD_ERRORS = new Set(["TokenInvalid", "DisallowedIntents"]);

let config: Config;
try {
  config = loadConfig(process.env);
} catch (error) {
  const problems = error instanceof ConfigError ? error.problems : [String(error)];
  createLogger().error("invalid configuration", { problems });
  process.exit(EXIT_CONFIG);
}

const log = createLogger({ level: config.logLevel });

process.on("unhandledRejection", (error) => {
  log.error("unhandled rejection", { error });
  process.exit(1);
});
process.on("uncaughtException", (error) => {
  log.error("uncaught exception", { error });
  process.exit(1);
});

try {
  const bot = await startBot({ config, log });
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      log.info("stopping", { signal });
      bot.stop().then(
        () => process.exit(0),
        (error: unknown) => {
          log.error("could not stop cleanly", { error });
          process.exit(1);
        },
      );
    });
  }
} catch (error) {
  const code = (error as { code?: unknown }).code;
  log.error("could not start", { error });
  process.exit(typeof code === "string" && FATAL_DISCORD_ERRORS.has(code) ? EXIT_CONFIG : 1);
}
