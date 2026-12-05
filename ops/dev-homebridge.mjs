#!/usr/bin/env node
// Development bridge: the simulator plus a real Homebridge running the bundled plugin, advertised
// on your LAN so you can pair it into a separate "Climate Dev" home on your phone.
//
//   pnpm bundle && pnpm dev:bridge                 # healthy simulator
//   pnpm dev:bridge --scenario flaky               # any simulator scenario (pnpm sim --list)
//   pnpm dev:bridge --scenario home --rooms kitchen --relay-port 8587
//                                                  # your system, your HomePod rooms, and the
//                                                  # real bridge's relay port and token (.env)
//   pnpm dev:bridge --scenario home --rooms "kitchen,upstairs" --zones "kitchen=downstairs,upstairs=upstairs"
//                                                  # HomePods linked to their zones (ADR-015)
//
// The simulator and the plugin's module connection stay on 127.0.0.1, so nothing talks to the real
// Bonaire module. State lives in .dev-homebridge/ (gitignored) so the pairing survives restarts.
// Ctrl-C stops everything.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseZones } from './live-config.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginDir = path.join(root, 'packages', 'homebridge-bonaire-local');
const simBundle = path.join(root, 'packages', 'myclimate', 'dist', 'myclimate-sim.mjs');
const homebridgeBin = path.join(pluginDir, 'node_modules', 'homebridge', 'bin', 'homebridge.js');

const { values: args } = parseArgs({
  // pnpm may pass a literal "--" through; ignore it.
  args: process.argv.slice(2).filter((a) => a !== '--'),
  options: {
    scenario: { type: 'string', default: 'healthy' },
    'hap-port': { type: 'string', default: '51836' },
    'relay-port': { type: 'string', default: '18587' },
    rooms: { type: 'string' },
    zones: { type: 'string' },
    insecure: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});
if (args.help) {
  console.log(`dev-homebridge: simulator + Homebridge + plugin for a "Climate Dev" home

  --scenario <name>    simulator scenario (default healthy)
  --hap-port <n>       HomeKit port (default 51836)
  --relay-port <n>     relay API port on 127.0.0.1 (default 18587; 8587 matches the real bridge)
  --rooms <list>       HomePod rooms, e.g. "kitchen" or "kitchen,bed1=Main bedroom"
                       (default: lounge, bed1, bed2, as in the TESTING.md checklist)
  --zones <list>       which zone each of those rooms is in, e.g. "kitchen=downstairs,upstairs=upstairs"
                       (zone names or numbers; with --rooms)
  --insecure           also allow unpaired HAP reads/writes (curl debugging)`);
  process.exit(0);
}

for (const f of [path.join(pluginDir, 'dist', 'index.js'), simBundle, homebridgeBin]) {
  if (!fs.existsSync(f)) {
    console.error(`missing ${path.relative(root, f)} — run "pnpm install" and "pnpm bundle" first`);
    process.exit(2);
  }
}

const work = path.join(root, '.dev-homebridge');
const storage = path.join(work, 'storage');
const plugin = path.join(work, 'plugins', 'homebridge-bonaire-local');
fs.mkdirSync(path.join(plugin, 'dist'), { recursive: true });
fs.mkdirSync(storage, { recursive: true });
// Fresh copy of the plugin on every start, so a new `pnpm bundle` is picked up.
for (const f of ['package.json', 'config.schema.json', 'dist/index.js']) {
  fs.copyFileSync(path.join(pluginDir, f), path.join(plugin, f));
}

// Use the real RELAY_TOKEN from .env when there is one, so a Shortcut built against the dev bridge
// keeps working with the real bridge. Otherwise keep a throwaway token in .dev-homebridge/.
function envValue(key) {
  const file = path.join(root, '.env');
  if (!fs.existsSync(file)) return undefined;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && m[1] === key) return m[2].replace(/^["']|["']$/g, '');
  }
  return undefined;
}
const envToken = envValue('RELAY_TOKEN');
const tokenFromEnv = Boolean(envToken && envToken.length >= 16 && !envToken.startsWith('replace-'));
const tokenFile = path.join(work, 'relay-token');
if (!tokenFromEnv && !fs.existsSync(tokenFile)) {
  fs.writeFileSync(tokenFile, crypto.randomBytes(24).toString('hex') + '\n', { mode: 0o600 });
}
const token = tokenFromEnv ? envToken : fs.readFileSync(tokenFile, 'utf8').trim();

const capitalise = (s) => s.replace(/(^|\s)(\p{Ll})/gu, (_m, sp, ch) => sp + ch.toUpperCase());
function parseRooms(list) {
  return list
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const [id, ...rest] = item.split('=');
      const name = rest.join('=').trim();
      if (!/^[a-z0-9_-]+$/.test(id.trim())) {
        console.error(`--rooms: "${id}" must be lowercase letters, digits, - or _`);
        process.exit(2);
      }
      return { id: id.trim(), name: name || capitalise(id.trim()) };
    });
}
let zoneLinks;
try {
  zoneLinks = args.zones === undefined ? undefined : parseZones(args.zones);
} catch (err) {
  console.error(err.message);
  process.exit(2);
}
if (zoneLinks && !args.rooms) {
  console.error('--zones needs --rooms');
  process.exit(2);
}
const comfort = args.rooms
  ? // The plugin builds one source per room (plus Average when there are several), or one source
    // that follows the zones when the rooms have zones.
    {
      enabled: true,
      rooms: parseRooms(args.rooms).map((r) =>
        zoneLinks?.has(r.id) ? { ...r, zone: zoneLinks.get(r.id) } : r,
      ),
    }
  : {
      enabled: true,
      rooms: [
        { id: 'lounge', name: 'Lounge' },
        { id: 'bed1', name: 'Main bedroom' },
        { id: 'bed2', name: 'Kids room' },
      ],
      sources: [
        { id: 'lounge', name: 'Lounge', rooms: ['lounge'] },
        { id: 'bedrooms', name: 'Bedrooms', rooms: ['bed1', 'bed2'] },
      ],
      defaultSource: 'lounge',
    };

