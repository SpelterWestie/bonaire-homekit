/**
 * The real client against the simulator over localhost sockets, one scenario at a time.
 * Timings are accelerated (see helpers.fastConfig and the simulator's timeScale).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MyClimateClient } from '../src/client.js';
import type { ClientConfig, Health } from '../src/client.js';
import { ModuleSimulator } from '../src/sim/simulator.js';
import { fastConfig, freeTcpPort, freeUdpPort, waitFor } from './helpers.js';

interface Rig {
  client: MyClimateClient;
  sim: ModuleSimulator;
}

const rigs: Rig[] = [];

async function rig(
  scenario: string,
  overrides: Partial<ClientConfig> = {},
  timeScale = 0.1,
): Promise<Rig> {
  const tcp = await freeTcpPort();
  const udp = await freeUdpPort();
  const sim = new ModuleSimulator({
    scenario,
    host: '127.0.0.1',
    udpPort: udp,
    connectBackPort: tcp,
    timeScale,
  });
  await sim.start();
  const client = new MyClimateClient(fastConfig(tcp, udp, overrides));
  const r = { client, sim };
  rigs.push(r);
  await client.start();
  return r;
}

afterEach(async () => {
  for (const r of rigs.splice(0)) {
    await r.client.close();
    await r.sim.stop();
  }
});

describe('client ↔ simulator', () => {
  it('healthy: discovers, handshakes, reads installation and state', async () => {
    const { client } = await rig('healthy');
    await client.waitForReady(3_000);
    const snap = client.snapshot();
    expect(snap.installation?.appliances.map((a) => a.type)).toEqual(['heat', 'evap']);
    expect(snap.installation?.zoneNames['1']).toBe('Living');
    expect(snap.zoneInfo).toMatchObject({
      system: 'on',
      type: 'heat',
      setPoint: 21,
      zoneList: ['1', '2'],
    });
    expect(client.health().healthy).toBe(true);
    expect(client.metrics().session.connectedVia.unicast).toBe(1);
  });

  it('healthy: applies a command exactly once and sees the push', async () => {
    const { client, sim } = await rig('healthy');
    await client.waitForReady(3_000);
    const pushes: number[] = [];
    client.on('state', (info, source) => {
      if (source === 'push' && info.setPoint !== undefined) pushes.push(info.setPoint);
    });
    const result = await client.apply({ setPoint: 23, zoneList: ['1', '2', '3'] });
    expect(result).toMatchObject({ ok: true, noop: false, attempts: 1 });
    expect(sim.received).toEqual([{ setPoint: 23, zoneList: ['1', '2', '3'] }]);
    expect(sim.state.setPoint).toBe(23);
    await waitFor(() => pushes.includes(23));
  });

  it('healthy: reports Navigator changes pushed by the module', async () => {
    const { client, sim } = await rig('healthy');
    await client.waitForReady(3_000);
    const seen = new Promise<number | undefined>((resolve) =>
      client.on('state', (info, source) => source === 'push' && resolve(info.setPoint)),
    );
    sim.externalChange({ setPoint: 19 });
    expect(await seen).toBe(19);
  });

  it('refuses invalid commands before they reach the module', async () => {
    const { client, sim } = await rig('healthy');
    await client.waitForReady(3_000);
    expect(await client.apply({ zoneList: ['9'] })).toMatchObject({
      ok: false,
      reason: 'rejected',
    });
    expect(await client.apply({ setPoint: 40 })).toMatchObject({ ok: true });
    expect(sim.received).toEqual([{ setPoint: 28 }]);
  });

  it('flaky: survives dropped sessions, lost acks and split frames', async () => {
    const { client, sim } = await rig('flaky');
    await client.waitForReady(3_000);
    for (const setPoint of [22, 24, 20]) {
      const result = await client.apply({ setPoint });
      expect(result.ok, JSON.stringify(result)).toBe(true);
    }
    expect(sim.state.setPoint).toBe(20);
    await waitFor(() => client.metrics().session.unexpectedDrops >= 1, 3_000);
    await client.waitForReady(3_000);
    expect(client.snapshot().zoneInfo?.setPoint).toBe(20);
  }, 20_000);

  it('unicast-only: finds a module that never hears broadcasts', async () => {
    const { client } = await rig('unicast-only');
    await client.waitForReady(3_000);
    expect(client.metrics().session.connectedVia.unicast).toBe(1);
  });

  it('table-full: backs off and reconnects after the module refuses discovery', async () => {
    const { client } = await rig('table-full', { discoveryTimeoutMs: 300 });
    await client.waitForReady(3_000);
    await waitFor(() => client.metrics().session.unexpectedDrops >= 1, 3_000);
    await waitFor(() => client.metrics().session.sessions >= 2, 5_000);
    await client.waitForReady(3_000);
    expect(client.metrics().session.discoveryTimeouts).toBeGreaterThanOrEqual(1);
  }, 15_000);

  it('table-full: searches again soon while the module ignores discovery (ADR-017)', async () => {
    // timeScale 0.5: sessions drop after 2.5 s, then 3 s of ignored discovery.
    const { client } = await rig(
      'table-full',
      { discoveryTimeoutMs: 300, backoffMaxMs: 2_000, discoveryBackoffMaxMs: 150 },
      0.5,
    );
    const waits: number[] = [];
    client.on('log', (text) => {
      const m = /^waiting (\d+) ms before trying again \(discovery timed out\)/.exec(text);
      if (m) waits.push(Number(m[1]));
    });
    await client.waitForReady(3_000);
    await waitFor(() => client.metrics().session.unexpectedDrops >= 1, 8_000);
    await waitFor(() => client.metrics().session.sessions >= 2, 10_000);
    expect(waits.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...waits)).toBeLessThanOrEqual(180); // 150 ms plus up to 20% jitter
  }, 20_000);

  it('slow-start: waits for the module to introduce itself before asking anything', async () => {
    // Tim's unit (29 Nov 2026): connects back ~1.5 s after discovery, sends its discovery
    // response ~5 s later, and a request sent before that went unanswered. timeScale 0.05.
    const { client, sim } = await rig('slow-start', { discoveryResponseWaitMs: 2_000 }, 0.05);
    const logs: string[] = [];
    sim.on('log', (text) => logs.push(text));
    await client.waitForReady(4_000);
    expect(client.snapshot().moduleInfo).toMatchObject({
      version: '1.2.3',
      port: 10002,
      status: 'router',
    });
    expect(client.snapshot().installation?.appliances.map((a) => a.type)).toEqual(['heat', 'evap']);
    expect(logs.some((l) => l.includes('sent before the discovery response'))).toBe(false);
  });

  it('slow-start: a client that asks before the introduction never completes the handshake', async () => {
    // The behaviour that failed on 29 Nov 2026 (it waited only 1 s), kept as a regression test.
    const { client, sim } = await rig(
      'slow-start',
      { discoveryResponseWaitMs: 20, handshakeResendMs: 0 },
      0.05,
    );
    const logs: string[] = [];
    sim.on('log', (text) => logs.push(text));
    await waitFor(() => client.metrics().session.handshakeFailures >= 1, 4_000);
    expect(client.snapshot().sessionState).not.toBe('ready');
    expect(logs.some((l) => l.includes('sent before the discovery response'))).toBe(true);
  });

  it('deaf-start: asks again until the module answers, instead of giving up on the session', async () => {
    // A model of Tim's unit on 4 Dec 2026: introduces itself early, then ignores requests for a
    // while (6 s at timeScale 0.05 = 300 ms). Asking every 200 ms gets an answer on the 3rd ask.
    const { client, sim } = await rig(
      'deaf-start',
      { discoveryResponseWaitMs: 2_000, handshakeTimeoutMs: 1_000, handshakeResendMs: 200 },
      0.05,
    );
    const logs: string[] = [];
    sim.on('log', (text) => logs.push(text));
    const notes: string[] = [];
    client.on('log', (text) => notes.push(text));
    await client.waitForReady(4_000);
    const m = client.metrics().session;
    expect(m.handshakeFailures).toBe(0);
    expect(m.handshakeResends).toBeGreaterThanOrEqual(1);
    expect(m.handshakesRescued).toBe(1);
    expect(logs.some((l) => l.includes('sent too soon after the discovery response'))).toBe(true);
    expect(notes.some((n) => /installation answered after asking \d times/.test(n))).toBe(true);
    expect(client.snapshot().installation?.zoneNames['2']).toBe('upstairs');
  });

  it('deaf-start: without asking again, every handshake fails', async () => {
    const { client } = await rig(
      'deaf-start',
      { discoveryResponseWaitMs: 2_000, handshakeTimeoutMs: 200, handshakeResendMs: 0 },
      0.05,
    );
    await waitFor(() => client.metrics().session.handshakeFailures >= 1, 4_000);
    expect(client.metrics().session.handshakeResends).toBe(0);
    expect(client.snapshot().sessionState).not.toBe('ready');
  });

  it('slow-acks: waits for a late ack delivered together with the push', async () => {
    const { client, sim } = await rig('slow-acks');
    await client.waitForReady(3_000);
    const result = await client.apply({ mode: 'boost' });
    expect(result).toMatchObject({ ok: true, attempts: 1 });
    expect(sim.state.mode).toBe('boost');
  });

  it('evap-only: ignores empty appliances and drops a setpoint for evap', async () => {
    const { client, sim } = await rig('evap-only');
    await client.waitForReady(3_000);
    expect(client.snapshot().installation?.appliances).toEqual([
      { type: 'evap', zones: ['Common'] },
    ]);
    expect(await client.apply({ fanSpeed: 7 })).toMatchObject({ ok: true });
    const r = await client.apply({ setPoint: 22 });
    expect(r).toMatchObject({ ok: true, noop: true });
    expect(r.notes.join()).toMatch(/no setpoint/);
    expect(sim.received).toEqual([{ fanSpeed: 7 }]);
  });

  it('recycles the session politely on schedule', async () => {
    const { client, sim } = await rig('healthy', { recycleAfterMs: 300 });
    const closes: string[] = [];
    sim.on('log', (text) => text.includes('delete connection') && closes.push(text));
    await client.waitForReady(3_000);
    await waitFor(
      () => client.metrics().session.recycles >= 1 && client.metrics().session.sessions >= 2,
      4_000,
    );
    expect(closes.length).toBeGreaterThanOrEqual(1);
    expect(client.metrics().session.unexpectedDrops).toBe(0);
  });

  it('keeps its state fresh through a planned reconnect (ADR-018)', async () => {
    const { client } = await rig('healthy', { recycleAfterMs: 300 });
    await client.waitForReady(3_000);
    const between: Health[] = [];
    await waitFor(
      () => {
        const h = client.health();
        if (h.sessionState !== 'ready') between.push(h);
        return client.metrics().session.recycles >= 1 && h.sessionState === 'ready';
      },
      4_000,
      2,
    );
    expect(between.length).toBeGreaterThan(0);
    expect(between.every((h) => !h.healthy && h.fresh)).toBe(true);
  });

  it('is not fresh once the newest state is older than staleAfterMs', async () => {
    const { client } = await rig('healthy', { staleAfterMs: 50 }); // polls every 200 ms
    await client.waitForReady(3_000);
    let stale: Health | undefined;
    await waitFor(() => {
      const h = client.health();
      if (!h.fresh) stale = h;
      return stale !== undefined;
    }, 2_000);
    expect(stale).toMatchObject({ fresh: false, healthy: false, sessionState: 'ready' });
  });

  it('a second client cannot connect while the first holds the session', async () => {
    const { client, sim } = await rig('healthy');
    await client.waitForReady(3_000);
    const tcp2 = await freeTcpPort();
    const udp = (sim as unknown as { udp: { address(): { port: number } } }).udp.address().port;
    const second = new MyClimateClient(fastConfig(tcp2, udp, { discoveryTimeoutMs: 400 }));
    await second.start();
    await expect(second.waitForReady(800)).rejects.toThrow();
    await second.close();
  });

  it('closes cleanly and sends delete connection', async () => {
    const { client, sim } = await rig('healthy');
    await client.waitForReady(3_000);
    const ended = new Promise<string>((resolve) =>
      sim.on('session', (e) => e === 'close' && resolve(e)),
    );
    await client.close();
    await ended;
    expect(client.snapshot().sessionState).toBe('closed');
  });
});
