#!/usr/bin/env node
// Soak report from the plugin's metrics.jsonl (written every 5 minutes).
// Decides gate G3 (PLAN.md §5): ≥ 99% link availability over ≥ 7 days, no unresolved commands.
// Availability counts the samples where the bridge's newest state from the module was under 90 s
// old ("fresh"), so its planned reconnects don't count as outages (ADR-018). Lines written before
// the bridge recorded freshness count by session state, as they used to.
//
//   node ops/soak-report.mjs /var/lib/homebridge/bonaire-local/metrics.jsonl [--days 7] > soak.md
//   node ops/soak-report.mjs --demo            # synthetic data, to see the format
import fs from 'node:fs';

const args = process.argv.slice(2);
const daysArg = args.indexOf('--days');
const minDays = daysArg >= 0 ? Number(args[daysArg + 1]) : 7;
const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--days');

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
    if (i % 300 === 7) drops++;
    if (i % 6 === 0) {
      sent++;
      lat[i % 18 === 0 ? 3 : 1]++;
    }
    if (i % 500 === 3) retries++;
    if (i === 1500) sessions = 1; // a restart resets counters
    lines.push(
      JSON.stringify({
        at: new Date(start + i * 300_000).toISOString(),
        healthy: !(i >= 900 && i < 903) && i % 40 !== 1, // down during each planned reconnect
        fresh: !(i >= 900 && i < 903),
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

if (file && !args.includes('--demo') && !fs.existsSync(file)) {
  console.error(`no ${file} yet: the bridge adds a line every 5 minutes, and the report needs two`);
  process.exit(1);
}
const text = args.includes('--demo') ? demo() : file ? fs.readFileSync(file, 'utf8') : undefined;
if (!text) {
  console.error('usage: soak-report.mjs <metrics.jsonl> [--days 7]   |   soak-report.mjs --demo');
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
const availability = available / samples.length;
const outages = [];
let downStart;
for (const s of samples) {
  if (!up(s) && downStart === undefined) downStart = s.at;
  if (up(s) && downStart !== undefined) {
    outages.push(`${downStart} → ${s.at}`);
    downStart = undefined;
  }
}
if (downStart !== undefined) outages.push(`${downStart} → (still down)`);

const passDays = days >= minDays;
const passAvail = availability >= 0.99;
const passUnresolved = unresolved === 0;
const pass = passDays && passAvail && passUnresolved;

console.log(`# Soak report

${new Date(t0).toISOString()} → ${new Date(t1).toISOString()} (${days.toFixed(1)} days, ${samples.length} samples)

| Measure | Value |
|---|---|
| Link availability (state under 90 s old) | ${pct(available, samples.length)} |
| Session up (planned reconnects count as down) | ${pct(sessionUp, samples.length)} |
| Sessions started | ${sessions} (${(sessions / Math.max(days, 1 / 24)).toFixed(1)} per day) |
| Sessions dropped by the module | ${drops} |
| Commands sent | ${sent} |
| Retries | ${retries} |
| Unresolved commands | ${unresolved} |
| Read-back mismatches | ${mismatches} |
| Ack latency p50 / p95 | ${latencyPercentile(0.5) ?? '—'} / ${latencyPercentile(0.95) ?? '—'} |
| HomePod relay fresh | ${pct(relayFresh, samples.length)} |
| Comfort setpoint at the cap | ${pct(capped, samples.length)} |
${legacy ? `\n${legacy} of the samples are from before the bridge recorded freshness, so they count by session state.\n` : ''}
## Outages

${outages.length ? outages.map((o) => `- ${o}`).join('\n') : '- none'}

## Gate G3

- ${passDays ? '✅' : '❌'} at least ${minDays} days of data (${days.toFixed(1)})
- ${passAvail ? '✅' : '❌'} availability ≥ 99% (${(availability * 100).toFixed(2)}%)
- ${passUnresolved ? '✅' : '❌'} no unresolved commands (${unresolved})

**${pass ? 'PASS — hand over to the family.' : 'NOT YET — tune session settings and keep soaking.'}**`);
process.exit(pass ? 0 : 1);
