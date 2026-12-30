/**
 * The platform with real HAP-NodeJS services, a real MyClimate client and the simulator:
 * accessories get created, characteristic reads and writes reach the "module", and relay
 * readings show up on the HomePod sensors.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import * as hap from '@homebridge/hap-nodejs';
import { ModuleSimulator } from '@bonaire/myclimate/sim';
import type { API, Logging, PlatformAccessory } from 'homebridge';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPORT_PIECE_MAX } from '../src/app-reports.js';
import { BonairePlatform } from '../src/platform.js';
import { freeTcpPort, freeUdpPort, waitFor } from './helpers.js';

class FakePlatformAccessory {
  readonly acc: hap.Accessory;
  context: Record<string, unknown> = {};
  constructor(
    readonly displayName: string,
    readonly UUID: string,
  ) {
    this.acc = new hap.Accessory(displayName, UUID);
  }
  get services(): hap.Service[] {
    return this.acc.services;
  }
  getService(t: Parameters<hap.Accessory['getService']>[0]) {
    return this.acc.getService(t);
  }
  addService(s: hap.Service) {
    return this.acc.addService(s);
  }
  removeService(s: hap.Service) {
    this.acc.removeService(s);
  }
}

const TOKEN = 'platform-test-token-123';
let platform: BonairePlatform;
let sim: ModuleSimulator;
let relayPort: number;
const registered: FakePlatformAccessory[] = [];
const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'bonaire-platform-'));
const log = Object.assign((..._args: unknown[]) => undefined, {
  info: () => undefined,
  warn: () => undefined,
  error: (m: string) => console.error(m),
  debug: () => undefined,
  success: () => undefined,
  log: () => undefined,
  prefix: 'test',
}) as unknown as Logging;

const bySerial = (serial: string): FakePlatformAccessory =>
  registered.find((a) => a.context.serial === serial)!;

beforeAll(async () => {
  const tcp = await freeTcpPort();
  const udp = await freeUdpPort();
  relayPort = await freeTcpPort();
  sim = new ModuleSimulator({
    scenario: 'healthy',
    host: '127.0.0.1',
    udpPort: udp,
    connectBackPort: tcp,
  });
  await sim.start();
  const api = {
    hap,
    platformAccessory: FakePlatformAccessory,
    registerPlatformAccessories: (_p: string, _n: string, accs: FakePlatformAccessory[]) =>
      registered.push(...accs),
    unregisterPlatformAccessories: () => undefined,
    user: { storagePath: () => storage },
    on: () => undefined,
  } as unknown as API;
  platform = new BonairePlatform(
    log,
    {
      platform: 'BonaireLocal',
      module: {
        host: '127.0.0.1',
        localAddress: '127.0.0.1',
        listenPort: tcp,
        discoveryPort: udp,
        discoveryMode: 'unicast',
      },
      comfort: {
        rooms: [
          { id: 'lounge', name: 'Lounge' },
          { id: 'bed1', name: 'Main bedroom' },
        ],
      },
      relay: { port: relayPort, bindAddress: '127.0.0.1', token: TOKEN },
      metricsLog: false,
    },
    api,
  );
  await platform.launch();
  await waitFor(() => registered.length > 0 && platform.controller!.view().linkHealthy, 8_000);
}, 15_000);

afterAll(async () => {
  await platform.shutdown();
  await sim.stop();
});

describe('BonairePlatform with HAP-NodeJS and the simulator', () => {
  it('creates the accessories from the installation response', () => {
    const serials = registered.map((a) => a.context.serial);
    expect(serials).toEqual(
      expect.arrayContaining([
        'BB-THERMO-1',
        'BB-EVAP-1',
        'BB-ZONE-1',
        'BB-ZONE-4',
        'BB-HEATMODE-boost',
        'BB-SRC-average',
        'BB-SENSOR-bed1',
        'BB-SENSOR-nav',
        'BB-HEALTH-link',
        'BB-HEALTH-relay',
      ]),
    );
    const info = bySerial('BB-THERMO-1').getService(hap.Service.AccessoryInformation)!;
    expect(info.getCharacteristic(hap.Characteristic.Manufacturer).value).toBe('Bonaire Bridge');
    expect(info.getCharacteristic(hap.Characteristic.SerialNumber).value).toBe('BB-THERMO-1');
  });

  it('answers reads from cached state', async () => {
    const thermo = bySerial('BB-THERMO-1').getService(hap.Service.Thermostat)!;
    expect(
      await thermo
        .getCharacteristic(hap.Characteristic.TargetHeatingCoolingState)
        .handleGetRequest(),
    ).toBe(hap.Characteristic.TargetHeatingCoolingState.HEAT);
    expect(
      await thermo.getCharacteristic(hap.Characteristic.CurrentTemperature).handleGetRequest(),
    ).toBe(18);
    const living = bySerial('BB-ZONE-1').getService(hap.Service.Switch)!;
    expect(await living.getCharacteristic(hap.Characteristic.On).handleGetRequest()).toBe(true);
    const link = bySerial('BB-HEALTH-link').getService(hap.Service.ContactSensor)!;
    expect(
      await link.getCharacteristic(hap.Characteristic.ContactSensorState).handleGetRequest(),
    ).toBe(hap.Characteristic.ContactSensorState.CONTACT_DETECTED);
  });

  it('a HomeKit target change reaches the module (debounced)', async () => {
    const thermo = bySerial('BB-THERMO-1').getService(hap.Service.Thermostat)!;
    await thermo.getCharacteristic(hap.Characteristic.TargetTemperature).handleSetRequest(23);
    await waitFor(() => sim.state.setPoint === 23, 6_000);
    expect(sim.received.at(-1)).toEqual({ setPoint: 23 });
  }, 10_000);

  it('relay readings appear on the HomePod sensors', async () => {
    const res = await fetch(`http://127.0.0.1:${relayPort}/api/v1/sensors/bed1`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ temperature: '19.5°C', humidity: '51%' }),
    });
    expect(res.status).toBe(200);
    const sensor = bySerial('BB-SENSOR-bed1');
    const temp = sensor.getService(hap.Service.TemperatureSensor)!;
    expect(temp.getCharacteristic(hap.Characteristic.CurrentTemperature).value).toBe(19.5);
    expect(temp.getCharacteristic(hap.Characteristic.StatusActive).value).toBe(true);
    expect(
      sensor
        .getService(hap.Service.HumiditySensor)!
        .getCharacteristic(hap.Characteristic.CurrentRelativeHumidity).value,
    ).toBe(51);
  });

  it('serves diagnostics over the relay API', async () => {
    const res = await fetch(`http://127.0.0.1:${relayPort}/api/v1/state`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    const state = (await res.json()) as Record<string, unknown>;
    expect(state).toMatchObject({ link: { healthy: true }, targetC: 23, source: 'lounge' });
  });

  it('module pushes (Navigator changes) update HomeKit', async () => {
    sim.externalChange({ zoneList: ['1', '2', '3'] });
    const study = bySerial('BB-ZONE-3').getService(hap.Service.Switch)!;
    await waitFor(() => study.getCharacteristic(hap.Characteristic.On).value === true, 3_000);
  });

  it('a scene that changes several zones reaches the module as one command', async () => {
    const before = sim.received.length;
    const zone = (id: string) =>
      bySerial(`BB-ZONE-${id}`)
        .getService(hap.Service.Switch)!
        .getCharacteristic(hap.Characteristic.On);
    await Promise.all([
      zone('1').handleSetRequest(false),
      zone('2').handleSetRequest(false),
      zone('3').handleSetRequest(true),
    ]);
    await waitFor(() => sim.state.zoneList?.join(',') === '3', 6_000);
    expect(sim.received.slice(before).filter((c) => c.zoneList)).toEqual([{ zoneList: ['3'] }]);
  }, 10_000);

  it('persists preferences to the Homebridge storage folder', async () => {
    await waitFor(() => fs.existsSync(path.join(storage, 'bonaire-local', 'state.json')), 3_000);
    const saved = JSON.parse(
      fs.readFileSync(path.join(storage, 'bonaire-local', 'state.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(saved).toMatchObject({
      installation: { appliances: [{ type: 'heat' }, { type: 'evap' }] },
    });
  });
});

describe('changes made while the module is off the network (ADR-017)', () => {
  const thermostat = () => bySerial('BB-THERMO-1').getService(hap.Service.Thermostat)!;
  const zone = (id: string) =>
    bySerial(`BB-ZONE-${id}`)
      .getService(hap.Service.Switch)!
      .getCharacteristic(hap.Characteristic.On);

  it('are taken at once and reach the module when it is back', async () => {
    const before = sim.received.length;
    await sim.stop();
    await waitFor(() => !platform.controller!.view().linkHealthy, 8_000);
    // HomeKit gets no error, and the new values stay on screen.
    await thermostat().getCharacteristic(hap.Characteristic.TargetTemperature).handleSetRequest(20);
    await zone('1').handleSetRequest(true);
    await waitFor(() => platform.controller!.view().zones.find((z) => z.id === '1')!.on, 4_000);
    expect(sim.received).toHaveLength(before);
    await sim.start();
    await waitFor(
      () => sim.state.setPoint === 20 && sim.state.zoneList?.join(',') === '1,3',
      25_000,
    );
  }, 45_000);

  it('are refused, and counted, once it has been gone for five minutes', async () => {
    await sim.stop();
    await waitFor(() => !platform.controller!.view().linkHealthy, 8_000);
    const clock = platform.controller as unknown as { now: () => number };
    clock.now = () => Date.now() + 6 * 60_000;
    try {
      const target = thermostat().getCharacteristic(hap.Characteristic.TargetTemperature);
      await expect(target.handleSetRequest(19)).rejects.toBe(
        hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
      );
    } finally {
      clock.now = Date.now;
    }
    expect(platform.homekitWrites).toMatchObject({ refused: 1 });
    expect(platform.homekitWrites.accepted).toBeGreaterThan(0);
    await sim.start();
    await waitFor(() => platform.controller!.view().linkHealthy, 25_000);
  }, 45_000);
});

describe('problem reports from the app (ADR-022)', () => {
  const REPORTS = 'C104444E-2725-46D1-B5E7-CBF0F1093730';
  const PIECE = 'BC966BC1-3FB3-4778-8642-DFE2D19DC808';
  const piece = () =>
    bySerial('BB-HEALTH-link')
      .services.find((s) => s.UUID === REPORTS)!
      .characteristics.find((c) => c.UUID === PIECE)!;
  /** HAP-NodeJS checks what a client sends, but only when it's told there is one. */
  const phone = {} as hap.HAPConnection;
  /** Sends it in pieces of the full size, as the app does. */
  const write = async (json: unknown) => {
    const packed = deflateRawSync(JSON.stringify(json));
    const size = REPORT_PIECE_MAX - 11;
    const count = Math.ceil(packed.length / size);
    for (let i = 0; i < count; i++) {
      const frame = Buffer.concat([
        Buffer.from([1]),
        Buffer.alloc(8, 7),
        Buffer.from([i, count]),
        packed.subarray(i * size, (i + 1) * size),
      ]);
      await piece().handleSetRequest(frame.toString('base64'), phone);
    }
    return count;
  };

  it('arrive through a write-only characteristic, and join what the bridge logged', async () => {
    expect(piece().props).toMatchObject({ format: 'data', perms: ['pw'] });
    const at = Date.now();
    // Each line differs, so it doesn't pack into a single piece.
    const lines = Array.from({ length: 200 }, (_, i) => [at - 200 + i, `${(i * 7919) % 100_003}`]);
    const sent = await write({
      v: 1,
      id: '0707070707070707',
      phone: 'a1b2c3d4',
      app: '1.1.0 (1)',
      os: 'iOS 27.2',
      device: 'iPhone18,3',
      problems: [{ text: "A change didn't go through", at, count: 1 }],
      log: [...lines, [at, 'target 19: failed']],
    });
    expect(sent).toBeGreaterThan(1);
    const dir = path.join(storage, 'bonaire-local', 'app-reports');
    const [file] = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
    const text = fs.readFileSync(path.join(dir, file!), 'utf8');
    expect(text).toContain('app     target 19: failed');
    // The outages the tests above made are there too, with why each session ended.
    expect(text).toMatch(
      /bridge {2}session with the module ended after .+: module closed the conn/,
    );
    expect(text).toContain('bridge  refused a change from HomeKit (Target Temperature)');
    expect(platform.stateForApi().appReports).toMatchObject({
      count: 1,
      last: { from: 'iPhone18,3 (a1b2c3d4)' },
    });
  });

  it('get an error when they make no sense', async () => {
    await expect(write({ v: 9 })).rejects.toBe(hap.HAPStatus.INVALID_VALUE_IN_REQUEST);
    await expect(piece().handleSetRequest('AAAA', phone)).rejects.toBe(
      hap.HAPStatus.INVALID_VALUE_IN_REQUEST,
    );
  });
});

export type { PlatformAccessory };
