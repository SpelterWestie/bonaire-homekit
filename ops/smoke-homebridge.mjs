#!/usr/bin/env node
// End-to-end smoke test: real Homebridge + the bundled plugin + the simulator, driven over HAP in
// insecure mode (-I), the same way the Home app would read and write characteristics.
//
//   pnpm bundle && pnpm smoke
//
// SMOKE_HOMEBRIDGE_BIN runs it against another Homebridge, such as 1.x installed elsewhere (CI
// does this). Nothing here touches your network: everything binds to 127.0.0.1.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginDir = path.join(root, 'packages', 'homebridge-bonaire-local');
const simBundle = path.join(root, 'packages', 'myclimate', 'dist', 'myclimate-sim.mjs');
const homebridgeBin =
  process.env.SMOKE_HOMEBRIDGE_BIN ||
  path.join(pluginDir, 'node_modules', 'homebridge', 'bin', 'homebridge.js');
const PIN = '031-45-154';
const HAP_PORT = 51899;
const RELAY_PORT = 18587;
const TOKEN = 'smoke-test-token-1234567';

for (const f of [path.join(pluginDir, 'dist', 'index.js'), simBundle]) {
  if (!fs.existsSync(f)) {
    console.error(`missing ${path.relative(root, f)} — run "pnpm bundle" first`);
    process.exit(2);
  }
}
if (!fs.existsSync(homebridgeBin)) {
  console.error(`missing ${homebridgeBin} — run "pnpm install", or fix SMOKE_HOMEBRIDGE_BIN`);
  process.exit(2);
}
try {
  const hbPkg = path.join(path.dirname(homebridgeBin), '..', 'package.json');
  console.log(`Homebridge ${JSON.parse(fs.readFileSync(hbPkg, 'utf8')).version}\n`);
} catch {
  // version unknown: carry on
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bonaire-smoke-'));
const storage = path.join(work, 'storage');
const plugin = path.join(work, 'homebridge-bonaire-local');
fs.mkdirSync(path.join(plugin, 'dist'), { recursive: true });
fs.mkdirSync(storage, { recursive: true });
for (const f of ['package.json', 'config.schema.json', 'dist/index.js']) {
  fs.copyFileSync(path.join(pluginDir, f), path.join(plugin, f));
}
fs.writeFileSync(
  path.join(storage, 'config.json'),
  JSON.stringify(
    {
      bridge: {
        name: 'Bonaire Smoke',
        username: '0E:3C:2A:11:22:33',
        port: HAP_PORT,
        pin: PIN,
        advertiser: 'ciao',
      },
      platforms: [
        {
          platform: 'BonaireLocal',
          name: 'Bonaire',
          module: {
            host: '127.0.0.1',
            localAddress: '127.0.0.1',
            discoveryMode: 'unicast',
            listenPort: 11003,
            discoveryPort: 11001,
          },
          comfort: {
            rooms: [
              { id: 'lounge', name: 'Lounge' },
              { id: 'bed1', name: 'Main bedroom' },
            ],
          },
          relay: { port: RELAY_PORT, bindAddress: '127.0.0.1', token: TOKEN },
          metricsLog: false,
        },
      ],
    },
    null,
    2,
  ),
);

const logs = { sim: '', hb: '' };
function startSim() {
  const child = spawn(
    process.execPath,
    [
      simBundle,
      '--scenario',
      'healthy',
      '--host',
      '127.0.0.1',
      '--udp-port',
      '11001',
      '--connect-back-port',
      '11003',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  child.stdout.on('data', (d) => (logs.sim += d));
  child.stderr.on('data', (d) => (logs.sim += d));
  return child;
}
let sim = startSim();
const hb = spawn(
  process.execPath,
  [
    homebridgeBin,
    '-U',
    storage,
    '-P',
    plugin,
    '-I',
    '-D',
    '-Q',
    '-T',
    '--strict-plugin-resolution',
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);
hb.stdout.on('data', (d) => (logs.hb += d));
hb.stderr.on('data', (d) => (logs.hb += d));

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, step = 250) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if (await fn()) return true;
    } catch {
      /* not yet */
    }
    await sleep(step);
  }
  return false;
}
const hap = (p, init = {}) =>
  fetch(`http://127.0.0.1:${HAP_PORT}${p}`, {
    ...init,
    headers: {
      authorization: PIN,
      'content-type': 'application/hap+json',
      ...(init.headers ?? {}),
    },
  });
