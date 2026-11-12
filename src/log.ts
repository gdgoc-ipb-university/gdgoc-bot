import { LOG_LEVELS, type LogLevel } from "./config.ts";

export type LogFields = Record<string, unknown>;

/**
 * Writes one JSON object per line to stdout, which journald keeps on the VM.
 *
 * Never log what members write: no message text, no free-text command options. A field
 * named `content` is dropped as a last guard, since that is where discord.js keeps it.
 */
export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  child(fields: LogFields): Logger;
}

export interface LoggerOptions {
  level?: LogLevel;
  write?: (line: string) => void;
  now?: () => Date;
  base?: LogFields;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const {
    level = "info",
    write = (line: string) => void process.stdout.write(line),
    now = () => new Date(),
    base = {},
  } = options;
  const threshold = LOG_LEVELS.indexOf(level);

  const emit = (at: LogLevel, msg: string, fields: LogFields = {}) => {
    if (LOG_LEVELS.indexOf(at) < threshold) return;
    const entry: LogFields = { time: now().toISOString(), level: at, msg };
    for (const [key, value] of Object.entries({ ...base, ...fields })) {
      if (key === "content" || value === undefined) continue;
      entry[key] = value instanceof Error ? serializeError(value) : value;
    }
    write(`${JSON.stringify(entry)}\n`);
  };

  return {
    debug: (msg, fields) => emit("debug", msg, fields),
    info: (msg, fields) => emit("info", msg, fields),
    warn: (msg, fields) => emit("warn", msg, fields),
    error: (msg, fields) => emit("error", msg, fields),
    child: (fields) => createLogger({ level, write, now, base: { ...base, ...fields } }),
  };
}

function serializeError(error: Error): LogFields {
  const code = (error as { code?: unknown }).code;
  return {
    name: error.name,
    message: error.message,
    ...(code === undefined ? {} : { code }),
    stack: error.stack,
    ...(error.cause instanceof Error ? { cause: serializeError(error.cause) } : {}),
  };
}
