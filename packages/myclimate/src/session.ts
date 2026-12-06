/**
 * Session manager for the MyClimate v1 module: discovery, handshake, polling, recycling and
 * backoff as an explicit state machine (docs/PLAN.md §8, docs/PROTOCOL.md §2).
 *
 *   idle → discovering → handshake → ready → recycling → discovering …
 *                ↘ backoff ↗              ↘ (module drops) → discovering / backoff
 */
import { EventEmitter } from 'node:events';
import type net from 'node:net';
import {
  decodeInstallation,
  decodeModuleInfo,
  decodeZoneInfo,
  isResponse,
  isStatePush,
  requests,
} from './codec.js';
import { NotReadyError, RequestTimeoutError, SessionClosedError } from './errors.js';
import {
  DiscoverySender,
  type LocalAddressInfo,
  ModuleConnection,
  SessionListener,
  broadcastAddressFor,
  detectLocalAddress,
  normaliseAddress,
} from './transport.js';
import type { Installation, Message, ModuleInfo, ZoneInfo } from './types.js';

export type SessionState =
  'idle' | 'discovering' | 'handshake' | 'ready' | 'recycling' | 'backoff' | 'closed';

export type DiscoveryMode = 'auto' | 'unicast' | 'broadcast';
export type DiscoveryMethod = 'unicast' | 'broadcast' | 'either';

export interface SessionConfig {
  /** The module's (reserved) IP. Enables unicast discovery and restricts who may connect. */
  moduleHost?: string;
  /** This computer's LAN address, announced in discovery. Auto-detected when absent. */
  localAddress?: string;
  discoveryPort: number;
  listenPort: number;
  listenHost: string;
  discoveryMode: DiscoveryMode;
  /** Override broadcast targets. Default: 255.255.255.255 plus the subnet's directed broadcast. */
  broadcastAddresses?: string[];
  /** Only accept TCP connections from moduleHost (when set). */
  restrictToModuleHost: boolean;
  /** In auto mode, send unicast only for this long before adding broadcasts. */
  broadcastAfterMs: number;
  discoveryRepeatMs: number;
  discoveryTimeoutMs: number;
  /**
   * How long to wait for the module's `<response>discovery</response>` before sending anything.
   * VERIFIED 2026-11-29: Tim's module sends it about 5 s after connecting, and a request sent
   * before it went unanswered. After this long the session carries on regardless.
   */
  discoveryResponseWaitMs: number;
  requestTimeoutMs: number;
  /** Timeout for the handshake requests (installation, first getzoneinfo): the module can be slow. */
  handshakeTimeoutMs: number;
  /**
   * During the handshake, ask again if the module hasn't answered within this long (0 = never),
   * until handshakeTimeoutMs has passed. Read-only requests, so repeating them is harmless.
   * UNVERIFIED that a repeat gets answered: on 4 Dec 2026 Tim's unit left the first request
   * unanswered for 15 s in 131 of 208 connections, but answers normally take 1.3–1.9 s.
   */
  handshakeResendMs: number;
  /** getzoneinfo poll interval; 0 disables polling. */
  pollIntervalMs: number;
  /**
   * Proactively close and rediscover after this long; 0 disables. Tim's unit ends a session by
   * itself after 20 minutes and can then ignore discovery for minutes (up to 7 seen); after a
   * polite close it is back in 10–30 s (docs/PROTOCOL.md §4, 5 Dec 2026). Hence 18 minutes.
   */
  recycleAfterMs: number;
  /** Poll failures or very short sessions in a row before recycling/backing off. */
  maxConsecutiveFailures: number;
  reconnectDelayMs: number;
  backoffInitialMs: number;
  backoffMaxMs: number;
  /**
   * The longest wait between searches while discovery goes unanswered. Searching costs a few UDP
   * datagrams, and Tim's unit can ignore discovery for minutes after it ends a session: a short
   * wait reconnects sooner once it listens again (ADR-017).
   */
  discoveryBackoffMaxMs: number;
}

