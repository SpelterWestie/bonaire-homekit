/**
 * Relay-side adversarial inputs (security audit, Dec 2026). Each test names the finding it guards.
 */
import { describe, expect, it } from 'vitest';
import { parseHumidity, parseTemperature } from '../src/parse-reading.js';
import { RelayApi } from '../src/relay-api.js';

describe('reading parser (finding 3)', () => {
  it('rejects out-of-range temperatures', () => {
    expect(parseTemperature(999)).toBeUndefined();
    expect(parseTemperature(-273)).toBeUndefined();
    expect(parseTemperature('999 °C')).toBeUndefined();
  });

  it('rejects exponent notation instead of reading the mantissa', () => {
    expect(parseTemperature('1e400')).toBeUndefined();
    expect(parseTemperature('2.1E1')).toBeUndefined();
  });

  it('still reads normal values, units and comma decimals', () => {
    expect(parseTemperature('21,5 °C')).toBe(21.5);
    expect(parseTemperature('70.7°F')).toBe(21.5);
    expect(parseTemperature(21)).toBe(21);
    expect(parseHumidity('48%')).toBe(48);
  });
});

describe('relay token (finding 4)', () => {
  const base = {
    host: '127.0.0.1',
    port: 0,
    rooms: ['lounge'],
    onReading: () => true,
    state: () => ({}),
    healthy: () => true,
    log: { info: () => undefined, warn: () => undefined, debug: () => undefined },
  };

  it('refuses a token that is one repeated character', () => {
    expect(() => new RelayApi({ ...base, token: 'a'.repeat(32) })).toThrow(/different characters/);
  });

  it('accepts a random-looking token', () => {
    expect(() => new RelayApi({ ...base, token: 'k3Vq9ZtP0sLx2mWd8RhN' })).not.toThrow();
  });
});

describe('relay HTTP refuses bad readings end to end (finding 3)', () => {
  it('answers 400 for a temperature of 999', async () => {
    const api = new RelayApi({
      host: '127.0.0.1',
      port: 0,
      token: 'test-token-0123456789',
      rooms: ['lounge'],
      onReading: () => true,
      state: () => ({}),
      healthy: () => true,
      log: { info: () => undefined, warn: () => undefined, debug: () => undefined },
    });
    const port = await api.start();
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/sensors/lounge`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer test-token-0123456789',
          'content-type': 'application/json',
        },
        body: '{"temperature":999}',
      });
      expect(res.status).toBe(400);
    } finally {
      await api.stop();
    }
  });
});
