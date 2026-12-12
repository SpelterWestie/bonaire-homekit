/**
 * The public client: one object that discovers the module, keeps a healthy session, exposes
 * state, and applies commands through CommandGate.
 *
 *   const client = createMyClimateClient({ moduleHost: '192.168.1.40' });
 *   client.on('state', (s) => …);
 *   await client.start();
 *   await client.apply({ setPoint: 21 });
 */
import { EventEmitter } from 'node:events';
import { requests } from './codec.js';
import {
  type ApplyResult,
  CommandGate,
  DEFAULT_GATE_CONFIG,
  type GateConfig,
  type GateMetrics,
} from './gate.js';
import {
  DEFAULT_SESSION_CONFIG,
  type DiscoveryMethod,
  Session,
  type SessionConfig,
  type SessionMetrics,
  type SessionState,
  type TrafficEvent,
} from './session.js';
import type { Command, Installation, ModuleInfo, ZoneInfo } from './types.js';

export interface ClientConfig extends SessionConfig, GateConfig {
  /** A link is unhealthy when the newest state is older than this. */
  staleAfterMs: number;
}

export const DEFAULT_CLIENT_CONFIG: ClientConfig = {
  ...DEFAULT_SESSION_CONFIG,
  ...DEFAULT_GATE_CONFIG,
  staleAfterMs: 90_000,
};

export interface Health {
  /** A session is up and the newest state is younger than staleAfterMs. */
  healthy: boolean;
  /**
   * The newest state from the module is younger than staleAfterMs, whatever the session is doing.
   * A planned reconnect keeps it fresh; a cut-off longer than staleAfterMs doesn't (ADR-018).
   */
  fresh: boolean;
  sessionState: SessionState;
  /** When the link last became unhealthy (undefined while healthy). */
  unhealthySince?: number | undefined;
  lastStateAt?: number | undefined;
  lastMessageAt?: number | undefined;
  remoteAddress?: string | undefined;
}

export interface ClientSnapshot {
  /** From the module's discovery response (firmware version, serial, advertised port). */
  moduleInfo?: ModuleInfo | undefined;
  installation?: Installation | undefined;
  zoneInfo?: ZoneInfo | undefined;
  zoneInfoAt?: number | undefined;
  sessionState: SessionState;
}

export interface ClientMetrics {
  session: SessionMetrics;
  gate: GateMetrics;
}

export interface ClientEvents {
  sessionState: [next: SessionState, prev: SessionState];
  connected: [info: { remote: string; method: DiscoveryMethod; elapsedMs: number }];
  ready: [];
  moduleInfo: [ModuleInfo];
  installation: [Installation];
  state: [info: ZoneInfo, source: 'response' | 'push'];
  health: [Health];
  sessionEnded: [info: { reason: string; durationMs: number; expected: boolean }];
  traffic: [TrafficEvent];
  log: [text: string];
}

