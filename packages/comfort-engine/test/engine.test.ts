import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type ComfortConfig,
  type ComfortInputs,
  type ComfortState,
  DEFAULT_COMFORT_CONFIG,
  initialComfortState,
  roundHalfUp,
  step,
} from '../src/engine.js';

const MIN = 60_000;
const T0 = Date.UTC(2026, 6, 1, 6, 0);

const heat = (overrides: Partial<ComfortInputs> = {}, at = T0): ComfortInputs => ({
  mode: 'heat',
  targetC: 21,
  navigatorC: 21,
  readings: [{ room: 'bedroom', temperatureC: 18.5, at }],
  sourceRooms: ['bedroom'],
  ...overrides,
});

/** Run a sequence of (minute offset, inputs) through the engine. */
function run(
  steps: Array<[number, ComfortInputs]>,
  config: ComfortConfig = DEFAULT_COMFORT_CONFIG,
) {
  let state: ComfortState = initialComfortState();
  return steps.map(([minute, inputs]) => {
    const out = step(state, inputs, T0 + minute * MIN, config);
    state = out.state;
    return out;
  });
}

describe('roundHalfUp', () => {
  it('rounds halves up', () => {
    expect([23.5, 23.49, -0.5, -1.5, 22].map(roundHalfUp)).toEqual([24, 23, 0, -1, 22]);
  });
});

