import type { Installation } from '@bonaire/myclimate';
import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig } from '../src/config.js';
import { capitalise, homeKitName, planAccessories } from '../src/model.js';
import { parseHumidity, parseTemperature } from '../src/parse-reading.js';

describe('parseTemperature', () => {
  it.each([
    [21.5, 21.5],
    ['21.5', 21.5],
    ['21.5°C', 21.5],
    ['21,5 °C', 21.5],
    ['21.5 ℃', 21.5],
    ['70.7°F', 21.5],
    ['70.7 F', 21.5],
    [' 19 ', 19],
    ['-2.5°C', -2.5],
  ])('%j → %d', (input, expected) => {
    expect(parseTemperature(input)).toBe(expected);
  });

  it.each([[''], ['warm'], [null], [undefined], [{}], [Number.NaN]])('rejects %j', (input) => {
    expect(parseTemperature(input)).toBeUndefined();
  });
});

describe('parseHumidity', () => {
  it('reads percentages and fractions', () => {
    expect(parseHumidity('48%')).toBe(48);
    expect(parseHumidity(48.4)).toBe(48);
    expect(parseHumidity(0.48)).toBe(48);
    expect(parseHumidity('101')).toBeUndefined();
    expect(parseHumidity('dry')).toBeUndefined();
  });
});

