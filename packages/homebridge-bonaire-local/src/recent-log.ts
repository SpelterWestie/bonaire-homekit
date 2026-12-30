/**
 * The last few hundred lines the plugin logged, so a problem report from the app can be read next
 * to what the bridge was doing in the same minutes (ADR-022). Kept in memory only, without
 * addresses. Debug lines aren't kept.
 */
import type { Logger } from './controller.js';

export interface LoggedLine {
  at: number;
  text: string;
}

const ADDRESS = /\b(?:\d{1,3}\.){3}\d{1,3}\b|\b[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}\b/gi;

export class RecentLog {
  private readonly lines: LoggedLine[] = [];

  constructor(
    private readonly now: () => number = Date.now,
    private readonly keep = 800,
  ) {}

  /** Remembers something that isn't worth a line in the bridge's own log. */
  note(text: string): void {
    this.lines.push({ at: this.now(), text: text.replace(ADDRESS, '(address)').slice(0, 300) });
    if (this.lines.length > this.keep) this.lines.splice(0, this.lines.length - this.keep);
  }

  since(from: number): LoggedLine[] {
    return this.lines.filter((l) => l.at >= from);
  }

  /** The same logger, remembering what it's told. */
  wrap(log: Logger): Logger {
    const keep =
      (say: (message: string) => void) =>
      (message: string): void => {
        this.note(message);
        say(message);
      };
    return {
      info: keep((m) => log.info(m)),
      warn: keep((m) => log.warn(m)),
      error: keep((m) => log.error(m)),
      debug: (m) => log.debug(m),
    };
  }
}
