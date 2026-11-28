/**
 * Transcript logging for probe sessions: every message in and out, with millisecond timestamps,
 * one line each. Prompt 02 analyses these files.
 *
 *   2026-12-01T09:14:05.123Z >> udp 192.168.1.40:10001 <myclimate><get>discovery</get>…
 *   2026-12-01T09:14:05.321Z << tcp 192.168.1.40 <myclimate><response>discovery</response>…
 *   2026-12-01T09:14:05.322Z -- state discovering → handshake
 */
import fs from 'node:fs';
import path from 'node:path';
import type { TrafficEvent } from './session.js';

const escapeNewlines = (text: string): string => text.replace(/\r/g, '\\r').replace(/\n/g, '\\n');

export class TranscriptLogger {
  readonly file: string;
  private readonly stream: fs.WriteStream;

  constructor(dir: string, label: string, startedAt: Date = new Date()) {
    fs.mkdirSync(dir, { recursive: true });
    const stamp = startedAt
      .toISOString()
      .replace(/:/g, '-')
      .replace(/\.\d+Z$/, 'Z');
    this.file = path.join(dir, `${stamp}-${label}.log`);
    this.stream = fs.createWriteStream(this.file, { flags: 'a' });
  }

  traffic(event: TrafficEvent): void {
    const marker = event.direction === 'out' ? '>>' : '<<';
    this.write(event.at, marker, `${event.transport} ${event.peer} ${escapeNewlines(event.data)}`);
  }

  note(text: string, at: number = Date.now()): void {
    this.write(at, '--', escapeNewlines(text));
  }

  close(): Promise<void> {
    return new Promise((resolve) => this.stream.end(() => resolve()));
  }

  private write(at: number, marker: string, text: string): void {
    this.stream.write(`${new Date(at).toISOString()} ${marker} ${text}\n`);
  }
}

export interface TranscriptLine {
  at: string;
  marker: '>>' | '<<' | '--';
  transport?: string;
  peer?: string;
  text: string;
}

/** Parse a transcript back into lines (used to turn captures into fixtures). */
export function parseTranscript(content: string): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  for (const raw of content.split('\n')) {
    const m = /^(\S+) (>>|<<|--) (.*)$/.exec(raw);
    if (!m) continue;
    const [, at, marker, rest] = m as unknown as [string, string, TranscriptLine['marker'], string];
    if (marker === '--') {
      lines.push({ at, marker, text: rest });
      continue;
    }
    const t = /^(\S+) (\S+) (.*)$/.exec(rest);
    if (!t) continue;
    lines.push({
      at,
      marker,
      transport: t[1]!,
      peer: t[2]!,
      text: t[3]!.replace(/\\n/g, '\n').replace(/\\r/g, '\r'),
    });
  }
  return lines;
}
