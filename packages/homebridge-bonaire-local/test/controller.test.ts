import { EventEmitter } from 'node:events';
import type {
  ApplyResult,
  ClientEvents,
  ClientMetrics,
  Command,
  Health,
  Installation,
  ZoneInfo,
} from '@bonaire/myclimate';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import {
  BridgeController,
  type ClimateClient,
  type Logger,
  type PersistedState,
  type StateStore,
} from '../src/controller.js';

const INSTALLATION: Installation = {
  appliances: [
    { type: 'heat', zones: ['1', '2', '3'] },
    { type: 'evap', zones: ['Common'] },
  ],
  zoneNames: { '1': 'Living', '2': 'Bedrooms', '3': 'Study' },
  extra: {},
};

class Clock {
  t = Date.UTC(2026, 6, 1, 7, 0);
  now = (): number => this.t;
  advance(minutes: number): void {
    this.t += minutes * 60_000;
  }
}

class FakeClient extends EventEmitter<ClientEvents> {
  zoneInfo: ZoneInfo | undefined;
  installation: Installation | undefined;
  healthy = true;
  downSince: number | undefined;
  applied: Command[] = [];
  /** While true, commands are taken but the module hasn't reported the new state yet. */
  hold = false;
  /** While true, commands wait until release(), as the gate holds them while the link is down. */
  defer = false;
  /** While true, commands fail once they're released: the link never came back. */
  lost = false;
  private readonly deferred: Array<() => void> = [];

  release(): void {
    for (const go of this.deferred.splice(0)) go();
  }

  constructor(private readonly clock: Clock) {
    super();
  }
  async start(): Promise<void> {}
  async close(): Promise<void> {}
  async apply(cmd: Command): Promise<ApplyResult> {
    this.applied.push(cmd);
    if (this.hold) return { ok: true, noop: false, attempts: 1, state: this.zoneInfo!, notes: [] };
    if (this.defer) await new Promise<void>((resolve) => this.deferred.push(resolve));
    if (this.lost)
      return { ok: false, reason: 'not-ready', detail: 'gone', attempts: 0, notes: [] };
    const zoneList =
      cmd.type && cmd.type !== this.zoneInfo?.type && !cmd.zoneList
        ? INSTALLATION.appliances.find((a) => a.type === cmd.type)?.zones
        : undefined;
    this.zoneInfo = {
      ...(this.zoneInfo ?? { extra: {} }),
      ...cmd,
      ...(zoneList ? { zoneList } : {}),
      extra: {},
    };
    this.emit('state', this.zoneInfo, 'push');
    return { ok: true, noop: false, attempts: 1, state: this.zoneInfo, notes: [] };
  }
  snapshot() {
    return {
      installation: this.installation,
      zoneInfo: this.zoneInfo,
      zoneInfoAt: this.clock.now(),
      sessionState: this.healthy ? ('ready' as const) : ('discovering' as const),
    };
  }
  health(): Health {
    return {
      healthy: this.healthy,
      fresh: this.healthy,
      sessionState: this.healthy ? 'ready' : 'discovering',
      unhealthySince: this.healthy ? undefined : this.downSince,
    };
  }
  metrics(): ClientMetrics {
    return {} as ClientMetrics;
  }
  /** The module reporting a state change that didn't come from us (e.g. the Navigator). */
  external(change: Partial<ZoneInfo>): void {
    this.zoneInfo = { ...(this.zoneInfo ?? { extra: {} }), ...change, extra: {} };
    this.emit('state', this.zoneInfo, 'push');
  }
  connect(state: ZoneInfo): void {
    this.installation = INSTALLATION;
    this.zoneInfo = state;
    this.emit('installation', INSTALLATION);
    this.emit('state', state, 'response');
  }
}

class MemStore implements StateStore {
  constructor(public value: PersistedState) {}
  get(): PersistedState {
    return this.value;
  }
  update(patch: Partial<PersistedState>): PersistedState {
    this.value = { ...this.value, ...patch };
    return this.value;
  }
}

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const quietLog = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
};
const heatingOff: ZoneInfo = {
  system: 'off',
  type: 'heat',
  mode: 'thermo',
  setPoint: 20,
  roomTemp: 18,
  zoneList: ['1', '2'],
  fanSpeed: 3,
  extra: {},
};
const heatingOn: ZoneInfo = { ...heatingOff, system: 'on', setPoint: 21, roomTemp: 21 };

