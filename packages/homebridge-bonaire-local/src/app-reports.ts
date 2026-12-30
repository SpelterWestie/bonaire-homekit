/**
 * Problem reports from the family app (ADR-022). The app writes a report to a custom HomeKit
 * characteristic in small pieces, so it needs no address, token or internet connection of its own.
 * This puts the pieces together, checks the result, keeps it on disk with what the bridge logged in
 * the same minutes, and opens a GitHub issue if the config names a private repository.
 */
import fs from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import type { Logger } from './controller.js';
import type { GitHubIssues, Issue } from './github-issues.js';
import type { LoggedLine, RecentLog } from './recent-log.js';

/** The app finds the service by these (ios/HomeClimate/Sources/Services/AccessoryMap.swift). */
export const REPORTS_SERVICE_UUID = 'C104444E-2725-46D1-B5E7-CBF0F1093730';
export const REPORT_PIECE_UUID = 'BC966BC1-3FB3-4778-8642-DFE2D19DC808';
/** The longest write: the header and up to 501 bytes of the report. */
export const REPORT_PIECE_MAX = 512;

const HEADER = 11;
const MAX_PIECES = 64;
const MAX_JSON = 256 * 1024;
const MAX_LINES = 400;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** The newest reports kept on disk. */
const KEEP = 100;
const MAX_PER_HOUR = 30;
const MAX_POSTS_PER_DAY = 50;
/** GitHub takes 65,536 characters in an issue. */
const MAX_BODY = 60_000;

export class ReportError extends Error {
  override name = 'ReportError';
}

export interface ReportProblem {
  text: string;
  at: number;
  until?: number;
  count: number;
}

export interface AppReport {
  id: string;
  app: string;
  os: string;
  device: string;
  /** Random, made when the app was installed: tells phones apart. */
  phone: string;
  /** What the phone is called in reports, if someone typed a name in the app. */
  name?: string;
  problems: ReportProblem[];
  /** How the app has been doing on that phone lately, one line each. */
  stats: string[];
  log: LoggedLine[];
}

interface StoredReport {
  receivedAt: number;
  report: AppReport;
  bridge: { version: string; startedAt: number; link: string; lines: LoggedLine[] };
  issue?: Issue;
}

// ------------------------------------------------------------ putting a report together

/**
 * One write is: the format (1), the report's id (8 bytes), this piece's number from 0, how many
 * there are, and then part of the report, which is JSON packed with raw DEFLATE.
 */
export class ReportAssembler {
  private readonly open = new Map<
    string,
    { count: number; pieces: Map<number, Buffer>; at: number }
  >();

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Returns the report's JSON once every piece is in. A piece may come twice: the app repeats a
   * write that wasn't answered.
   */
  add(piece: Buffer): string | undefined {
    if (piece.length <= HEADER || piece.length > REPORT_PIECE_MAX || piece[0] !== 1)
      throw new ReportError('not a piece of a report');
    const id = piece.subarray(1, 9).toString('hex');
    const index = piece[9]!;
    const count = piece[10]!;
    if (count < 1 || count > MAX_PIECES || index >= count)
      throw new ReportError('impossible piece number');
    for (const [key, r] of this.open) if (this.now() - r.at > 10 * MINUTE) this.open.delete(key);
    let report = this.open.get(id);
    if (!report || report.count !== count) {
      // At most four half-finished reports: the oldest makes way.
      if (this.open.size >= 4) this.open.delete(this.open.keys().next().value!);
      report = { count, pieces: new Map(), at: 0 };
      this.open.set(id, report);
    }
    report.at = this.now();
    report.pieces.set(index, Buffer.from(piece.subarray(HEADER)));
    if (report.pieces.size < count) return undefined;
    this.open.delete(id);
    const pieces = report.pieces;
    const packed = Buffer.concat(Array.from({ length: count }, (_, i) => pieces.get(i)!));
    try {
      return inflateRawSync(packed, { maxOutputLength: MAX_JSON }).toString('utf8');
    } catch {
      throw new ReportError('the report is damaged');
    }
  }
}

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** One printable line. */
function line(v: unknown, max: number): string {
  return typeof v === 'string'
    ? v
        .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
        .trim()
        .slice(0, max)
    : '';
}

