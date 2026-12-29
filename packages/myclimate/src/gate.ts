/**
 * CommandGate: the only path for writes to the module (AGENTS.md hard rules 2–4).
 * Validates and clamps every command, coalesces bursts, enforces rate limits, waits for the
 * ack with retries, and reads state back before reporting success.
 */
import { ackSucceeded } from './codec.js';
import { GateError, NotReadyError, RequestTimeoutError, SessionClosedError } from './errors.js';
import {
  type ApplianceType,
  type Command,
  COMMAND_FIELDS,
  type Installation,
  type Message,
  type ZoneInfo,
  isApplianceType,
} from './types.js';

export type Range = readonly [min: number, max: number];

export interface Clamps {
  heat: Range;
  cool: Range;
  fan: Range;
}

/** Limits no configuration may widen. */
export const ABSOLUTE_LIMITS: Clamps = { heat: [10, 30], cool: [16, 32], fan: [1, 8] };
export const DEFAULT_CLAMPS: Clamps = { heat: [10, 28], cool: [18, 30], fan: [1, 8] };

/** Modes accepted per appliance (PROTOCOL.md §3.4). Unknown modes are refused until VERIFIED. */
export const ALLOWED_MODES: Record<ApplianceType, readonly string[]> = {
  heat: ['econ', 'thermo', 'boost', 'fan'],
  cool: ['thermo', 'fan'],
  evap: ['manual', 'boost', 'fan'],
};

export interface GateConfig {
  clamps: Clamps;
  minCommandIntervalMs: number;
  maxCommandsPerMinute: number;
  ackTimeoutMs: number;
  maxRetries: number;
  /** How long apply() waits for a ready session before giving up. */
  readyTimeoutMs: number;
  /** State older than this is not trusted for no-op detection. */
  stateFreshMs: number;
  readOnly: boolean;
}

export const DEFAULT_GATE_CONFIG: GateConfig = {
  clamps: DEFAULT_CLAMPS,
  minCommandIntervalMs: 5_000,
  maxCommandsPerMinute: 6,
  ackTimeoutMs: 3_000,
  maxRetries: 3,
  readyTimeoutMs: 30_000,
  stateFreshMs: 90_000,
  readOnly: false,
};

export function validateClamps(clamps: Clamps): Clamps {
  const check = (name: keyof Clamps): Range => {
    const [min, max] = clamps[name];
    const [absMin, absMax] = ABSOLUTE_LIMITS[name];
    if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
      throw new GateError(`invalid ${name} range [${min}, ${max}]`);
    }
    if (min < absMin || max > absMax) {
      throw new GateError(
        `${name} range [${min}, ${max}] is outside the allowed [${absMin}, ${absMax}]`,
      );
    }
    return [min, max];
  };
  return { heat: check('heat'), cool: check('cool'), fan: check('fan') };
}

const clamp = (value: number, [min, max]: Range): number => Math.min(max, Math.max(min, value));

export interface SanitizeContext {
  installation?: Installation | undefined;
  current?: ZoneInfo | undefined;
}

/**
 * Validate and clamp a command. Throws GateError for commands that can't be made safe
 * (unknown appliance or zone, mode not valid for the appliance, empty zone list).
 * Returns notes describing any adjustments.
 */