export const DEFAULT_SESSION_CONFIG: SessionConfig = {
  discoveryPort: 10001,
  listenPort: 10003,
  listenHost: '0.0.0.0',
  discoveryMode: 'auto',
  restrictToModuleHost: true,
  broadcastAfterMs: 3_000,
  discoveryRepeatMs: 2_000,
  discoveryTimeoutMs: 20_000,
  discoveryResponseWaitMs: 15_000,
  requestTimeoutMs: 5_000,
  handshakeTimeoutMs: 15_000,
  handshakeResendMs: 4_000,
  pollIntervalMs: 30_000,
  // Just under the 20-minute session Tim's unit allows (ADR-014). Community implementations
  // recycle about every 220 s, which on this unit only added failed handshakes.
  recycleAfterMs: 1_080_000,
  maxConsecutiveFailures: 2,
  reconnectDelayMs: 1_000,
  backoffInitialMs: 2_000,
  backoffMaxMs: 60_000,
  discoveryBackoffMaxMs: 5_000,
};

export interface TrafficEvent {
  at: number;
  direction: 'in' | 'out';
  transport: 'udp' | 'tcp';
  peer: string;
  data: string;
}

export interface SessionMetrics {
  sessions: number;
  unexpectedDrops: number;
  recycles: number;
  handshakeFailures: number;
  /** Handshake requests asked again because the module hadn't answered yet. */
  handshakeResends: number;
  /** Handshakes that completed only because a request was asked again. */
  handshakesRescued: number;
  discoveryDatagrams: number;
  discoveryTimeouts: number;
  connectedVia: Record<DiscoveryMethod, number>;
  requests: number;
  requestTimeouts: number;
  polls: number;
  pollFailures: number;
  pushes: number;
  invalidDocuments: number;
  rejectedConnections: number;
  /** Durations of the most recent sessions (newest last, max 50). */
  sessionDurationsMs: number[];
}

interface SessionEvents {
  state: [next: SessionState, prev: SessionState];
  connected: [info: { remote: string; method: DiscoveryMethod; elapsedMs: number }];
  ready: [];
  moduleInfo: [ModuleInfo];
  installation: [Installation];
  zoneInfo: [info: ZoneInfo, source: 'response' | 'push'];
  sessionEnded: [info: { reason: string; durationMs: number; expected: boolean }];
  traffic: [TrafficEvent];
  note: [text: string];
}

interface PendingRequest {
  doc: string;
  expect: string;
  timeoutMs: number;
  internal: boolean;
  resolve: (msg: Message) => void;
  reject: (err: Error) => void;
  timer?: NodeJS.Timeout;
}

export interface SessionDeps {
  now?: () => number;
  random?: () => number;
}

export class Session extends EventEmitter<SessionEvents> {
  readonly config: SessionConfig;
  readonly metrics: SessionMetrics = {
    sessions: 0,
    unexpectedDrops: 0,
    recycles: 0,
    handshakeFailures: 0,
    handshakeResends: 0,
    handshakesRescued: 0,
    discoveryDatagrams: 0,
    discoveryTimeouts: 0,
    connectedVia: { unicast: 0, broadcast: 0, either: 0 },
    requests: 0,
    requestTimeouts: 0,
    polls: 0,
    pollFailures: 0,
    pushes: 0,
    invalidDocuments: 0,
    rejectedConnections: 0,
    sessionDurationsMs: [],
  };

  private _state: SessionState = 'idle';
  private listener: SessionListener | undefined;
  private readonly sender = new DiscoverySender();
  private conn: ModuleConnection | undefined;
  private local: LocalAddressInfo | undefined;
  private readonly now: () => number;
  private readonly random: () => number;

  private discoveryInterval: NodeJS.Timeout | undefined;
  private discoveryDeadline: NodeJS.Timeout | undefined;
  private pollInterval: NodeJS.Timeout | undefined;
  private recycleTimer: NodeJS.Timeout | undefined;
  private waitTimer: NodeJS.Timeout | undefined;
  private discoveryStartedAt = 0;
  private unicastSent = false;
  private broadcastSent = false;
  private backoffMs: number;
  private consecutiveFailures = 0;
  private stopping = false;
  private discoveryResponseSeen: (() => void) | undefined;
  private connectedAt: number | undefined;
  private _moduleInfo: ModuleInfo | undefined;

