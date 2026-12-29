#!/usr/bin/env node
// Soak report from the plugin's metrics.jsonl (written every 5 minutes).
// Decides gate G3 (PLAN.md §5, ADR-021): at least 7 days of data, no unresolved commands, and the
// bridge's newest state from the module under 90 s old ("fresh", ADR-018) in at least 99% of the
// samples, not counting the module's own outages. A stale sample is the module's:
//   - with the ping log from ops/ping-module.sh (--ping): while the module didn't answer two or
//     more pings in a row, or within a minute of it answering again;
//   - where there's no ping log: when the module had ended the session since the last fresh sample.
// Lines written before the bridge recorded freshness count by session state, as they used to.
//
//   node ops/soak-report.mjs ~/.homebridge/bonaire-local/metrics.jsonl \
//     --ping ~/Library/Logs/module-ping.log [--days 7] > soak.md
//   node ops/soak-report.mjs --demo            # synthetic data, to see the format
//
// The ping log's times are local, so run the report on the Mac that wrote it, or set TZ to match.
import fs from 'node:fs';

const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const minDays = Number(option('--days') ?? 7);
const pingFile = option('--ping');
const file = args.find(
  (a, i) => !a.startsWith('--') && !['--days', '--ping'].includes(args[i - 1]),
);

/** The module counts as off the network once it misses two pings in a row (a gap of 10 s or more:
 *  one missed ping is everyday packet loss), and the bridge gets a minute to be back after it. */
const MODULE_GAP_MS = 10_000;
const BRIDGE_GRACE_MS = 60_000;
/** Silence in the ping log longer than this means the loop wasn't running. ops/ping-module.sh
 *  writes a line at least every 10 minutes; older logs only wrote changes. */
const SILENCE_MS = { dated: 30 * 60_000, weekday: 2 * 3_600_000 };

function demo() {
  const lines = [];
  const start = Date.UTC(2026, 11, 1);
  let sessions = 0;
  let drops = 0;
  let sent = 0;
  let retries = 0;
  const lat = [0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 8 * 24 * 12; i++) {
    if (i % 40 === 0) sessions++;
    if (i % 300 === 7 || i === 900) drops++; // the module ends the session as the outage at 900 begins
    if (i % 6 === 0) {
      sent++;
      lat[i % 18 === 0 ? 3 : 1]++;
    }
    if (i % 500 === 3) retries++;
    if (i === 1500) sessions = 1; // a restart resets counters
    const stale = (i >= 900 && i < 903) || (i >= 1700 && i < 1702); // 1700: the bridge's own
    lines.push(
      JSON.stringify({
        at: new Date(start + i * 300_000).toISOString(),
        healthy: !stale && i % 40 !== 1, // down during each planned reconnect
        fresh: !stale,
        homekit: { accepted: Math.floor(i / 9), refused: i < 1700 ? 0 : 1 },
        session: 'ready',
        relayFresh: !(i >= 2000 && i < 2006),
        comfort: { setpointC: 22, deltaC: 1, trim: 0, capped: i % 50 === 0 },
        metrics: {
          session: {
            sessions,
            unexpectedDrops: drops,
            recycles: sessions,
            connectedVia: { unicast: sessions, broadcast: 0, either: 0 },
          },
          gate: {
            sent,
            retries,
            unresolved: 0,
            mismatches: 0,
            ackLatencyBucketsMs: [50, 100, 250, 500, 1000, 2000, 3000, null],
            ackLatencyCounts: lat.slice(),
          },
        },
      }),
    );
  }
  return lines.join('\n');
}

/**
 * Reads the ping log: one line per change, "2026-12-20 21:19:44 module DOWN" from
 * ops/ping-module.sh, or "Sun 21:19:44 module DOWN" from the older loop, whose dates are rebuilt by
 * walking back from the file's modification time. Returns the module's gaps and the stretches the
 * log covers, as epoch milliseconds.
 */
