/**
 * A fake MyClimate v1 module for development and tests. Speaks the protocol in
 * docs/PROTOCOL.md and can misbehave in the ways the community has reported.
 * Never point it at anything but your own machine.
 */
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import { Framer, decodeMessage, encodeMessage } from '../codec.js';
import { escapeText } from '../xml.js';
import type { Command, Message } from '../types.js';
import { SCENARIOS, type SimScenario, type SimState } from './scenarios.js';

export interface SimulatorOptions {
  scenario: SimScenario | string;
  /** UDP bind address (default 0.0.0.0; the scenario's unicastOnly quirk binds to unicastHost). */
  host?: string;
  /** Address used when the scenario only hears unicast (default 127.0.0.1). */
  unicastHost?: string;
  /** UDP discovery port (default 10001; 0 picks a free port). */
  udpPort?: number;
  /** TCP port to connect back to on the client (default 10003). */
  connectBackPort?: number;
  /** Multiply every scenario timing by this (e.g. 0.1 for fast tests). */
  timeScale?: number;
}

interface SimEvents {
  log: [text: string];
  command: [Command];
  state: [SimState];
  session: [event: 'open' | 'close', peer: string];
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FAN_MODES = new Set(['fan', 'manual', 'boost']);

export class ModuleSimulator extends EventEmitter<SimEvents> {
  readonly scenario: SimScenario;
  /** Every postzoneinfo received, in order (retries included). */
  readonly received: Command[] = [];
  private _state: SimState;
  private exactTemp: number;
  private udp: dgram.Socket | undefined;
  private session: net.Socket | undefined;
  private sessionPeer = '';
  /** True once this session's discovery response has gone out. */
  private introduced = false;
  private introducedAt = 0;
  private introTimer: NodeJS.Timeout | undefined;
  private connecting = false;
  private refuseUntil = 0;
  private dropTimer: NodeJS.Timeout | undefined;
  private thermalTimer: NodeJS.Timeout | undefined;
  private outQueue: string[] = [];
  private flushing = false;
  private readonly random: () => number;
  private readonly timeScale: number;
  private readonly connectBackPort: number;

  constructor(private readonly options: SimulatorOptions) {
    super();
    const scenario =
      typeof options.scenario === 'string' ? SCENARIOS[options.scenario] : options.scenario;
    if (!scenario) throw new Error(`unknown scenario "${String(options.scenario)}"`);
    this.scenario = structuredClone(scenario);
    this._state = structuredClone(this.scenario.initialState);
    this.exactTemp = this._state.roomTemp;
    this.random = mulberry32(this.scenario.seed ?? 1);
    this.timeScale = options.timeScale ?? 1;
    this.connectBackPort = options.connectBackPort ?? 10003;
  }

  get state(): SimState {
    return structuredClone(this._state);
  }

  get hasSession(): boolean {
    return Boolean(this.session && !this.session.destroyed);
  }

  async start(): Promise<{ udpPort: number; host: string }> {
    const q = this.scenario.quirks;
    const host = q.unicastOnly
      ? (this.options.unicastHost ?? '127.0.0.1')
      : (this.options.host ?? '0.0.0.0');
    const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    udp.on('message', (buf, rinfo) => this.onDatagram(buf.toString('utf8'), rinfo.address));
    udp.on('error', (err) => this.log(`udp error: ${err.message}`));
    await new Promise<void>((resolve, reject) => {
      udp.once('error', reject);
      udp.bind(this.options.udpPort ?? 10001, host, () => {
        udp.off('error', reject);
        resolve();
      });
    });
    this.udp = udp;
    if (q.thermalRatePerMin) {
      this.thermalTimer = setInterval(() => this.thermalTick(), 1_000);
      this.thermalTimer.unref?.();
    }
    const port = udp.address().port;
    this.log(`simulating "${this.scenario.name}" — listening for discovery on udp ${host}:${port}`);
    return { udpPort: port, host };
  }

  async stop(): Promise<void> {
    if (this.thermalTimer) clearInterval(this.thermalTimer);
    this.endSession('simulator stopped');
    const udp = this.udp;
    this.udp = undefined;
    if (udp) await new Promise<void>((resolve) => udp.close(() => resolve()));
  }