  private queue: PendingRequest[] = [];
  private inFlight: PendingRequest | undefined;

  private _installation: Installation | undefined;
  private _zoneInfo: ZoneInfo | undefined;
  private _zoneInfoAt: number | undefined;
  private _lastInboundAt: number | undefined;

  constructor(config: Partial<SessionConfig> = {}, deps: SessionDeps = {}) {
    super();
    this.config = { ...DEFAULT_SESSION_CONFIG, ...config };
    this.now = deps.now ?? Date.now;
    this.random = deps.random ?? Math.random;
    this.backoffMs = this.config.backoffInitialMs;
    if (this.config.discoveryMode === 'unicast' && !this.config.moduleHost) {
      throw new Error('discoveryMode "unicast" needs moduleHost');
    }
  }

  get state(): SessionState {
    return this._state;
  }
  get installation(): Installation | undefined {
    return this._installation;
  }
  /** What the module said about itself in its last discovery response. */
  get moduleInfo(): ModuleInfo | undefined {
    return this._moduleInfo;
  }
  get zoneInfo(): ZoneInfo | undefined {
    return this._zoneInfo;
  }
  get zoneInfoAt(): number | undefined {
    return this._zoneInfoAt;
  }
  get lastInboundAt(): number | undefined {
    return this._lastInboundAt;
  }
  get localAddress(): string | undefined {
    return this.local?.address;
  }
  get listenPort(): number | undefined {
    return this.listener?.port;
  }
  get remoteAddress(): string | undefined {
    return this.conn?.remoteAddress;
  }
  isReady(): boolean {
    return this._state === 'ready';
  }

  async start(): Promise<void> {
    if (this._state !== 'idle') return;
    this.local = this.resolveLocalAddress();
    if (!this.local) throw new Error('could not determine a local IPv4 address; pass localAddress');
    const allowedRemote =
      this.config.restrictToModuleHost && this.config.moduleHost
        ? this.config.moduleHost
        : undefined;
    const listener = new SessionListener({
      host: this.config.listenHost,
      port: this.config.listenPort,
      ...(allowedRemote ? { allowedRemote } : {}),
    });
    listener.on('connection', (socket) => this.onConnection(socket));
    listener.on('rejected', (addr) => {
      this.metrics.rejectedConnections++;
      this.note(`rejected a connection from ${addr} (only ${allowedRemote} may connect)`);
    });
    listener.on('error', (err) => this.note(`listener error: ${err.message}`));
    await listener.listen();
    this.listener = listener;
    await this.sender.open();
    this.note(
      `listening on ${this.config.listenHost}:${listener.port}; announcing ${this.local.address}`,
    );
    this.enterDiscovering();
  }

  /** Close politely (delete connection) and release sockets. */
  async stop(): Promise<void> {
    if (this._state === 'closed') return;
    this.stopping = true;
    this.stopDiscovery();
    this.clearSessionTimers();
    if (this.waitTimer) clearTimeout(this.waitTimer);
    await this.endSession('client stopped', true);
    this.sender.close();
    await this.listener?.close();
    this.setState('closed');
  }

  /** Resolve when the session is ready (immediately if it already is). */
  waitForReady(timeoutMs: number): Promise<void> {
    if (this._state === 'ready') return Promise.resolve();
    if (this._state === 'closed') return Promise.reject(new SessionClosedError('stopped'));
    return new Promise((resolve, reject) => {
      const onState = (next: SessionState): void => {
        if (next === 'ready') finish();
        else if (next === 'closed') finish(new SessionClosedError('stopped'));
      };
      const timer = setTimeout(() => finish(new NotReadyError(this._state)), timeoutMs);
      const finish = (err?: Error): void => {
        clearTimeout(timer);
        this.off('state', onState);
        if (err) reject(err);
        else resolve();
      };
      this.on('state', onState);
    });
  }

