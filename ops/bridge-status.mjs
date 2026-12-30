#!/usr/bin/env node
// What the bridge on this Mac is doing: the service, the module link, the HomePod readings, the
// HomeKit pairing, and what happens after a restart. It changes nothing, so run it any time.
//
//   node ops/bridge-status.mjs               everything, with the last log lines
//   node ops/bridge-status.mjs --brief       what ops/install-bridge.sh prints at the end
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const LABEL = 'home.climate.bridge';
const RELAY_LABEL = 'home.climate.relay';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = os.homedir();
const bridgeLog =
  process.env.BRIDGE_LOG ?? path.join(home, 'Library', 'Logs', 'climate-bridge.log');
const relayLog = path.join(home, 'Library', 'Logs', 'climate-relay.log');

let args;
try {
  ({ values: args } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== '--'),
    options: {
      storage: { type: 'string', default: path.join(home, '.homebridge') },
      brief: { type: 'boolean', default: false },
    },
  }));
} catch (err) {
  console.error(
    `bridge-status: ${err.message}\nusage: ops/bridge-status.mjs [--brief] [--storage <dir>]`,
  );
  process.exit(2);
}

const run = (cmd, argv) => {
  try {
    return execFileSync(cmd, argv, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    });
  } catch {
    return undefined;
  }
};
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};
const tail = (file, n) => {
  try {
    return fs.readFileSync(file, 'utf8').trimEnd().split('\n').slice(-n);
  } catch {
    return [];
  }
};
// The last assignment wins, as in ops/run-bridge.sh.
function envValue(key) {
  let value;
  try {
    for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split('\n')) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && m[1] === key) value = m[2].replace(/^["']|["']$/g, '');
    }
  } catch {
    // no .env
  }
  return value;
}
const show = (label, text) => console.log(`${label.padEnd(11)}${text}`);
const nextSteps = [];

// ------------------------------------------------------------------ service

function launchd(target) {
  const out = run('launchctl', ['print', target]);
  if (!out) return undefined;
  const field = (name) => new RegExp(`^\\s*${name} = (.+)$`, 'm').exec(out)?.[1];
  return { state: field('state'), pid: field('pid'), lastExit: field('last exit code') };
}

const uid = os.userInfo().uid;
const daemonPlist = `/Library/LaunchDaemons/${LABEL}.plist`;
const agentPlist = path.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
let kind;
let info;
if (fs.existsSync(daemonPlist)) {
  kind = 'LaunchDaemon: starts at boot';
  info = launchd(`system/${LABEL}`);
} else if (fs.existsSync(agentPlist)) {
  kind = 'LaunchAgent: starts when you log in';
  info = launchd(`gui/${uid}/${LABEL}`);
}
if (!kind) {
  show('Service:', 'not installed');
  nextSteps.push('Install it: ops/install-bridge.sh --module-host <module IP> --rooms kitchen');
} else if (!info) {
  show('Service:', `${kind}; installed, but launchctl doesn't list it as loaded`);
  nextSteps.push('Load it again: ops/install-bridge.sh');
} else if (info.state === 'running' && info.pid) {
  // run-bridge.sh execs Homebridge in the same process, so until then the job is still the launcher.
  const waiting = /run-bridge\.sh/.test(run('ps', ['-o', 'command=', '-p', info.pid]) ?? '');
  show(
    'Service:',
    `${kind}; ${waiting ? 'waiting for the network before starting Homebridge' : 'running'} (pid ${info.pid})`,
  );
} else {
  show(
    'Service:',
    `${kind}; ${info.state ?? 'not running'}${info.lastExit ? ` (last exit code ${info.lastExit})` : ''}`,
  );
}

// ------------------------------------------------------------------ bridge and module

const config = readJson(path.join(args.storage, 'config.json'));
const platform = config?.platforms?.find((p) => p?.platform === 'BonaireLocal');
const port = platform?.relay?.port ?? 8587;
const url = `http://127.0.0.1:${port}`;
const token = envValue('RELAY_TOKEN');