describe('parseConfig', () => {
  it('fills defaults', () => {
    const c = parseConfig({ module: { host: '127.0.0.1' } }, {});
    expect(c.module).toMatchObject({
      discoveryPort: 10001,
      listenPort: 10003,
      discoveryMode: 'auto',
    });
    expect(c.clamps).toEqual({ heatMin: 10, heatMax: 28, coolMin: 18, coolMax: 30 });
    expect(c.relay).toMatchObject({ enabled: true, port: 8587, tokenEnv: 'RELAY_TOKEN' });
    expect(c.relay.token).toBeUndefined();
    expect(c.comfort).toMatchObject({ enabled: true, capC: 3, trim: true, hysteresisC: 0.25 });
  });

  it('builds default sources from rooms, plus an average', () => {
    const c = parseConfig(
      {
        module: { host: '127.0.0.1' },
        comfort: {
          rooms: [
            { id: 'lounge', name: 'Lounge' },
            { id: 'bed1', name: 'Main bedroom' },
          ],
        },
      },
      {},
    );
    expect(c.comfort.sources.map((s) => s.id)).toEqual(['lounge', 'bed1', 'average']);
    expect(c.comfort.defaultSource).toBe('lounge');
  });

  it('links HomePod rooms to zones and follows the zones by default (ADR-015)', () => {
    const c = parseConfig(
      {
        module: { host: '127.0.0.1' },
        comfort: {
          rooms: [
            { id: 'kitchen', name: 'Kitchen', zone: 'downstairs' },
            { id: 'upstairs', name: 'Upstairs', zone: '2' },
          ],
        },
      },
      {},
    );
    expect(c.comfort.rooms.map((r) => r.zone)).toEqual(['downstairs', '2']);
    expect(c.comfort.sources).toEqual([
      { id: 'zones', name: 'Zones', rooms: ['kitchen', 'upstairs'], followZones: true },
    ]);
    expect(c.comfort.defaultSource).toBe('zones');
  });

  it('a zone-following source takes the linked rooms unless it lists its own', () => {
    const rooms = [
      { id: 'kitchen', zone: 'downstairs' },
      { id: 'study' },
      { id: 'upstairs', zone: 'upstairs' },
    ];
    const c = parseConfig(
      {
        module: { host: '127.0.0.1' },
        comfort: {
          rooms,
          sources: [
            { id: 'follow', followZones: true },
            { id: 'down', rooms: ['kitchen', 'study'], followZones: true },
          ],
        },
      },
      {},
    );
    expect(c.comfort.sources.map((x) => x.rooms)).toEqual([
      ['kitchen', 'upstairs'],
      ['kitchen', 'study'],
    ]);
    expect(() =>
      parseConfig(
        {
          module: { host: '127.0.0.1' },
          comfort: { rooms: [{ id: 'a' }], sources: [{ id: 's', followZones: true }] },
        },
        {},
      ),
    ).toThrow(/no room has a zone/);
    expect(() =>
      parseConfig(
        { module: { host: '127.0.0.1' }, comfort: { rooms: [{ id: 'a', zone: 'x'.repeat(33) }] } },
        {},
      ),
    ).toThrow(/zone/);
  });

  it('reconnects every 18 minutes by default, before the module ends the session (ADR-014)', () => {
    expect(parseConfig({ module: { host: '127.0.0.1' } }, {}).session.recycleAfterSec).toBe(1080);
    expect(
      parseConfig({ module: { host: '127.0.0.1' }, session: { recycleAfterSec: 0 } }, {}).session
        .recycleAfterSec,
    ).toBe(0);
  });

  it('keeps the relay API on this computer unless an address is given (SECURITY.md)', () => {
    const local = parseConfig({ module: { host: '192.0.2.42', localAddress: '192.0.2.10' } }, {});
    expect(local.relay.bindAddress).toBeUndefined(); // the platform then listens on 127.0.0.1
    const lan = parseConfig(
      { module: { host: '127.0.0.1' }, relay: { bindAddress: '192.0.2.10' } },
      {},
    );
    expect(lan.relay.bindAddress).toBe('192.0.2.10');
  });

  it('reads the relay token from the environment', () => {
    expect(
      parseConfig({ module: { host: '127.0.0.1' } }, { RELAY_TOKEN: 'abc-123-def-456-ghi' }).relay
        .token,
    ).toBe('abc-123-def-456-ghi');
    expect(
      parseConfig(
        { module: { host: '127.0.0.1' }, relay: { tokenEnv: 'X' } },
        { X: 'zzzzzzzzzzzzzzzzzz' },
      ).relay.token,
    ).toBe('zzzzzzzzzzzzzzzzzz');
  });

  it('refuses unsafe or inconsistent settings', () => {
    expect(() =>
      parseConfig({ module: { host: '127.0.0.1' }, clamps: { heatMax: 31 } }, {}),
    ).toThrow(ConfigError);
    expect(() =>
      parseConfig({ module: { host: '127.0.0.1' }, clamps: { heatMin: 25, heatMax: 20 } }, {}),
    ).toThrow(/clamps/);
    expect(() => parseConfig({ module: { host: 'not-an-ip' } }, {})).toThrow(/IPv4/);
    // Without module.host the TCP listener would accept any LAN device (SECURITY.md).
    expect(() => parseConfig({ module: {} }, {})).toThrow(/module.host is required/);
    expect(() => parseConfig({}, {})).toThrow(ConfigError);
    expect(() => parseConfig({ module: { discoveryMode: 'unicast' } }, {})).toThrow(
      /needs module.host/,
    );
    expect(() =>
      parseConfig(
        { module: { host: '127.0.0.1' }, comfort: { rooms: [{ id: 'Lounge Room' }] } },
        {},
      ),
    ).toThrow(/lowercase/);
    expect(() =>
      parseConfig(
        {
          module: { host: '127.0.0.1' },
          comfort: { rooms: [{ id: 'a' }], sources: [{ id: 's', rooms: ['b'] }] },
        },
        {},
      ),
    ).toThrow(/unknown room/);
    expect(() =>
      parseConfig({ module: { host: '127.0.0.1' }, comfort: { hysteresisC: 2 } }, {}),
    ).toThrow(/hysteresisC/);
    expect(
      parseConfig({ module: { host: '127.0.0.1' }, comfort: { hysteresisC: 0 } }, {}).comfort
        .hysteresisC,
    ).toBe(0);
  });
});

describe('parseConfig: problem reports from the app (ADR-022)', () => {
  const module = { host: '127.0.0.1' };

  it('are kept on this computer unless a repository is named', () => {
    expect(parseConfig({ module }, {}).appReports).toEqual({
      enabled: true,
      githubTokenEnv: 'GITHUB_REPORTS_TOKEN',
    });
    expect(parseConfig({ module, appReports: { enabled: false } }, {}).appReports.enabled).toBe(
      false,
    );
  });

  it('take the GitHub token from the environment or the config', () => {
    const appReports = { githubRepo: 'octocat/climate-reports' };
    expect(
      parseConfig({ module, appReports }, { GITHUB_REPORTS_TOKEN: ' from-env ' }).appReports,
    ).toMatchObject({ ...appReports, githubToken: 'from-env' });
    expect(
      parseConfig(
        { module, appReports: { ...appReports, githubToken: 'written', githubTokenEnv: 'X' } },
        { X: 'from-env' },
      ).appReports.githubToken,
    ).toBe('written');
  });

  it('need the repository as owner/name', () => {
    for (const githubRepo of ['reports', 'https://github.com/a/b', 'a/b/c', 'a b/c'])
      expect(() => parseConfig({ module, appReports: { githubRepo } }, {})).toThrow(/owner\/name/);
  });
});