describe('comfort engine', () => {
  it('worked example from PLAN §6: target 21, bedroom 18.5, Navigator 21 → 24', () => {
    const [out] = run([[0, heat()]]);
    expect(out!.setpointC).toBe(24);
    expect(out!.deltaC).toBeCloseTo(2.5);
    expect(out!.changed).toBe(true);
    expect(out!.capped).toBe(false);
  });

  it('caps heating at target + 3 and says so', () => {
    const [out] = run([
      [0, heat({ navigatorC: 23, readings: [{ room: 'bedroom', temperatureC: 17, at: T0 }] })],
    ]);
    expect(out!.setpointC).toBe(24);
    expect(out!.capped).toBe(true);
    expect(out!.reasons.join()).toMatch(/capped at target \+ 3/);
  });

  it('may lower the heating setpoint well below target (that only reduces heat)', () => {
    // Navigator in a closed-off lounge reads 14 while the bedrooms are already at 20.
    const [out] = run([
      [
        0,
        heat({
          targetC: 19,
          navigatorC: 14,
          readings: [{ room: 'bedroom', temperatureC: 20, at: T0 }],
        }),
      ],
    ]);
    expect(out!.setpointC).toBe(13);
    expect(out!.capped).toBe(false);
  });

  it('mirrors the cap for cooling', () => {
    const [out] = run([
      [
        0,
        {
          mode: 'cool',
          targetC: 24,
          navigatorC: 20,
          readings: [{ room: 'bedroom', temperatureC: 26, at: T0 }],
          sourceRooms: ['bedroom'],
        },
      ],
    ]);
    expect(out!.setpointC).toBe(21); // 24 − 6 = 18 → floor 24 − 3 = 21
    expect(out!.capped).toBe(true);
  });

  it('keeps the setpoint inside the appliance range', () => {
    const [out] = run([
      [
        0,
        heat({
          targetC: 35,
          navigatorC: 30,
          readings: [{ room: 'bedroom', temperatureC: 29, at: T0 }],
        }),
      ],
    ]);
    expect(out!.setpointC).toBe(28);
  });

  it('does nothing in evap, fan or off modes and resets learning', () => {
    const outs = run([
      [0, heat()],
      [1, heat({ mode: 'evap' }, T0 + MIN)],
    ]);
    expect(outs[1]!.setpointC).toBeUndefined();
    expect(outs[1]!.state.emaDelta).toBeUndefined();
    expect(outs[1]!.reasons[0]).toMatch(/no setpoint control in evap/);
  });

  it('follows the plain target when disabled', () => {
    const [out] = run([[0, heat()]], { ...DEFAULT_COMFORT_CONFIG, enabled: false });
    expect(out!.setpointC).toBe(21);
  });

  it('ignores stale, implausible and jumping readings', () => {
    const stale = run([
      [0, heat({ readings: [{ room: 'bedroom', temperatureC: 15, at: T0 - 25 * MIN }] })],
    ]);
    expect(stale[0]!.setpointC).toBe(21);
    expect(stale[0]!.stale).toBe(true);

    const implausible = run([
      [0, heat({ readings: [{ room: 'bedroom', temperatureC: 60, at: T0 }] })],
    ]);
    expect(implausible[0]!.setpointC).toBe(21);
    expect(implausible[0]!.reasons.join()).toMatch(/implausible/);

    const jump = run([
      [0, heat({ readings: [{ room: 'bedroom', temperatureC: 20, at: T0 }] })],
      [1, heat({ readings: [{ room: 'bedroom', temperatureC: 9, at: T0 + MIN }] }, T0 + MIN)],
    ]);
    expect(jump[1]!.reasons.join()).toMatch(/jump/);
    expect(jump[1]!.roomC).toBeUndefined();
  });

  it('averages several source rooms', () => {
    const [out] = run([
      [
        0,
        heat({
          readings: [
            { room: 'bed1', temperatureC: 18, at: T0 },
            { room: 'bed2', temperatureC: 19, at: T0 },
            { room: 'lounge', temperatureC: 25, at: T0 },
          ],
          sourceRooms: ['bed1', 'bed2'],
        }),
      ],
    ]);
    expect(out!.roomC).toBe(18.5);
  });

  it('fades Δ out over 15 minutes once readings stop', () => {
    const noThrottle = { ...DEFAULT_COMFORT_CONFIG, updateIntervalMin: 0, trimEnabled: false };
    const learn = heat({
      navigatorC: 22,
      readings: [{ room: 'bedroom', temperatureC: 20, at: T0 }],
    }); // Δ = 2
    const silent = (minute: number): [number, ComfortInputs] => [
      minute,
      heat({ navigatorC: 22, readings: [{ room: 'bedroom', temperatureC: 20, at: T0 }] }, T0),
    ];
    const outs = run([[0, learn], silent(21), silent(28.5), silent(36), silent(60)], noThrottle);
    expect(outs[0]!.setpointC).toBe(23);
    expect(outs[1]!.stale).toBe(true); // reading now 21 min old
    expect(outs[1]!.setpointC).toBe(23); // fade just started
    expect(outs[2]!.deltaC).toBeCloseTo(1, 1); // halfway
    expect(outs[3]!.setpointC).toBe(21); // fully faded
    expect(outs[4]!.state.emaDelta).toBeUndefined();
  });

  it('trims +1 every 30 minutes after warm-up while the room stays cold, up to the cap', () => {
    const cold = (minute: number): [number, ComfortInputs] => [
      minute,
      heat(
        {
          navigatorC: 21,
          readings: [{ room: 'bedroom', temperatureC: 20, at: T0 + minute * MIN }],
        },
        T0 + minute * MIN,
      ),
    ];
    // Δ settles at 1 (21 − 20); the room stays 1 °C under target, so the trim climbs.
    const outs = run([0, 30, 59, 60, 89, 90, 120, 150, 180].map(cold));
    expect(outs[2]!.trim).toBe(0); // still warming up at 59 min
    expect(outs[3]!.trim).toBe(1); // 60 min
    expect(outs[5]!.trim).toBe(2); // 90 min
    expect(outs[6]!.trim).toBe(2); // 120 min: Δ 1 + trim 2 already reaches the cap of 24…
    expect(outs[6]!.setpointC).toBe(24);
    expect(outs[8]!.setpointC).toBe(24); // …and it never goes above it
  });

  it('throttles changes to one per 10 minutes, unless the target changes', () => {
    const at = (minute: number, room: number, targetC = 21): [number, ComfortInputs] => [
      minute,
      heat(
        {
          targetC,
          navigatorC: 21,
          readings: [{ room: 'bedroom', temperatureC: room, at: T0 + minute * MIN }],
        },
        T0 + minute * MIN,
      ),
    ];
    const outs = run([at(0, 21), at(2, 18), at(5, 18), at(10, 18), at(11, 18, 22)], {
      ...DEFAULT_COMFORT_CONFIG,
      emaHalfLifeMin: 0.001,
    });
    expect(outs[0]!.setpointC).toBe(21);
    expect(outs[1]!.setpointC).toBe(21); // held
    expect(outs[2]!.changed).toBe(false);
    expect(outs[3]!.setpointC).toBe(24); // 10 min later
    expect(outs[4]!.changed).toBe(true); // target change → immediate
    expect(outs[4]!.setpointC).toBe(25);
  });

  it('holds a whole-degree setpoint until the computed value is clearly past the next one', () => {
    // Δ = Navigator − room; with trim off, the unrounded setpoint is 21 + Δ.
    const at = (minute: number, roomC: number): [number, ComfortInputs] => [
      minute,
      heat(
        {
          navigatorC: 21,
          readings: [{ room: 'bedroom', temperatureC: roomC, at: T0 + minute * MIN }],
        },
        T0 + minute * MIN,
      ),
    ];
    // All within the 60-minute warm-up, so the trim itself stays at 0.
    const sequence = [at(0, 21), at(10, 20.4), at(20, 20.2), at(30, 20.6), at(40, 20.8)];
    const config = { ...DEFAULT_COMFORT_CONFIG, emaHalfLifeMin: 0.001 };

    const held = run(sequence, config);
    expect(held.map((o) => o.setpointC)).toEqual([21, 21, 22, 22, 21]);
    expect(held[1]!.changed).toBe(false);
    expect(held[1]!.reasons.join(' ')).toMatch(/holding 21 °C: 21.6 °C is within 0.75 °C of it/);

    const plain = run(sequence, { ...config, hysteresisC: 0 });
    expect(plain.map((o) => o.setpointC)).toEqual([21, 22, 22, 21, 21]);

    // Without the trim there is nothing to remove a held offset, so no band either.
    const noTrim = run(sequence, { ...config, trimEnabled: false });
    expect(noTrim.map((o) => o.setpointC)).toEqual([21, 22, 22, 21, 21]);
  });

  it('hysteresis never holds a setpoint the cap no longer allows', () => {
    // Capped at 24 with target 21; a lower target must bring the setpoint down at once.
    const outs = run(
      [
        [0, heat({ navigatorC: 25, readings: [{ room: 'bedroom', temperatureC: 18, at: T0 }] })],
        [
          1,
          heat(
            {
              targetC: 20,
              navigatorC: 25,
              readings: [{ room: 'bedroom', temperatureC: 18, at: T0 + MIN }],
            },
            T0 + MIN,
          ),
        ],
      ],
      { ...DEFAULT_COMFORT_CONFIG, emaHalfLifeMin: 0.001 },
    );
    expect(outs[0]!.setpointC).toBe(24);
    expect(outs[1]!.setpointC).toBe(23);
  });

  it('never produces power or appliance changes', () => {
    const [out] = run([[0, heat()]]);
    expect(Object.keys(out!)).not.toContain('system');
    expect(Object.keys(out!)).not.toContain('type');
  });
});