  /** Send a request and wait for the matching response. Only while ready. */
  request(doc: string, expect: string, timeoutMs = this.config.requestTimeoutMs): Promise<Message> {
    if (this._state !== 'ready') return Promise.reject(new NotReadyError(this._state));
    return this.enqueue(doc, expect, timeoutMs, false);
  }

  /** Read the current state from the module. */
  async refresh(timeoutMs = this.config.requestTimeoutMs): Promise<ZoneInfo> {
    const msg = await this.request(requests.getZoneInfo(), 'getzoneinfo', timeoutMs);
    return decodeZoneInfo(msg);
  }

  /** Close the current session and rediscover. */
  async recycle(reason: string): Promise<void> {
    if (this._state !== 'ready') return;
    if (this.inFlight || this.queue.length > 0) {
      // Let in-flight work finish first.
      this.recycleTimer = setTimeout(() => void this.recycle(reason), 500);
      return;
    }
    this.setState('recycling');
    this.metrics.recycles++;
    await this.endSession(`recycled (${reason})`, true);
    if (this.stopping) return;
    this.waitTimer = setTimeout(() => this.enterDiscovering(), this.config.reconnectDelayMs);
  }

  // ---------------------------------------------------------------- internals

  private resolveLocalAddress(): LocalAddressInfo | undefined {
    const { localAddress, moduleHost } = this.config;
    if (localAddress) {
      const detected = detectLocalAddress(localAddress);
      if (detected && detected.address === localAddress) return detected;
      const netmask = localAddress.startsWith('127.') ? '255.0.0.0' : '255.255.255.0';
      return {
        address: localAddress,
        netmask,
        broadcast: broadcastAddressFor(localAddress, netmask),
        interfaceName: 'configured',
      };
    }
    return detectLocalAddress(moduleHost);
  }

  private setState(next: SessionState): void {
    const prev = this._state;
    if (prev === next) return;
    this._state = next;
    this.emit('state', next, prev);
  }

  private note(text: string): void {
    this.emit('note', text);
  }

  private traffic(
    direction: 'in' | 'out',
    transport: 'udp' | 'tcp',
    peer: string,
    data: string,
  ): void {
    this.emit('traffic', { at: this.now(), direction, transport, peer, data });
  }

  private broadcastTargets(): string[] {
    if (this.config.broadcastAddresses?.length) return [...new Set(this.config.broadcastAddresses)];
    const targets = ['255.255.255.255'];
    if (this.local && !this.local.address.startsWith('127.')) targets.push(this.local.broadcast);
    return [...new Set(targets)];
  }

  private enterDiscovering(): void {
    if (this.stopping) return;
    this.setState('discovering');
    this.discoveryStartedAt = this.now();
    this.unicastSent = false;
    this.broadcastSent = false;
    this.sendDiscovery();
    this.discoveryInterval = setInterval(() => this.sendDiscovery(), this.config.discoveryRepeatMs);
    this.discoveryDeadline = setTimeout(() => {
      this.stopDiscovery();
      this.metrics.discoveryTimeouts++;
      this.note(`no answer to discovery within ${this.config.discoveryTimeoutMs} ms`);
      this.enterBackoff('discovery timed out', this.config.discoveryBackoffMaxMs);
    }, this.config.discoveryTimeoutMs);
  }

  private sendDiscovery(): void {
    if (!this.local) return;
    const { moduleHost, discoveryMode, broadcastAfterMs, discoveryPort } = this.config;
    const elapsed = this.now() - this.discoveryStartedAt;
    const targets: string[] = [];
    if (moduleHost && discoveryMode !== 'broadcast') {
      targets.push(moduleHost);
      this.unicastSent = true;
    }
    const broadcastNow =
      discoveryMode === 'broadcast' ||
      (discoveryMode === 'auto' && (!moduleHost || elapsed >= broadcastAfterMs));
    if (broadcastNow) {
      targets.push(...this.broadcastTargets());
      this.broadcastSent = true;
    }
    const payload = requests.discovery(this.local.address);
    for (const target of targets) {
      this.metrics.discoveryDatagrams++;
      this.sender
        .send(payload, target, discoveryPort)
        .then(() => this.traffic('out', 'udp', `${target}:${discoveryPort}`, payload))
        .catch((err: Error) => this.note(`discovery to ${target} failed: ${err.message}`));
    }
  }