function setup(
  state: ZoneInfo = heatingOff,
  rawConfig: Record<string, unknown> = {},
  log: Logger = quietLog,
  persisted: Partial<PersistedState> = {},
) {
  const clock = new Clock();
  const client = new FakeClient(clock);
  const config = parseConfig(
    {
      module: { host: '127.0.0.1' },
      comfort: {
        rooms: [
          { id: 'lounge', name: 'Lounge' },
          { id: 'bed1', name: 'Main bedroom' },
        ],
      },
      ...rawConfig,
    },
    {},
  );
  const store = new MemStore({
    targetC: 21,
    lastHeatMode: 'thermo',
    lastEvapSpeed: 4,
    ...persisted,
  });
  const ctrl = new BridgeController({
    config,
    client: client as unknown as ClimateClient,
    store,
    log,
    now: clock.now,
    autoTimers: false,
  });
  client.connect(state);
  return { clock, client, store, ctrl };
}

describe('BridgeController', () => {
  let rig: ReturnType<typeof setup>;
  beforeEach(() => {
    rig = setup();
  });

  it('bounds a far-future pause timer read from disk to the configured window', () => {
    const rig = setup(heatingOff, {}, quietLog, { overrideUntil: Date.UTC(2099, 0, 1) });
    const now = rig.clock.now();
    expect(rig.store.value.overrideUntil).toBe(now + 2 * 3_600_000);
    expect(rig.ctrl.view().overrideUntil).toBe(now + 2 * 3_600_000);
  });

  it('drops a boost timer read from disk that is not a number', () => {
    const rig = setup(heatingOff, {}, quietLog, { boostUntil: 'forever' as unknown as number });
    expect(rig.store.value.boostUntil).toBeUndefined();
  });

  it('keeps a valid pause timer read from disk unchanged', () => {
    const clockNow = Date.UTC(2026, 6, 1, 7, 0);
    const valid = clockNow + 30 * 60_000;
    const rig = setup(heatingOff, {}, quietLog, { overrideUntil: valid });
    expect(rig.store.value.overrideUntil).toBe(valid);
  });

  it('describes the installation for HomeKit', () => {
    const v = rig.ctrl.view();
    expect(v).toMatchObject({
      hasHeat: true,
      hasCool: false,
      hasEvap: true,
      thermostatMode: 'off',
      targetC: 21,
      navigatorC: 18,
    });
    expect(v.zones).toEqual([
      { id: '1', name: 'Living', on: true },
      { id: '2', name: 'Bedrooms', on: true },
      { id: '3', name: 'Study', on: false },
    ]);
    expect(v.sourceId).toBe('lounge');
  });

  it('turns heating on with the remembered mode and the target as setpoint', () => {
    rig.ctrl.setThermostatMode('heat');
    expect(rig.client.applied[0]).toEqual({
      system: 'on',
      type: 'heat',
      mode: 'thermo',
      setPoint: 21,
      zoneList: ['1', '2'],
    });
    expect(rig.ctrl.view().thermostatMode).toBe('heat');
  });

  it('turns heating off', () => {
    rig = setup(heatingOn);
    rig.ctrl.setThermostatMode('off');
    expect(rig.client.applied).toEqual([{ system: 'off' }]);
  });

  it('a new target goes straight to the module when there are no HomePod readings', () => {
    rig = setup(heatingOn);
    rig.ctrl.setTarget(23.4);
    expect(rig.store.value.targetC).toBe(23);
    expect(rig.client.applied).toEqual([{ setPoint: 23 }]);
  });

  it('biases the setpoint from HomePod readings (PLAN §6 worked example)', () => {
    rig = setup(heatingOn);
    rig.ctrl.setComfortSource('bed1');
    rig.ctrl.ingestReading('bed1', 18.5, 45);
    expect(rig.client.applied.at(-1)).toEqual({ setPoint: 24 });
    const v = rig.ctrl.view();
    expect(v.currentC).toBe(18.5);
    expect(v.comfort).toMatchObject({ setpointC: 24, deltaC: 2.5, capped: false });
  });

  it('ignores readings for unknown rooms', () => {
    expect(rig.ctrl.ingestReading('garage', 12)).toBe(false);
  });

  it('a Navigator change becomes the target and pauses comfort control for the override window', async () => {
    rig = setup(heatingOn);
    rig.ctrl.setComfortSource('bed1');
    rig.ctrl.ingestReading('bed1', 18.5);
    expect(rig.client.applied.at(-1)).toEqual({ setPoint: 24 });
    await settle(); // let the command finish
    rig.clock.advance(1);
    rig.client.external({ setPoint: 22 }); // someone at the Navigator
    expect(rig.store.value.targetC).toBe(22);
    expect(rig.ctrl.view().overrideUntil).toBeDefined();
    const sent = rig.client.applied.length;
    rig.clock.advance(15);
    rig.ctrl.ingestReading('bed1', 18.5);
    rig.ctrl.tick();
    expect(rig.client.applied.length).toBe(sent); // paused
    rig.clock.advance(121);
    await settle();
    rig.ctrl.ingestReading('bed1', 18.5);
    rig.ctrl.tick();
    expect(rig.client.applied.length).toBeGreaterThan(sent); // resumed
    expect(rig.client.applied.at(-1)!.setPoint).toBeLessThanOrEqual(25); // never above target + 3
  });

  it('a HomeKit target change ends a Navigator override', () => {
    rig = setup(heatingOn);
    rig.client.external({ setPoint: 22 });
    expect(rig.ctrl.view().overrideUntil).toBeDefined();
    rig.ctrl.setTarget(20);
    expect(rig.ctrl.view().overrideUntil).toBeUndefined();
    expect(rig.client.applied.at(-1)).toEqual({ setPoint: 20 });
  });

  it("doesn't mistake its own commands for Navigator changes", () => {
    rig = setup(heatingOn);
    rig.ctrl.setTarget(24);
    expect(rig.ctrl.view().overrideUntil).toBeUndefined();
  });

  it('refuses to switch off the last zone', () => {
    rig = setup({ ...heatingOn, zoneList: ['1'] });
    expect(rig.ctrl.setZone('1', false)).toBe(false);
    expect(rig.client.applied).toEqual([]);
    expect(rig.ctrl.setZone('3', true)).toBe(true);
    expect(rig.client.applied).toEqual([{ zoneList: ['1', '3'] }]);
  });

  it('remembers zone choices while heating is off', () => {
    rig = setup({ ...heatingOff, type: 'evap', zoneList: ['Common'] });
    expect(rig.ctrl.setZone('3', true)).toBe(true);
    expect(rig.client.applied).toEqual([]);
  });

  it('Heat Boost runs for boostMinutes and then returns to the remembered mode', () => {
    rig = setup(heatingOn);
    rig.ctrl.setHeatBoost(true);
    expect(rig.client.applied.at(-1)).toEqual({ mode: 'boost' });
    expect(rig.ctrl.view().boostOn).toBe(true);
    rig.clock.advance(59);
    rig.ctrl.tick();
    expect(rig.client.applied.at(-1)).toEqual({ mode: 'boost' });
    rig.clock.advance(2);
    rig.ctrl.tick();
    expect(rig.client.applied.some((c) => c.mode === 'thermo')).toBe(true);
    expect(rig.store.value.boostUntil).toBeUndefined();
  });

  it('Heat Boost turns heating on when it was off', () => {
    rig.ctrl.setHeatBoost(true);
    expect(rig.client.applied[0]).toEqual({ system: 'on', type: 'heat', mode: 'boost' });
  });

  it('Heat Eco switches mode and is remembered for next time', () => {
    rig = setup(heatingOn);
    rig.ctrl.setHeatEco(true);
    expect(rig.client.applied.at(-1)).toEqual({ mode: 'econ' });
    expect(rig.store.value.lastHeatMode).toBe('econ');
    rig.ctrl.setThermostatMode('off');
    rig.ctrl.setThermostatMode('heat');
    expect(rig.client.applied.at(-1)).toMatchObject({ system: 'on', mode: 'econ' });
  });

  it('runs the evaporative cooler with remembered speed', () => {
    rig.ctrl.setEvapSpeedPercent(62.5);
    expect(rig.client.applied).toEqual([]); // not running: just remembered
    rig.ctrl.setEvapActive(true);
    expect(rig.client.applied.at(-1)).toEqual({
      system: 'on',
      type: 'evap',
      mode: 'manual',
      fanSpeed: 5,
    });
    rig.ctrl.setEvapSpeedPercent(100);
    expect(rig.client.applied.at(-1)).toEqual({ fanSpeed: 8, mode: 'manual' });
    rig.ctrl.setEvapSpeedPercent(0);
    expect(rig.client.applied.at(-1)).toEqual({ system: 'off' });
  });

  it('reports the link as down only after five minutes (ADR-017)', () => {
    rig.client.healthy = false;
    rig.client.downSince = rig.clock.now();
    rig.clock.advance(4);
    expect(rig.ctrl.view().linkDownLong).toBe(false);
    rig.clock.advance(1);
    expect(rig.ctrl.view().linkDownLong).toBe(true);
  });

  it('reports relay freshness', () => {
    expect(rig.ctrl.view().relayFresh).toBe(true); // grace period after start
    rig.ctrl.ingestReading('lounge', 20);
    rig.clock.advance(5);
    expect(rig.ctrl.view().relayFresh).toBe(false); // bed1 has never reported
    rig.ctrl.ingestReading('bed1', 19);
    expect(rig.ctrl.view().relayFresh).toBe(true);
    rig.clock.advance(21);
    expect(rig.ctrl.view().relayFresh).toBe(false);
  });

  it("doesn't send setpoints while the link is down", () => {
    rig = setup(heatingOn);
    rig.client.healthy = false;
    rig.ctrl.setTarget(25);
    expect(rig.client.applied).toEqual([]);
  });

  it('logs wire traffic at debug level, leaving out routine polls', () => {
    const debug: string[] = [];
    const r = setup(
      heatingOff,
      {},
      {
        ...quietLog,
        debug: (m: string) => {
          debug.push(m);
        },
      },
    );
    const send = (direction: 'in' | 'out', transport: 'tcp' | 'udp', data: string): void => {
      r.client.emit('traffic', { at: 0, direction, transport, peer: '192.0.2.10', data });
    };
    send('out', 'tcp', '<get>getzoneinfo</get>');
    send('in', 'tcp', '<response>getzoneinfo</response>\n<system>off</system>');
    send('out', 'udp', '<get>discovery</get>');
    send('in', 'tcp', '<response>installation</response>\n  <appliance>heat</appliance>');
    r.client.healthy = false; // a handshake: its getzoneinfo is worth seeing
    send('out', 'tcp', '<get>getzoneinfo</get>');
    expect(debug.filter((m) => m.includes('module'))).toEqual([
      'module → <response>installation</response><appliance>heat</appliance>',
      '→ module <get>getzoneinfo</get>',
    ]);
  });

  it('pulses the relay tick switch', () => {
    rig.ctrl.pulseTick();
    expect(rig.ctrl.view().tickOn).toBe(true);
  });
});

