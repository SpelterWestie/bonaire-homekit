/**
 * Comfort engine (docs/PLAN.md §6). Pure: no I/O, no timers, no clock — the caller passes `now`.
 *
 *   Δ  = T_navigator − T_room           smoothed with an EMA
 *   I  = slow whole-degree trim         ±1 every 30 min when the room sits outside the deadband
 *   S  = roundHalfUp(T_target + Δ + I), then the asymmetric cap and the appliance range
 *   Hysteresis (with the trim on): keep the current whole-degree S until T_target + Δ + I is
 *   more than 0.5 + hysteresisC away from it, so S doesn't flip 21 ↔ 22 when the sum hovers
 *   near 21.5. The trim removes the steady offset a band would otherwise leave.
 *
 * Heating: S ≤ target + cap (raising the setpoint is what could overheat; lowering only reduces
 * heat). Cooling mirrors it: S ≥ target − cap. The engine only ever produces a setpoint — never
 * power or appliance changes (AGENTS.md hard rule 5).
 */

export type ComfortMode = 'off' | 'heat' | 'cool' | 'evap' | 'fan';

export interface ComfortConfig {
  enabled: boolean;
  /** EMA half-life for Δ. */
  emaHalfLifeMin: number;
  trimEnabled: boolean;
  trimIntervalMin: number;
  /** No trim steps until control has been active this long (after a mode or target change). */
  trimWarmupMin: number;
  trimDeadbandC: number;
  trimMin: number;
  trimMax: number;
  /** Heating: never more than this above target. Cooling: never more than this below. */
  capC: number;
  staleAfterMin: number;
  /** When readings go stale, Δ and the trim fade to zero over this long. */
  decayMin: number;
  updateIntervalMin: number;
  minChangeC: number;
  /**
   * Keep the current setpoint while the unrounded value is within 0.5 + this of it (0 = plain
   * rounding). Only with the trim on, which removes the steady offset a band can leave. Never
   * holds a setpoint outside the cap or the appliance range.
   */
  hysteresisC: number;
  plausibleMinC: number;
  plausibleMaxC: number;
  maxJumpC: number;
  maxJumpWindowMin: number;
  heatRange: readonly [number, number];
  coolRange: readonly [number, number];
}

export const DEFAULT_COMFORT_CONFIG: ComfortConfig = {
  enabled: true,
  emaHalfLifeMin: 20,
  trimEnabled: true,
  trimIntervalMin: 30,
  trimWarmupMin: 60,
  trimDeadbandC: 0.5,
  trimMin: -3,
  trimMax: 3,
  capC: 3,
  staleAfterMin: 20,
  decayMin: 15,
  updateIntervalMin: 10,
  minChangeC: 1,
  hysteresisC: 0.25,
  plausibleMinC: 0,
  plausibleMaxC: 45,
  maxJumpC: 5,
  maxJumpWindowMin: 2,
  heatRange: [10, 28],
  coolRange: [18, 30],
};

export interface RoomReading {
  room: string;
  temperatureC: number;
  /** Epoch milliseconds when the reading was taken (or received). */
  at: number;
}

export interface ComfortInputs {
  mode: ComfortMode;
  /** The user's target (from HomeKit), °C. */
  targetC: number;
  /** The module's roomTemp (the Navigator's sensor), °C. */
  navigatorC?: number | undefined;
  /** Latest reading per room (older duplicates are ignored). */
  readings: readonly RoomReading[];
  /** Rooms whose readings form T_room (averaged). */
  sourceRooms: readonly string[];
}

export interface ComfortState {
  mode?: ComfortMode | undefined;
  targetC?: number | undefined;
  activeSince?: number | undefined;
  emaDelta?: number | undefined;
  emaAt?: number | undefined;
  trim: number;
  lastTrimAt?: number | undefined;
  lastComputedAt?: number | undefined;
  lastSetpoint?: number | undefined;
  staleSince?: number | undefined;
  decayFrom?: { delta: number; trim: number } | undefined;
  /** Last accepted reading per room (for jump detection). */
  accepted: Record<string, { temperatureC: number; at: number }>;
}

export interface ComfortOutput {
  state: ComfortState;
  /** The setpoint the module should have, or undefined when the engine doesn't control it. */
  setpointC?: number | undefined;
  /** True when setpointC differs from the previous output. */
  changed: boolean;
  /** Fused comfort-room temperature from valid readings. */
  roomC?: number | undefined;
  /** Δ actually applied (after smoothing or decay). */
  deltaC: number;
  trim: number;
  capped: boolean;
  stale: boolean;
  reasons: string[];
}

export function initialComfortState(): ComfortState {
  return { trim: 0, accepted: {} };
}