function readPingLog(path) {
  const dated = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) (module|router) (up|DOWN)$/;
  const weekday =
    /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (\d{2}):(\d{2}):(\d{2}) (module|router) (up|DOWN)$/;
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const lines = fs
    .readFileSync(path, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const mtime = fs.statSync(path).mtime;
  let cursor = new Date(mtime.getFullYear(), mtime.getMonth(), mtime.getDate());
  const rows = [];
  let skipped = 0;
  for (let k = lines.length - 1; k >= 0; k--) {
    let m = dated.exec(lines[k]);
    if (m) {
      const [, y, mo, d, h, mi, s, host, state] = m;
      cursor = new Date(+y, +mo - 1, +d);
      rows.push({
        t: new Date(+y, +mo - 1, +d, +h, +mi, +s).getTime(),
        host,
        up: state === 'up',
        dated: true,
      });
      continue;
    }
    m = weekday.exec(lines[k]);
    if (!m) {
      skipped++;
      continue;
    }
    const [, day, h, mi, s, host, state] = m;
    while (days[cursor.getDay()] !== day)
      cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() - 1);
    const t = new Date(
      cursor.getFullYear(),
      cursor.getMonth(),
      cursor.getDate(),
      +h,
      +mi,
      +s,
    ).getTime();
    rows.push({ t, host, up: state === 'up', dated: false });
  }
  rows.reverse();
  // Stretches the log covers: split wherever it was silent for longer than the loop ever is.
  const cover = [];
  for (const r of rows) {
    const last = cover[cover.length - 1];
    if (last && r.t - last.end <= SILENCE_MS[r.dated ? 'dated' : 'weekday']) last.end = r.t;
    else cover.push({ start: r.t, end: r.t });
  }
  for (const c of cover) c.end += BRIDGE_GRACE_MS;
  // The module's gaps: from the first unanswered ping to the next answer (or the end of the stretch).
  const gaps = [];
  let down;
  for (const r of rows) {
    if (r.host !== 'module') continue;
    if (!r.up && down === undefined) down = r.t;
    else if (r.up && down !== undefined) {
      gaps.push({ start: down, end: r.t });
      down = undefined;
    }
  }
  if (down !== undefined) gaps.push({ start: down, end: Infinity });
  // A gap can't run on past the stretch it started in: a stopped loop says nothing about the module.
  for (const g of gaps) {
    const c = cover.find((x) => g.start >= x.start && g.start <= x.end);
    g.end = Math.min(g.end, c ? c.end : g.start);
  }
  return { rows, cover, gaps: gaps.filter((g) => g.end - g.start >= MODULE_GAP_MS), skipped };
}

if (file && !args.includes('--demo') && !fs.existsSync(file)) {
  console.error(`no ${file} yet: the bridge adds a line every 5 minutes, and the report needs two`);
  process.exit(1);
}
if (pingFile && !fs.existsSync(pingFile)) {
  console.error(`no ${pingFile}: start ops/ping-module.sh, or leave out --ping`);
  process.exit(1);
}
const text = args.includes('--demo') ? demo() : file ? fs.readFileSync(file, 'utf8') : undefined;
if (!text) {
  console.error(
    'usage: soak-report.mjs <metrics.jsonl> [--ping <module-ping.log>] [--days 7]   |   soak-report.mjs --demo',
  );
  process.exit(2);
}

const samples = text
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => {
    try {
      return JSON.parse(l);
    } catch {
      return undefined;
    }
  })
  .filter(Boolean)
  .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
if (samples.length < 2) {
  console.error('not enough samples yet');
  process.exit(1);
}

/** Sum of increases of a counter, treating a decrease as a restart. */
function increase(get) {
  let total = 0;
  let prev;
  for (const s of samples) {
    const v = get(s);
    if (typeof v !== 'number') continue;
    if (prev === undefined) prev = v;
    else {
      total += v >= prev ? v - prev : v;
      prev = v;
    }
  }
  return total;
}

function latencyPercentile(p) {
  // Histogram deltas across the run (restarts handled per bucket).
  const first = samples.find((s) => s.metrics?.gate?.ackLatencyCounts);
  if (!first) return undefined;
  const bounds = first.metrics.gate.ackLatencyBucketsMs.map((b) => (b === null ? Infinity : b));
  const counts = bounds.map((_, i) => increase((s) => s.metrics?.gate?.ackLatencyCounts?.[i]));
  const total = counts.reduce((a, b) => a + b, 0);
  if (total === 0) return undefined;
  let acc = 0;
  for (let i = 0; i < counts.length; i++) {
    acc += counts[i];
    if (acc / total >= p) return bounds[i] === Infinity ? '> 3000 ms' : `≤ ${bounds[i]} ms`;
  }
  return undefined;
}

const t0 = Date.parse(samples[0].at);
const t1 = Date.parse(samples[samples.length - 1].at);
const days = (t1 - t0) / 86_400_000;
const pct = (n, d) => (d === 0 ? '—' : `${((100 * n) / d).toFixed(2)}%`);
const up = (s) => s.fresh ?? s.healthy;
const available = samples.filter(up).length;
const sessionUp = samples.filter((s) => s.healthy).length;
const legacy = samples.filter((s) => s.fresh === undefined).length;
const relayFresh = samples.filter((s) => s.relayFresh).length;
const capped = samples.filter((s) => s.comfort?.capped).length;
const sessions = increase((s) => s.metrics?.session?.sessions);
const drops = increase((s) => s.metrics?.session?.unexpectedDrops);
const sent = increase((s) => s.metrics?.gate?.sent);
const retries = increase((s) => s.metrics?.gate?.retries);
const unresolved = increase((s) => s.metrics?.gate?.unresolved);
const mismatches = increase((s) => s.metrics?.gate?.mismatches);
// Changes HomeKit asked for. A refused one never becomes a command, so the counts above can't show it.
const taken = increase((s) => s.homekit?.accepted);
const refused = increase((s) => s.homekit?.refused);
const countsHomeKit = samples.some((s) => s.homekit);