describe('HomePods linked to zones (ADR-015)', () => {
  // Zone 1 by name in another case, zone 2 by id; zone 3 has no HomePod.
  const linked = {
    comfort: {
      rooms: [
        { id: 'lounge', name: 'Lounge', zone: 'living' },
        { id: 'bed1', name: 'Main bedroom', zone: '2' },
      ],
    },
  };

  it('follows the zones by default and shows which zone each HomePod is in', () => {
    const rig = setup(heatingOff, linked);
    const v = rig.ctrl.view();
    expect(v.sourceId).toBe('zones');
    expect(v.rooms.map((r) => [r.id, r.zoneId])).toEqual([
      ['lounge', '1'],
      ['bed1', '2'],
    ]);
    expect(v.comfortRooms).toEqual(['lounge', 'bed1']); // off: the zones heating will use
  });

  it('takes the temperature from the HomePods in the zones that are on', () => {
    const rig = setup({ ...heatingOn, zoneList: ['2'] }, linked);
    rig.ctrl.ingestReading('lounge', 22);
    rig.ctrl.ingestReading('bed1', 19);
    expect(rig.ctrl.view()).toMatchObject({ comfortRooms: ['bed1'], currentC: 19 });
    rig.client.external({ zoneList: ['1', '2'] });
    expect(rig.ctrl.view()).toMatchObject({ comfortRooms: ['lounge', 'bed1'], currentC: 20.5 });
    rig.client.external({ zoneList: ['3'] }); // no HomePod there: the Navigator's reading
    expect(rig.ctrl.view()).toMatchObject({ comfortRooms: [], currentC: 21 });
  });

  it('comfort control follows the zones and starts afresh when the rooms change', async () => {
    const lines: string[] = [];
    const log = { ...quietLog, info: (text: string) => void lines.push(text) };
    const rig = setup({ ...heatingOn, zoneList: ['2'] }, linked, log);
    rig.ctrl.ingestReading('lounge', 22);
    rig.ctrl.ingestReading('bed1', 18.5);
    expect(rig.client.applied.at(-1)).toEqual({ setPoint: 24 }); // the bedroom is 2.5 °C cooler
    await settle();
    rig.clock.advance(1);
    rig.client.external({ zoneList: ['1'] }); // now only the living zone
    expect(lines).toContain('zones changed: room temperature now from the Lounge HomePod');
    expect(rig.client.applied.at(-1)).toEqual({ setPoint: 20 }); // the lounge is 1 °C warmer
  });

  it('warns once about a zone the module does not have, and never uses that HomePod', () => {
    const warnings: string[] = [];
    const log = { ...quietLog, warn: (text: string) => void warnings.push(text) };
    const rig = setup(
      { ...heatingOn, zoneList: ['1', '2', '3'] },
      { comfort: { rooms: [{ id: 'lounge', name: 'Lounge', zone: 'garage' }] } },
      log,
    );
    rig.client.connect({ ...heatingOn, zoneList: ['1', '2', '3'] }); // a second session
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(
      /no zone "garage" \(its zones: 1 \(Living\), 2 \(Bedrooms\), 3 \(Study\)\)/,
    );
    rig.ctrl.ingestReading('lounge', 15);
    expect(rig.ctrl.view()).toMatchObject({ comfortRooms: [], currentC: 21 });
    expect(rig.ctrl.view().rooms[0]!.zoneId).toBeUndefined();
  });
});

