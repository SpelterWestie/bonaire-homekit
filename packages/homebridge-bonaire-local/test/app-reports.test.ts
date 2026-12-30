/**
 * Problem reports from the app (ADR-022): put together from HomeKit writes, kept on disk, and
 * posted to a private GitHub repository. GitHub is a small server on 127.0.0.1 here.
 */
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AppReports,
  REPORT_PIECE_MAX,
  ReportAssembler,
  ReportError,
  headline,
  parseReport,
  renderReport,
} from '../src/app-reports.js';
import { GitHubIssues } from '../src/github-issues.js';
import { RecentLog } from '../src/recent-log.js';

const T0 = new Date(2026, 11, 30, 19, 42, 8).getTime();

function report(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    id: '00112233445566aa',
    phone: 'a1b2c3d4',
    name: 'Kitchen iPad',
    app: '1.1.0 (20261230.1015)',
    os: 'iOS 27.2',
    device: 'iPhone18,3',
    problems: [{ text: "A change didn't go through", at: T0, count: 2 }],
    stats: ['Ready in 1.2 s as a rule'],
    log: [
      [T0 - 3000, 'opened'],
      [T0, 'target 23: failed after 0.4 s, HomeKit error 54 (communicationFailure)'],
    ],
    ...over,
  };
}

/** The pieces the app writes for a report, base64 as HomeKit passes them on. */
function pieces(content: unknown, size = REPORT_PIECE_MAX - 11): string[] {
  const packed = deflateRawSync(typeof content === 'string' ? content : JSON.stringify(content));
  const id = Buffer.from(String((content as { id?: string }).id ?? '0000000000000001'), 'hex');
  const count = Math.max(1, Math.ceil(packed.length / size));
  return Array.from({ length: count }, (_, i) =>
    Buffer.concat([
      Buffer.from([1]),
      id,
      Buffer.from([i, count]),
      packed.subarray(i * size, (i + 1) * size),
    ]).toString('base64'),
  );
}

const quiet = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

/** Made by the app's own code (ProblemReport.pieces() in ios/HomeClimate), on sample data. */
const fromTheApp = JSON.parse(
  fs.readFileSync(new URL('./fixtures/app-report.json', import.meta.url), 'utf8'),
) as string[];

describe('ReportAssembler', () => {
  const buffers = (content: unknown, size?: number) =>
    pieces(content, size).map((p) => Buffer.from(p, 'base64'));

  it('puts a report together from pieces in any order, repeats included', () => {
    const assembler = new ReportAssembler();
    const all = buffers(report(), 40);
    expect(all.length).toBeGreaterThan(3);
    const [first, ...rest] = all;
    for (const piece of [...rest.reverse(), rest[0]!]) expect(assembler.add(piece)).toBeUndefined();
    expect(JSON.parse(assembler.add(first!)!)).toEqual(report());
  });

  it('reads a report as the app packs it', () => {
    const assembler = new ReportAssembler();
    const [first, last] = fromTheApp.map((p) => Buffer.from(p, 'base64'));
    expect(first).toHaveLength(REPORT_PIECE_MAX);
    expect(assembler.add(first!)).toBeUndefined();
    const read = parseReport(assembler.add(last!)!);
    expect(read).toMatchObject({
      phone: 'a1b2c3d4',
      name: 'Test phone – kitchen',
      app: '1.1.0 (1)',
      problems: [
        { text: "A change didn't go through", count: 16, at: 1798620135000, until: 1798620268000 },
        { text: "Couldn't reach the bridge", count: 1 },
      ],
      stats: ['Opening the app: 3 in the last week, usually 1.4 s, longest 14 s'],
    });
    expect(read.id).toBe(first!.subarray(1, 9).toString('hex'));
    expect(read.log).toHaveLength(80);
    expect(read.log[0]!.text).toBe('opened HomeClimate 1.1.0 (1) on iPhone18,3, iOS 27.2');
    expect(read.log[4]!.text).toMatch(/^✕ mode heat: failed after 9.4 s, HomeKit error 54/);
  });

  it('refuses anything else', () => {
    const assembler = new ReportAssembler();
    const [good] = buffers(report());
    const changed = (at: number, value: number) => {
      const copy = Buffer.from(good!);
      copy[at] = value;
      return copy;
    };
    for (const bad of [
      Buffer.alloc(0),
      good!.subarray(0, 11),
      Buffer.alloc(REPORT_PIECE_MAX + 1, 1),
      changed(0, 2), // another format
      changed(9, 7), // piece 7 of 1
      changed(10, 0), // of none
      changed(10, 65), // of too many
      Buffer.concat([good!.subarray(0, 11), Buffer.from('not deflate')]),
    ])
      expect(() => assembler.add(bad)).toThrow(ReportError);
  });

  it("doesn't unpack more than a report could be", () => {
    const [bomb] = buffers('0'.repeat(300_000));
    expect(bomb!.length).toBeLessThan(REPORT_PIECE_MAX);
    expect(() => new ReportAssembler().add(bomb!)).toThrow(/damaged/);
  });

  it('forgets half-finished reports: the oldest of more than four, and after ten minutes', () => {
    let now = T0;
    const assembler = new ReportAssembler(() => now);
    const half = (n: number) => buffers(report({ id: `00000000000000a${n}` }), 200);
    const first = half(0);
    assembler.add(first[0]!);
    for (let n = 1; n <= 4; n++) assembler.add(half(n)[0]!);
    for (const p of first.slice(1)) expect(assembler.add(p)).toBeUndefined(); // its start is gone
    const last = half(4);
    now += 11 * 60_000;
    for (const p of last.slice(1)) expect(assembler.add(p)).toBeUndefined();
  });
});

