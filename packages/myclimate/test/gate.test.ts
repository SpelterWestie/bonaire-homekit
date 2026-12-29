import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decodeMessage } from '../src/codec.js';
import { GateError, NotReadyError, RequestTimeoutError } from '../src/errors.js';
import {
  CommandGate,
  DEFAULT_CLAMPS,
  type GateSession,
  commandSatisfiedBy,
  sanitizeCommand,
  mergeCommands,
  validateClamps,
} from '../src/gate.js';
import type { Command, Installation, Message, ZoneInfo } from '../src/types.js';

const INSTALLATION: Installation = {
  appliances: [
    { type: 'heat', zones: ['1', '2', '3', '4'] },
    { type: 'evap', zones: ['Common'] },
  ],
  zoneNames: {},
  extra: {},
};

const heating = (): ZoneInfo => ({
  system: 'on',
  type: 'heat',
  mode: 'thermo',
  setPoint: 21,
  roomTemp: 19,
  zoneList: ['1', '2'],
  fanSpeed: 3,
  extra: {},
});

class FakeClock {
  t = 1_000_000;
  now = (): number => this.t;
  sleep = async (ms: number): Promise<void> => {
    this.t += ms;
  };
}

type AckBehaviour = 'ok' | 'nack' | 'timeout' | 'closed' | 'ignore-write';

class FakeSession implements GateSession {
  ready = true;
  state: ZoneInfo = heating();
  stateAt: number;
  sent: Array<{ command: Command; at: number }> = [];
  behaviour: (attempt: number, command: Command) => AckBehaviour = () => 'ok';
  /** Set to make waitForReady wait for back() instead of giving up at once. */
  patient = false;
  private waiting: Array<() => void> = [];

  constructor(private readonly clock: FakeClock) {
    this.stateAt = clock.now();
  }

  /** The link comes back. */
  back(): void {
    this.ready = true;
    for (const go of this.waiting.splice(0)) go();
  }

  isReady(): boolean {
    return this.ready;
  }
  async waitForReady(): Promise<void> {
    if (this.ready) return;
    if (!this.patient) throw new NotReadyError('discovering');
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }
  async sendCommand(command: Command, ackTimeoutMs: number): Promise<Message> {
    this.sent.push({ command, at: this.clock.now() });
    const b = this.behaviour(this.sent.length, command);
    if (b === 'timeout') {
      await this.clock.sleep(ackTimeoutMs);
      throw new RequestTimeoutError('postzoneinfo', ackTimeoutMs);
    }
    if (b === 'closed') throw new NotReadyError('discovering');
    await this.clock.sleep(40);
    if (b === 'nack')
      return decodeMessage(
        '<myclimate><response>postzoneinfo</response><result>error</result></myclimate>',
      );
    if (b === 'ok') {
      this.state = { ...this.state, ...command, extra: {} };
      this.stateAt = this.clock.now();
    }
    return decodeMessage(
      '<myclimate><response>postzoneinfo</response><result>ok</result></myclimate>',
    );
  }
  async refresh(): Promise<ZoneInfo> {
    this.stateAt = this.clock.now();
    return this.state;
  }
  snapshot() {
    return { installation: INSTALLATION, zoneInfo: this.state, zoneInfoAt: this.stateAt };
  }
}

function setup(config: Partial<ConstructorParameters<typeof CommandGate>[1]> = {}) {
  const clock = new FakeClock();
  const session = new FakeSession(clock);
  const gate = new CommandGate(session, config, { now: clock.now, sleep: clock.sleep });
  return { clock, session, gate };
}

