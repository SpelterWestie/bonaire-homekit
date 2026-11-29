import dgram from 'node:dgram';
import net from 'node:net';
import type { ClientConfig } from '../src/client.js';

export async function freeTcpPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

export async function freeUdpPort(): Promise<number> {
  const socket = dgram.createSocket('udp4');
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  return port;
}

/** Accelerated timings so integration tests run in seconds. */
export function fastConfig(
  tcpPort: number,
  udpPort: number,
  overrides: Partial<ClientConfig> = {},
): Partial<ClientConfig> {
  return {
    moduleHost: '127.0.0.1',
    localAddress: '127.0.0.1',
    listenHost: '127.0.0.1',
    listenPort: tcpPort,
    discoveryPort: udpPort,
    discoveryMode: 'unicast',
    discoveryRepeatMs: 100,
    discoveryTimeoutMs: 1_500,
    discoveryResponseWaitMs: 50,
    requestTimeoutMs: 600,
    handshakeTimeoutMs: 600,
    pollIntervalMs: 200,
    recycleAfterMs: 0,
    reconnectDelayMs: 50,
    backoffInitialMs: 100,
    backoffMaxMs: 400,
    minCommandIntervalMs: 30,
    maxCommandsPerMinute: 1_000,
    ackTimeoutMs: 400,
    maxRetries: 4,
    readyTimeoutMs: 4_000,
    staleAfterMs: 2_000,
    ...overrides,
  };
}

export function waitFor(predicate: () => boolean, timeoutMs = 4_000, stepMs = 20): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('waitFor timed out'));
      setTimeout(tick, stepMs);
    };
    tick();
  });
}