// Whose is each stale sample: 'ping' (the module was off the network, by the ping log), 'drop'
// (no ping log then, but the module had ended the session since the last fresh sample) or 'bridge'.
const ping = pingFile ? readPingLog(pingFile) : undefined;
const covered = (t) => ping?.cover.some((c) => t >= c.start && t <= c.end) ?? false;
const owner = new Map();
let lastFresh = samples[0];
for (const s of samples) {
  if (up(s)) {
    lastFresh = s;
    continue;
  }
  const t = Date.parse(s.at);
  let who = 'bridge';
  if (covered(t)) {
    if (ping.gaps.some((g) => t >= g.start - 10_000 && t <= g.end + BRIDGE_GRACE_MS)) who = 'ping';
  } else {
    const before = lastFresh.metrics?.session;
    const now = s.metrics?.session;
    const sameRun = (now?.sessions ?? 0) >= (before?.sessions ?? 0);
    if (sameRun && (now?.unexpectedDrops ?? 0) > (before?.unexpectedDrops ?? 0)) who = 'drop';
  }
  owner.set(s, who);
}
const stale = samples.length - available;
const byPing = [...owner.values()].filter((w) => w === 'ping').length;
const byDrop = [...owner.values()].filter((w) => w === 'drop').length;
const againstBridge = [...owner.values()].filter((w) => w === 'bridge').length;
const bridgeAvailability = 1 - againstBridge / samples.length;

const outages = [];
let run;
for (const s of samples) {
  if (!up(s)) {
    if (!run) run = { from: s.at, bridge: false };
    if (owner.get(s) === 'bridge') run.bridge = true;
  } else if (run) {
    outages.push(
      `${run.from} → ${s.at}${run.bridge ? ' (counted against the bridge)' : ' (the module)'}`,
    );
    run = undefined;
  }
}
if (run)
  outages.push(
    `${run.from} → (still down)${run.bridge ? ' (counted against the bridge)' : ' (the module)'}`,
  );

let pingNote;
if (ping) {
  const fmt = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const spans = ping.cover.map((c) => `${fmt(c.start)} → ${fmt(c.end)}`).join('; ');
  const uncovered = [...owner.keys()].filter((s) => !covered(Date.parse(s.at))).length;
  pingNote =
    `Ping log ${pingFile}: ${ping.rows.length} lines covering ${spans}.` +
    (ping.skipped ? ` ${ping.skipped} lines it couldn't read were skipped.` : '') +
    (uncovered
      ? ` ${uncovered} stale samples fall outside it and are judged by the bridge's counters.`
      : '');
} else {
  pingNote =
    "No ping log (--ping): a stale sample counts as the module's only if the module had ended the " +
    "session since the last fresh sample, and the bridge's minute to get back can't be checked.";
}

const passDays = days >= minDays;
const passBridge = bridgeAvailability >= 0.99;
const passUnresolved = unresolved === 0;
const pass = passDays && passBridge && passUnresolved;

console.log(`# Soak report

${new Date(t0).toISOString()} → ${new Date(t1).toISOString()} (${days.toFixed(1)} days, ${samples.length} samples)

| Measure | Value |
|---|---|
| Link availability (state under 90 s old) | ${pct(available, samples.length)} |
| Stale samples | ${stale} |
| … the module off the network (ping log) | ${byPing} |
| … after the module ended the session (no ping log then) | ${byDrop} |
| … counted against the bridge | ${againstBridge} |
| Bridge availability (G3: not counting the module's outages) | ${pct(samples.length - againstBridge, samples.length)} |
| Session up (planned reconnects count as down) | ${pct(sessionUp, samples.length)} |
| Sessions started | ${sessions} (${(sessions / Math.max(days, 1 / 24)).toFixed(1)} per day) |
| Sessions dropped by the module | ${drops} |
| Commands sent | ${sent} |
| Retries | ${retries} |
| Unresolved commands | ${unresolved} |
| HomeKit changes refused (the module gone 5 minutes or more) | ${countsHomeKit ? `${refused} of ${taken + refused}` : '— (not counted before 0.2.0)'} |
| Read-back mismatches | ${mismatches} |
| Ack latency p50 / p95 | ${latencyPercentile(0.5) ?? '—'} / ${latencyPercentile(0.95) ?? '—'} |
| HomePod relay fresh | ${pct(relayFresh, samples.length)} |
| Comfort setpoint at the cap | ${pct(capped, samples.length)} |

${pingNote}
${legacy ? `\n${legacy} of the samples are from before the bridge recorded freshness, so they count by session state.\n` : ''}
## Outages

${outages.length ? outages.map((o) => `- ${o}`).join('\n') : '- none'}

## Gate G3

- ${passDays ? '✅' : '❌'} at least ${minDays} days of data (${days.toFixed(1)})
- ${passUnresolved ? '✅' : '❌'} no unresolved commands (${unresolved})
- ${passBridge ? '✅' : '❌'} bridge availability ≥ 99% (${(bridgeAvailability * 100).toFixed(2)}%), not counting the module's outages

**${pass ? 'PASS — hand over to the family.' : 'NOT YET — look at the outages counted against the bridge, fix their cause and keep soaking.'}**`);
process.exit(pass ? 0 : 1);