describe('sanitizeCommand', () => {
  const ctx = { installation: INSTALLATION, current: heating() };

  it('clamps and rounds the heat setpoint', () => {
    expect(sanitizeCommand({ setPoint: 35 }, ctx, DEFAULT_CLAMPS).command).toEqual({
      setPoint: 28,
    });
    expect(sanitizeCommand({ setPoint: 4 }, ctx, DEFAULT_CLAMPS).command).toEqual({ setPoint: 10 });
    expect(sanitizeCommand({ setPoint: 20.6 }, ctx, DEFAULT_CLAMPS).command).toEqual({
      setPoint: 21,
    });
  });

  it('clamps fan speed and sorts zones in installed order', () => {
    const { command } = sanitizeCommand(
      { fanSpeed: 12, zoneList: ['3', '1', '3'] },
      ctx,
      DEFAULT_CLAMPS,
    );
    expect(command).toEqual({ fanSpeed: 8, zoneList: ['1', '3'] });
  });

  it('refuses unsafe or impossible commands', () => {
    expect(() => sanitizeCommand({ zoneList: [] }, ctx, DEFAULT_CLAMPS)).toThrow(GateError);
    expect(() => sanitizeCommand({ zoneList: ['9'] }, ctx, DEFAULT_CLAMPS)).toThrow(/unknown zone/);
    expect(() => sanitizeCommand({ type: 'cool' }, ctx, DEFAULT_CLAMPS)).toThrow(/not installed/);
    expect(() => sanitizeCommand({ mode: 'turbo' }, ctx, DEFAULT_CLAMPS)).toThrow(/not valid/);
    expect(() => sanitizeCommand({ system: 'maybe' as 'on' }, ctx, DEFAULT_CLAMPS)).toThrow(
      GateError,
    );
    expect(() =>
      sanitizeCommand({ setPoint: 20 }, { installation: INSTALLATION }, DEFAULT_CLAMPS),
    ).toThrow(/appliance is known/);
  });

  it('drops a setpoint for the evaporative cooler', () => {
    const r = sanitizeCommand({ type: 'evap', setPoint: 20, fanSpeed: 5 }, ctx, DEFAULT_CLAMPS);
    expect(r.command).toEqual({ type: 'evap', fanSpeed: 5 });
    expect(r.notes.join()).toMatch(/no setpoint/);
  });

  it('validates the mode against the new appliance when switching', () => {
    expect(
      sanitizeCommand({ type: 'evap', mode: 'manual' }, ctx, DEFAULT_CLAMPS).command.mode,
    ).toBe('manual');
    expect(() => sanitizeCommand({ type: 'evap', mode: 'thermo' }, ctx, DEFAULT_CLAMPS)).toThrow(
      /not valid for evap/,
    );
  });

  it('never lets configuration widen the absolute limits', () => {
    expect(() => validateClamps({ ...DEFAULT_CLAMPS, heat: [10, 32] })).toThrow(/outside/);
    expect(() => validateClamps({ ...DEFAULT_CLAMPS, fan: [0, 8] })).toThrow(/outside/);
    expect(validateClamps({ ...DEFAULT_CLAMPS, heat: [12, 26] }).heat).toEqual([12, 26]);
  });

  it('compares zone lists as sets', () => {
    expect(commandSatisfiedBy({ zoneList: ['2', '1'] }, heating())).toBe(true);
    expect(commandSatisfiedBy({ setPoint: 22 }, heating())).toBe(false);
  });
});