  private stopDiscovery(): void {
    if (this.discoveryInterval) clearInterval(this.discoveryInterval);
    if (this.discoveryDeadline) clearTimeout(this.discoveryDeadline);
    this.discoveryInterval = undefined;
    this.discoveryDeadline = undefined;
  }

  private enterBackoff(reason: string, maxMs = this.config.backoffMaxMs): void {
    if (this.stopping) return;
    this.stopDiscovery();
    this.setState('backoff');
    const jitter = 0.8 + this.random() * 0.4;
    const delay = Math.round(Math.min(this.backoffMs, this.config.backoffMaxMs, maxMs) * jitter);
    this.note(`waiting ${delay} ms before trying again (${reason})`);
    this.backoffMs = Math.min(this.backoffMs * 2, this.config.backoffMaxMs);
    this.waitTimer = setTimeout(() => this.enterDiscovering(), delay);
  }

  private onConnection(socket: net.Socket): void {
    if (this.stopping || this._state === 'closed') {
      socket.destroy();
      return;
    }
    const remote = normaliseAddress(socket.remoteAddress);
    if (this.conn?.isOpen) {
      this.note(`a new connection from ${remote} replaces the current session`);
      const old = this.conn;
      this.conn = undefined;
      this.clearSessionTimers();
      this.rejectAll(new SessionClosedError('replaced by a new connection'));
      void old.close();
    }
    this.stopDiscovery();
    if (this.waitTimer) clearTimeout(this.waitTimer);

    const method: DiscoveryMethod = !this.broadcastSent
      ? 'unicast'
      : !this.unicastSent
        ? 'broadcast'
        : 'either';
    const conn = new ModuleConnection(socket, this.now);
    this.conn = conn;
    this.connectedAt = this.now();
    this.metrics.sessions++;
    this.metrics.connectedVia[method]++;
    conn.on('message', (msg) => this.onMessage(conn, msg));
    conn.on('invalid', (doc, err) => {
      this.metrics.invalidDocuments++;
      this.traffic('in', 'tcp', remote, doc);
      this.note(`could not parse a document: ${err.message}`);
    });
    conn.on('discard', (text) => this.note(`ignored ${text.length} chars outside any document`));
    conn.on('error', (err) => this.note(`socket error: ${err.message}`));
    conn.on('close', () => this.onConnectionClosed(conn));

    this.emit('connected', { remote, method, elapsedMs: this.now() - this.discoveryStartedAt });
    this.setState('handshake');
    void this.handshake(conn);
  }