export interface ClientDeps {
  now?: () => number;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export class MyClimateClient extends EventEmitter<ClientEvents> {
  readonly config: ClientConfig;
  private readonly session: Session;
  private readonly gate: CommandGate;
  private readonly now: () => number;
  private unhealthySince: number | undefined;
  private lastHealthy: boolean | undefined;
  private healthTimer: NodeJS.Timeout | undefined;

  constructor(config: Partial<ClientConfig> = {}, deps: ClientDeps = {}) {
    super();
    this.config = { ...DEFAULT_CLIENT_CONFIG, ...config };
    this.now = deps.now ?? Date.now;
    this.unhealthySince = this.now();
    const sessionDeps = { now: this.now, ...(deps.random ? { random: deps.random } : {}) };
    this.session = new Session(this.config, sessionDeps);
    this.gate = new CommandGate(
      {
        isReady: () => this.session.isReady(),
        waitForReady: (ms) => this.session.waitForReady(ms),
        sendCommand: (cmd, ackTimeoutMs) =>
          this.session.request(requests.postZoneInfo(cmd), 'postzoneinfo', ackTimeoutMs),
        refresh: () => this.session.refresh(),
        snapshot: () => ({
          installation: this.session.installation,
          zoneInfo: this.session.zoneInfo,
          zoneInfoAt: this.session.zoneInfoAt,
        }),
      },
      this.config,
      {
        now: this.now,
        ...(deps.sleep ? { sleep: deps.sleep } : {}),
        log: (text) => this.emit('log', `gate: ${text}`),
      },
    );

    this.session.on('state', (next, prev) => {
      this.emit('sessionState', next, prev);
      this.checkHealth();
    });
    this.session.on('connected', (info) => this.emit('connected', info));
    this.session.on('ready', () => this.emit('ready'));
    this.session.on('moduleInfo', (info) => this.emit('moduleInfo', info));
    this.session.on('installation', (inst) => this.emit('installation', inst));
    this.session.on('zoneInfo', (info, source) => {
      this.emit('state', info, source);
      this.checkHealth();
    });
    this.session.on('sessionEnded', (info) => this.emit('sessionEnded', info));
    this.session.on('traffic', (t) => this.emit('traffic', t));
    this.session.on('note', (text) => this.emit('log', text));
  }

  async start(): Promise<void> {
    await this.session.start();
    this.healthTimer = setInterval(() => this.checkHealth(), 5_000);
    this.healthTimer.unref?.();
  }

  async close(): Promise<void> {
    if (this.healthTimer) clearInterval(this.healthTimer);
    await this.session.stop();
    this.checkHealth();
  }

  /** Apply a command through CommandGate (validated, clamped, rate-limited, acknowledged, read back). */
  apply(command: Command): Promise<ApplyResult> {
    return this.gate.apply(command);
  }

  /** Read state from the module now (only while the session is ready). */
  async refresh(): Promise<ZoneInfo | undefined> {
    if (!this.session.isReady()) return this.session.zoneInfo;
    return this.session.refresh();
  }

  waitForReady(timeoutMs: number): Promise<void> {
    return this.session.waitForReady(timeoutMs);
  }

  /** Close the current session and rediscover (normally automatic). */
  recycle(reason = 'requested'): Promise<void> {
    return this.session.recycle(reason);
  }

  snapshot(): ClientSnapshot {
    return {
      moduleInfo: this.session.moduleInfo,
      installation: this.session.installation,
      zoneInfo: this.session.zoneInfo,
      zoneInfoAt: this.session.zoneInfoAt,
      sessionState: this.session.state,
    };
  }

  get localAddress(): string | undefined {
    return this.session.localAddress;
  }

  get listenPort(): number | undefined {
    return this.session.listenPort;
  }

  health(): Health {
    const at = this.session.zoneInfoAt;
    const fresh = at !== undefined && this.now() - at < this.config.staleAfterMs;
    const healthy = this.session.state === 'ready' && fresh;
    return {
      healthy,
      fresh,
      sessionState: this.session.state,
      unhealthySince: healthy ? undefined : this.unhealthySince,
      lastStateAt: at,
      lastMessageAt: this.session.lastInboundAt,
      remoteAddress: this.session.remoteAddress,
    };
  }

  metrics(): ClientMetrics {
    return { session: this.session.metrics, gate: this.gate.metrics };
  }

  private checkHealth(): void {
    const at = this.session.zoneInfoAt;
    const healthy =
      this.session.state === 'ready' &&
      at !== undefined &&
      this.now() - at < this.config.staleAfterMs;
    if (healthy === this.lastHealthy) return;
    this.lastHealthy = healthy;
    this.unhealthySince = healthy ? undefined : this.now();
    this.emit('health', this.health());
  }
}

export function createMyClimateClient(
  config: Partial<ClientConfig> = {},
  deps: ClientDeps = {},
): MyClimateClient {
  return new MyClimateClient(config, deps);
}