describe('CommandGate', () => {
  it('sends, waits for the ack, reads back and reports success', async () => {
    const { gate, session } = setup();
    const result = await gate.apply({ setPoint: 23 });
    expect(result).toMatchObject({ ok: true, noop: false, attempts: 1 });
    expect(session.sent.map((s) => s.command)).toEqual([{ setPoint: 23 }]);
    expect(session.state.setPoint).toBe(23);
  });

  it('skips sending when fresh state already matches', async () => {
    const { gate, session } = setup();
    const result = await gate.apply({ setPoint: 21, zoneList: ['2', '1'] });
    expect(result).toMatchObject({ ok: true, noop: true });
    expect(session.sent).toHaveLength(0);
  });

  it('coalesces a burst into one command (last value wins)', async () => {
    const { gate, session } = setup();
    const first = gate.apply({ setPoint: 22 });
    const burst = [
      gate.apply({ setPoint: 23 }),
      gate.apply({ setPoint: 24 }),
      gate.apply({ zoneList: ['1'] }),
    ];
    await Promise.all([first, ...burst]);
    // The first call goes out on its own; the burst arrives while it's in flight and is merged.
    expect(session.sent.map((s) => s.command)).toEqual([
      { setPoint: 22 },
      { setPoint: 24, zoneList: ['1'] },
    ]);
  });

  it('retries after a missing ack, then succeeds', async () => {
    const { gate, session } = setup();
    session.behaviour = (attempt) => (attempt < 3 ? 'timeout' : 'ok');
    const result = await gate.apply({ setPoint: 25 });
    expect(result).toMatchObject({ ok: true, attempts: 3 });
    expect(gate.metrics.ackTimeouts).toBe(2);
    expect(gate.metrics.retries).toBe(2);
  });

  it('gives up after maxRetries and reports the command unresolved', async () => {
    const { gate, session } = setup({ maxRetries: 2 });
    session.behaviour = () => 'timeout';
    const result = await gate.apply({ setPoint: 25 });
    expect(result).toMatchObject({ ok: false, reason: 'ack-timeout', attempts: 3 });
    expect(gate.metrics.unresolved).toBe(1);
  });

  it('does not retry a negative ack', async () => {
    const { gate, session } = setup();
    session.behaviour = () => 'nack';
    expect(await gate.apply({ setPoint: 25 })).toMatchObject({
      ok: false,
      reason: 'nack',
      attempts: 1,
    });
    expect(session.sent).toHaveLength(1);
  });

  it('reports a mismatch when the module acks but state disagrees', async () => {
    const { gate, session } = setup();
    session.behaviour = () => 'ignore-write';
    expect(await gate.apply({ setPoint: 25 })).toMatchObject({ ok: false, reason: 'mismatch' });
  });

  it('refuses everything in read-only mode', async () => {
    const { gate, session } = setup({ readOnly: true });
    expect(await gate.apply({ setPoint: 22 })).toMatchObject({ ok: false, reason: 'read-only' });
    expect(session.sent).toHaveLength(0);
  });

  it('rejects invalid commands without sending', async () => {
    const { gate, session } = setup();
    expect(await gate.apply({ zoneList: ['9'] })).toMatchObject({ ok: false, reason: 'rejected' });
    expect(session.sent).toHaveLength(0);
  });

  it('waits for readiness and reports not-ready', async () => {
    const { gate, session } = setup();
    session.ready = false;
    expect(await gate.apply({ setPoint: 22 })).toMatchObject({ ok: false, reason: 'not-ready' });
  });

  it('sends only the outcome of the changes made while the link was down', async () => {
    const { gate, session } = setup();
    session.state = { ...heating(), system: 'off' };
    session.ready = false;
    session.patient = true;
    const results = [
      gate.apply({ system: 'on', type: 'heat', mode: 'thermo', setPoint: 20 }),
      gate.apply({ setPoint: 22 }),
      gate.apply({ zoneList: ['2'] }),
    ];
    expect(session.sent).toHaveLength(0);
    session.back();
    for (const r of await Promise.all(results)) expect(r).toMatchObject({ ok: true, attempts: 1 });
    expect(session.sent.map((s) => s.command)).toEqual([
      { system: 'on', type: 'heat', mode: 'thermo', setPoint: 22, zoneList: ['2'] },
    ]);
  });

  it('sends nothing for a system switched on and off again while the link was down', async () => {
    const { gate, session } = setup();
    session.state = { ...heating(), system: 'off' };
    session.ready = false;
    session.patient = true;
    const results = [
      gate.apply({ system: 'on', type: 'heat', mode: 'thermo', setPoint: 24 }),
      gate.apply({ system: 'off' }),
    ];
    session.back();
    for (const r of await Promise.all(results)) expect(r).toMatchObject({ ok: true, noop: true });
    expect(session.sent).toHaveLength(0);
    expect(session.state.system).toBe('off');
  });

  it('counts changes lost to a link that stays down as one unresolved command', async () => {
    const { gate, session } = setup();
    session.ready = false;
    const results = await Promise.all([gate.apply({ setPoint: 22 }), gate.apply({ setPoint: 23 })]);
    for (const r of results) expect(r).toMatchObject({ ok: false, reason: 'not-ready' });
    expect(gate.metrics.unresolved).toBe(1);
  });

  it('switching off replaces a waiting switch-on, and other changes merge', () => {
    const on: Command = { system: 'on', type: 'heat', mode: 'boost', setPoint: 24 };
    expect(mergeCommands(on, { system: 'off' })).toEqual({ system: 'off' });
    expect(mergeCommands(on, { setPoint: 20 })).toEqual({ ...on, setPoint: 20 });
    expect(mergeCommands({ system: 'off' }, on)).toEqual(on);
    expect(mergeCommands({ zoneList: ['1'] }, { system: 'off' })).toEqual({
      zoneList: ['1'],
      system: 'off',
    });
    expect(mergeCommands(undefined, { setPoint: 20 })).toEqual({ setPoint: 20 });
  });

  it('property: sends stay within clamps and rate limits for any sequence', async () => {
    const commandArb = fc.record(
      {
        setPoint: fc.integer({ min: -40, max: 80 }),
        fanSpeed: fc.integer({ min: -5, max: 20 }),
        zoneList: fc.subarray(['1', '2', '3', '4'], { minLength: 1 }),
      },
      { requiredKeys: [] },
    );
    const stepArb = fc.record({
      commands: fc.array(commandArb, { minLength: 1, maxLength: 4 }),
      gapMs: fc.integer({ min: 0, max: 20_000 }),
      ack: fc.constantFrom<AckBehaviour>('ok', 'ok', 'ok', 'timeout', 'nack'),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(stepArb, { minLength: 1, maxLength: 12 }), async (steps) => {
        const { gate, session, clock } = setup();
        let behaviour: AckBehaviour = 'ok';
        session.behaviour = () => behaviour;
        for (const step of steps) {
          behaviour = step.ack;
          clock.t += step.gapMs;
          await Promise.all(step.commands.map((c) => gate.apply(c)));
        }
        const times = session.sent.map((s) => s.at);
        for (let i = 1; i < times.length; i++) {
          expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(
            gate.config.minCommandIntervalMs,
          );
        }
        for (let i = 0; i < times.length; i++) {
          const inWindow = times.filter((t) => t >= times[i]! && t < times[i]! + 60_000).length;
          expect(inWindow).toBeLessThanOrEqual(gate.config.maxCommandsPerMinute);
        }
        for (const { command } of session.sent) {
          if (command.setPoint !== undefined) {
            expect(command.setPoint).toBeGreaterThanOrEqual(10);
            expect(command.setPoint).toBeLessThanOrEqual(28);
          }
          if (command.fanSpeed !== undefined) {
            expect(command.fanSpeed).toBeGreaterThanOrEqual(1);
            expect(command.fanSpeed).toBeLessThanOrEqual(8);
          }
          if (command.zoneList !== undefined) expect(command.zoneList.length).toBeGreaterThan(0);
        }
      }),
      { numRuns: 200 },
    );
  });
});