async function get(pathname, auth) {
  try {
    const res = await fetch(`${url}${pathname}`, {
      headers: auth ? { authorization: `Bearer ${auth}` } : {},
      signal: AbortSignal.timeout(3000),
    });
    let body;
    try {
      body = await res.json();
    } catch {
      body = undefined;
    }
    return { status: res.status, body };
  } catch {
    return { status: 0 };
  }
}

const health = await get('/healthz');
let state;
if (health.status === 0) {
  show('Bridge:', `not answering at ${url}`);
} else {
  if (token) state = (await get('/api/v1/state', token)).body;
  const link = state?.link;
  if (health.status === 200) {
    show(
      'Bridge:',
      `answering at ${url}; Bonaire link up${link?.remote ? ` (module ${link.remote})` : ''}`,
    );
  } else {
    show(
      'Bridge:',
      `answering at ${url}; Bonaire link DOWN${link?.session ? ` (${link.session})` : ''}`,
    );
    const moduleHost = platform?.module?.host ?? 'the module';
    if ((link?.counters?.sessions ?? 0) > 0) {
      // It has connected since the bridge started, so the network path and permissions work.
      nextSteps.push(
        `Link down. The module has connected since the bridge started, so the Mac's network permission is fine, and short drops recover by themselves. If it stays down: check no phone has the Bonaire app open, then ping ${moduleHost} to see whether the module is still on Wi-Fi.`,
      );
    } else {
      nextSteps.push(
        `Link down, and the module hasn't connected since the bridge started. 1) Close the Bonaire app on every phone (the module talks to one client at a time). 2) ping ${moduleHost}: if there's no reply, the module is off the network. 3) System Settings → Privacy & Security → Local Network: switch node on; if macOS asked whether node may find devices on your local network, the answer must be Allow.`,
      );
    }
  }
  const c = link?.counters;
  if (c) {
    const since = link.since ? new Date(link.since) : undefined;
    const hours = since ? (Date.now() - since.getTime()) / 3_600_000 : 0;
    const sinceText = since
      ? `since ${since.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${hours >= 1 ? ` (${Math.round(hours)} h)` : ''}`
      : 'since the bridge started';
    const rescued =
      c.handshakesRescued !== undefined ? ` (${c.handshakesRescued} saved by asking again)` : '';
    show(
      'Counters:',
      `${sinceText}: ${c.sessions} connections, ${c.handshakeFailures} failed at the first step${rescued}, ${c.unexpectedDrops} ended by the module, ${c.discoveryTimeouts} searches unanswered`,
    );
  }
  const recycle = platform?.session?.recycleAfterSec ?? 1080;
  show(
    'Reconnect:',
    recycle === 0
      ? 'only when a connection fails'
      : `every ${recycle} s (planned; ops/install-bridge.sh --reconnect-every never to stop)`,
  );
  if (fs.existsSync(path.join(args.storage, 'bonaire-debug'))) {
    show('Debug:', 'on (turn off with: ops/install-bridge.sh --debug off)');
  }
}
if (state?.module) {
  const m = state.module;
  const names = state.installation?.zoneNames ?? {};
  const temps = m.zoneTemps
    ? Object.entries(m.zoneTemps)
        .map(([zone, t]) => `${names[zone] ?? `zone ${zone}`} ${t} °C`)
        .join(', ')
    : m.roomTemp !== undefined
      ? `${m.roomTemp} °C`
      : '';
  const power =
    m.system === 'on' ? `on (${[m.type, m.mode].filter(Boolean).join(', ')})` : (m.system ?? '?');
  show(
    'Heater:',
    `${power}, setpoint ${m.setPoint ?? '?'} °C${temps ? `; Navigator reads ${temps}` : ''}`,
  );
}
if (state) {
  const zoneNames = state.installation?.zoneNames ?? {};
  const configured = Array.isArray(platform?.comfort?.rooms) ? platform.comfort.rooms : [];
  // With rooms linked to zones, the readings in use follow the zones that are on (ADR-015).
  const linked = configured.some((c) => c?.zone) && Array.isArray(state.comfortRooms);
  const rooms = (state.rooms ?? [])
    .map((r) => {
      const notes = [];
      if (r.fresh === false && r.ageSec !== null && r.ageSec !== undefined) notes.push('stale');
      const wanted = configured.find((c) => c?.id === r.id)?.zone;
      if (r.zoneId !== undefined && r.zoneId !== null) {
        notes.push(`${zoneNames[r.zoneId] ?? `zone ${r.zoneId}`} zone`);
      } else if (wanted) {
        notes.push(`zone "${wanted}" not found on the module`);
      }
      // In use: in a zone that is on and fresh. A missing or stale reading is skipped.
      if (linked && state.comfortRooms.includes(r.id) && r.fresh) notes.push('in use');
      const extra = notes.length > 0 ? ` (${notes.join(', ')})` : '';
      if (r.ageSec === null || r.ageSec === undefined) return `${r.id}: no reading yet${extra}`;
      return `${r.id} ${r.temperatureC} °C, ${r.ageSec} s ago${extra}`;
    })
    .join('; ');
  show('HomePods:', rooms || 'no rooms configured');
  const inUse = (state.rooms ?? []).filter((r) => r.fresh && state.comfortRooms?.includes(r.id));
  if (linked && inUse.length === 0) {
    show(
      '',
      state.comfortRooms.length === 0
        ? 'no HomePod is in a zone that is on, so the thermostat shows the Navigator reading'
        : 'no fresh reading from the HomePods in the zones that are on, so the thermostat shows the Navigator reading',
    );
  }
  const comfortOn = platform?.comfort?.enabled === true;
  show(
    'Comfort:',
    comfortOn
      ? `on${state.comfort?.setpointC !== undefined ? `; setpoint ${state.comfort.setpointC} °C for a target of ${state.targetC} °C` : ''}`
      : 'off (turn on with: ops/install-bridge.sh --comfort on)',
  );
  if (state.overrideUntil)
    show(
      '',
      `paused for a Navigator change until ${new Date(state.overrideUntil).toLocaleTimeString()}`,
    );
  const r = state.appReports;
  if (r) {
    const at = r.last && new Date(r.last.at);
    show(
      'Reports:',
      at
        ? `${r.count} from the app, the newest ${at.toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} from ${r.last.from}: ${r.last.what}`
        : 'none from the app yet',
    );
    if (r.last) show('', r.last.issue ?? `in ${r.folder}`);
    if (r.github) {
      const waiting = r.waiting ? `, ${r.waiting} waiting` : '';
      show(
        '',
        r.github.problem
          ? `NOT going to GitHub${waiting}: ${r.github.problem}`
          : `going to ${r.github.repo} on GitHub${waiting}`,
      );
      if (r.github.problem && r.github.problem !== 'not checked yet') {
        nextSteps.push(
          `Problem reports aren't reaching GitHub: ${r.github.problem}. ops/README.md, "Problem reports", has the steps.`,
        );
      }
    }
  }
} else if (health.status !== 0 && !token) {
  show('HomePods:', 'unknown: RELAY_TOKEN is not in .env');
}