  private async handshake(conn: ModuleConnection): Promise<void> {
    try {
      // Send nothing until the module has introduced itself (PROTOCOL.md §2).
      const seen = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          this.discoveryResponseSeen = undefined;
          resolve(false);
        }, this.config.discoveryResponseWaitMs);
        this.discoveryResponseSeen = () => {
          clearTimeout(timer);
          this.discoveryResponseSeen = undefined;
          resolve(true);
        };
      });
      if (conn !== this.conn) return;
      if (!seen) {
        this.note(
          `no discovery response within ${this.config.discoveryResponseWaitMs} ms; carrying on anyway`,
        );
      }
      const askedInstallation = await this.handshakeRequest(
        conn,
        requests.installation(),
        'installation',
      );
      if (conn !== this.conn) return;
      const askedZoneInfo = await this.handshakeRequest(
        conn,
        requests.getZoneInfo(),
        'getzoneinfo',
      );
      if (conn !== this.conn) return;
      if (askedInstallation + askedZoneInfo > 2) this.metrics.handshakesRescued++;
      if (this.connectedAt !== undefined) {
        this.note(`handshake done ${this.now() - this.connectedAt} ms after the module connected`);
      }
      this.consecutiveFailures = 0;
      this.backoffMs = this.config.backoffInitialMs;
      this.setState('ready');
      this.emit('ready');
      if (this.config.pollIntervalMs > 0) {
        this.pollInterval = setInterval(() => void this.poll(), this.config.pollIntervalMs);
      }
      if (this.config.recycleAfterMs > 0) {
        this.recycleTimer = setTimeout(
          () => void this.recycle('scheduled'),
          this.config.recycleAfterMs,
        );
      }
      this.pump();
    } catch (err) {
      if (conn !== this.conn || this.stopping) return;
      this.metrics.handshakeFailures++;
      this.note(`handshake failed: ${(err as Error).message}`);
      await this.endSession('handshake failed', false);
      this.enterBackoff('handshake failed');
    }
  }

  /**
   * One handshake request, asked again every handshakeResendMs until handshakeTimeoutMs has
   * passed. Returns how many times it was asked. A late answer to an earlier ask resolves the
   * current one (same request, same answer); any answer after that is noted and ignored.
   */
  private async handshakeRequest(
    conn: ModuleConnection,
    doc: string,
    expect: string,
  ): Promise<number> {
    const { handshakeTimeoutMs, handshakeResendMs } = this.config;
    let remaining = handshakeTimeoutMs;
    for (let attempt = 1; ; attempt++) {
      const wait = handshakeResendMs > 0 ? Math.min(handshakeResendMs, remaining) : remaining;
      remaining -= wait;
      try {
        await this.enqueue(doc, expect, wait, true);
        if (attempt > 1) {
          this.note(`${expect} answered after asking ${attempt} times`);
        }
        return attempt;
      } catch (err) {
        if (!(err instanceof RequestTimeoutError) || conn !== this.conn) throw err;
        if (remaining <= 0) throw new RequestTimeoutError(expect, handshakeTimeoutMs);
        this.metrics.handshakeResends++;
        this.note(`no ${expect} answer within ${wait} ms; asking again`);
      }
    }
  }

  private async poll(): Promise<void> {
    if (this._state !== 'ready' || this.inFlight || this.queue.length > 0) return;
    try {
      await this.request(requests.getZoneInfo(), 'getzoneinfo');
      this.metrics.polls++;
      this.consecutiveFailures = 0;
    } catch (err) {
      if (err instanceof NotReadyError || err instanceof SessionClosedError) return;
      this.metrics.pollFailures++;
      this.consecutiveFailures++;
      this.note(`poll failed (${this.consecutiveFailures} in a row): ${(err as Error).message}`);
      if (this.consecutiveFailures >= this.config.maxConsecutiveFailures) {
        void this.recycle('polls failing');
      }
    }
  }

  private enqueue(
    doc: string,
    expect: string,
    timeoutMs: number,
    internal: boolean,
  ): Promise<Message> {
    return new Promise<Message>((resolve, reject) => {
      this.queue.push({ doc, expect, timeoutMs, internal, resolve, reject });
      this.pump();
    });
  }

  private pump(): void {
    if (this.inFlight || !this.conn?.isOpen) return;
    const index = this.queue.findIndex((r) =>
      r.internal ? this._state === 'handshake' || this._state === 'ready' : this._state === 'ready',
    );
    if (index === -1) return;
    const [req] = this.queue.splice(index, 1);
    if (!req) return;
    this.inFlight = req;
    this.metrics.requests++;
    req.timer = setTimeout(() => {
      if (this.inFlight !== req) return;
      this.inFlight = undefined;
      this.metrics.requestTimeouts++;
      req.reject(new RequestTimeoutError(req.expect, req.timeoutMs));
      this.pump();
    }, req.timeoutMs);
    try {
      this.conn.send(req.doc);
      this.traffic('out', 'tcp', this.conn.remoteAddress, req.doc);
    } catch (err) {
      clearTimeout(req.timer);
      this.inFlight = undefined;
      req.reject(err as Error);
      this.pump();
    }
  }

  private onMessage(conn: ModuleConnection, msg: Message): void {
    if (conn !== this.conn) return;
    this._lastInboundAt = this.now();
    this.traffic('in', 'tcp', conn.remoteAddress, msg.raw);

    if (isResponse(msg, 'discovery')) {
      this._moduleInfo = decodeModuleInfo(msg);
      if (this.connectedAt !== undefined) {
        this.note(
          `discovery response ${this.now() - this.connectedAt} ms after the module connected`,
        );
      }
      this.emit('moduleInfo', this._moduleInfo);
      this.discoveryResponseSeen?.();
    }
    if (isResponse(msg, 'installation')) {
      this._installation = decodeInstallation(msg);
      this.emit('installation', this._installation);
    }
    if (isResponse(msg, 'getzoneinfo')) this.updateZoneInfo(decodeZoneInfo(msg), 'response');
    if (isStatePush(msg)) {
      this.metrics.pushes++;
      this.updateZoneInfo(decodeZoneInfo(msg), 'push');
    }

    const req = this.inFlight;
    if (req && msg.verb === 'response' && msg.name === req.expect) {
      clearTimeout(req.timer);
      this.inFlight = undefined;
      req.resolve(msg);
      this.pump();
    } else if (msg.verb === 'response' && !isResponse(msg, 'discovery')) {
      this.note(`unexpected ${msg.name} response (nothing was waiting for it)`);
    }
  }

  private updateZoneInfo(info: ZoneInfo, source: 'response' | 'push'): void {
    const prev = this._zoneInfo;
    // Responses are authoritative; pushes may be partial (VERIFY), so merge them.
    const next: ZoneInfo =
      source === 'push' && prev
        ? { ...prev, ...info, extra: { ...prev.extra, ...info.extra } }
        : info;
    this._zoneInfo = next;
    this._zoneInfoAt = this.now();
    this.emit('zoneInfo', next, source);
  }

  private clearSessionTimers(): void {
    if (this.pollInterval) clearInterval(this.pollInterval);
    if (this.recycleTimer) clearTimeout(this.recycleTimer);
    this.pollInterval = undefined;
    this.recycleTimer = undefined;
  }

  private rejectAll(err: Error): void {
    const pending = this.inFlight ? [this.inFlight, ...this.queue] : [...this.queue];
    this.inFlight = undefined;
    this.queue = [];
    for (const req of pending) {
      if (req.timer) clearTimeout(req.timer);
      req.reject(err);
    }
  }

  private recordDuration(ms: number): void {
    this.metrics.sessionDurationsMs.push(ms);
    if (this.metrics.sessionDurationsMs.length > 50) this.metrics.sessionDurationsMs.shift();
  }

  private async endSession(reason: string, polite: boolean): Promise<void> {
    this.clearSessionTimers();
    const conn = this.conn;
    this.conn = undefined;
    this.rejectAll(new SessionClosedError(reason));
    if (!conn) return;
    const durationMs = this.now() - conn.openedAt;
    if (polite && conn.isOpen) {
      const doc = requests.deleteConnection();
      this.traffic('out', 'tcp', conn.remoteAddress, doc);
      await conn.close(doc);
    } else {
      await conn.close();
    }
    this.recordDuration(durationMs);
    this.emit('sessionEnded', { reason, durationMs, expected: true });
  }

  private onConnectionClosed(conn: ModuleConnection): void {
    if (conn !== this.conn) return;
    const durationMs = this.now() - conn.openedAt;
    this.conn = undefined;
    this.clearSessionTimers();
    this.rejectAll(new SessionClosedError('module closed the connection'));
    this.metrics.unexpectedDrops++;
    this.recordDuration(durationMs);
    this.emit('sessionEnded', {
      reason: 'module closed the connection',
      durationMs,
      expected: false,
    });
    this.note(`module closed the session after ${durationMs} ms`);
    if (this.stopping) return;
    if (durationMs < 5_000) this.consecutiveFailures++;
    if (this.consecutiveFailures >= this.config.maxConsecutiveFailures) {
      this.enterBackoff('sessions keep closing quickly');
    } else {
      this.setState('discovering');
      this.waitTimer = setTimeout(() => this.enterDiscovering(), this.config.reconnectDelayMs);
    }
  }
}
