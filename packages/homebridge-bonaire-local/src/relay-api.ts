/**
 * LAN-only HTTP API for the HomePod relay Shortcut and diagnostics.
 *
 *   POST /api/v1/sensors/:room   {"temperature": "21.5°C", "humidity": "48%"}   (bearer token)
 *   GET  /api/v1/state                                                         (bearer token)
 *   GET  /healthz                                                              (no auth)
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type net from 'node:net';
import { parseHumidity, parseTemperature } from './parse-reading.js';

export interface RelayApiOptions {
  host: string;
  port: number;
  token: string;
  rooms: readonly string[];
  onReading: (room: string, temperatureC: number, humidityPct: number | undefined) => boolean;
  state: () => unknown;
  healthy: () => boolean;
  log: { info(m: string): void; warn(m: string): void; debug(m: string): void };
  now?: () => number;
  /** Minimum time between readings for one room. */
  minIntervalMs?: number;
}

const MAX_BODY = 8 * 1024;

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

export class RelayApi {
  private server: http.Server | undefined;
  private readonly lastByRoom = new Map<string, number>();
  private readonly tokenDigest: Buffer;
  private readonly now: () => number;

  constructor(private readonly options: RelayApiOptions) {
    if (options.token.length < 16) throw new Error('relay token must be at least 16 characters');
    this.tokenDigest = digest(options.token);
    this.now = options.now ?? Date.now;
  }

  async start(): Promise<number> {
    const server = http.createServer((req, res) => {
      this.handle(req, res).catch((err: unknown) => {
        this.options.log.warn(`relay API error: ${String(err)}`);
        this.send(res, 500, { ok: false, error: 'internal error' });
      });
    });
    server.headersTimeout = 10_000;
    server.requestTimeout = 15_000;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.options.port, this.options.host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    this.server = server;
    const port = (server.address() as net.AddressInfo).port;
    this.options.log.info(`relay API listening on http://${this.options.host}:${port}`);
    return port;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private authorised(req: http.IncomingMessage): boolean {
    const header = req.headers.authorization ?? '';
    const m = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (!m) return false;
    return timingSafeEqual(digest(m[1]!.trim()), this.tokenDigest);
  }

  private send(res: http.ServerResponse, status: number, body: unknown): void {
    if (res.headersSent) return;
    const text = JSON.stringify(body);
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(text);
  }

  private async readBody(req: http.IncomingMessage): Promise<string | undefined> {
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY) return undefined;
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://relay');
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (path === '/healthz') {
      if (req.method !== 'GET')
        return this.send(res, 405, { ok: false, error: 'method not allowed' });
      const healthy = this.options.healthy();
      return this.send(res, healthy ? 200 : 503, { ok: healthy });
    }

    if (path === '/api/v1/state') {
      if (req.method !== 'GET')
        return this.send(res, 405, { ok: false, error: 'method not allowed' });
      if (!this.authorised(req))
        return this.send(res, 401, { ok: false, error: 'missing or wrong bearer token' });
      return this.send(res, 200, this.options.state());
    }

    const m = /^\/api\/v1\/sensors\/([a-z0-9_-]{1,32})$/.exec(path);
    if (m) {
      if (req.method !== 'POST')
        return this.send(res, 405, { ok: false, error: 'method not allowed' });
      if (!this.authorised(req))
        return this.send(res, 401, { ok: false, error: 'missing or wrong bearer token' });
      const room = m[1]!;
      if (!this.options.rooms.includes(room)) {
        return this.send(res, 404, {
          ok: false,
          error: `unknown room "${room}" (configured: ${this.options.rooms.join(', ')})`,
        });
      }
      const last = this.lastByRoom.get(room);
      const now = this.now();
      if (last !== undefined && now - last < (this.options.minIntervalMs ?? 1_000)) {
        return this.send(res, 429, { ok: false, error: 'too many readings for this room' });
      }
      const raw = await this.readBody(req);
      if (raw === undefined) return this.send(res, 413, { ok: false, error: 'body too large' });
      const body = parseBody(raw, req.headers['content-type']);
      if (!body)
        return this.send(res, 400, {
          ok: false,
          error: 'body must be JSON or a form with "temperature"',
        });
      const temperatureC = parseTemperature(body.temperature);
      if (temperatureC === undefined) {
        return this.send(res, 400, {
          ok: false,
          error: `couldn't read a temperature from ${JSON.stringify(body.temperature)}`,
        });
      }
      const humidityPct =
        body.humidity === undefined || body.humidity === ''
          ? undefined
          : parseHumidity(body.humidity);
      this.lastByRoom.set(room, now);
      this.options.onReading(room, temperatureC, humidityPct);
      this.options.log.debug(
        `reading ${room}: ${temperatureC} °C${humidityPct !== undefined ? `, ${humidityPct}%` : ''}`,
      );
      return this.send(res, 200, {
        ok: true,
        room,
        temperatureC,
        humidityPct: humidityPct ?? null,
      });
    }

    return this.send(res, 404, { ok: false, error: 'not found' });
  }
}

function parseBody(
  raw: string,
  contentType: string | undefined,
): Record<string, unknown> | undefined {
  const text = raw.trim();
  if (text === '') return undefined;
  if (contentType?.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(text));
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      return parsed as Record<string, unknown>;
    if (typeof parsed === 'number' || typeof parsed === 'string') return { temperature: parsed };
  } catch {
    if (text.includes('=')) return Object.fromEntries(new URLSearchParams(text));
  }
  return undefined;
}