describe('parseReport', () => {
  it('keeps text to one plain line, so a report cannot format or mention anything', () => {
    const r = parseReport(
      JSON.stringify(
        report({
          name: '@someone <b>\n[x](y)',
          problems: [{ text: 'Broken `code`\u0000\n# title', at: T0, count: 1 }],
          log: [
            [T0, 'two\nlines'],
            ['yesterday', 'no time'],
            [T0, 7],
          ],
        }),
      ),
    );
    expect(r.name).toBe('someone b x(y)');
    expect(r.problems[0]!.text).toBe('Broken code  title');
    expect(r.log).toEqual([
      { at: T0, text: 'two lines' },
      { at: T0, text: '' },
    ]);
  });

  it('refuses a report without an id or a problem, or in a newer format', () => {
    for (const over of [{ v: 2 }, { id: 'nope' }, { phone: '' }, { problems: [] }, { problems: 3 }])
      expect(() => parseReport(JSON.stringify(report(over)))).toThrow(ReportError);
    expect(() => parseReport('[')).toThrow(ReportError);
    expect(() => parseReport('null')).toThrow(ReportError);
  });
});

describe('renderReport', () => {
  const stored = (
    over: Record<string, unknown> = {},
    lines = [{ at: T0 - 1000, text: 'link down' }],
  ) => ({
    receivedAt: T0 + 20_000,
    report: parseReport(JSON.stringify(report(over))),
    bridge: { version: '0.2.0', startedAt: T0 - 3_600_000, link: 'up', lines },
  });

  it("puts the app's and the bridge's lines in one timeline", () => {
    const { title, body } = renderReport(stored());
    expect(title).toBe("Kitchen iPad: A change didn't go through (30 Dec 2026)");
    expect(body).toContain("- **A change didn't go through** at 19:42:08, 2 times");
    expect(body).toContain('| Phone | Kitchen iPad · iPhone18,3 · iOS 27.2 · id a1b2c3d4 |');
    expect(body.split('~~~')[1]!.trim().split('\n').slice(1)).toEqual([
      '— 30 Dec 2026 —',
      '19:42:05  app     opened',
      '19:42:07  bridge  link down',
      '19:42:08  app     target 23: failed after 0.4 s, HomeKit error 54 (communicationFailure)',
    ]);
  });

  it('says how long a problem lasted, and names a phone without a name by its model', () => {
    const s = stored({
      name: undefined,
      problems: [
        { text: "Couldn't reach the bridge", at: T0, until: T0 + 168_000, count: 1 },
        { text: 'Another', at: T0, count: 1 },
        { text: 'A third', at: T0, count: 1 },
      ],
    });
    const { title, body } = renderReport(s);
    expect(body).toContain('from 19:42:08 to 19:44:56 (2 min 48 s)');
    expect(headline(s.report)).toBe("Couldn't reach the bridge, and 2 more problems");
    expect(title).toMatch(/^iPhone18,3 \(a1b2c3d4\): /);
  });

  it('starts each day with its date, and fits in a GitHub issue by dropping the oldest lines', () => {
    const many = Array.from({ length: 400 }, (_, i) => ({
      at: T0 - (400 - i) * 600_000,
      text: `${i} ~~~ ${'x'.repeat(280)}`,
    }));
    const { body } = renderReport(stored({}, many));
    expect(body.length).toBeLessThan(65_536);
    expect(body).toContain('(earlier lines are only in the .json file on the bridge)');
    expect(body).toContain('— 29 Dec 2026 —');
    expect(body).toContain('  bridge  399 ~~ ');
    expect(body).not.toContain('  bridge  0 ~~ ');
    expect(body.match(/~~~/g)).toHaveLength(2); // the block can't be closed early
  });
});