/** Round to the nearest integer, halves up (23.5 → 24, −0.5 → 0). */
export function roundHalfUp(x: number): number {
  return Math.floor(x + 0.5);
}

const MIN = 60_000;
const clamp = (v: number, [lo, hi]: readonly [number, number]): number =>
  Math.min(hi, Math.max(lo, v));
const fmt = (v: number): string => (Math.round(v * 10) / 10).toString();

export function step(
  previous: ComfortState,
  inputs: ComfortInputs,
  now: number,
  config: ComfortConfig = DEFAULT_COMFORT_CONFIG,
): ComfortOutput {
  const s: ComfortState = { ...previous, accepted: { ...previous.accepted } };
  const reasons: string[] = [];

  if (inputs.mode !== 'heat' && inputs.mode !== 'cool') {
    return {
      state: { ...initialComfortState(), accepted: s.accepted, mode: inputs.mode },
      changed: false,
      deltaC: 0,
      trim: 0,
      capped: false,
      stale: false,
      reasons: [`no setpoint control in ${inputs.mode} mode`],
    };
  }

  const range = inputs.mode === 'heat' ? config.heatRange : config.coolRange;
  const target = clamp(inputs.targetC, range);

  const modeChanged = s.mode !== inputs.mode;
  const targetChanged = s.targetC !== inputs.targetC;
  if (modeChanged || targetChanged) {
    if (modeChanged) {
      s.emaDelta = undefined;
      s.emaAt = undefined;
    }
    s.trim = 0;
    s.lastTrimAt = undefined;
    s.activeSince = now;
    s.staleSince = undefined;
    s.decayFrom = undefined;
    s.mode = inputs.mode;
    s.targetC = inputs.targetC;
    reasons.push(
      modeChanged
        ? `started ${inputs.mode} control`
        : `target changed to ${fmt(inputs.targetC)} °C`,
    );
  }

  // 1. Validate and fuse the comfort-room readings.
  const valid: number[] = [];
  for (const room of inputs.sourceRooms) {
    const reading = latest(inputs.readings, room);
    if (!reading) {
      reasons.push(`${room}: no reading`);
      continue;
    }
    if (now - reading.at > config.staleAfterMin * MIN) {
      reasons.push(`${room}: reading is ${Math.round((now - reading.at) / MIN)} min old`);
      continue;
    }
    if (
      !Number.isFinite(reading.temperatureC) ||
      reading.temperatureC < config.plausibleMinC ||
      reading.temperatureC > config.plausibleMaxC
    ) {
      reasons.push(`${room}: implausible reading ${reading.temperatureC} °C ignored`);
      continue;
    }
    const prev = s.accepted[room];
    if (
      prev &&
      reading.at !== prev.at &&
      Math.abs(reading.at - prev.at) <= config.maxJumpWindowMin * MIN &&
      Math.abs(reading.temperatureC - prev.temperatureC) > config.maxJumpC
    ) {
      reasons.push(
        `${room}: jump from ${fmt(prev.temperatureC)} to ${fmt(reading.temperatureC)} °C ignored`,
      );
      continue;
    }
    if (!prev || reading.at !== prev.at)
      s.accepted[room] = { temperatureC: reading.temperatureC, at: reading.at };
    valid.push(reading.temperatureC);
  }
  const roomC = valid.length > 0 ? valid.reduce((a, b) => a + b, 0) / valid.length : undefined;

  // 2. Δ: smooth it while readings are fresh, fade it out while they're stale.
  const fresh = config.enabled && roomC !== undefined && inputs.navigatorC !== undefined;
  // The first usable Δ (control just started, or a new comfort source) is acted on at once
  // rather than waiting out the throttle.
  const deltaArrived = fresh && s.emaDelta === undefined;
  let deltaC = 0;
  let effTrim = 0;
  let stale = false;
  if (!config.enabled) {
    reasons.push('comfort control disabled: setpoint follows the target');
  } else if (fresh) {
    s.staleSince = undefined;
    s.decayFrom = undefined;
    const d = inputs.navigatorC! - roomC!;
    if (s.emaDelta === undefined || s.emaAt === undefined) {
      s.emaDelta = d;
    } else {
      const dt = Math.max(0, now - s.emaAt);
      const alpha = 1 - Math.exp((-Math.LN2 * dt) / (config.emaHalfLifeMin * MIN));
      s.emaDelta += alpha * (d - s.emaDelta);
    }
    s.emaAt = now;
    deltaC = s.emaDelta;
    effTrim = s.trim;
  } else {
    stale = true;
    if (s.staleSince === undefined) {
      s.staleSince = now;
      s.decayFrom = { delta: s.emaDelta ?? 0, trim: s.trim };
    }
    const factor = Math.max(0, 1 - (now - s.staleSince) / (config.decayMin * MIN));
    deltaC = (s.decayFrom?.delta ?? 0) * factor;
    effTrim = Math.trunc((s.decayFrom?.trim ?? 0) * factor);
    if (factor === 0) {
      s.emaDelta = undefined;
      s.emaAt = undefined;
      s.trim = 0;
    }
    reasons.push(
      inputs.navigatorC === undefined
        ? 'no Navigator reading: easing back to the plain target'
        : 'no fresh room reading: easing back to the Navigator',
    );
  }

  // 3. Trim: slow integral correction for whatever Δ alone leaves behind. Anti-windup: don't
  //    push further in the direction the cap already blocks.
  const heating = inputs.mode === 'heat';
  const limit = heating ? roundHalfUp(target) + config.capC : roundHalfUp(target) - config.capC;
  if (
    fresh &&
    config.trimEnabled &&
    s.activeSince !== undefined &&
    now - s.activeSince >= config.trimWarmupMin * MIN &&
    (s.lastTrimAt === undefined || now - s.lastTrimAt >= config.trimIntervalMin * MIN)
  ) {
    const uncapped = roundHalfUp(target + deltaC + s.trim);
    const blockedUp = heating && uncapped >= limit;
    const blockedDown = !heating && uncapped <= limit;
    if (roomC! < target - config.trimDeadbandC && s.trim < config.trimMax) {
      if (blockedUp) reasons.push('trim held: already at the cap');
      else {
        s.trim += 1;
        reasons.push(`room ${fmt(roomC!)} °C is below target: trim +1 (now ${s.trim})`);
      }
    } else if (roomC! > target + config.trimDeadbandC && s.trim > config.trimMin) {
      if (blockedDown) reasons.push('trim held: already at the cap');
      else {
        s.trim -= 1;
        reasons.push(`room ${fmt(roomC!)} °C is above target: trim −1 (now ${s.trim})`);
      }
    }
    s.lastTrimAt = now;
    effTrim = s.trim;
  }

  // 4. Setpoint with the asymmetric cap and the appliance range.
  const raw = target + deltaC + effTrim;
  let sp = roundHalfUp(raw);
  let capped = false;
  if (heating && sp > limit) {
    sp = limit;
    capped = true;
    reasons.push(`capped at target + ${config.capC} °C (${limit} °C)`);
  } else if (!heating && sp < limit) {
    sp = limit;
    capped = true;
    reasons.push(`capped at target − ${config.capC} °C (${limit} °C)`);
  }
  sp = clamp(sp, range);

  // 5. Throttle: recompute at most every updateIntervalMin, unless the mode or target changed.
  const due =
    modeChanged ||
    targetChanged ||
    deltaArrived ||
    s.lastSetpoint === undefined ||
    s.lastComputedAt === undefined ||
    now - s.lastComputedAt >= config.updateIntervalMin * MIN;
  let setpointC: number;
  let changed = false;
  if (!due) {
    setpointC = s.lastSetpoint!;
  } else {
    s.lastComputedAt = now;
    const last = s.lastSetpoint;
    const steady = !modeChanged && !targetChanged && last !== undefined;
    // Hysteresis only ever holds a setpoint that still satisfies the cap and the range.
    const holdable =
      steady && last === clamp(last, range) && (heating ? last <= limit : last >= limit);
    const band = config.trimEnabled ? config.hysteresisC : 0;
    const inBand = holdable && band > 0 && sp !== last && Math.abs(raw - last) <= 0.5 + band;
    if (steady && (Math.abs(sp - last) < config.minChangeC || inBand)) {
      setpointC = last;
      if (inBand) {
        reasons.push(
          `holding ${last} °C: ${fmt(raw)} °C is within ${+(0.5 + band).toFixed(2)} °C of it`,
        );
      }
    } else {
      changed = sp !== s.lastSetpoint;
      s.lastSetpoint = sp;
      setpointC = sp;
      if (changed) {
        reasons.push(
          `setpoint ${sp} °C = target ${fmt(target)} + Δ ${fmt(deltaC)} + trim ${effTrim}${capped ? ' (capped)' : ''}`,
        );
      }
    }
  }

  return { state: s, setpointC, changed, roomC, deltaC, trim: effTrim, capped, stale, reasons };
}

function latest(readings: readonly RoomReading[], room: string): RoomReading | undefined {
  let best: RoomReading | undefined;
  for (const r of readings) {
    if (r.room === room && (!best || r.at > best.at)) best = r;
  }
  return best;
}