const PIN = '031-45-154';
const configFile = path.join(storage, 'config.json');
// The bridge identity (username) is kept once written, so re-running doesn't break the pairing.
const existing = fs.existsSync(configFile)
  ? JSON.parse(fs.readFileSync(configFile, 'utf8'))
  : undefined;
const config = {
  bridge: existing?.bridge ?? {
    name: 'Climate Dev Bridge',
    username: '0E:3C:2A:DE:00:01',
    port: Number(args['hap-port']),
    pin: PIN,
    advertiser: 'ciao',
  },
  platforms: [
    {
      platform: 'BonaireLocal',
      name: 'Bonaire Dev',
      module: {
        host: '127.0.0.1',
        localAddress: '127.0.0.1',
        discoveryMode: 'unicast',
        listenPort: 11003,
        discoveryPort: 11001,
      },
      comfort,
      relay: {
        enabled: true,
        port: Number(args['relay-port']),
        bindAddress: '127.0.0.1',
        tokenEnv: 'DEV_RELAY_TOKEN',
      },
      relayTick: false,
      metricsLog: true,
    },
  ],
};
fs.writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n');

const children = [];
const start = (name, argv, env = {}) => {
  const child = spawn(process.execPath, argv, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...env },
  });
  const prefix = (chunk) =>
    String(chunk)
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => `[${name}] ${line}`)
      .join('\n') + '\n';
  child.stdout.on('data', (d) => process.stdout.write(prefix(d)));
  child.stderr.on('data', (d) => process.stderr.write(prefix(d)));
  child.on('exit', (code, signal) => {
    if (stopping) return;
    if (name === 'sim') {
      // Keep Homebridge up so you can watch the link drop (Bonaire Link opens, No Response).
      console.log(
        `[dev] simulator stopped (${signal ?? code}); Homebridge keeps running. Restart the simulator with:`,
      );
      console.log(
        `[dev]   pnpm sim --scenario ${args.scenario} --host 127.0.0.1 --udp-port 11001 --connect-back-port 11003`,
      );
      return;
    }
    console.log(`[dev] ${name} exited (${signal ?? code})`);
    shutdown(code ?? 1);
  });
  children.push(child);
  return child;
};

let stopping = false;
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const c of children) if (c.exitCode === null) c.kill('SIGTERM');
  setTimeout(() => process.exit(code), 800).unref();
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

start('sim', [
  simBundle,
  '--scenario',
  args.scenario,
  '--host',
  '127.0.0.1',
  '--udp-port',
  '11001',
  '--connect-back-port',
  '11003',
  '--quiet',
]);
const hbArgs = [
  homebridgeBin,
  '-U',
  storage,
  '-P',
  path.dirname(plugin),
  '--strict-plugin-resolution',
  '-T',
];
if (args.insecure) hbArgs.push('-I');
start('homebridge', hbArgs, { DEV_RELAY_TOKEN: token });

console.log(
  `[dev] Simulator scenario "${args.scenario}" on 127.0.0.1; Homebridge storage in ${path.relative(root, storage)}`,
);
console.log(
  `[dev] Pair "${config.bridge.name}" into a separate home (e.g. "Climate Dev"): Home app → Add Accessory → More options, code ${config.bridge.pin}`,
);
const firstRoom = comfort.rooms[0]?.id ?? 'lounge';
const bridgeUrl = `http://127.0.0.1:${args['relay-port']}`;
console.log(
  `[dev] Relay API ${bridgeUrl}; token ${tokenFromEnv ? 'RELAY_TOKEN from .env' : `in ${path.relative(root, tokenFile)}`}; rooms: ${comfort.rooms.map((r) => r.id).join(', ')}`,
);
if (tokenFromEnv) {
  console.log(
    `[dev] Post a test reading: BRIDGE_URL=${bridgeUrl} relay/test-relay.sh ${firstRoom} 19.5`,
  );
} else {
  console.log(
    `[dev] Post a test reading: curl -s -X POST -H "Authorization: Bearer $(cat ${path.relative(root, tokenFile)})" \\`,
  );
  console.log(
    `[dev]   -H 'content-type: application/json' -d '{"temperature":19.5}' ${bridgeUrl}/api/v1/sensors/${firstRoom}`,
  );
}
