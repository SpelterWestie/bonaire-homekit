import { describe, expect, it } from 'vitest';
import { DEFAULT_COMFORT_CONFIG } from '../src/engine.js';
import { TWO_ROOM_SCENARIOS, simulateTwoRooms } from '../src/thermal.js';

describe('simulated 24-hour days (two-room model)', () => {
  for (const name of ['mild', 'moderate', 'nightLoungeClosed'] as const) {
    it(`${name}: holds the comfort room within ±1 °C of target after warm-up`, () => {
      const sc = TWO_ROOM_SCENARIOS[name]!;
      const r = simulateTwoRooms(sc);
      expect(r.roomMin).toBeGreaterThanOrEqual(sc.targetC - 1);
      expect(r.roomMax).toBeLessThanOrEqual(sc.targetC + 1);
      expect(r.maxSetpoint).toBeLessThanOrEqual(sc.targetC + 3);
    });
  }

  it('hysteresis cuts setpoint changes when the weather swings, at little cost to comfort', () => {
    let withBandTotal = 0;
    let plainTotal = 0;
    for (const name of ['mild', 'moderate', 'nightLoungeClosed'] as const) {
      const sc = { ...TWO_ROOM_SCENARIOS[name]!, outsideSwingC: 3, hours: 72 };
      const withBand = simulateTwoRooms(sc);
      const plain = simulateTwoRooms(sc, { ...DEFAULT_COMFORT_CONFIG, hysteresisC: 0 });
      withBandTotal += withBand.setpointChanges;
      plainTotal += plain.setpointChanges;
      expect(Math.abs(withBand.roomMean - plain.roomMean)).toBeLessThan(0.2);
      expect(withBand.maxSetpoint).toBeLessThanOrEqual(sc.targetC + 3);
    }
    expect(withBandTotal).toBeLessThan(0.8 * plainTotal);
  });

  it('the trim is what closes the gap (Δ alone leaves the room short)', () => {
    const sc = TWO_ROOM_SCENARIOS.moderate!;
    const withoutTrim = simulateTwoRooms(sc, { ...DEFAULT_COMFORT_CONFIG, trimEnabled: false });
    const withTrim = simulateTwoRooms(sc);
    expect(sc.targetC - withoutTrim.roomMean).toBeGreaterThan(0.5);
    expect(Math.abs(sc.targetC - withTrim.roomMean)).toBeLessThan(0.7);
  });

  it('large difference: stays capped at target + 3 rather than chasing the room', () => {
    const sc = TWO_ROOM_SCENARIOS.large!;
    const r = simulateTwoRooms(sc);
    expect(r.maxSetpoint).toBe(sc.targetC + 3);
    expect(r.cappedMinutes).toBeGreaterThan(0);
    expect(r.roomMean).toBeLessThan(sc.targetC - 1); // physically out of reach: fix with zoning or by moving the Navigator
    const plain = simulateTwoRooms({ ...sc, engineOff: true });
    expect(r.roomMean).toBeGreaterThan(plain.roomMean); // still better than the plain thermostat
  });
});