describe('zone switches from a scene (ADR-016)', () => {
  it('applies a scene that swaps floors as one command', () => {
    const rig = setup({ ...heatingOn, zoneList: ['1'] });
    expect(
      rig.ctrl.setZones(
        new Map([
          ['1', false],
          ['2', true],
        ]),
      ),
    ).toBe(true);
    expect(rig.client.applied).toEqual([{ zoneList: ['2'] }]);
  });

  it('builds on the zones it sent until the module reports them', () => {
    const rig = setup({ ...heatingOn, zoneList: ['1'] });
    rig.client.hold = true; // the module hasn't reported the first change yet
    expect(rig.ctrl.setZone('2', true)).toBe(true);
    expect(rig.ctrl.setZone('1', false)).toBe(true); // refused if it built on the old ['1']
    expect(rig.client.applied).toEqual([{ zoneList: ['1', '2'] }, { zoneList: ['2'] }]);
    rig.client.hold = false;
    rig.client.external({ zoneList: ['2'] }); // the module reports it
    expect(rig.ctrl.setZone('3', true)).toBe(true);
    expect(rig.client.applied.at(-1)).toEqual({ zoneList: ['2', '3'] });
  });

  it('stops building on a change the module never reported after 30 s', async () => {
    const rig = setup({ ...heatingOn, zoneList: ['1'] });
    rig.client.hold = true;
    rig.ctrl.setZone('2', true);
    await settle(); // acknowledged, so it's no longer waiting
    rig.clock.advance(0.6); // minutes
    rig.ctrl.setZone('3', true);
    expect(rig.client.applied.at(-1)).toEqual({ zoneList: ['1', '3'] });
  });

  it('refuses to turn every zone off, and sends nothing when nothing changes', () => {
    const warnings: string[] = [];
    const log = { ...quietLog, warn: (text: string) => void warnings.push(text) };
    const rig = setup({ ...heatingOn, zoneList: ['1'] }, {}, log);
    expect(rig.ctrl.setZones(new Map([['1', false]]))).toBe(false);
    expect(warnings).toEqual(["can't turn off 1: at least one zone must stay on"]);
    expect(rig.ctrl.setZones(new Map([['1', true]]))).toBe(true);
    expect(rig.client.applied).toEqual([]);
  });
});

