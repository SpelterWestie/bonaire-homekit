import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type CliIO, main } from '../src/cli.js';
import { createMyClimateClient } from '../src/client.js';
import { parseTranscript } from '../src/log.js';
import { ModuleSimulator } from '../src/sim/simulator.js';
import { freeTcpPort, freeUdpPort } from './helpers.js';

function capture(createClient: CliIO['createClient'] = createMyClimateClient) {
  const out: string[] = [];
  const err: string[] = [];
  let clientsCreated = 0;
  const io: CliIO = {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    createClient: (config) => {
      clientsCreated++;
      return createClient(config);
    },
    interrupted: new Promise(() => undefined),
  };
  return { io, out, err, created: () => clientsCreated };
}

const sims: ModuleSimulator[] = [];
afterEach(async () => {
  for (const s of sims.splice(0)) await s.stop();
});

async function startSim(scenario = 'healthy') {
  const tcp = await freeTcpPort();
  const udp = await freeUdpPort();
  const sim = new ModuleSimulator({
    scenario,
    host: '127.0.0.1',
    udpPort: udp,
    connectBackPort: tcp,
  });
  await sim.start();
  sims.push(sim);
  const args = [
    '--host',
    '127.0.0.1',
    '--local-address',
    '127.0.0.1',
    '--listen-port',
    String(tcp),
    '--discovery-port',
    String(udp),
    '--unicast-only',
    '--timeout',
    '5',
  ];
  return { sim, args };
}

describe('myclimate CLI', () => {
  it('set without --live prints the clamped XML and opens no sockets', async () => {
    const c = capture();
    expect(await main(['set', '--setpoint', '35', '--zones', '2,1'], c.io)).toBe(0);
    const text = c.out.join('\n');
    expect(text).toContain('<setPoint>28</setPoint>');
    expect(text).toContain('<zoneList>2,1</zoneList>');
    expect(text).toMatch(/nothing was sent/i);
    expect(c.created()).toBe(0);
  });

  it('reports usage errors with exit code 2', async () => {
    const c = capture();
    expect(await main(['set'], c.io)).toBe(2);
    expect(await main(['bogus'], c.io)).toBe(2);
    expect(await main(['status', '--nope'], c.io)).toBe(2);
    expect(await main(['set', '--setpoint', 'warm'], c.io)).toBe(2);
    expect(c.created()).toBe(0);
  });

  it('prints help', async () => {
    const c = capture();
    expect(await main(['--help'], c.io)).toBe(0);
    expect(c.out.join()).toMatch(/Usage: myclimate/);
  });

  it('status reads the module and writes a transcript', async () => {
    const { args } = await startSim();
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'myclimate-log-'));
    const c = capture();
    expect(await main(['status', ...args, '--log-dir', logDir], c.io)).toBe(0);
    expect(c.out.join('\n')).toContain('setpoint:   21 °C');
    const [file] = fs.readdirSync(logDir);
    const lines = parseTranscript(fs.readFileSync(path.join(logDir, file!), 'utf8'));
    expect(
      lines.some(
        (l) =>
          l.marker === '>>' && l.transport === 'udp' && l.text.includes('<get>discovery</get>'),
      ),
    ).toBe(true);
    expect(
      lines.some((l) => l.marker === '<<' && l.text.includes('<response>getzoneinfo</response>')),
    ).toBe(true);
    expect(
      lines.some((l) => l.marker === '>>' && l.text.includes('<delete>connection</delete>')),
    ).toBe(true);
  });

  it('info --json prints the installation', async () => {
    const { args } = await startSim();
    const c = capture();
    expect(await main(['info', ...args, '--json', '--no-log'], c.io)).toBe(0);
    expect(JSON.parse(c.out.join(''))).toMatchObject({
      appliances: [{ type: 'heat' }, { type: 'evap' }],
    });
  });

  it('discover reports how the module answered', async () => {
    const { args } = await startSim();
    const c = capture();
    expect(await main(['discover', ...args, '--no-log'], c.io)).toBe(0);
    expect(c.out.join('\n')).toMatch(/via unicast discovery/);
    expect(c.out.join('\n')).toContain(
      'Module: firmware 1.2.3, serial 000-0000-000000, advertises port 10002, status router.',
    );
  });

  it('discover waits for a slow module to introduce itself', async () => {
    // The "home" scenario at real speed: 1.5 s to connect back, 5 s to introduce itself.
    const { args } = await startSim('home');
    const c = capture();
    expect(await main(['discover', ...args, '--no-log'], c.io)).toBe(0);
    const text = c.out.join('\n');
    expect(text).toMatch(/Handshake \(installation \+ getzoneinfo\): ok/);
    expect(text).toContain('heat  zones: 1 (downstairs), 2 (upstairs)');
    expect(text).toContain('cool  zones: 1 (downstairs), 2 (upstairs)');
  }, 20_000);

  it('status shows a temperature per zone when the module reports them', async () => {
    const { args } = await startSim('home');
    const c = capture();
    expect(await main(['status', ...args, '--no-log'], c.io)).toBe(0);
    const text = c.out.join('\n');
    expect(text).toContain('power:      off');
    expect(text).toContain('room temp:  downstairs 21 °C, upstairs 21 °C');
    expect(text).not.toContain('other:');
  }, 20_000);

  it('set --live sends through the gate and shows the result', async () => {
    const { sim, args } = await startSim();
    const c = capture();
    expect(await main(['set', ...args, '--setpoint', '23', '--live', '--no-log'], c.io)).toBe(0);
    expect(sim.received).toEqual([{ setPoint: 23 }]);
    expect(c.out.join('\n')).toMatch(/Done \(1 attempt\)/);
  });

  it('times out with advice when nothing answers', async () => {
    const tcp = await freeTcpPort();
    const udp = await freeUdpPort();
    const c = capture();
    const code = await main(
      [
        'status',
        '--host',
        '127.0.0.1',
        '--local-address',
        '127.0.0.1',
        '--listen-port',
        String(tcp),
        '--discovery-port',
        String(udp),
        '--unicast-only',
        '--timeout',
        '5',
        '--no-log',
      ],
      c.io,
    );
    expect(code).toBe(3);
    expect(c.err.join('\n')).toMatch(/Couldn't reach the module/);
  }, 15_000);
});
