import type { LoggerService } from '@nestjs/common';
import { LOG_LEVEL_RANK, LOG_LEVEL_TEXT, LogLevel, plain, plainLine } from '@ops-console/shared';
import { maskSecrets } from '../secrets/secret-values';

export type WriteLog = (line: string) => void;

/** Takes each line as it is written, masked: the Diagnostics tab's log. */
export type KeepLog = (level: LogLevel, context: string, message: string) => void;

/** Nest start-up chatter that says nothing an operator reading the daemon log needs. */
const QUIET_CONTEXTS = new Set([
  'InstanceLoader',
  'RoutesResolver',
  'RouterExplorer',
  'NestFactory',
  'NestApplication',
]);

/**
 * One line per entry: `<ISO time> <level> [<context>] <message>`. launchd sends stdout to the daemon log. The operator
 * reads it in a terminal, so a control character in a name or another program's error is written as its code.
 */
export class DaemonLogger implements LoggerService {
  /** Lines below this level are left out; the operator sets it on Settings › Diagnostics. */
  private level = LogLevel.Info;

  constructor(
    private readonly writeLog: WriteLog,
    private readonly keep: KeepLog = () => {},
  ) {}

  log(message: unknown, ...rest: unknown[]): void {
    this.write(LogLevel.Info, message, rest);
  }

  warn(message: unknown, ...rest: unknown[]): void {
    this.write(LogLevel.Warn, message, rest);
  }

  error(message: unknown, ...rest: unknown[]): void {
    this.write(LogLevel.Error, message, rest);
  }

  setLevel(level: LogLevel): void {
    this.level = level;
  }

  private write(level: LogLevel, message: unknown, rest: unknown[]): void {
    if (LOG_LEVEL_RANK[level] < LOG_LEVEL_RANK[this.level]) return;
    const named = typeof rest.at(-1) === 'string' ? (rest.at(-1) as string) : 'daemon';
    if (level === LogLevel.Info && QUIET_CONTEXTS.has(named)) return;
    const context = plainLine(maskSecrets(named));
    const stack = rest.find((part) => typeof part === 'string' && part.includes('\n    at '));
    const text = message instanceof Error ? (message.stack ?? message.message) : String(message);
    const shown = plain(maskSecrets(`${text}${stack ? `\n${stack}` : ''}`));
    this.writeLog(`${new Date().toISOString()} ${LOG_LEVEL_TEXT[level]} [${context}] ${shown}`);
    this.keep(level, context, shown);
  }
}