export function sanitizeCommand(
  input: Command,
  ctx: SanitizeContext,
  clamps: Clamps,
): { command: Command; notes: string[] } {
  const notes: string[] = [];
  const command: Command = {};
  const raw = input as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!(COMMAND_FIELDS as readonly string[]).includes(key) && raw[key] !== undefined) {
      notes.push(`dropped unknown field "${key}"`);
    }
  }

  const installedTypes = ctx.installation?.appliances.map((a) => a.type);

  if (input.system !== undefined) {
    if (input.system !== 'on' && input.system !== 'off') {
      throw new GateError(`system must be "on" or "off", got "${String(input.system)}"`);
    }
    command.system = input.system;
  }

  if (input.type !== undefined) {
    if (!isApplianceType(input.type))
      throw new GateError(`unknown appliance type "${String(input.type)}"`);
    if (installedTypes && !installedTypes.includes(input.type)) {
      throw new GateError(
        `appliance "${input.type}" is not installed (installed: ${installedTypes.join(', ')})`,
      );
    }
    command.type = input.type;
  }

  const effectiveType = command.type ?? ctx.current?.type;
  const knownType = isApplianceType(effectiveType) ? effectiveType : undefined;

  if (input.mode !== undefined) {
    if (!knownType) throw new GateError('cannot set a mode before the active appliance is known');
    if (!ALLOWED_MODES[knownType].includes(input.mode)) {
      throw new GateError(
        `mode "${input.mode}" is not valid for ${knownType} (allowed: ${ALLOWED_MODES[knownType].join(', ')})`,
      );
    }
    command.mode = input.mode;
  }

  if (input.setPoint !== undefined) {
    if (!Number.isFinite(input.setPoint)) throw new GateError('setPoint must be a number');
    if (knownType === 'heat' || knownType === 'cool') {
      const rounded = Math.round(input.setPoint);
      const clamped = clamp(rounded, clamps[knownType]);
      if (clamped !== input.setPoint) {
        notes.push(
          `setPoint ${input.setPoint} → ${clamped} (${knownType} range ${clamps[knownType].join('–')})`,
        );
      }
      command.setPoint = clamped;
    } else if (knownType === 'evap') {
      notes.push('dropped setPoint: the evaporative cooler has no setpoint');
    } else {
      throw new GateError('cannot set a setpoint before the active appliance is known');
    }
  }

  if (input.fanSpeed !== undefined) {
    if (!Number.isFinite(input.fanSpeed)) throw new GateError('fanSpeed must be a number');
    const rounded = Math.round(input.fanSpeed);
    const clamped = clamp(rounded, clamps.fan);
    if (clamped !== input.fanSpeed) notes.push(`fanSpeed ${input.fanSpeed} → ${clamped}`);
    command.fanSpeed = clamped;
  }

  if (input.zoneList !== undefined) {
    if (!Array.isArray(input.zoneList)) throw new GateError('zoneList must be a list');
    const zones = [
      ...new Set(input.zoneList.map((z) => String(z).trim()).filter((z) => z.length > 0)),
    ];
    if (zones.length === 0) throw new GateError('zoneList cannot be empty');
    const installed = knownType
      ? ctx.installation?.appliances.find((a) => a.type === knownType)?.zones
      : undefined;
    if (installed) {
      const unknown = zones.filter((z) => !installed.includes(z));
      if (unknown.length > 0) {
        throw new GateError(
          `unknown zone(s) ${unknown.join(', ')} for ${knownType} (installed: ${installed.join(', ')})`,
        );
      }
      zones.sort((a, b) => installed.indexOf(a) - installed.indexOf(b));
    }
    command.zoneList = zones;
  }

  return { command, notes };
}

/** True when every field of the command already matches the state. */
export function commandSatisfiedBy(command: Command, state: ZoneInfo | undefined): boolean {
  if (!state) return false;
  for (const key of COMMAND_FIELDS) {
    const want = command[key];
    if (want === undefined) continue;
    const have = state[key];
    if (key === 'zoneList') {
      const a = [...(want as string[])].sort().join(',');
      const b = [...((have as string[] | undefined) ?? [])].sort().join(',');
      if (a !== b) return false;
    } else if (want !== have) {
      return false;
    }
  }
  return true;
}

/**
 * What's left to send when `next` is asked for while `queued` is still waiting: the last value of
 * each field wins. Switching off replaces a switch-on that never went out, so the module isn't told
 * about an appliance or mode nobody wants any more.
 */
export function mergeCommands(queued: Command | undefined, next: Command): Command {
  if (next.system === 'off' && queued?.system === 'on') return { ...next };
  return { ...queued, ...next };
}

/** Fields of the command that the state does not reflect. */
export function mismatchedFields(command: Command, state: ZoneInfo | undefined): string[] {
  return COMMAND_FIELDS.filter((key) => {
    if (command[key] === undefined) return false;
    return !commandSatisfiedBy({ [key]: command[key] } as Command, state);
  });
}

export type ApplyResult =
  | { ok: true; noop: boolean; attempts: number; state?: ZoneInfo | undefined; notes: string[] }
  | {
      ok: false;
      reason:
        'read-only' | 'rejected' | 'not-ready' | 'ack-timeout' | 'nack' | 'mismatch' | 'closed';
      detail: string;
      attempts: number;
      state?: ZoneInfo | undefined;
      notes: string[];
    };

