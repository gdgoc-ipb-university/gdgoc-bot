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

/** How many error events staff's /status shows. */
export const ERROR_RING_SIZE = 5;

/** An error log event as /status shows it: what failed and when, never a message, a value or a URL. */
export interface ErrorEvent {
  at: number;
  /** The log event, such as `could not post an announcement`, a fixed text in the code. */
  msg: string;
  /** The error's class, such as `SiteApiError`, when the event carried an error. */
  errorClass: string | undefined;
}

/** The last error events, in memory only: a restart forgets them. */
export function createErrorRing(size = ERROR_RING_SIZE, now = Date.now) {
  const events: ErrorEvent[] = [];
  return {
    add(msg: string, fields: LogFields = {}): void {
      events.push({ at: now(), msg: msg.slice(0, 100), errorClass: errorClass(fields.error) });
      if (events.length > size) events.shift();
    },
    /** The newest first. */
    recent: (): ErrorEvent[] => events.toReversed(),
  };
}

export type ErrorRing = ReturnType<typeof createErrorRing>;

/** The logger, also keeping each error event in the ring, its children's too. */
export function keepingErrors(log: Logger, ring: ErrorRing): Logger {
  return {
    debug: (msg, fields) => log.debug(msg, fields),
    info: (msg, fields) => log.info(msg, fields),
    warn: (msg, fields) => log.warn(msg, fields),
    error: (msg, fields) => {
      log.error(msg, fields);
      ring.add(msg, fields);
    },
    child: (fields) => keepingErrors(log.child(fields), ring),
  };
}

/** Only the class's name: one that doesn't look like a name, which anything could set, is just `Error`. */
function errorClass(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  return /^[\w$.[\]-]{1,60}$/.test(error.name) ? error.name : "Error";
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
