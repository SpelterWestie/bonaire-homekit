/**
 * A toy two-room thermal model (the TypeScript twin of docs/comfort-toy-model.py), used to check
 * how the engine behaves over a simulated day. Not a building model.
 *
 * The "nav" room holds the Navigator (the heater's thermostat); the "comfort" room holds the
 * HomePod whose temperature we want to control.
 */
import { type ComfortConfig, DEFAULT_COMFORT_CONFIG, initialComfortState, step } from './engine.js';

export interface TwoRoomScenario {
  /** °C per minute of heat gain at full burn, Navigator room. */
  gainNav: number;
  /** °C per minute of heat gain at full burn, comfort room. */
  gainRoom: number;
  targetC: number;
  hours?: number;
  outsideC?: number;
  /** Daily swing of the outside temperature (± °C, sinusoidal, coldest at 4 am). */
  outsideSwingC?: number;
  startC?: number;
  /** Disable the engine entirely (plain thermostat on the Navigator). */
  engineOff?: boolean;
}

export interface TwoRoomResult {
  /** Comfort-room stats after the 6-hour warm-up. */
  roomMin: number;
  roomMax: number;
  roomMean: number;
  setpointsUsed: number[];
  maxSetpoint: number;
  minSetpoint: number;
  cappedMinutes: number;
  /** Setpoint changes after the warm-up (each one is a command to the module). */
  setpointChanges: number;
}

const LOSS = 0.006;
const COUPLING = 0.004;

export function simulateTwoRooms(
  scenario: TwoRoomScenario,
  config: ComfortConfig = DEFAULT_COMFORT_CONFIG,
): TwoRoomResult {
  const hours = scenario.hours ?? 24;
  const outsideMean = scenario.outsideC ?? 8;
  const swing = scenario.outsideSwingC ?? 0;
  let nav = scenario.startC ?? 17;
  let room = scenario.startC ?? 17;
  let state = initialComfortState();
  let setpoint = scenario.targetC;
  let heating = false;
  const settled: number[] = [];
  const used = new Set<number>();
  let cappedMinutes = 0;
  let setpointChanges = 0;
  const t0 = Date.UTC(2026, 6, 1);

  for (let minute = 0; minute < hours * 60; minute++) {
    const now = t0 + minute * 60_000;
    const outside = outsideMean - swing * Math.cos((2 * Math.PI * (minute - 4 * 60)) / (24 * 60));
    const navReading = Math.round(nav); // the Navigator reports whole degrees
    if (heating && navReading >= setpoint) heating = false;
    else if (!heating && navReading <= setpoint - 1) heating = true;
    const q = heating ? 1 : 0;
    const navNext = nav + scenario.gainNav * q - LOSS * (nav - outside) + COUPLING * (room - nav);
    const roomNext =
      room + scenario.gainRoom * q - LOSS * (room - outside) + COUPLING * (nav - room);
    nav = navNext;
    room = roomNext;

    if (!scenario.engineOff) {
      const out = step(
        state,
        {
          mode: 'heat',
          targetC: scenario.targetC,
          navigatorC: navReading,
          readings: [{ room: 'comfort', temperatureC: Math.round(room * 2) / 2, at: now }], // HomePod: 0.5 °C steps
          sourceRooms: ['comfort'],
        },
        now,
        config,
      );
      state = out.state;
      if (out.setpointC !== undefined) {
        if (out.setpointC !== setpoint && minute >= 6 * 60) setpointChanges++;
        setpoint = out.setpointC;
      }
      if (out.capped) cappedMinutes++;
    }
    used.add(setpoint);
    if (minute >= 6 * 60) settled.push(room);
  }

  const setpointsUsed = [...used].sort((a, b) => a - b);
  return {
    roomMin: Math.min(...settled),
    roomMax: Math.max(...settled),
    roomMean: settled.reduce((a, b) => a + b, 0) / settled.length,
    setpointsUsed,
    maxSetpoint: setpointsUsed[setpointsUsed.length - 1]!,
    minSetpoint: setpointsUsed[0]!,
    cappedMinutes,
    setpointChanges,
  };
}

/** The scenarios from docs/comfort-toy-model.py. */
export const TWO_ROOM_SCENARIOS: Record<string, TwoRoomScenario> = {
  mild: { gainNav: 0.1, gainRoom: 0.085, targetC: 21 },
  moderate: { gainNav: 0.1, gainRoom: 0.075, targetC: 21 },
  large: { gainNav: 0.1, gainRoom: 0.055, targetC: 21 },
  nightLoungeClosed: { gainNav: 0.01, gainRoom: 0.09, targetC: 19 },
};
