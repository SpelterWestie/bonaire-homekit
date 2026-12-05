import { afterEach, describe, expect, it } from 'vitest';
import { RelayApi } from '../src/relay-api.js';

const TOKEN = 'test-token-0123456789';
const apis: RelayApi[] = [];

async function start(overrides: Partial<ConstructorParameters<typeof RelayApi>[0]> = {}) {
  const readings: Array<[string, number, number | undefined]> = [];
  let healthy = true;
  let now = 1_000_000;
  const api = new RelayApi({
    host: '127.0.0.1',
    port: 0,
    token: TOKEN,
    rooms: ['lounge', 'bed1'],
    onReading: (room, t, h) => {
      readings.push([room, t, h]);
      return true;
    },
    state: () => ({ hello: 'world' }),
    healthy: () => healthy,
    log: { info: () => undefined, warn: () => undefined, debug: () => undefined },
    now: () => now,
    ...overrides,
  });
  apis.push(api);
  const port = await api.start();
  const base = `http://127.0.0.1:${port}`;
  return {
    base,
    readings,
    setHealthy: (h: boolean) => (healthy = h),
    advance: (ms: number) => (now += ms),
    post: (room: string, body: string, headers: Record<string, string> = {}) =>
      fetch(`${base}/api/v1/sensors/${room}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TOKEN}`,
          'content-type': 'application/json',
          ...headers,
        },
        body,
      }),
  };
}

afterEach(async () => {
  for (const api of apis.splice(0)) await api.stop();
});

describe('relay API', () => {
  it('logs why it refused a reading, once an hour, with a hint for the Shortcut', async () => {
    const warnings: string[] = [];
    const r = await start({
      log: { info: () => undefined, warn: (m) => void warnings.push(m), debug: () => undefined },
    });
    const get = () => fetch(`${r.base}/api/v1/sensors/lounge`);
    expect((await get()).status).toBe(405);
    expect((await get()).status).toBe(405);
    expect(warnings).toEqual([
      'relay: refused GET /api/v1/sensors/lounge (HTTP 405: method not allowed). Set the Shortcut\'s "Get contents of URL" step to POST',
    ]);
    r.advance(3_600_000);
    await get();
    expect(warnings).toHaveLength(2);
    expect((await r.post('Lounge', JSON.stringify({ temperature: 20 }))).status).toBe(404);
    expect((await r.post('lounge', JSON.stringify({ temp: 20 }))).status).toBe(400);
    expect(warnings.slice(2)).toEqual([
      'relay: refused POST /api/v1/sensors/Lounge (HTTP 404: not found). Room ids in the URL are lowercase letters, digits, - or _',
      'relay: refused POST /api/v1/sensors/lounge (HTTP 400: couldn\'t read a temperature from undefined). Set the Request Body of the Shortcut\'s "Get contents of URL" step to JSON with "temperature"',
    ]);
    expect(warnings.join(' ')).not.toContain(TOKEN);
  });

  it('accepts a reading in the shape the Shortcut sends', async () => {
    const r = await start();
    const res = await r.post('lounge', JSON.stringify({ temperature: '21.5°C', humidity: '48%' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      room: 'lounge',
      temperatureC: 21.5,
      humidityPct: 48,
    });
    expect(r.readings).toEqual([['lounge', 21.5, 48]]);
  });

  it('accepts form bodies and bare numbers', async () => {
    const r = await start();
    expect(
      (
        await r.post('bed1', 'temperature=19,5', {
          'content-type': 'application/x-www-form-urlencoded',
        })
      ).status,
    ).toBe(200);
    r.advance(2_000);
    expect((await r.post('bed1', '20')).status).toBe(200);
    expect(r.readings.map((x) => x[1])).toEqual([19.5, 20]);
  });

  it('requires the bearer token', async () => {
    const r = await start();
    expect(
      (await r.post('lounge', '{"temperature":20}', { authorization: 'Bearer nope' })).status,
    ).toBe(401);
    expect((await fetch(`${r.base}/api/v1/state`)).status).toBe(401);
    const ok = await fetch(`${r.base}/api/v1/state`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(await ok.json()).toEqual({ hello: 'world' });
  });

  it('rejects unknown rooms, bad values, bursts, big bodies and wrong methods', async () => {
    const r = await start();
    expect((await r.post('garage', '{"temperature":20}')).status).toBe(404);
    expect((await r.post('lounge', '{"temperature":"warm"}')).status).toBe(400);
    expect((await r.post('lounge', '{"temperature":20}')).status).toBe(200);
    expect((await r.post('lounge', '{"temperature":20}')).status).toBe(429);
    r.advance(1_500);
    expect(
      (await r.post('lounge', JSON.stringify({ temperature: 20, pad: 'x'.repeat(9_000) }))).status,
    ).toBe(413);
    expect((await fetch(`${r.base}/api/v1/sensors/lounge`)).status).toBe(405);
    expect((await fetch(`${r.base}/nope`)).status).toBe(404);
  });

  it('reports health without auth', async () => {
    const r = await start();
    expect((await fetch(`${r.base}/healthz`)).status).toBe(200);
    r.setHealthy(false);
    expect((await fetch(`${r.base}/healthz`)).status).toBe(503);
  });

  it('refuses short tokens', () => {
    expect(
      () =>
        new RelayApi({
          host: '127.0.0.1',
          port: 0,
          token: 'short',
          rooms: [],
          onReading: () => true,
          state: () => ({}),
          healthy: () => true,
          log: { info: () => undefined, warn: () => undefined, debug: () => undefined },
        }),
    ).toThrow(/16/);
  });
});
