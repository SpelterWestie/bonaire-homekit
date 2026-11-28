import { describe, expect, it } from 'vitest';
import { broadcastAddressFor, detectLocalAddress, normaliseAddress } from '../src/transport.js';

describe('transport helpers', () => {
  it('computes directed broadcast addresses', () => {
    expect(broadcastAddressFor('192.168.1.23', '255.255.255.0')).toBe('192.168.1.255');
    expect(broadcastAddressFor('10.1.2.3', '255.255.0.0')).toBe('10.1.255.255');
  });

  it('picks the interface on the module subnet', () => {
    const interfaces = {
      utun3: [
        {
          address: '100.64.0.7',
          netmask: '255.192.0.0',
          family: 'IPv4',
          internal: false,
          mac: '',
          cidr: null,
        },
      ],
      en0: [
        {
          address: '192.168.1.23',
          netmask: '255.255.255.0',
          family: 'IPv4',
          internal: false,
          mac: '',
          cidr: null,
        },
      ],
      lo0: [
        {
          address: '127.0.0.1',
          netmask: '255.0.0.0',
          family: 'IPv4',
          internal: true,
          mac: '',
          cidr: null,
        },
      ],
    } as unknown as Parameters<typeof detectLocalAddress>[1];
    expect(detectLocalAddress('192.168.1.40', interfaces)).toMatchObject({
      address: '192.168.1.23',
      interfaceName: 'en0',
      broadcast: '192.168.1.255',
    });
    expect(detectLocalAddress(undefined, interfaces)?.address).toBe('100.64.0.7');
    expect(detectLocalAddress('127.0.0.1', interfaces)?.address).toBe('127.0.0.1');
  });

  it('strips IPv4-mapped prefixes', () => {
    expect(normaliseAddress('::ffff:192.168.1.40')).toBe('192.168.1.40');
    expect(normaliseAddress(undefined)).toBe('');
  });
});