// ------------------------------------------------------------------ HomeKit pairing

if (config?.bridge?.username) {
  const id = config.bridge.username.replace(/:/g, '').toUpperCase();
  const accessoryInfo = readJson(path.join(args.storage, 'persist', `AccessoryInfo.${id}.json`));
  const paired = Object.keys(accessoryInfo?.pairedClients ?? {}).length > 0;
  if (paired) {
    show('HomeKit:', `"${config.bridge.name}" is paired`);
  } else {
    show('HomeKit:', `"${config.bridge.name}" is not paired yet; setup code ${config.bridge.pin}`);
    const uri = tail(bridgeLog, 2000)
      .map((line) => /X-HM:\/\/[0-9A-Z]+/.exec(line)?.[0])
      .filter(Boolean)
      .pop();
    let qrShown = false;
    if (uri && health.status !== 0) {
      try {
        // pnpm links Homebridge's own dependencies next to its real folder, so resolve from there.
        const homebridgePkg = fs.realpathSync(
          path.join(
            root,
            'packages',
            'homebridge-bonaire-local',
            'node_modules',
            'homebridge',
            'package.json',
          ),
        );
        createRequire(homebridgePkg)('qrcode-terminal').generate(uri, { small: true }, (qr) =>
          console.log(qr.replace(/^/gm, '           ')),
        );
        qrShown = true;
      } catch {
        // no QR code; the setup code is enough
      }
    }
    nextSteps.push(
      `Pair it: Home app → + → Add Accessory → ${qrShown ? 'scan the QR code above, or ' : ''}More options… → ${config.bridge.name} → enter ${config.bridge.pin}. Accept "Uncertified Accessory".`,
    );
  }
}