  /** Simulate someone changing settings on the Navigator (pushes state to the client). */
  externalChange(change: Partial<SimState>): void {
    Object.assign(this._state, change);
    if (change.roomTemp !== undefined) this.exactTemp = change.roomTemp;
    this.emit('state', this.state);
    if (this.scenario.quirks.pushOnChange !== false) this.write(this.pushDoc());
  }

  /** Close the current session from the module's side. */
  dropSession(): void {
    this.endSession('dropped by simulator');
  }

  // ------------------------------------------------------------ internals

  private log(text: string): void {
    this.emit('log', text);
  }

  private scaled(ms: number): number {
    return Math.max(1, Math.round(ms * this.timeScale));
  }

  private onDatagram(text: string, from: string): void {
    let msg: Message;
    try {
      msg = decodeMessage(text);
    } catch {
      this.log(`ignored a datagram from ${from} that isn't a MyClimate message`);
      return;
    }
    if (msg.verb !== 'get' || msg.name !== 'discovery') return;
    const ip = msg.fields.ip?.trim();
    if (!ip || !net.isIPv4(ip)) {
      this.log(`discovery from ${from} without a usable <ip>`);
      return;
    }
    const q = this.scenario.quirks;
    if (Date.now() < this.refuseUntil) {
      this.log(`ignoring discovery from ${ip} (connection table full)`);
      return;
    }
    if ((this.hasSession || this.connecting) && q.singleClient !== false) {
      this.log(`ignoring discovery from ${ip}: a session is already open with ${this.sessionPeer}`);
      return;
    }
    if (q.connectBackDelayMs) {
      this.connecting = true;
      setTimeout(() => {
        this.connecting = false;
        if (this.udp) this.connectBack(ip);
      }, this.scaled(q.connectBackDelayMs));
      return;
    }
    this.connectBack(ip);
  }

  /** The module's self-introduction, shaped like the one captured on 29 Nov 2026 (sanitised). */
  private discoveryResponseDoc(): string {
    return encodeMessage('response', 'discovery', [
      ['ip', this.options.unicastHost ?? '127.0.0.1'],
      ['serial', '000-0000-000000'],
      ['version', '1.2.3'],
      ['port', '10002'],
      ['status', 'router'],
    ]);
  }

  private connectBack(ip: string): void {
    const socket = net.connect({ host: ip, port: this.connectBackPort });
    const framer = new Framer();
    socket.once('connect', () => {
      this.session = socket;
      this.sessionPeer = ip;
      this.emit('session', 'open', ip);
      this.log(`connected back to ${ip}:${this.connectBackPort}`);
      this.introduced = false;
      if (this.scenario.quirks.sendDiscoveryResponse !== false) {
        const introduce = (): void => {
          if (this.session !== socket) return;
          this.introduced = true;
          this.introducedAt = Date.now();
          this.write(this.discoveryResponseDoc());
        };
        const delay = this.scenario.quirks.discoveryResponseDelayMs;
        if (delay) this.introTimer = setTimeout(introduce, this.scaled(delay));
        else introduce();
      } else {
        this.introduced = true;
      }
      const dropAfter = this.scenario.quirks.dropSessionAfterMs;
      if (dropAfter)
        this.dropTimer = setTimeout(
          () => this.endSession('session lifetime reached'),
          this.scaled(dropAfter),
        );
    });
    socket.on('data', (chunk) => {
      for (const doc of framer.push(chunk)) {
        try {
          this.onRequest(decodeMessage(doc));
        } catch (err) {
          this.log(`bad document from client: ${(err as Error).message}`);
        }
      }
    });
    socket.on('error', (err) => this.log(`tcp error: ${err.message}`));
    socket.on('close', () => {
      if (this.session === socket) this.onSessionClosed('client closed the connection');
    });
  }

