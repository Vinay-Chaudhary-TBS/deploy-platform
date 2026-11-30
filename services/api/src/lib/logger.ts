export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';
export type LogFormat = 'pretty' | 'json';

export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  child(defaultFields: LogFields): Logger;
}

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

export interface CreateLoggerOptions {
  level?: LogLevel;
  format?: LogFormat;
  defaultFields?: LogFields;
  write?: (level: Exclude<LogLevel, 'silent'>, formatted: string) => void;
}

function formatFieldValue(value: unknown): string {
  if (typeof value === 'string') {
    return /[\s="']/.test(value) ? JSON.stringify(value) : value;
  }
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
}

function formatPrettyLine(
  ts: string,
  level: Exclude<LogLevel, 'silent'>,
  msg: string,
  fields: LogFields,
): string {
  const tag = level.toUpperCase().padEnd(5, ' ');
  const entries = Object.entries(fields).filter(([, v]) => v !== undefined);
  const suffix = entries.map(([k, v]) => `${k}=${formatFieldValue(v)}`).join(' ');
  return suffix ? `[${ts}] ${tag} ${msg} ${suffix}` : `[${ts}] ${tag} ${msg}`;
}

/**
 * Creates a lightweight structured logger supporting pretty and JSON output,
 * plus scoped child loggers that inherit parent fields.
 */
export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const level = options.level ?? 'info';
  const format = options.format ?? 'pretty';
  const baseFields = options.defaultFields ?? {};
  const minPriority = LEVEL_PRIORITY[level];
  const write =
    options.write ??
    ((lvl, line) => {
      if (lvl === 'error') {
        process.stderr.write(line + '\n');
      } else if (lvl === 'warn') {
        process.stderr.write(line + '\n');
      } else {
        process.stdout.write(line + '\n');
      }
    });

  const log = (lvl: Exclude<LogLevel, 'silent'>, msg: string, fields?: LogFields) => {
    if (LEVEL_PRIORITY[lvl] < minPriority) return;
    const ts = new Date().toISOString();
    const merged: LogFields = { ...baseFields, ...fields };

    if (format === 'json') {
      const payload: LogFields = { ts, level: lvl, msg };
      for (const [k, v] of Object.entries(merged)) {
        if (v !== undefined) payload[k] = v;
      }
      write(lvl, JSON.stringify(payload));
      return;
    }

    write(lvl, formatPrettyLine(ts, lvl, msg, merged));
  };

  return {
    debug: (msg, fields) => log('debug', msg, fields),
    info: (msg, fields) => log('info', msg, fields),
    warn: (msg, fields) => log('warn', msg, fields),
    error: (msg, fields) => log('error', msg, fields),
    child: (extraFields) =>
      createLogger({
        level,
        format,
        defaultFields: { ...baseFields, ...extraFields },
        write,
      }),
  };
}
