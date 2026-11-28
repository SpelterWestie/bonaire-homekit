/**
 * Network plumbing: UDP discovery datagrams, the TCP listener the module connects back to,
 * and a framed connection wrapper (PROTOCOL.md §1–§2).
 */
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import os from 'node:os';
import { Framer, decodeMessage } from './codec.js';
import type { Message } from './types.js';

export interface LocalAddressInfo {
  address: string;
  netmask: string;
  /** Directed broadcast for the subnet, e.g. 192.168.1.255. */
  broadcast: string;
  interfaceName: string;
}

function ipToInt(ip: string): number {
  return ip.split('.').reduce((acc, part) => (acc << 8) + (Number(part) & 0xff), 0) >>> 0;
}

function intToIp(n: number): string {
  return [24, 16, 8, 0].map((shift) => (n >>> shift) & 0xff).join('.');
}

export function isIPv4(value: string): boolean {
  return net.isIPv4(value);
}

export function broadcastAddressFor(address: string, netmask: string): string {
  const addr = ipToInt(address);
  const mask = ipToInt(netmask);
  return intToIp((addr & mask) | (~mask >>> 0));
}

export function sameSubnet(a: string, b: string, netmask: string): boolean {
  const mask = ipToInt(netmask);
  return (ipToInt(a) & mask) === (ipToInt(b) & mask);
}

/** Strip the IPv4-mapped IPv6 prefix Node sometimes reports. */
export function normaliseAddress(address: string | undefined): string {
  if (!address) return '';
  return address.startsWith('::ffff:') ? address.slice(7) : address;
}

/**
 * Pick this computer's IPv4 address on the module's subnet (or the first non-internal IPv4
 * address when the module's address isn't known).
 */
export function detectLocalAddress(
  moduleHost?: string,
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): LocalAddressInfo | undefined {
  const candidates: LocalAddressInfo[] = [];
  for (const [interfaceName, infos] of Object.entries(interfaces)) {
    for (const info of infos ?? []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      candidates.push({
        address: info.address,
        netmask: info.netmask,
        broadcast: broadcastAddressFor(info.address, info.netmask),
        interfaceName,
      });
    }
  }
  if (moduleHost && isIPv4(moduleHost)) {
    if (moduleHost.startsWith('127.')) {
      return {
        address: '127.0.0.1',
        netmask: '255.0.0.0',
        broadcast: '127.255.255.255',
        interfaceName: 'lo',
      };
    }
    const match = candidates.find((c) => sameSubnet(c.address, moduleHost, c.netmask));
    if (match) return match;
  }
  return candidates[0];
}

/** Sends discovery datagrams (unicast and/or broadcast) from an ephemeral UDP port. */
export class DiscoverySender {
  private socket: dgram.Socket | undefined;

  async open(): Promise<void> {
    if (this.socket) return;
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject);
      socket.bind(0, () => {
        socket.off('error', reject);
        resolve();
      });
    });
    socket.setBroadcast(true);
    socket.on('error', () => {
      /* send errors are reported per send() call */
    });
    this.socket = socket;
  }

  async send(payload: string, host: string, port: number): Promise<void> {
    if (!this.socket) await this.open();
    const socket = this.socket!;
    await new Promise<void>((resolve, reject) => {
      socket.send(Buffer.from(payload, 'utf8'), port, host, (err) =>
        err ? reject(err) : resolve(),
      );
    });
  }

  close(): void {
    try {
      this.socket?.close();
    } catch {
      /* already closed */
    }
    this.socket = undefined;
  }
}

export interface SessionListenerOptions {
  host: string;
  port: number;
  /** Only accept connections from this address (the module's reserved IP), when set. */
  allowedRemote?: string;
}

interface SessionListenerEvents {
  connection: [net.Socket];
  rejected: [string];
  error: [Error];
}

/** The TCP server the module connects to after discovery. */
export class SessionListener extends EventEmitter<SessionListenerEvents> {
  private server: net.Server | undefined;
  private allowedRemote: string | undefined;

  constructor(private readonly options: SessionListenerOptions) {
    super();
    this.allowedRemote = options.allowedRemote;
  }

  setAllowedRemote(address: string | undefined): void {
    this.allowedRemote = address;
  }

  async listen(): Promise<number> {
    if (this.server) return (this.server.address() as net.AddressInfo).port;
    const server = net.createServer((socket) => {
      const remote = normaliseAddress(socket.remoteAddress);
      if (this.allowedRemote && remote !== this.allowedRemote) {
        this.emit('rejected', remote);
        socket.destroy();
        return;
      }
      this.emit('connection', socket);
    });
    server.on('error', (err) => this.emit('error', err));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.options.port, this.options.host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    this.server = server;
    return (server.address() as net.AddressInfo).port;
  }

  get port(): number | undefined {
    const addr = this.server?.address();
    return addr && typeof addr === 'object' ? addr.port : undefined;
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

interface ConnectionEvents {
  message: [Message];
  invalid: [string, Error];
  discard: [string];
  data: [string];
  close: [];
  error: [Error];
}

/** A framed connection to the module. */
export class ModuleConnection extends EventEmitter<ConnectionEvents> {
  readonly remoteAddress: string;
  readonly remotePort: number;
  readonly openedAt: number;
  private closed = false;
  private readonly framer: Framer;

  constructor(
    private readonly socket: net.Socket,
    now: () => number = Date.now,
  ) {
    super();
    this.remoteAddress = normaliseAddress(socket.remoteAddress);
    this.remotePort = socket.remotePort ?? 0;
    this.openedAt = now();
    this.framer = new Framer({ onDiscard: (text) => this.emit('discard', text) });
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 30_000);
    socket.on('data', (chunk: Buffer) => {
      this.emit('data', chunk.toString('utf8'));
      for (const doc of this.framer.push(chunk)) {
        try {
          this.emit('message', decodeMessage(doc));
        } catch (err) {
          this.emit('invalid', doc, err as Error);
        }
      }
    });
    socket.on('error', (err) => this.emit('error', err));
    socket.on('close', () => {
      if (this.closed) return;
      this.closed = true;
      this.emit('close');
    });
  }

  get isOpen(): boolean {
    return !this.closed && !this.socket.destroyed;
  }

  send(doc: string): void {
    if (!this.isOpen) throw new Error('connection is closed');
    this.socket.write(doc, 'utf8');
  }

  /** Send an optional last document (e.g. delete connection), then close. */
  async close(lastDoc?: string, lingerMs = 250): Promise<void> {
    if (!this.isOpen) {
      this.socket.destroy();
      return;
    }
    if (lastDoc) {
      try {
        this.socket.write(lastDoc, 'utf8');
      } catch {
        /* ignore */
      }
      await new Promise((r) => setTimeout(r, lingerMs));
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.socket.destroy();
        resolve();
      }, 500);
      this.socket.end(() => {
        clearTimeout(timer);
        this.socket.destroy();
        resolve();
      });
    });
  }
}