/** What the gate needs from the session. */
export interface GateSession {
  isReady(): boolean;
  waitForReady(timeoutMs: number): Promise<void>;
  /** Send postzoneinfo and resolve with the ack (or reject on timeout/close). */
  sendCommand(command: Command, ackTimeoutMs: number): Promise<Message>;
  refresh(): Promise<ZoneInfo>;
  snapshot(): {
    installation?: Installation | undefined;
    zoneInfo?: ZoneInfo | undefined;
    zoneInfoAt?: number | undefined;
  };
}

export interface GateMetrics {
  applied: number;
  noops: number;
  sent: number;
  acks: number;
  nacks: number;
  ackTimeouts: number;
  retries: number;
  mismatches: number;
  rejected: number;
  unresolved: number;
  /** Ack latency histogram: upper bounds in ms (last bucket is +Infinity). */
  ackLatencyBucketsMs: number[];
  ackLatencyCounts: number[];
}

export interface GateDeps {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (text: string) => void;
}

interface Waiter {
  resolve: (result: ApplyResult) => void;
  notes: string[];
}

const LATENCY_BUCKETS = [50, 100, 250, 500, 1000, 2000, 3000, Number.POSITIVE_INFINITY];

export class CommandGate {
  readonly config: GateConfig;
  readonly metrics: GateMetrics = {
    applied: 0,
    noops: 0,
    sent: 0,
    acks: 0,
    nacks: 0,
    ackTimeouts: 0,
    retries: 0,
    mismatches: 0,
    rejected: 0,
    unresolved: 0,
    ackLatencyBucketsMs: LATENCY_BUCKETS,
    ackLatencyCounts: LATENCY_BUCKETS.map(() => 0),
  };

  private pending: Command | undefined;
  private waiters: Waiter[] = [];
  private running = false;
  private readonly sendTimes: number[] = [];
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly log: (text: string) => void;

  constructor(
    private readonly session: GateSession,
    config: Partial<GateConfig> = {},
    deps: GateDeps = {},
  ) {
    this.config = { ...DEFAULT_GATE_CONFIG, ...config };
    this.config.clamps = validateClamps(this.config.clamps);
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.log = deps.log ?? (() => undefined);
  }

  /** Every send timestamp in the last minute (for tests and diagnostics). */
  get recentSends(): readonly number[] {
    return this.sendTimes;
  }

  apply(input: Command): Promise<ApplyResult> {
    if (this.config.readOnly) {
      return Promise.resolve({
        ok: false,
        reason: 'read-only',
        detail: 'client is read-only',
        attempts: 0,
        notes: [],
      });
    }
    let sanitized: { command: Command; notes: string[] };
    try {
      sanitized = sanitizeCommand(input, this.contextNow(), this.config.clamps);
    } catch (err) {
      this.metrics.rejected++;
      return Promise.resolve({
        ok: false,
        reason: 'rejected',
        detail: (err as Error).message,
        attempts: 0,
        notes: [],
      });
    }
    if (Object.keys(sanitized.command).length === 0) {
      return Promise.resolve({ ok: true, noop: true, attempts: 0, notes: sanitized.notes });
    }
    this.pending = mergeCommands(this.pending, sanitized.command);
    return new Promise<ApplyResult>((resolve) => {
      this.waiters.push({ resolve, notes: sanitized.notes });
      void this.run();
    });
  }