  private onRequest(msg: Message): void {
    const q = this.scenario.quirks;
    if (q.ignoreRequestsBeforeIntroduction && !this.introduced) {
      this.log(`ignoring ${msg.verb} ${msg.name}: sent before the discovery response`);
      return;
    }
    const deafMs = q.ignoreRequestsForMsAfterIntroduction;
    if (deafMs && this.introduced && Date.now() - this.introducedAt < this.scaled(deafMs)) {
      this.log(`ignoring ${msg.verb} ${msg.name}: sent too soon after the discovery response`);
      return;
    }
    if (msg.verb === 'get') {
      if (q.ignoreRequestRate && this.random() < q.ignoreRequestRate) {
        this.log(`ignoring get ${msg.name}`);
        return;
      }
      if (msg.name === 'installation') this.write(this.installationDoc());
      else if (msg.name === 'getzoneinfo') this.write(this.zoneInfoDoc('response'));
      else this.log(`unknown get "${msg.name}"`);
      return;
    }
    if (msg.verb === 'post' && msg.name === 'postzoneinfo') {
      this.handleCommand(msg);
      return;
    }
    if (msg.verb === 'delete' && msg.name === 'connection') {
      this.endSession('client sent delete connection');
      return;
    }
    this.log(`unhandled ${msg.verb} ${msg.name}`);
  }

  private handleCommand(msg: Message): void {
    const f = msg.fields;
    const cmd: Command = {};
    if (f.system === 'on' || f.system === 'off') cmd.system = f.system;
    if (f.type === 'heat' || f.type === 'cool' || f.type === 'evap') cmd.type = f.type;
    if (f.mode) cmd.mode = f.mode;
    if (f.setPoint !== undefined) cmd.setPoint = Number(f.setPoint);
    if (f.fanSpeed !== undefined) cmd.fanSpeed = Number(f.fanSpeed);
    if (f.zoneList !== undefined) cmd.zoneList = f.zoneList.split(',').filter(Boolean);
    this.received.push(cmd);
    this.emit('command', cmd);

    const installed = this.scenario.installation.appliances.filter((a) => a.zones.length > 0);
    const invalid =
      (cmd.type && !installed.some((a) => a.type === cmd.type)) ||
      (cmd.setPoint !== undefined &&
        (!Number.isInteger(cmd.setPoint) || cmd.setPoint < 7 || cmd.setPoint > 35));
    if (invalid) {
      this.write(encodeMessage('response', 'postzoneinfo', [['result', 'error']]));
      return;
    }

    const typeChanged = cmd.type !== undefined && cmd.type !== this._state.type;
    Object.assign(this._state, cmd);
    if (typeChanged && cmd.zoneList === undefined) {
      this._state.zoneList = [...(installed.find((a) => a.type === this._state.type)?.zones ?? [])];
    }
    this.emit('state', this.state);

    const q = this.scenario.quirks;
    const ack = encodeMessage('response', 'postzoneinfo', [['result', 'ok']]);
    const push = q.pushOnChange !== false ? this.pushDoc() : '';
    const dropAck = q.dropAckRate !== undefined && this.random() < q.dropAckRate;
    const send = (): void => {
      if (dropAck) {
        this.log('applied a command but dropped its ack');
        if (push) this.write(push);
        return;
      }
      if (q.coalesceWrites && push) this.write(ack + push);
      else {
        this.write(ack);
        if (push) this.write(push);
      }
    };
    if (q.ackDelayMs) setTimeout(send, this.scaled(q.ackDelayMs));
    else send();
  }

  private stateFields(): Array<[string, string]> {
    const s = this._state;
    const fields: Array<[string, string]> = [
      ['system', s.system],
      ['type', s.type],
      ['zoneList', s.zoneList.join(',')],
      ['mode', s.mode],
      ['setPoint', String(s.setPoint)],
    ];
    const temp = String(Math.round(this.exactTemp));
    if (this.scenario.quirks.perZoneRoomTemp) {
      const appliances = this.scenario.installation.appliances.filter((a) => a.zones.length > 0);
      const zones = (appliances.find((a) => a.type === s.type) ?? appliances[0])?.zones ?? [];
      for (const z of zones) fields.push([`roomTemp@${z}`, temp]);
    } else {
      fields.push(['roomTemp', temp]);
    }
    const omitFan = this.scenario.quirks.omitFanSpeedUnlessFan && !FAN_MODES.has(s.mode);
    if (s.fanSpeed !== undefined && !omitFan) fields.push(['fanSpeed', String(s.fanSpeed)]);
    return fields;
  }