// ------------------------------------------------------------------ relay

const relay = launchd(`gui/${uid}/${RELAY_LABEL}`);
if (!relay) {
  show('Relay:', 'schedule not installed');
  nextSteps.push('Turn the HomePod relay on: relay/install.sh');
} else {
  // The relay logs only changes, so its last line can be days old. Lines from bash itself (such as
  // "Terminated: 15") carry no time, so give the time the log was last written.
  const last = tail(relayLog, 1)[0];
  let when = '';
  if (last && !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} /.test(last)) {
    try {
      const at = fs.statSync(relayLog).mtime;
      when = ` (${at.toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })})`;
    } catch {
      when = '';
    }
  }
  show('Relay:', `every 2 minutes${last ? `; last log line${when}: ${last}` : ''}`);
}

// ------------------------------------------------------------------ the Mac, after a restart

if (!args.brief && kind) {
  const fileVault = run('fdesetup', ['isactive'])?.trim() === 'true';
  const autoLogin = run('defaults', [
    'read',
    '/Library/Preferences/com.apple.loginwindow',
    'autoLoginUser',
  ]);
  const sleepOnPower = /AC Power:[\s\S]*?\n\s*sleep\s+(\d+)/.exec(
    run('pmset', ['-g', 'custom']) ?? '',
  )?.[1];
  const blockAll = /enabled/i.test(
    run('/usr/libexec/ApplicationFirewall/socketfilterfw', ['--getblockall']) ?? '',
  );
  const daemon = fs.existsSync(daemonPlist);
  const order = daemon
    ? 'the bridge starts at boot and the relay when you log in.'
    : 'the bridge and the relay start when you log in.';
  const login = fileVault
    ? ' FileVault is on, so after a power cut the Mac waits for your password at startup.'
    : autoLogin
      ? ' Auto-login is on, so that happens by itself.'
      : '';
  show('Restart:', `${order}${login}`);
  if (sleepOnPower !== undefined && sleepOnPower !== '0') {
    show(
      'Sleep:',
      `this Mac sleeps after ${sleepOnPower} min on power; the bridge stops while it sleeps.`,
    );
    nextSteps.push(
      'Keep the Mac awake on power: System Settings → Battery → Options → "Prevent automatic sleeping on power adapter when the display is off".',
    );
  }
  if (blockAll) {
    show(
      'Firewall:',
      "blocks ALL incoming connections: the module and HomeKit can't reach the bridge.",
    );
  }
}
if (!args.brief) {
  const lines = tail(bridgeLog, 8);
  if (lines.length) {
    console.log(`\nLast lines of ${bridgeLog}:`);
    for (const line of lines) console.log(`  ${line}`);
  }
}

if (nextSteps.length) {
  console.log('\nNext:');
  for (const step of nextSteps) console.log(`  - ${step}`);
}