/** One line without anything Markdown or GitHub would act on, for use outside a code block. */
function plain(v: unknown, max: number): string {
  return line(v, max).replace(/[<>[\]@#`|*_~\\]/g, '');
}

function time(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 8.64e15 ? v : undefined;
}

export function parseReport(json: string): AppReport {
  let raw: Record<string, unknown>;
  try {
    raw = obj(JSON.parse(json));
  } catch {
    throw new ReportError("the report isn't JSON");
  }
  if (raw.v !== 1) throw new ReportError('a report format this bridge does not know');
  const id = typeof raw.id === 'string' && /^[0-9a-f]{16}$/.test(raw.id) ? raw.id : undefined;
  const phone =
    typeof raw.phone === 'string' && /^[0-9a-f]{4,16}$/.test(raw.phone) ? raw.phone : undefined;
  if (!id || !phone) throw new ReportError('the report has no id');
  const problems: ReportProblem[] = [];
  for (const item of list(raw.problems).slice(0, 20)) {
    const p = obj(item);
    const at = time(p.at);
    const text = plain(p.text, 200);
    if (at === undefined || !text) continue;
    const until = time(p.until);
    const count = typeof p.count === 'number' && p.count >= 1 ? Math.floor(p.count) : 1;
    problems.push({ text, at, count, ...(until === undefined ? {} : { until }) });
  }
  if (problems.length === 0) throw new ReportError('the report names no problem');
  const log: LoggedLine[] = [];
  for (const item of list(raw.log).slice(-MAX_LINES)) {
    const [at, text] = list(item);
    const when = time(at);
    if (when !== undefined) log.push({ at: when, text: line(text, 300) });
  }
  const name = plain(raw.name, 40);
  return {
    id,
    phone,
    app: plain(raw.app, 40) || 'unknown version',
    os: plain(raw.os, 40) || 'unknown iOS',
    device: plain(raw.device, 40) || 'unknown device',
    ...(name ? { name } : {}),
    problems,
    stats: list(raw.stats)
      .slice(0, 10)
      .map((s) => plain(s, 200))
      .filter(Boolean),
    log,
  };
}

// ------------------------------------------------------------ reading a report

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function clock(at: number): string {
  const d = new Date(at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function date(at: number): string {
  const d = new Date(at);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

const who = (r: AppReport): string => r.name ?? `${r.device} (${r.phone})`;

/** "A change didn't go through, and 2 more problems" */
export function headline(r: AppReport): string {
  const more = r.problems.length - 1;
  return `${r.problems[0]!.text}${more ? `, and ${more} more problem${more > 1 ? 's' : ''}` : ''}`;
}

/** The report as a GitHub issue, and as the .md file next to the .json one. */
export function renderReport(stored: StoredReport): { title: string; body: string } {
  const { report: r, bridge } = stored;
  const problems = r.problems.map((p) => {
    const times = p.count > 1 ? `, ${p.count} times` : '';
    const when =
      p.until !== undefined && p.until - p.at >= 1000
        ? `from ${clock(p.at)} to ${clock(p.until)} (${duration(p.until - p.at)}${times})`
        : `at ${clock(p.at)}${times}`;
    return `- **${p.text}** ${when}`;
  });
  const zone = /\((.+)\)/.exec(new Date(stored.receivedAt).toString())?.[1];
  const top = [
    ...problems,
    '',
    `| | |`,
    `|---|---|`,
    `| Phone | ${[r.name, r.device, r.os].filter(Boolean).join(' · ')} · id ${r.phone} |`,
    `| App | HomeClimate ${r.app} |`,
    `| Bridge | ${bridge.version}, running since ${date(bridge.startedAt)} ${clock(bridge.startedAt)}; when this arrived, the link to the module was ${bridge.link} |`,
    `| Received | ${date(stored.receivedAt)} ${clock(stored.receivedAt)}${zone ? `, ${zone}` : ''} |`,
    '',
    ...(r.stats.length ? ['**This phone lately**', '', ...r.stats.map((s) => `- ${s}`), ''] : []),
    '**What happened, from the app and the bridge**',
    '',
  ].join('\n');
  const end = `\nReport ${r.id}\n`;

  const lines = [
    ...r.log.map((l) => ({ ...l, from: 'app   ' })),
    ...bridge.lines.map((l) => ({ ...l, from: 'bridge' })),
  ].sort((a, b) => a.at - b.at);
  // Newest first until it's full, so a long report loses its oldest lines.
  let room = MAX_BODY - top.length - end.length - 200;
  const shown: string[] = [];
  let day = '';
  for (const l of lines.reverse()) {
    const text = `${clock(l.at)}  ${l.from}  ${l.text.replaceAll('~~~', '~~')}`;
    const heading = date(l.at) !== day && day ? [`— ${day} —`] : [];
    room -= text.length + 1 + (heading[0]?.length ?? 0) + 1;
    if (room < 0) {
      shown.push('(earlier lines are only in the .json file on the bridge)');
      break;
    }
    shown.push(...heading, text);
    day = date(l.at);
  }
  if (day) shown.push(`— ${day} —`);
  return {
    title: `${who(r)}: ${headline(r)} (${date(r.problems[0]!.at)})`.slice(0, 240),
    body: `${top}\n~~~text\n${shown.reverse().join('\n')}\n~~~\n${end}`,
  };
}

// ------------------------------------------------------------ keeping and posting them

export interface AppReportsOptions {
  /** The folder the reports are kept in. */
  dir: string;
  recent: RecentLog;
  log: Logger;
  version: string;
  /** "up", or "down since 19:41:50". */
  link: () => string;
  github?: GitHubIssues | undefined;
  now?: () => number;
}

export class AppReports {
  private readonly assembler: ReportAssembler;
  private readonly now: () => number;
  private readonly startedAt: number;
  private readonly arrivals: number[] = [];
  private readonly posts: number[] = [];
  private posting: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;
  private lastComplaint: { text: string; at: number } | undefined;

  constructor(private readonly options: AppReportsOptions) {
    this.now = options.now ?? Date.now;
    this.startedAt = this.now();
    this.assembler = new ReportAssembler(this.now);
  }

  /** Posts what was left over from before a restart, and tries again every 15 minutes. */
  start(): void {
    const { github, log } = this.options;
    if (!github) return;
    void github.ready().then((ok) => {
      if (ok) log.info(`problem reports from the app go to ${github.repo} on GitHub`);
      else this.complain(github.problem);
      return this.post();
    });
    this.timer = setInterval(() => void this.post(), 15 * MINUTE);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.posting;
  }

  /** One write from the app, base64 as HomeKit sends it. Throws ReportError for anything else. */
  receive(base64: string): void {
    const json = this.assembler.add(Buffer.from(base64, 'base64'));
    if (json === undefined) return;
    const report = parseReport(json);
    if (this.files().some((f) => f.includes(report.id))) return; // it came before
    const now = this.now();
    while (this.arrivals.length > 0 && now - this.arrivals[0]! > 60 * MINUTE) this.arrivals.shift();
    if (this.arrivals.length >= MAX_PER_HOUR) throw new ReportError('too many reports this hour');
    this.arrivals.push(now);

    const first = Math.min(report.problems[0]!.at, report.log[0]?.at ?? Infinity);
    // Look back a day at most, in case the phone's clock is wrong or the report waited for days.
    const from = Math.max(first - 5 * MINUTE, now - DAY);
    this.save(`${stamp(now)}_${report.id}`, {
      receivedAt: now,
      report,
      bridge: {
        version: this.options.version,
        startedAt: this.startedAt,
        link: this.options.link(),
        lines: this.options.recent.since(from).slice(-MAX_LINES),
      },
    });
    this.options.log.info(`problem report from ${who(report)}: ${headline(report)}`);
    this.prune();
    void this.post();
  }

  /** For ops/bridge-status.mjs and /api/v1/state. */
  summary(): Record<string, unknown> {
    const reports = this.all();
    const last = reports.at(-1)?.stored;
    const { github, dir } = this.options;
    return {
      folder: dir,
      count: reports.length,
      waiting: github ? reports.filter((r) => !r.stored.issue).length : 0,
      last: last
        ? {
            at: new Date(last.receivedAt).toISOString(),
            from: who(last.report),
            what: headline(last.report),
            issue: last.issue?.url ?? null,
          }
        : null,
      github: github ? { repo: github.repo, problem: github.problem ?? null } : null,
    };
  }

  /** Opens an issue for each report that hasn't got one, oldest first. */
  post(): Promise<void> {
    this.posting = this.posting
      .then(() => this.postAll())
      .catch((err: unknown) => this.complain((err as Error).message));
    return this.posting;
  }

  private async postAll(): Promise<void> {
    const { github, log } = this.options;
    if (!github) return;
    const now = this.now();
    const waiting = this.all().filter(
      (r) => !r.stored.issue && now - r.stored.receivedAt < 7 * DAY,
    );
    if (waiting.length === 0) return;
    if (!(await github.ready())) return this.complain(github.problem);
    for (const { name, stored } of waiting) {
      while (this.posts.length > 0 && now - this.posts[0]! > DAY) this.posts.shift();
      if (this.posts.length >= MAX_POSTS_PER_DAY)
        return this.complain(`${MAX_POSTS_PER_DAY} posted in a day, so the rest wait`);
      const { title, body } = renderReport(stored);
      // A phone's reports from one day share an issue, while it's open.
      const today = this.all()
        .map((r) => r.stored)
        .filter((r) => r.issue && r.report.phone === stored.report.phone)
        .filter((r) => date(r.receivedAt) === date(stored.receivedAt))
        .at(-1)?.issue;
      const issue =
        (today && (await github.comment(today.number, body))) ?? (await github.open(title, body));
      this.posts.push(now);
      this.save(name, { ...stored, issue });
      log.info(`problem report posted: ${issue.url}`);
    }
  }

  /** Says once an hour what stands in the way of posting. */
  private complain(text = 'unknown problem'): void {
    const now = this.now();
    if (this.lastComplaint?.text === text && now - this.lastComplaint.at < 60 * MINUTE) return;
    this.lastComplaint = { text, at: now };
    this.options.log.warn(`problem reports stay on this computer for now: ${text}`);
  }

  // The name starts with the time, so the order by name is the order of arrival.
  private files(): string[] {
    try {
      return fs
        .readdirSync(this.options.dir)
        .filter((f) => f.endsWith('.json'))
        .sort();
    } catch {
      return [];
    }
  }

  private all(): Array<{ name: string; stored: StoredReport }> {
    return this.files().flatMap((file) => {
      try {
        const text = fs.readFileSync(path.join(this.options.dir, file), 'utf8');
        return [{ name: file.slice(0, -5), stored: JSON.parse(text) as StoredReport }];
      } catch {
        return [];
      }
    });
  }

  private save(name: string, stored: StoredReport): void {
    const { dir } = this.options;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const { title, body } = renderReport(stored);
    const issue = stored.issue ? `${stored.issue.url}\n\n` : '';
    fs.writeFileSync(path.join(dir, `${name}.md`), `# ${title}\n\n${issue}${body}`, {
      mode: 0o600,
    });
    const file = path.join(dir, `${name}.json`);
    fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(stored)}\n`, { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }

  private prune(): void {
    for (const file of this.files().slice(0, -KEEP))
      for (const ext of ['.json', '.md'])
        fs.rmSync(path.join(this.options.dir, file.replace(/\.json$/, ext)), { force: true });
  }
}

/** 2026-12-30_19-44-12, in local time. */
function stamp(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${clock(at).replaceAll(':', '-')}`;
}