const short = (t) => String(t).replace(/^0+/, '').split('-')[0].toUpperCase();

try {
  check(
    'homebridge loads the plugin',
    await until(() => /added \d+ accessories/.test(logs.hb), 30_000),
  );
  check(
    'the plugin connects to the module',
    await until(() => /Bonaire link is up/.test(logs.hb), 20_000),
  );
  check(
    'HAP server answers in insecure mode',
    await until(async () => (await hap('/accessories')).ok, 15_000),
  );

  const { accessories } = await (await hap('/accessories')).json();
  const serialOf = (acc) =>
    acc.services
      .find((s) => short(s.type) === '3E')
      ?.characteristics.find((c) => short(c.type) === '30')?.value;
  const find = (serial, serviceType, charType) => {
    const acc = accessories.find((a) => serialOf(a) === serial);
    const svc = acc?.services.find((s) => short(s.type) === serviceType);
    const ch = svc?.characteristics.find((c) => short(c.type) === charType);
    return acc && ch ? { aid: acc.aid, iid: ch.iid, value: ch.value } : undefined;
  };
  const serials = accessories.map(serialOf).filter(Boolean);
  check(
    'accessories have stable serial numbers',
    serials.includes('BB-THERMO-1') && serials.includes('BB-HEALTH-link'),
    serials.join(', '),
  );

  const target = find('BB-THERMO-1', '4A', '35'); // Thermostat / TargetTemperature
  const mode = find('BB-THERMO-1', '4A', '33'); // TargetHeatingCoolingState
  check(
    'thermostat reports heat mode from the module',
    mode?.value === 1,
    `TargetHeatingCoolingState=${mode?.value}`,
  );
  const put = await hap('/characteristics', {
    method: 'PUT',
    body: JSON.stringify({ characteristics: [{ aid: target.aid, iid: target.iid, value: 23 }] }),
  });
  check('HomeKit write accepted', put.status === 204 || put.status === 207, `HTTP ${put.status}`);
  check(
    'the write reaches the module through CommandGate',
    await until(() => /command \{"setPoint":23\}/.test(logs.sim), 10_000),
  );

  const relay = await fetch(`http://127.0.0.1:${RELAY_PORT}/api/v1/sensors/bed1`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ temperature: '19.5°C', humidity: '52%' }),
  });
  check('relay API accepts a HomePod reading', relay.status === 200, `HTTP ${relay.status}`);
  const bed = find('BB-SENSOR-bed1', '8A', '11'); // TemperatureSensor / CurrentTemperature
  const read = await (await hap(`/characteristics?id=${bed.aid}.${bed.iid}`)).json();
  check(
    'the reading appears on the HomePod sensor accessory',
    read.characteristics?.[0]?.value === 19.5,
    JSON.stringify(read.characteristics?.[0]),
  );
  // The default comfort source is the lounge: a cool lounge (16.5 °C) with the Navigator at 18 °C
  // means Δ = 1.5, so the setpoint should rise from 23 to 25 (cap 26).
  const lounge = await fetch(`http://127.0.0.1:${RELAY_PORT}/api/v1/sensors/lounge`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ temperature: 16.5 }),
  });
  check(
    'relay accepts a reading for the comfort source room',
    lounge.status === 200,
    `HTTP ${lounge.status}`,
  );
  check(
    'comfort control biases the setpoint from the reading',
    await until(() => /command \{"setPoint":25\}/.test(logs.sim), 12_000),
  );
  const link = find('BB-HEALTH-link', '80', '6A'); // ContactSensor / ContactSensorState
  check(
    'Bonaire Link contact sensor is closed (healthy)',
    link?.value === 0,
    `ContactSensorState=${link?.value}`,
  );

  // The app's problem reports (ADR-022): a custom service on the Bonaire Link accessory, written in
  // pieces, base64 as HomeKit sends data.
  const linkAcc = accessories.find((a) => serialOf(a) === 'BB-HEALTH-link');
  const pieceChar = linkAcc?.services
    .find((s) => s.type === 'C104444E-2725-46D1-B5E7-CBF0F1093730')
    ?.characteristics.find((c) => c.type === 'BC966BC1-3FB3-4778-8642-DFE2D19DC808');
  const now = Date.now();
  // Each line differs, so the report takes several pieces of the full size, as a real one does.
  const lines = Array.from({ length: 200 }, (_, i) => [now - 200 + i, `${(i * 7919) % 100_003}`]);
  const packed = deflateRawSync(
    JSON.stringify({
      v: 1,
      id: '00000000000000ff',
      phone: 'a1b2c3d4',
      app: '1.1.0 (1)',
      os: 'iOS 27.2',
      device: 'iPhone18,3',
      problems: [{ text: "A change didn't go through", at: now, count: 1 }],
      log: [...lines, [now, 'smoke test']],
    }),
  );
  const size = 512 - 11; // the longest piece, less its header
  const count = Math.ceil(packed.length / size);
  const codes = [];
  for (let i = 0; i < count; i++) {
    const frame = Buffer.concat([
      Buffer.from([1, 0, 0, 0, 0, 0, 0, 0, 255, i, count]),
      packed.subarray(i * size, (i + 1) * size),
    ]);
    const res = await hap('/characteristics', {
      method: 'PUT',
      body: JSON.stringify({
        characteristics: [
          { aid: linkAcc?.aid, iid: pieceChar?.iid, value: frame.toString('base64') },
        ],
      }),
    });
    codes.push(res.status);
  }
  const reportsDir = path.join(storage, 'bonaire-local', 'app-reports');
  const saved = fs.existsSync(reportsDir) ? fs.readdirSync(reportsDir) : [];
  const text = saved
    .filter((f) => f.endsWith('.md'))
    .map((f) => fs.readFileSync(path.join(reportsDir, f), 'utf8'))
    .join();
  check(
    "a problem report from the app is kept with the bridge's own log",
    codes.length > 1 &&
      codes.every((c) => c === 204) &&
      /app +smoke test/.test(text) &&
      /bridge +Bonaire link/.test(text),
    `HTTP ${codes.join(', ')}; ${saved.length} files`,
  );

  // The module drops off the network: HomeKit's changes are still taken, and sent when it's back.
  const zone3 = find('BB-ZONE-3', '49', '25'); // Switch / On
  const simLog = logs.sim.length;
  sim.kill('SIGTERM');
  await until(() => /Bonaire link is down/.test(logs.hb.split('Bonaire link is up').pop()), 10_000);
  const during = await hap('/characteristics', {
    method: 'PUT',
    body: JSON.stringify({ characteristics: [{ aid: zone3.aid, iid: zone3.iid, value: true }] }),
  });
  check(
    'a HomeKit write is accepted while the module is off the network',
    during.status === 204,
    `HTTP ${during.status}`,
  );
  await sleep(2_000); // past the 1.5 s the plugin gathers zone changes for
  sim = startSim();
  check(
    'the module gets that change when it is back',
    await until(
      () => /command \{"zoneList":\["1","2","3"\]\}/.test(logs.sim.slice(simLog)),
      40_000,
    ),
  );
  check('no HAP-NodeJS naming warnings', !/HAP-NodeJS WARNING/.test(logs.hb));
} catch (err) {
  check('smoke test ran to completion', false, String(err));
} finally {
  hb.kill('SIGTERM');
  sim.kill('SIGTERM');
  await sleep(500);
  const failed = results.filter((r) => !r.ok).length;
  if (failed > 0 || process.env.SMOKE_VERBOSE) {
    console.log('\n--- homebridge log (tail) ---\n' + logs.hb.split('\n').slice(-60).join('\n'));
    console.log('\n--- simulator log (tail) ---\n' + logs.sim.split('\n').slice(-30).join('\n'));
  }
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  fs.rmSync(work, { recursive: true, force: true });
  process.exit(failed > 0 ? 1 : 0);
}
