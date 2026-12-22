import { KEPT_LOG_LINES, LOG_LEVEL_RANK, type LogLevel, type LogLine } from '@ops-console/shared';

/**
 * The daemon's latest log lines, in memory, from this start. Lines arrive masked: the logger masks before it writes.
 * Listeners (the OTLP log export) get each line as it is kept.
 */
export class DaemonLogs {
  private readonly lines: LogLine[] = [];
  private seq = 0;
  private readonly listeners: ((line: LogLine) => void)[] = [];

  add(level: LogLevel, context: string, message: string, at = new Date()): void {
    this.seq += 1;
    const line = { seq: this.seq, at: at.toISOString(), level, context, message };
    this.lines.push(line);
    // Trim in batches: shifting on every line moves the whole array each time.
    if (this.lines.length > KEPT_LOG_LINES * 1.25) this.lines.splice(0, this.lines.length - KEPT_LOG_LINES);
    for (const listener of this.listeners) listener(line);
  }

  onLine(listener: (line: LogLine) => void): void {
    this.listeners.push(listener);
  }

  /** The last `limit` lines after `after` at `level` and above, oldest first, and the newest sequence number written. */
  tail(level: LogLevel, after: number, limit: number): { lines: LogLine[]; last: number; kept: number } {
    const rank = LOG_LEVEL_RANK[level];
    const kept = this.lines.slice(-KEPT_LOG_LINES);
    const lines = kept.filter((line) => line.seq > after && LOG_LEVEL_RANK[line.level] >= rank);
    return { lines: lines.slice(-limit), last: this.seq, kept: kept.length };
  }
}

/** The daemon's logger, for the setting that sets its level. */
export const DAEMON_LOGGER = Symbol('DAEMON_LOGGER');
/** The setting that holds the log level and whether pushed WebSocket events are logged. */
export const DAEMON_LOG_SETTING = 'daemon_log';