  private contextNow(): {
    installation?: Installation | undefined;
    current?: ZoneInfo | undefined;
  } {
    const snap = this.session.snapshot();
    return { installation: snap.installation, current: snap.zoneInfo };
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.pending) {
        // While the link is down the command stays in the queue: changes made meanwhile merge into
        // it, and only the outcome is sent when the module is back (ADR-017).
        const linked = this.session.isReady() || (await this.linkComesBack());
        const command = this.pending;
        const waiters = this.waiters;
        this.pending = undefined;
        this.waiters = [];
        const result = linked ? await this.execute(command) : this.neverSent();
        for (const w of waiters) w.resolve({ ...result, notes: [...w.notes, ...result.notes] });
      }
    } finally {
      this.running = false;
    }
  }

  private async linkComesBack(): Promise<boolean> {
    try {
      await this.session.waitForReady(this.config.readyTimeoutMs);
      return true;
    } catch {
      return false;
    }
  }

  private neverSent(): ApplyResult {
    this.metrics.applied++;
    this.metrics.unresolved++;
    return {
      ok: false,
      reason: 'not-ready',
      detail: 'module not reachable',
      attempts: 0,
      notes: [],
    };
  }

  private async execute(rawCommand: Command): Promise<ApplyResult> {
    this.metrics.applied++;
    // Re-validate the merged command against the latest state.
    let command: Command;
    let notes: string[];
    try {
      ({ command, notes } = sanitizeCommand(rawCommand, this.contextNow(), this.config.clamps));
    } catch (err) {
      this.metrics.rejected++;
      return {
        ok: false,
        reason: 'rejected',
        detail: (err as Error).message,
        attempts: 0,
        notes: [],
      };
    }

    const snap = this.session.snapshot();
    const fresh =
      snap.zoneInfoAt !== undefined && this.now() - snap.zoneInfoAt < this.config.stateFreshMs;
    if (fresh && commandSatisfiedBy(command, snap.zoneInfo)) {
      this.metrics.noops++;
      return { ok: true, noop: true, attempts: 0, state: snap.zoneInfo, notes };
    }

    let attempts = 0;
    for (;;) {
      if (!this.session.isReady()) {
        try {
          await this.session.waitForReady(this.config.readyTimeoutMs);
        } catch {
          this.metrics.unresolved++;
          return {
            ok: false,
            reason: 'not-ready',
            detail: 'module not reachable',
            attempts,
            notes,
          };
        }
      }
      await this.waitForSlot();
      attempts++;
      if (attempts > 1) this.metrics.retries++;
      this.recordSend();
      const sentAt = this.now();
      try {
        const ack = await this.session.sendCommand(command, this.config.ackTimeoutMs);
        this.recordLatency(this.now() - sentAt);
        if (!ackSucceeded(ack)) {
          this.metrics.nacks++;
          return {
            ok: false,
            reason: 'nack',
            detail: `module answered result="${ack.fields.result ?? ''}"`,
            attempts,
            notes,
          };
        }
        this.metrics.acks++;
        if (ack.fields.result === undefined) notes.push('ack had no result field (treated as ok)');
        break;
      } catch (err) {
        if (err instanceof RequestTimeoutError) {
          this.metrics.ackTimeouts++;
          this.log(`no ack (attempt ${attempts}/${this.config.maxRetries + 1})`);
        } else if (err instanceof SessionClosedError || err instanceof NotReadyError) {
          this.log(`session closed while sending (attempt ${attempts})`);
        } else {
          this.log(`send failed: ${(err as Error).message}`);
        }
        if (attempts > this.config.maxRetries) {
          this.metrics.unresolved++;
          return {
            ok: false,
            reason: err instanceof RequestTimeoutError ? 'ack-timeout' : 'closed',
            detail: (err as Error).message,
            attempts,
            notes,
          };
        }
      }
    }

    // Read back: success means the module's state reflects the command.
    let state: ZoneInfo | undefined;
    try {
      state = await this.session.refresh();
    } catch {
      state = this.session.snapshot().zoneInfo;
    }
    const wrong = mismatchedFields(command, state);
    if (wrong.length > 0) {
      this.metrics.mismatches++;
      return {
        ok: false,
        reason: 'mismatch',
        detail: `acknowledged, but the module reports different ${wrong.join(', ')}`,
        attempts,
        state,
        notes,
      };
    }
    return { ok: true, noop: false, attempts, state, notes };
  }

  private async waitForSlot(): Promise<void> {
    for (;;) {
      const now = this.now();
      while (this.sendTimes.length > 0 && now - this.sendTimes[0]! >= 60_000)
        this.sendTimes.shift();
      const last = this.sendTimes[this.sendTimes.length - 1];
      const waitInterval = last === undefined ? 0 : last + this.config.minCommandIntervalMs - now;
      const waitWindow =
        this.sendTimes.length >= this.config.maxCommandsPerMinute
          ? this.sendTimes[0]! + 60_000 - now
          : 0;
      const wait = Math.max(waitInterval, waitWindow);
      if (wait <= 0) return;
      await this.sleep(wait);
    }
  }

  private recordSend(): void {
    this.metrics.sent++;
    this.sendTimes.push(this.now());
  }

  private recordLatency(ms: number): void {
    const index = LATENCY_BUCKETS.findIndex((upper) => ms <= upper);
    this.metrics.ackLatencyCounts[index === -1 ? LATENCY_BUCKETS.length - 1 : index]!++;
  }
}