describe('comfort engine invariants (property tests)', () => {
  const reading = fc.record({
    room: fc.constantFrom('a', 'b', 'c'),
    temperatureC: fc.oneof(fc.double({ min: -20, max: 70, noNaN: true }), fc.constant(Number.NaN)),
    ageMin: fc.integer({ min: -1, max: 90 }),
  });
  const stepArb = fc.record({
    mode: fc.constantFrom<ComfortInputs['mode']>('heat', 'heat', 'cool', 'off', 'evap'),
    targetC: fc.integer({ min: 5, max: 35 }),
    navigatorC: fc.option(fc.integer({ min: 0, max: 40 }), { nil: undefined }),
    readings: fc.array(reading, { maxLength: 4 }),
    sourceRooms: fc.subarray(['a', 'b', 'c'], { minLength: 1 }),
    gapMin: fc.integer({ min: 0, max: 40 }),
  });

  it('invariants 1, 2 and 6 hold for any input sequence', () => {
    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 1, maxLength: 40 }), (steps) => {
        let state = initialComfortState();
        let now = T0;
        for (const s of steps) {
          now += s.gapMin * MIN;
          const out = step(
            state,
            {
              mode: s.mode,
              targetC: s.targetC,
              navigatorC: s.navigatorC,
              readings: s.readings.map((r) => ({
                room: r.room,
                temperatureC: r.temperatureC,
                at: now - r.ageMin * MIN,
              })),
              sourceRooms: s.sourceRooms,
            },
            now,
          );
          state = out.state;
          if (s.mode === 'heat' || s.mode === 'cool') {
            const range =
              s.mode === 'heat'
                ? DEFAULT_COMFORT_CONFIG.heatRange
                : DEFAULT_COMFORT_CONFIG.coolRange;
            const sp = out.setpointC!;
            expect(Number.isInteger(sp)).toBe(true);
            expect(sp).toBeGreaterThanOrEqual(range[0]); // invariant 1
            expect(sp).toBeLessThanOrEqual(range[1]);
            const target = roundHalfUp(Math.min(range[1], Math.max(range[0], s.targetC)));
            if (s.mode === 'heat')
              expect(sp).toBeLessThanOrEqual(target + 3); // invariant 2
            else expect(sp).toBeGreaterThanOrEqual(target - 3);
          } else {
            expect(out.setpointC).toBeUndefined();
          }
          expect(out).not.toHaveProperty('system'); // invariant 6
          expect(out).not.toHaveProperty('type');
        }
      }),
      { numRuns: 10_000 },
    );
  });

  it('invariant 4: readings that are always stale or implausible never move the setpoint off the target', () => {
    const badReading = fc.oneof(
      fc.record({
        temperatureC: fc.double({ min: -20, max: 40, noNaN: true }),
        ageMin: fc.integer({ min: 21, max: 120 }),
      }),
      fc.record({
        temperatureC: fc.oneof(
          fc.double({ min: 46, max: 90, noNaN: true }),
          fc.double({ min: -40, max: -0.01, noNaN: true }),
        ),
        ageMin: fc.integer({ min: 0, max: 19 }),
      }),
    );
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            target: fc.integer({ min: 10, max: 28 }),
            nav: fc.integer({ min: 5, max: 35 }),
            r: badReading,
            gap: fc.integer({ min: 0, max: 30 }),
          }),
          { minLength: 1, maxLength: 30 },
        ),
        (steps) => {
          let state = initialComfortState();
          let now = T0;
          for (const s of steps) {
            now += s.gap * MIN;
            const out = step(
              state,
              heat(
                {
                  targetC: s.target,
                  navigatorC: s.nav,
                  readings: [
                    { room: 'bedroom', temperatureC: s.r.temperatureC, at: now - s.r.ageMin * MIN },
                  ],
                },
                now,
              ),
              now,
            );
            state = out.state;
            expect(out.setpointC).toBe(s.target);
          }
        },
      ),
      { numRuns: 10_000 },
    );
  });
});