  private installationDoc(): string {
    const parts = this.scenario.installation.appliances
      .map(
        (a) =>
          `<appliance><type>${a.type}</type><zoneList>${a.zones.join(',')}</zoneList></appliance>`,
      )
      .join('');
    const names = Object.entries(this.scenario.installation.zoneNames ?? {})
      .map(([id, name]) => `<zoneName id="${id}">${name}</zoneName>`)
      .join('');
    return `<myclimate><response>installation</response>${parts}${names}</myclimate>`;
  }

  private zoneInfoDoc(kind: 'response'): string {
    return this.stateDoc(kind, 'getzoneinfo');
  }

  private pushDoc(): string {
    return this.stateDoc('post', 'postzoneinfo');
  }

  /** Like encodeMessage, but `name@id` keys become `<name id="id">` (per-zone roomTemp). */
  private stateDoc(verb: 'response' | 'post', name: string): string {
    const body = this.stateFields()
      .map(([k, v]) => {
        const at = k.indexOf('@');
        if (at < 0) return `<${k}>${escapeText(v)}</${k}>`;
        const tag = k.slice(0, at);
        return `<${tag} id="${escapeText(k.slice(at + 1))}">${escapeText(v)}</${tag}>`;
      })
      .join('');
    return `<myclimate><${verb}>${name}</${verb}>${body}</myclimate>`;
  }

  private write(doc: string): void {
    const socket = this.session;
    if (!socket || socket.destroyed) return;
    if (!this.scenario.quirks.splitWrites || doc.length < 6) {
      if (this.outQueue.length > 0) this.outQueue.push(doc);
      else socket.write(doc);
      return;
    }
    // Split into chunks, but keep documents in order (a real TCP stream never interleaves them).
    const a = 1 + Math.floor(this.random() * (doc.length - 2));
    const b = a + Math.floor(this.random() * (doc.length - a));
    this.outQueue.push(
      ...[doc.slice(0, a), doc.slice(a, b), doc.slice(b)].filter((c) => c.length > 0),
    );
    if (this.outQueue.length > 0 && !this.flushing) this.flush(socket);
  }

  private flush(socket: net.Socket): void {
    this.flushing = true;
    const chunk = this.outQueue.shift();
    if (chunk === undefined || socket.destroyed || socket !== this.session) {
      this.flushing = false;
      if (socket !== this.session) this.outQueue = [];
      return;
    }
    socket.write(chunk);
    setTimeout(() => this.flush(socket), 2);
  }

  private thermalTick(): void {
    const rate = this.scenario.quirks.thermalRatePerMin ?? 0;
    const s = this._state;
    const before = Math.round(this.exactTemp);
    const step = rate / 60;
    if (s.system === 'on' && s.type === 'heat' && this.exactTemp < s.setPoint)
      this.exactTemp += step;
    else if (s.system === 'on' && s.type === 'cool' && this.exactTemp > s.setPoint)
      this.exactTemp -= step;
    else this.exactTemp += (17 - this.exactTemp) * 0.002; // drift toward a cool house
    if (Math.round(this.exactTemp) !== before) this._state.roomTemp = Math.round(this.exactTemp);
  }

  private endSession(reason: string): void {
    const socket = this.session;
    if (!socket) return;
    socket.destroy();
    this.onSessionClosed(reason);
  }

  private onSessionClosed(reason: string): void {
    if (this.dropTimer) clearTimeout(this.dropTimer);
    this.dropTimer = undefined;
    if (this.introTimer) clearTimeout(this.introTimer);
    this.introTimer = undefined;
    this.introduced = false;
    const peer = this.sessionPeer;
    this.session = undefined;
    this.sessionPeer = '';
    this.outQueue = [];
    this.flushing = false;
    const refuse = this.scenario.quirks.refuseAfterDropMs;
    if (refuse) this.refuseUntil = Date.now() + this.scaled(refuse);
    this.log(`session with ${peer} ended (${reason})`);
    this.emit('session', 'close', peer);
  }
}