describe('comfort control while a setpoint is on its way', () => {
  it('sends the setpoint it held back as soon as the earlier command is done', async () => {
    const rig = setup(heatingOn);
    rig.client.defer = true; // the gate is still busy with the next command
    rig.ctrl.setTarget(23);
    expect(rig.client.applied).toEqual([{ setPoint: 23 }]);
    rig.ctrl.ingestReading('lounge', 19); // 2 °C below the Navigator: comfort wants 25
    expect(rig.client.applied).toHaveLength(1);
    rig.client.release();
    await settle();
    expect(rig.client.applied).toEqual([{ setPoint: 23 }, { setPoint: 25 }]);
  });
});

describe('commands that wait for the link (ADR-017)', () => {
  it('still count as ours when the module reports them minutes later', async () => {
    const lines: string[] = [];
    const log = { ...quietLog, info: (text: string) => void lines.push(text) };
    const rig = setup({ ...heatingOn, zoneList: ['1'] }, {}, log);
    rig.client.defer = true; // the link is down, so the gate holds the command
    rig.ctrl.setZone('2', true);
    rig.clock.advance(3); // minutes, longer than the 20 s window for our own commands
    rig.client.release();
    await settle();
    expect(rig.ctrl.view().zones.find((z) => z.id === '2')?.on).toBe(true);
    expect(lines.filter((l) => l.startsWith('changed outside HomeKit'))).toEqual([]);
  });

  it('show in HomeKit while they wait, without claiming the heater is running', async () => {
    const rig = setup({ ...heatingOff, zoneList: ['1'] });
    rig.client.healthy = false;
    rig.client.defer = true;
    let changed = 0;
    rig.ctrl.on('changed', () => changed++);
    rig.ctrl.setThermostatMode('heat');
    rig.ctrl.setZone('2', true);
    expect(changed).toBeGreaterThan(0);
    const waiting = rig.ctrl.view();
    expect(waiting.thermostatMode).toBe('heat');
    expect(waiting.activeNow).toBe('off');
    expect(waiting.zones.filter((z) => z.on).map((z) => z.id)).toEqual(['1', '2']);
    expect(waiting.zoneInfo?.system).toBe('off'); // diagnostics keep what the module last said
    rig.client.release();
    await settle();
    expect(rig.ctrl.view().zoneInfo?.system).toBe('on');
  });

  it('go back to what the module last said if the link never comes back', async () => {
    const rig = setup({ ...heatingOff, zoneList: ['1'] });
    rig.client.healthy = false;
    rig.client.defer = true;
    rig.client.lost = true;
    rig.ctrl.setHeatBoost(true);
    expect(rig.ctrl.view()).toMatchObject({ boostOn: true, thermostatMode: 'heat' });
    rig.client.release();
    await settle();
    expect(rig.ctrl.view()).toMatchObject({ boostOn: false, thermostatMode: 'off' });
  });

  it('can be taken back: off after on is sent as well', () => {
    const rig = setup(heatingOff);
    rig.client.healthy = false;
    rig.client.defer = true;
    rig.ctrl.setThermostatMode('heat');
    rig.ctrl.setThermostatMode('off');
    expect(rig.client.applied.at(-1)).toEqual({ system: 'off' });
    expect(rig.ctrl.view().thermostatMode).toBe('off');
  });

  it('are still the starting point for the next zone change minutes later', () => {
    const rig = setup({ ...heatingOn, zoneList: ['1'] });
    rig.client.healthy = false;
    rig.client.defer = true;
    rig.ctrl.setZone('2', true);
    rig.clock.advance(3); // minutes, past the 30 s a sent zone list counts for
    expect(rig.ctrl.setZone('1', false)).toBe(true); // refused if it built on the module's ['1']
    expect(rig.client.applied.at(-1)).toEqual({ zoneList: ['2'] });
  });
});