describe('capitalise', () => {
  it('capitalises names typed in lowercase and leaves others alone', () => {
    expect(capitalise('downstairs')).toBe('Downstairs');
    expect(capitalise('main bedroom')).toBe('Main Bedroom');
    expect(capitalise('Rumpus')).toBe('Rumpus');
    expect(capitalise('Zone 2')).toBe('Zone 2');
  });
});

describe('homeKitName', () => {
  it('produces names HomeKit accepts', () => {
    expect(homeKitName('Lounge (HomePod)')).toBe('Lounge HomePod');
    expect(homeKitName('  ★ Study ★ ')).toBe('Study');
    expect(homeKitName('Comfort: Lounge')).toBe('Comfort: Lounge');
    expect(homeKitName('!!!')).toBe('Bonaire');
  });
});

describe('planAccessories', () => {
  const inst: Installation = {
    appliances: [
      { type: 'heat', zones: ['1', '2', '3'] },
      { type: 'evap', zones: ['Common'] },
    ],
    zoneNames: { '1': 'Living', '2': 'Bedrooms' },
    extra: {},
  };
  const config = parseConfig(
    {
      module: { host: '127.0.0.1' },
      comfort: {
        rooms: [
          { id: 'lounge', name: 'Lounge' },
          { id: 'bed1', name: 'Main bedroom' },
        ],
      },
    },
    {},
  );

  it('creates the PLAN §7 accessories with stable serials', () => {
    const plan = planAccessories(inst, config);
    expect(plan.map((s) => s.serial)).toEqual([
      'BB-THERMO-1',
      'BB-EVAP-1',
      'BB-ZONE-1',
      'BB-ZONE-2',
      'BB-ZONE-3',
      'BB-HEATMODE-boost',
      'BB-HEATMODE-econ',
      'BB-SRC-lounge',
      'BB-SRC-bed1',
      'BB-SRC-average',
      'BB-SENSOR-lounge',
      'BB-SENSOR-bed1',
      'BB-SENSOR-nav',
      'BB-HEALTH-link',
      'BB-HEALTH-relay',
    ]);
    const names = Object.fromEntries(plan.map((s) => [s.serial, s.name]));
    expect(names['BB-THERMO-1']).toBe('Heating');
    expect(names['BB-ZONE-1']).toBe('Living Zone');
    expect(names['BB-ZONE-3']).toBe('Zone 3');
    expect(names['BB-SENSOR-bed1']).toBe('Main bedroom HomePod');
    for (const s of plan) expect(s.name).toMatch(/^[\p{L}\p{N}].*[\p{L}\p{N}]$/u);
  });

  it('matches the real installation at home: heat + cool, two capitalised zones, no evap', () => {
    const home: Installation = {
      appliances: [
        { type: 'heat', zones: ['1', '2'] },
        { type: 'cool', zones: ['1', '2'] },
      ],
      zoneNames: { '1': 'downstairs', '2': 'upstairs' },
      extra: {},
    };
    const plan = planAccessories(
      home,
      parseConfig({ module: { host: '127.0.0.1' }, relay: { enabled: false } }, {}),
    );
    const names = Object.fromEntries(plan.map((s) => [s.serial, s.name]));
    expect(names['BB-THERMO-1']).toBe('Heating');
    expect(names['BB-ZONE-1']).toBe('Downstairs Zone');
    expect(names['BB-ZONE-2']).toBe('Upstairs Zone');
    expect(plan.some((s) => s.kind === 'evap')).toBe(false);
  });

  it('skips what is not installed or configured', () => {
    const evapOnly: Installation = {
      appliances: [{ type: 'evap', zones: ['Common'] }],
      zoneNames: {},
      extra: {},
    };
    const bare = parseConfig({ module: { host: '127.0.0.1' }, relay: { enabled: false } }, {});
    expect(planAccessories(evapOnly, bare).map((s) => s.kind)).toEqual([
      'evap',
      'navigator',
      'health-link',
    ]);
  });
});
