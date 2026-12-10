/**
 * Adversarial inputs from the module side (security audit, Dec 2026). Each test names the finding
 * it guards. Nothing here touches hardware.
 */
import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { Framer, decodeInstallation, decodeMessage } from '../src/codec.js';
import { ModuleConnection, SessionListener } from '../src/transport.js';
import { parseXml } from '../src/xml.js';

describe('xml attribute parsing is linear (finding 1)', () => {
  it('handles a 60 KB unterminated attribute name quickly', () => {
    const doc = `<a ${'b'.repeat(60_000)}></a>`;
    const t = performance.now();
    parseXml(doc);
    expect(performance.now() - t).toBeLessThan(500);
  });

  it('still reads ordinary attributes', () => {
    const node = parseXml('<a x="1" y=\'two\' z=3></a>').children[0]!;
    expect(node.attrs).toEqual({ x: '1', y: 'two', z: '3' });
  });

  it('ignores __proto__ and constructor attribute names without polluting objects', () => {
    const node = parseXml('<a __proto__="x" id="1"></a>').children[0]!;
    expect(Object.getPrototypeOf(node.attrs)).toBe(Object.prototype);
    expect(node.attrs.id).toBe('1');
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });
});

describe('framing (finding 2)', () => {
  it('drops an unfinished document when a second open tag arrives, keeping the second', () => {
    const framer = new Framer();
    const docs = framer.push(
      '<myclimate><get>installation</get><myclimate><post>postzoneinfo</post><system>on</system></myclimate>',
    );
    expect(docs).toHaveLength(1);
    const msg = decodeMessage(docs[0]!);
    expect(msg.verb).toBe('post');
    expect(msg.name).toBe('postzoneinfo');
    expect(msg.fields.system).toBe('on');
  });

  it('keeps the buffer bounded for an unterminated 2 MB document', () => {
    const framer = new Framer({ onDiscard: () => undefined });
    framer.push('<myclimate>');
    let max = 0;
    for (let i = 0; i < 200; i++) {
      framer.push('x'.repeat(10_000));
      max = Math.max(max, framer.pending);
    }
    expect(max).toBeLessThanOrEqual(64 * 1024 + 10_000);
  });

  it('reports deep nesting as an error instead of crashing', () => {
    const doc = `<myclimate><post>postzoneinfo</post>${'<a>'.repeat(20_000)}x${'</a>'.repeat(20_000)}</myclimate>`;
    expect(() => decodeMessage(doc)).toThrow(/nested too deeply/);
  });

  it("still accepts the module's normal nesting", () => {
    const doc = `<myclimate>${'<a>'.repeat(10)}x${'</a>'.repeat(10)}</myclimate>`;
    expect(() => parseXml(doc)).not.toThrow();
  });
});

describe('prototype pollution (finding 6 check)', () => {
  it('does not pollute Object.prototype through element names or installation zone ids', () => {
    const msg = decodeMessage(
      '<myclimate><response>installation</response><zoneName id="__proto__">Evil</zoneName><__proto__>p</__proto__><constructor>c</constructor></myclimate>',
    );
    const decoded = decodeInstallation(msg);
    expect(({} as Record<string, unknown>).Evil).toBeUndefined();
    expect(Object.keys(Object.prototype)).toEqual([]);
    expect(decoded.extra['__proto__#2']).toBe('p');
  });
});

describe.skipIf(process.platform !== 'linux')('module listener (finding 5 check)', () => {
  it('refuses a connection from an address other than the module', async () => {
    const listener = new SessionListener({
      host: '127.0.0.1',
      port: 0,
      allowedRemote: '127.0.0.1',
    });
    const port = await listener.listen();
    const rejected: string[] = [];
    let accepted = 0;
    listener.on('rejected', (addr) => rejected.push(addr));
    listener.on('connection', (sock) => {
      accepted++;
      new ModuleConnection(sock);
    });
    await new Promise<void>((resolve) => {
      const s = net.connect({ host: '127.0.0.1', port, localAddress: '127.0.0.2' }, () => s.end());
      s.on('error', () => undefined);
      s.on('close', () => resolve());
    });
    await listener.close();
    expect(accepted).toBe(0);
    expect(rejected).toEqual(['127.0.0.2']);
  });
});