describe('AppReports', () => {
  let dir: string;
  let now: number;
  let recent: RecentLog;
  let said: string[];
  const log = {
    ...quiet,
    info: (m: string) => void said.push(m),
    warn: (m: string) => void said.push(`WARN ${m}`),
  };
  const make = (github?: GitHubIssues) =>
    new AppReports({
      dir,
      recent,
      log,
      version: '0.2.0',
      link: () => 'down since 19:41:50',
      github,
      now: () => now,
    });
  const send = (reports: AppReports, over: Record<string, unknown> = {}) => {
    for (const p of pieces(report(over))) reports.receive(p);
  };
  const files = (ext: string) => fs.readdirSync(dir).filter((f) => f.endsWith(ext));
  const id = (n: number) => n.toString(16).padStart(16, '0');

  beforeEach(() => {
    dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'reports-')), 'app-reports');
    now = T0 + 15_000;
    said = [];
    recent = new RecentLog(() => now);
  });

  it('keeps a report with what the bridge logged in the same minutes, without addresses', () => {
    now = T0 - 60 * 60_000;
    recent.note('an hour before');
    now = T0 - 60_000;
    recent.wrap(quiet).info('module 192.0.2.50 (02:00:00:00:00:01) dropped the session');
    recent.wrap(quiet).debug('chatter');
    now = T0 + 15_000;
    send(make());
    expect(said).toEqual(["problem report from Kitchen iPad: A change didn't go through"]);
    const md = fs.readFileSync(path.join(dir, files('.md')[0]!), 'utf8');
    expect(files('.md')).toEqual(['2026-12-30_19-42-23_00112233445566aa.md']);
    expect(md).toContain('bridge  module (address) ((address)) dropped the session');
    expect(md).toContain('the link to the module was down since 19:41:50');
    expect(md).not.toMatch(/an hour before|chatter/);
    expect(fs.statSync(path.join(dir, files('.json')[0]!)).mode & 0o077).toBe(0);
  });

  it('takes a report once, however often it comes', () => {
    const reports = make();
    send(reports);
    send(reports);
    send(make()); // after a restart too
    expect(files('.json')).toHaveLength(1);
  });

  it('keeps the newest 100, and takes at most 30 an hour', () => {
    const reports = make();
    for (let n = 1; n <= 30; n++) send(reports, { id: id(n) });
    expect(() => send(reports, { id: id(31) })).toThrow(/too many/);
    now += 60 * 60_000;
    for (let n = 31; n <= 105; n++) {
      now += 3 * 60_000;
      send(reports, { id: id(n) });
    }
    expect(files('.json')).toHaveLength(100);
    expect(files('.md')).toHaveLength(100);
    expect(files('.json')[0]).toContain(id(6));
    expect(reports.summary()).toMatchObject({ count: 100, waiting: 0, github: null });
  });

  // ---------------------------------------------------------- GitHub

  describe('with a GitHub repository', () => {
    let server: http.Server;
    let api: string;
    let repo: Record<string, unknown>;
    let status: number;
    let issues: Array<{ title: string; body: string; state: string; comments: string[] }>;
    let auth: string | undefined;

    beforeEach(async () => {
      repo = { private: true, has_issues: true };
      status = 200;
      issues = [];
      server = http.createServer((req, res) => {
        let text = '';
        req.on('data', (d) => (text += d));
        req.on('end', () => {
          auth = req.headers.authorization;
          const answer = (code: number, body: unknown) => {
            res.writeHead(code, { 'content-type': 'application/json' });
            res.end(JSON.stringify(body));
          };
          const issue = (n: number) => ({
            number: n,
            state: issues[n - 1]!.state,
            html_url: `https://github.com/o/r/issues/${n}`,
          });
          const m = /^\/repos\/o\/r(?:\/issues(?:\/(\d+)(\/comments)?)?)?$/.exec(req.url ?? '');
          if (status !== 200 || !m) return answer(status === 200 ? 404 : status, {});
          if (req.url === '/repos/o/r') return answer(200, repo);
          const body = text ? (JSON.parse(text) as { title: string; body: string }) : undefined;
          const n = Number(m[1]);
          if (m[2]) issues[n - 1]!.comments.push(body!.body);
          else if (body) issues.push({ ...body, state: 'open', comments: [] });
          return answer(body ? 201 : 200, issue(n || issues.length));
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      api = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
    });
    afterEach(() => new Promise((resolve) => server.close(resolve)));

    const github = () => new GitHubIssues({ repo: 'o/r', token: 'test-token', api });

    it("opens an issue, and adds the phone's other reports that day to it while it's open", async () => {
      const reports = make(github());
      send(reports);
      await reports.post();
      expect(auth).toBe('Bearer test-token');
      expect(issues).toHaveLength(1);
      expect(issues[0]!.title).toBe("Kitchen iPad: A change didn't go through (30 Dec 2026)");
      expect(reports.summary()).toMatchObject({
        waiting: 0,
        last: { issue: 'https://github.com/o/r/issues/1' },
        github: { repo: 'o/r', problem: null },
      });

      send(reports, { id: id(2) });
      send(reports, { id: id(3), phone: 'ffff0000', name: 'Hall phone' });
      await reports.post();
      expect(issues.map((i) => i.comments.length)).toEqual([1, 0]);
      expect(issues[1]!.title).toMatch(/^Hall phone/);

      issues[0]!.state = 'closed';
      send(reports, { id: id(4) });
      await reports.post();
      now += 24 * 60 * 60_000;
      send(reports, { id: id(5) });
      await reports.post();
      expect(issues).toHaveLength(4);
      await reports.post(); // nothing left to post
      expect(issues).toHaveLength(4);
      expect(fs.readFileSync(path.join(dir, files('.md')[0]!), 'utf8')).toContain('/issues/1');
    });

    it('posts nothing to a public repository', async () => {
      repo.private = false;
      const reports = make(github());
      send(reports);
      await reports.post();
      await reports.post();
      expect(issues).toHaveLength(0);
      expect(said.filter((s) => s.startsWith('WARN'))).toEqual([
        "WARN problem reports stay on this computer for now: o/r is public, so reports aren't posted there",
      ]);
    });

    it('keeps reports while GitHub refuses the token or is away, and posts them later', async () => {
      const reports = make(github());
      for (const [code, words] of [
        [401, /expired/],
        [404, /check the name/],
        [502, /HTTP 502/],
      ] as const) {
        status = code;
        if (code === 401) send(reports);
        await reports.post();
        expect(said.at(-1)).toMatch(words);
      }
      expect(reports.summary()).toMatchObject({ waiting: 1 });
      status = 200;
      const later = make(github()); // the bridge restarted meanwhile
      later.start();
      await expect.poll(() => issues.length, { timeout: 3000 }).toBe(1);
      await later.stop();
      expect(said).toContain('problem reports from the app go to o/r on GitHub');
    });

    it("says it can't reach GitHub without giving the token away", async () => {
      const reports = make(
        new GitHubIssues({ repo: 'o/r', token: 'test-token', api: 'http://127.0.0.1:1' }),
      );
      send(reports);
      await reports.post();
      expect(said.at(-1)).toBe(
        "WARN problem reports stay on this computer for now: couldn't reach GitHub",
      );
      expect(said.join()).not.toContain('test-token');
      expect(JSON.stringify(reports.summary())).not.toContain('test-token');
    });
  });
});
